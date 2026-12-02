import { access, readFile, statfs as nodeStatfs } from "node:fs/promises";
import { join } from "node:path";
import { RUSHES_DIR, Store } from "../core/store.js";
import { FILES, type FileKey } from "../core/schema.js";
import { harnesses, LEGACY_DETAIL, legacyMcpLaunches, mcpLaunch, mentionsLegacySource, mergeJson, mergeToml, RegistrationFormError, type Harness } from "../setup/harnesses.js";
import { realSetupEnv } from "../setup/env.js";
import type { SetupEnv } from "../setup/setup.js";
import { canonicalRoot } from "../server/lock.js";
import { INSTALL_DEPS, bareReason, browserInfo, missingLibraries, type BrowserInfo } from "../tools/browser.js";
import { resolveTool, type ToolInfo } from "../tools/ffmpeg.js";
import { detectAgents, type AgentInfo } from "../server/agent/detect.js";
import { connectorStatus, type ConnectorStatus } from "../server/agent/connectors.js";
import { AGENT_HELP } from "../core/agentHelp.js";
import type { AgentId } from "../core/schema.js";

// §19.3: `rushes doctor` and the `rushes_doctor` MCP tool. Read-only: every check only looks,
// it never writes a config, starts a server or changes a project file.

export interface Check {
  id: string;
  ok: boolean;
  /** A failing required check makes the CLI exit non-zero. ffmpeg, agents and the server are recommended, not required. */
  required: boolean;
  label: string;
  detail: string;
  /** A plain instruction to fix it, shown when `ok` is false. */
  fix?: string;
}

/**
 * What `runDoctor` needs from the world, so tests can fake a Node version, PATH and home folder
 * without touching the real machine. Shares `which`/`exec`/`home`/`platform`/`appData` with
 * `setup`'s `SetupEnv`, since both query the same harnesses -- `realDoctorEnv` is `realSetupEnv`
 * plus the extra bits doctor needs.
 */
export interface DoctorEnv extends SetupEnv {
  /** `process.version`, e.g. "v22.12.0". */
  nodeVersion: string;
  /** The project folder to check (where ".rushes" would live). */
  cwd: string;
  /** Free bytes available at `path`, or null when it can't be read. Defaults to `fs.statfs`. */
  statfs(path: string): Promise<{ free: number } | null>;
  /** §34: Send to AI's agents as the desk detects them. Without it (tests), the agent CLI checks are left out. */
  agents?: () => Promise<AgentInfo[]>;
  /** §34: whether each agent's connector is downloaded. */
  connector?: (agent: AgentId) => ConnectorStatus;
  /** §43.8: where ffmpeg and ffprobe come from. Without it (tests), those two lines are left out. */
  tools?: () => Promise<ToolInfo[]>;
  /** §43.8: the browser HTML renders use. Without it (tests), that line is left out. */
  browser?: () => BrowserInfo;
}

export function realDoctorEnv(cwd: string): DoctorEnv {
  return {
    ...realSetupEnv(),
    nodeVersion: process.version,
    cwd,
    agents: () => detectAgents(),
    connector: (agent) => connectorStatus(agent),
    tools: () => Promise.all((["ffmpeg", "ffprobe"] as const).map(resolveTool)),
    browser: () => browserInfo(),
    statfs: async (path) => {
      try {
        const s = await nodeStatfs(path);
        return { free: s.bavail * s.bsize };
      } catch {
        return null;
      }
    },
  };
}

const exists = (p: string) => access(p).then(() => true, () => false);

/** How long doctor waits on any one command (ffmpeg, ffprobe, `claude mcp get`) before saying it couldn't check. */
export const DOCTOR_EXEC_TIMEOUT_MS = 10_000;

