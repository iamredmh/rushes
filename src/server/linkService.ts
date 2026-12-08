// §45.2 "Starting desks remotely": the host service. Turned on from Settings › Other computers, it keeps the link helper
// running at login, in the user's own session (which is why desks it starts can read the Keychain), so the other
// computers can list and start desks here while nobody is at this one. A LaunchAgent on macOS, a systemd user unit on
// Linux, a Startup entry on Windows. It restarts the helper only when it fails: a helper that quits on purpose (Turn
// off) or finds one already running stays stopped.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, posix, win32 } from "node:path";
import { promisify } from "node:util";

export const SERVICE_LABEL = "com.rushes.link";

export interface ServiceSpec {
  /** The file that makes it start at login. */
  path: string;
  text: string;
  /** Commands that start it now, after the file is written. */
  start: [string, string[]][];
  /** Commands that stop it, before the file is removed. */
  stop: [string, string[]][];
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** systemd's own quoting: double quotes, with backslash, quote, and the specifier and variable signs escaped. */
const unitWord = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
/** cmd.exe: double quotes, and a percent sign doubled so it isn't read as a variable. */
const cmdWord = (s: string) => `"${s.replace(/"/g, '""').replace(/%/g, "%%")}"`;

export function serviceSpec(o: { platform: NodeJS.Platform; bin: string; args: string[]; log: string; home?: string; uid?: number; env?: NodeJS.ProcessEnv }): ServiceSpec | null {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  // The helper finds this computer's Rushes config the same way the desks do.
  const keep = ["XDG_CONFIG_HOME", "XDG_CACHE_HOME"].filter((k) => env[k]);
  if (o.platform === "darwin") {
    const uid = o.uid ?? userInfo().uid;
    const path = posix.join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
    const args = [o.bin, ...o.args].map((a) => `    <string>${xml(a)}</string>`).join("\n");
    const envs = keep.length ? `  <key>EnvironmentVariables</key>\n  <dict>\n${keep.map((k) => `    <key>${k}</key><string>${xml(env[k]!)}</string>`).join("\n")}\n  </dict>\n` : "";
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
${envs}  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(o.log)}</string>
  <key>StandardErrorPath</key><string>${xml(o.log)}</string>
</dict>
</plist>
`;
    return {
      path,
      text,
      start: [["launchctl", ["bootstrap", `gui/${uid}`, path]]],
      stop: [["launchctl", ["bootout", `gui/${uid}/${SERVICE_LABEL}`]]],
    };
  }
  if (o.platform === "linux") {
    const path = posix.join(env.XDG_CONFIG_HOME || posix.join(home, ".config"), "systemd", "user", "rushes-link.service");
    const text = `[Unit]
Description=Rushes link helper (Other computers)

[Service]
ExecStart=${[o.bin, ...o.args].map(unitWord).join(" ")}
${keep.map((k) => `Environment=${unitWord(`${k}=${env[k]}`)}`).join("\n")}${keep.length ? "\n" : ""}Restart=on-failure
RestartSec=10
StandardOutput=append:${o.log}
StandardError=append:${o.log}

[Install]
WantedBy=default.target
`;
    return {
      path,
      text,
      start: [["systemctl", ["--user", "daemon-reload"]], ["systemctl", ["--user", "enable", "--now", "rushes-link.service"]]],
      stop: [["systemctl", ["--user", "disable", "--now", "rushes-link.service"]]],
    };
  }
  if (o.platform === "win32") {
    const appData = env.APPDATA || win32.join(home, "AppData", "Roaming");
    const path = win32.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "rushes-link.cmd");
    const sets = keep.map((k) => `@set ${cmdWord(`${k}=${env[k]}`)}`).join("\r\n");
    const text = `${sets}${sets ? "\r\n" : ""}@start "" /b ${[o.bin, ...o.args].map(cmdWord).join(" ")} >> ${cmdWord(o.log)} 2>&1\r\n`;
    return { path, text, start: [], stop: [] };
  }
  return null;
}

export type Runner = (cmd: string, args: string[]) => Promise<void>;
const run: Runner = async (cmd, args) => {
  await promisify(execFile)(cmd, args, { timeout: 15_000 });
};

/** Writes the login file and starts it. On Windows the entry takes effect at the next login (the helper runs now anyway). */
export async function installService(spec: ServiceSpec, runner: Runner = run): Promise<void> {
  await mkdir(dirname(spec.path), { recursive: true });
  // A stale one (an older helper's path) goes first, quietly.
  for (const [cmd, args] of spec.stop) await runner(cmd, args).catch(() => undefined);
  await writeFile(spec.path, spec.text, { encoding: "utf8", mode: 0o644 });
  for (const [cmd, args] of spec.start) await runner(cmd, args);
}

export async function removeService(spec: ServiceSpec, runner: Runner = run): Promise<void> {
  for (const [cmd, args] of spec.stop) await runner(cmd, args).catch(() => undefined);
  await rm(spec.path, { force: true });
}