/** "v22.12.0" -> {major: 22, minor: 12}. Null for anything that doesn't start with a version. */
function parseNodeVersion(v: string): { major: number; minor: number } | null {
  const m = /^v?(\d+)\.(\d+)/.exec(v);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

/** Matches package.json's engines field exactly: ">=22.12.0" (§34: Send to AI's Claude adapter needs Node 22). */
function nodeSupported(major: number, minor: number): boolean {
  return major > 22 || (major === 22 && minor >= 12);
}

function nodeCheck(env: DoctorEnv): Check {
  const v = parseNodeVersion(env.nodeVersion);
  const ok = v !== null && nodeSupported(v.major, v.minor);
  return {
    id: "node",
    label: "Node.js",
    ok,
    required: true,
    detail: ok ? `${env.nodeVersion} is supported.` : `${env.nodeVersion} is too old. Rushes needs Node 22.12 or newer.`,
    fix: ok ? undefined : "Install a current Node LTS: https://nodejs.org, or with nvm: nvm install --lts",
  };
}

/** Plain install instructions by platform (global constraint: ffmpeg degrades gracefully, with a plain message). */
const FFMPEG_INSTALL: Record<string, string> = {
  darwin: "brew install ffmpeg",
  win32: "winget install Gyan.FFmpeg",
  linux: "sudo apt install ffmpeg, or your distribution's package manager",
};

function installFix(platform: NodeJS.Platform): string {
  return FFMPEG_INSTALL[platform] ?? FFMPEG_INSTALL.linux;
}

const WHY_PASSED_OVER = {
  "older than 5.1": "is older than 5.1",
  "built without libx264": "was built without libx264",
  "didn't run": "didn't run",
} as const;

/** Doctor's browser line (§43.8): the installed Chrome or Edge, Rushes' own headless Chromium, or what is missing. Not required. */
export function browserCheck(info: BrowserInfo, missingLibs: string[] = []): Check {
  const base = { id: "browser", label: "browser", required: false } as const;
  if (info.source === "chrome" || info.source === "msedge") return { ...base, ok: true, detail: `${info.name} (installed).` };
  if (info.source === "rushes" && missingLibs.length) {
    return { ...base, ok: false, detail: `Rushes' own headless Chromium (${info.path}), but this Linux is missing libraries it needs: ${missingLibs.join(", ")}.`, fix: `Ask an administrator to run: ${INSTALL_DEPS}` };
  }
  if (info.source === "rushes") return { ...base, ok: true, detail: `Rushes' own headless Chromium (${info.path}).` };
  const fix = "Run rushes setup, or install Google Chrome.";
  if (info.own.state === "fetching") return { ...base, ok: false, detail: "Rushes is fetching a headless Chromium." };
  if (info.own.state === "failed") {
    return { ...base, ok: false, detail: `Rushes couldn't fetch a headless Chromium: ${bareReason(info.own.error ?? "it didn't finish").replace(/\.+$/, "")}.`, fix };
  }
  return { ...base, ok: false, detail: "None yet: Rushes fetches a headless Chromium when a desk starts or on the first HTML render.", fix };
}

/**
 * Doctor's ffmpeg and ffprobe lines (§43.8): where each comes from, and when the search path's copy was passed over, why.
 * Neither is required: the desk works without them, with proxies, waveforms and frame grabs off.
 */
export function toolChecks(infos: ToolInfo[], platform: NodeJS.Platform): Check[] {
  return infos.map((i): Check => {
    const base = { id: i.tool, label: i.tool, required: false } as const;
    const v = i.version ? `${i.tool} ${i.version}` : i.tool;
    if (i.source === "path") return { ...base, ok: true, detail: `${v} on the search path (${i.path}).` };
    if (i.source === "rushes") {
      const passed = i.pathProblem ? ` The ${i.tool} on the search path ${WHY_PASSED_OVER[i.pathProblem]}.` : "";
      return { ...base, ok: true, detail: `Rushes' own copy, ${v} (${i.path}).${passed}` };
    }
    const install = installFix(platform);
    const fix = `Run rushes setup, or install ffmpeg 5.1 or newer: ${install}`;
    // A copy on the search path that was passed over leads, with the resolver's reason: it is there, just not good enough.
    const lead = i.pathProblem ? `The ${i.tool} on the search path ${WHY_PASSED_OVER[i.pathProblem]}. ` : "";
    switch (i.own.state) {
      case "fetching":
        return { ...base, ok: false, detail: `${lead}Rushes is fetching its own copy.` };
      case "failed":
        return { ...base, ok: false, detail: `${lead}Rushes couldn't fetch its own copy: ${(i.own.error ?? "it didn't finish").replace(/\.+$/, "")}.`, fix };
      case "unsupported":
        return { ...base, ok: false, detail: `${lead}Rushes has no copy of its own for ${platform} ${process.arch}.`, fix: `Install ffmpeg 5.1 or newer: ${install}` };
      default:
        return { ...base, ok: false, detail: lead ? `${lead}Rushes hasn't fetched its own copy yet.` : "Not on the search path, and Rushes hasn't fetched its own copy yet.", fix };
    }
  });
}

/** Is this harness installed at all (its marker folder exists, or its CLI is on PATH)? Mirrors setup.ts's own check, read-only. */
async function installed(h: Harness, env: DoctorEnv): Promise<boolean> {
  return (await exists(h.marker)) || (h.bin ? await env.which(h.bin) : false);
}

/** Whether `h` has the Rushes MCP server registered, without changing anything -- reuses setup's own mergers as a dry-run diff. */
async function harnessCheck(h: Harness, env: DoctorEnv): Promise<Check & { unknown?: true }> {
  const base = { id: `agent:${h.id}`, label: h.name, required: false };
  if (h.kind === "claude-cli") {
    if (!(await env.which("claude"))) {
      return { ...base, ok: false, detail: "the claude command isn't on PATH, so registration can't be checked.", fix: `Install Claude Code, then run: rushes setup --only ${h.id}` };
    }
    // Run from home, like setup does, so a project's own .mcp.json can't make it look registered.
    // With a time limit and no stdin: a slow claude (it may start the MCP server to check it) or
    // one waiting on input must never stall doctor.
    const got = await env.exec("claude", ["mcp", "get", "rushes"], env.home, { timeout: DOCTOR_EXEC_TIMEOUT_MS });
    if (got.timedOut) {
      return { ...base, ok: false, unknown: true, detail: `couldn't check: claude mcp get rushes didn't answer within ${DOCTOR_EXEC_TIMEOUT_MS / 1000} s.`, fix: "Run claude mcp get rushes yourself to check" };
    }
    if (got.code !== 0) return { ...base, ok: false, detail: "the Rushes MCP server isn't registered.", fix: `rushes setup --only ${h.id}` };
    const legacy = mentionsLegacySource(got.out);
    return { ...base, ok: true, detail: legacy ? LEGACY_DETAIL : "the Rushes MCP server is registered." };
  }
  const path = h.config!;
  const text = await readFile(path, "utf8").catch(() => null);
  try {
    const launch = mcpLaunch(env.platform);
    const { changed } = h.kind === "toml" ? mergeToml(text, launch) : mergeJson(text, launch);
    if (!changed) return { ...base, ok: true, detail: "the Rushes MCP server is registered." };
    // Not a match for the current (npm) launch -- but a registration written before the publish,
    // still pointed at the GitHub source, counts as Rushes too.
    const legacy = legacyMcpLaunches(env.platform).some((l) => !(h.kind === "toml" ? mergeToml(text, l) : mergeJson(text, l)).changed);
    if (legacy) return { ...base, ok: true, detail: LEGACY_DETAIL };
    return { ...base, ok: false, detail: "the Rushes MCP server isn't registered.", fix: `rushes setup --only ${h.id}` };
  } catch (e) {
    // A valid file whose rushes entry is written in a form setup doesn't edit: it is registered.
    if (e instanceof RegistrationFormError) return { ...base, ok: true, detail: "the Rushes MCP server is registered, in a form setup doesn't edit." };
    return { ...base, ok: false, detail: `${path} exists but isn't valid, so registration can't be checked.`, fix: `Fix ${path}, then run: rushes setup --only ${h.id}` };
  }
}

/**
 * §34: Send to AI's agents: each one installed, its version, signed in, and its connector downloaded. Recommended, not
 * required: Rushes works without Send to AI. Nothing here signs in or downloads anything.
 */
async function sendToAiChecks(env: DoctorEnv): Promise<Check[]> {
  if (!env.agents) return [];
  let agents: AgentInfo[];
  try {
    agents = await env.agents();
  } catch {
    return [];
  }
  return agents.map((a): Check => {
    const base = { id: `send:${a.id}`, label: `Send to AI: ${a.name}`, required: false };
    const help = AGENT_HELP[a.id];
    if (!a.installed) return { ...base, ok: false, detail: "not installed. Send to AI can't use it.", fix: `${help.install} (see ${help.url})` };
    const v = a.version ? ` ${a.version}` : "";
    if (a.outdated) return { ...base, ok: false, detail: `${a.name}${v} is older than ${help.min}, the oldest Send to AI is tested with.`, fix: help.update };
    if (!a.signedIn) return { ...base, ok: false, detail: `${a.name}${v} is installed but not signed in.`, fix: a.signIn };
    const c = env.connector?.(a.id);
    if (c && c.state !== "ready") {
      const why = c.state === "failed" && c.error ? ` (${c.error})` : "";
      return { ...base, ok: false, detail: `${a.name}${v} is signed in. Its connector isn't downloaded yet${why}; opening a project starts it, and the first Send waits for it.`, fix: "rushes setup" };
    }
    return { ...base, ok: true, detail: `${a.name}${v} is installed and signed in${c ? ", and its connector is ready" : ""}.` };
  });
}

/**
 * Whether a Rushes server is running for this folder: a health request to its port, checked
 * against this project's own canonical root (the same check `isRushesFor` in server/lock.ts
 * makes), falling back to a pid check when nothing answers. A server answering for a *different*
 * project is reported as a failure -- a stale server.json left behind when the project moved or
 * its folder was reused -- everything else here is informational. Also passes on how many Change
 * Log lines that server couldn't write (ruling e), which runDoctor reports as its own check.
 */
async function serverCheck(cwd: string): Promise<{ check: Check; logFailures: number }> {
  const base = { id: "server", label: "Rushes server", required: false };
  let lock: { port?: unknown; pid?: unknown } | null = null;
  try {
    lock = JSON.parse(await readFile(join(cwd, RUSHES_DIR, "server.json"), "utf8"));
  } catch {
    lock = null;
  }
  if (!lock || typeof lock.port !== "number" || typeof lock.pid !== "number") {
    return { check: { ...base, ok: true, detail: "No server is running for this folder." }, logFailures: 0 };
  }
  const { port, pid } = lock as { port: number; pid: number };
  const root = await canonicalRoot(cwd);
  type Health = { app?: string; id?: string; root?: string; logFailures?: unknown };
  let health: Health | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    if (res.ok) health = (await res.json()) as Health;
  } catch {
    health = null; // The port didn't answer in time; fall back to a pid check below.
  }
  if (health?.app === "rushes") {
    if (health.root !== root) {
      return {
        check: { ...base, ok: false, detail: `server.json points at another project's server (port ${port}).`, fix: "Run rushes stop here, then rushes open" },
        logFailures: 0,
      };
    }
    const logFailures = typeof health.logFailures === "number" && Number.isFinite(health.logFailures) ? Math.max(0, Math.floor(health.logFailures)) : 0;
    return { check: { ...base, ok: true, detail: `running on port ${port}${health.id ? `, project ${health.id}` : ""}.` }, logFailures };
  }
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch {
    alive = false;
  }
  return { check: { ...base, ok: true, detail: alive ? `running on port ${port}.` : `not running (a stale lock names pid ${pid}; it clears on the next start).` }, logFailures: 0 };
}

/** Free space where proxies live, only reported when a proxies/ folder exists. */
async function diskSpaceCheck(env: DoctorEnv): Promise<Check | null> {
  const dir = join(env.cwd, "proxies");
  if (!(await exists(dir))) return null;
  const info = await env.statfs(dir);
  if (!info) return null;
  const gb = info.free / 1e9;
  const ok = gb >= 1;
  return {
    id: "disk",
    label: "Disk space",
    ok,
    required: false,
    detail: `${gb.toFixed(1)} GB free where proxies are stored.`,
    fix: ok ? undefined : "Free up disk space before rendering more proxies.",
  };
}

/**
 * Every doctor check, in order: Node, ffmpeg, ffprobe, which agent harnesses have Rushes
 * registered, then this project's own state (files, server, disk). Outside a project folder
 * (Review Focus 5), the project checks collapse into one line saying so, read: true, required:
 * false -- the environment checks above it still run in full.
 */
export async function runDoctor(env: DoctorEnv): Promise<Check[]> {
  const checks: Check[] = [nodeCheck(env), ...toolChecks(env.tools ? await env.tools() : [], env.platform)];
  if (env.browser) {
    const info = env.browser();
    // §43.8: on Linux without a desktop (a server, WSL, a container) the headless Chromium can't start without its system
    // libraries. ldd on the fetched shell says which are missing without starting it. Read-only, and only once fetched.
    let missingLibs: string[] = [];
    if (env.platform === "linux" && info.source === "rushes" && info.path) {
      const r = await env.exec("ldd", [info.path], env.home, { timeout: DOCTOR_EXEC_TIMEOUT_MS }).catch(() => null);
      if (r && !r.timedOut) missingLibs = missingLibraries(r.out);
    }
    checks.push(browserCheck(info, missingLibs));
  }

  const all = harnesses(env.home, env.platform, env.appData);
  const present: Harness[] = [];
  for (const h of all) if (await installed(h, env)) present.push(h);
  if (!present.length) {
    checks.push({ id: "agents", label: "Agent harnesses", ok: true, required: false, detail: "No supported agent harness found on this machine." });
  } else {
    const harnessChecks: (Check & { unknown?: true })[] = [];
    for (const h of present) harnessChecks.push(await harnessCheck(h, env));
    checks.push(...harnessChecks.map(({ unknown: _unknown, ...c }) => c));
    // Controller ruling: when every installed harness is unregistered, say so once in plain words
    // rather than making the reader infer it from a run of individual crosses. A harness that
    // couldn't be checked isn't known to be unregistered, so it doesn't count.
    if (harnessChecks.every((c) => !c.ok && !c.unknown)) {
      checks.push({ id: "agents", label: "Agent harnesses", ok: false, required: false, detail: "No agent has Rushes yet.", fix: "Run rushes setup" });
    }
  }

  checks.push(...(await sendToAiChecks(env)));

  if (!(await exists(join(env.cwd, RUSHES_DIR)))) {
    checks.push({ id: "project", label: "Rushes project", ok: true, required: false, detail: "No Rushes project in this folder." });
    return checks;
  }

  const store = new Store(env.cwd);
  for (const key of Object.keys(FILES) as FileKey[]) {
    const name = FILES[key].name;
    try {
      await store.read(key);
      checks.push({ id: `file:${key}`, label: name, ok: true, required: true, detail: "valid." });
    } catch (e) {
      checks.push({
        id: `file:${key}`, label: name, ok: false, required: key !== "log", detail: (e as Error).message,
        fix: key === "found"
          ? `Delete ${RUSHES_DIR}/${name}. Rushes recreates it; files you hid come back in Found and the current set may be chosen again. Nothing else is lost.`
          : key === "log"
            ? `Delete ${RUSHES_DIR}/${name}. Rushes starts the Change Log again, reading in the cuts, notes sent and files it has dates for. Nothing else is lost.`
            : `Fix or restore ${name}, or delete the ${RUSHES_DIR} folder and run rushes init to start over.`,
      });
    }
  }
  // R7: a Change Log that couldn't be read was set aside, and the log started again.
  if (await exists(join(env.cwd, RUSHES_DIR, "log.json.bad"))) {
    checks.push({
      id: "file:log-bad", label: "log.json.bad", ok: false, required: false,
      detail: "An earlier Change Log couldn't be read, so Rushes set it aside as log.json.bad and started the log again. Nothing else was affected.",
      fix: `Nothing to do. Delete ${RUSHES_DIR}/log.json.bad once you don't need it.`,
    });
  }

  const server = await serverCheck(env.cwd);
  checks.push(server.check);
  // Ruling e: the running server counts Change Log lines it couldn't write. The changes themselves were saved.
  if (server.logFailures > 0) {
    const n = server.logFailures;
    checks.push({
      id: "log:writes", label: "Change Log", ok: false, required: false,
      detail: `${n === 1 ? "1 change wasn't" : `${n} changes weren't`} written to the Change Log since the server started. The changes themselves were saved.`,
      fix: `Check there's free disk space and that ${RUSHES_DIR}/log.json can be written, then restart the server with rushes stop and rushes open.`,
    });
  }
  const disk = await diskSpaceCheck(env);
  if (disk) checks.push(disk);
  return checks;
}
