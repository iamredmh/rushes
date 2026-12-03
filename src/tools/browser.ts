// §43.8: the browser HTML films are rendered in. An installed Google Chrome or Microsoft Edge always wins (nothing to
// fetch); a computer with neither gets Playwright's headless Chromium, fetched once into Rushes' cache folder (no admin
// password) by playwright-core's own installer, in a child Node. The fetch follows cache.ts's rules: one fetcher per
// folder, built in a `.tmp-<pid>-<time>` folder, a ready mark written last, so a half-done fetch is never used.
import type { Browser } from "playwright-core";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, posix, win32 } from "node:path";
import { renameRetry } from "../core/fsRetry.js";
import { killTree, spawnProgram } from "../server/agent/spawn.js";
import { FETCH_MS, READY, buildFolder, cacheDir, finishBuild, removeTree, sweepBuilds, trackChild, withFetchLock } from "./cache.js";

/** The Playwright the browser is fetched with: the same as the one the e2e suite uses (test/package.test.ts). */
export const PLAYWRIGHT_VERSION = "1.63.0";

/** About how much the headless shell is, per platform (MB of 1,000,000 bytes), for the one-time line. */
export const BROWSER_MB: Record<"darwin" | "linux" | "win32", number> = { darwin: 100, linux: 120, win32: 120 };

/** The folder Rushes' own headless Chromium lives in (PLAYWRIGHT_BROWSERS_PATH during the fetch). */
export function browsersDir(base: string = cacheDir()): string {
  return join(base, "tools", "browsers");
}

type Installed = { channel: "chrome" | "msedge"; name: "Google Chrome" | "Microsoft Edge"; path: string };

/** The stable-channel Chrome, then Edge, at the paths Playwright itself looks in. */
export function installedBrowser(o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists?: (p: string) => boolean } = {}): Installed | null {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const exists = o.exists ?? existsSync;
  let chrome: string[];
  let edge: string[];
  if (platform === "darwin") {
    chrome = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    edge = ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
  } else if (platform === "win32") {
    const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]].filter((r): r is string => !!r);
    chrome = roots.map((r) => win32.join(r, "Google", "Chrome", "Application", "chrome.exe"));
    edge = roots.map((r) => win32.join(r, "Microsoft", "Edge", "Application", "msedge.exe"));
  } else {
    chrome = ["/opt/google/chrome/chrome"];
    edge = ["/opt/microsoft/msedge/msedge"];
  }
  for (const path of chrome) if (exists(path)) return { channel: "chrome", name: "Google Chrome", path };
  for (const path of edge) if (exists(path)) return { channel: "msedge", name: "Microsoft Edge", path };
  return null;
}

const marker = `playwright-core@${PLAYWRIGHT_VERSION}`;

/** Whether `dir` holds a complete fetch by this Playwright: a Rushes that moves to another one fetches again. */
function readyHere(dir: string): boolean {
  try {
    return readFileSync(join(dir, READY), "utf8").trim() === marker;
  } catch {
    return false;
  }
}

/** The headless shell inside a fetched folder: chromium_headless_shell-N, then chrome-headless-shell-<platform>, then the program. */
function findShell(dir: string, platform: NodeJS.Platform): string | null {
  const p = platform === "win32" ? win32 : posix;
  const exe = platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
  const sub = (d: string, prefix: string) => {
    try {
      return readdirSync(d).filter((n) => n.startsWith(prefix)).sort();
    } catch {
      return [];
    }
  };
  for (const a of sub(dir, "chromium_headless_shell-")) {
    for (const b of sub(p.join(dir, a), "chrome-headless-shell-")) {
      const file = p.join(dir, a, b, exe);
      if (existsSync(file)) return file;
    }
  }
  return null;
}

/** Rushes' own headless shell, once its fetch is complete; null before. */
export function ownBrowserPath(base: string = cacheDir(), platform: NodeJS.Platform = process.platform): string | null {
  const dir = browsersDir(base);
  return readyHere(dir) ? findShell(dir, platform) : null;
}

export interface BrowserInfo {
  /** Which browser Rushes renders with: an installed one, its own, or none. */
  source: "chrome" | "msedge" | "rushes" | null;
  name: string | null;
  path: string | null;
  own: { state: "ready" | "fetching" | "missing" | "failed"; error?: string };
}

let fetching: Promise<void> | null = null;
let failure: string | null = null;

/** Tests: forget a fetch in flight and a failure. */
export function resetBrowser(): void {
  fetching = null;
  failure = null;
}

type InfoOptions = { base?: string; installed?: () => Installed | null; platform?: NodeJS.Platform };

/** Which browser Rushes uses now, and the state of its own copy. Looks, never fetches. */
export function browserInfo(o: InfoOptions = {}): BrowserInfo {
  const base = o.base ?? cacheDir();
  const platform = o.platform ?? process.platform;
  const own = ownBrowserPath(base, platform);
  const state: BrowserInfo["own"] = own
    ? { state: "ready" }
    : fetching || existsSync(`${browsersDir(base)}.lock`)
      ? { state: "fetching" }
      : failure
        ? { state: "failed", error: failure }
        : { state: "missing" };
  const found = (o.installed ?? installedBrowser)();
  if (found) return { source: found.channel, name: found.name, path: found.path, own: state };
  if (own) return { source: "rushes", name: "Rushes' own headless Chromium", path: own, own: state };
  return { source: null, name: null, path: null, own: state };
}

export type BrowserInstaller = (dir: string, signal: AbortSignal) => Promise<{ code: number | null; out: string }>;

/** `npx playwright install --only-shell chromium` by playwright-core's own CLI, in a child Node, into `dir`; killed on `signal` or when Rushes exits. */
export const defaultInstaller: BrowserInstaller = (dir, signal) =>
  new Promise((resolve) => {
    let out = "";
    if (signal.aborted) return resolve({ code: null, out: "the download timed out" });
    let child: ReturnType<typeof spawnProgram>;
    try {
      const cli = join(dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "cli.js");
      child = spawnProgram(process.execPath, [cli, "install", "--only-shell", "chromium"], {
        env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: dir },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (e) {
      return resolve({ code: null, out: (e as Error).message });
    }
    trackChild(child);
    const keep = (d: Buffer) => { out = (out + d.toString()).slice(-8192); };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const stop = () => { out += "\nthe download timed out"; killTree(child, "SIGKILL"); };
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", (e) => { signal.removeEventListener("abort", stop); resolve({ code: null, out: e.message }); });
    child.on("close", (code) => { signal.removeEventListener("abort", stop); resolve({ code, out }); });
  });

/** What a failed install said last, skipping the stack frames Playwright prints after the error. */
const lastLine = (s: string) =>
  (s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^at\s/.test(l)).at(-1) ?? "the download stopped").replace(/^Error:\s*/, "");

/** The lead a fetch's error carries when it stands alone; lines with their own lead ("browser: couldn't fetch…") drop it. */
export const DOWNLOAD_LEAD = "Couldn't download a headless Chromium: ";
export const bareReason = (message: string): string => message.replace(DOWNLOAD_LEAD, "");

/**
 * Chrome or Edge when installed (no fetch). Otherwise Rushes' own headless Chromium, fetched once; a second caller waits
 * for the first. Rejects with plain words; the next call tries again.
 */
export async function ensureBrowser(
  o: { base?: string; install?: BrowserInstaller; onStart?: (mb: number) => void; installed?: () => Installed | null; platform?: NodeJS.Platform } = {},
): Promise<BrowserInfo> {
  const base = o.base ?? cacheDir();
  const platform = o.platform ?? process.platform;
  const look = () => browserInfo({ base, installed: o.installed, platform });
  const now = look();
  if (now.source !== null) return now;
  if (!fetching) {
    o.onStart?.(BROWSER_MB[platform as keyof typeof BROWSER_MB] ?? BROWSER_MB.linux);
    failure = null;
    const job = fetchOwn(base, platform, o.install ?? defaultInstaller).finally(() => { if (fetching === job) fetching = null; });
    fetching = job;
    job.catch((e: Error) => { failure = bareReason(e.message); });
  }
  await fetching;
  return look();
}

async function fetchOwn(base: string, platform: NodeJS.Platform, install: BrowserInstaller): Promise<void> {
  const dir = browsersDir(base);
  await withFetchLock(dir, () => (readyHere(dir) && findShell(dir, platform) ? true : null), async () => {
    // One deadline for the whole fetch: cache.ts treats a lock or build folder older than FETCH_MS + 5 min as abandoned.
    const deadline = AbortSignal.timeout(FETCH_MS);
    await sweepBuilds(join(base, "tools"));
    const tmp = buildFolder(dir);
    try {
      await mkdir(tmp, { recursive: true });
      const run = await install(tmp, deadline);
      if (run.code !== 0) throw new Error(`${DOWNLOAD_LEAD}${lastLine(run.out)}`);
      if (!findShell(tmp, platform)) throw new Error(`${DOWNLOAD_LEAD}the install finished without a browser in it`);
      await writeFile(join(tmp, READY), `${marker}\n`);
      if (readyHere(dir) && findShell(dir, platform)) {
        // Another process finished the same fetch meanwhile (its lock taken over as stale): keep its folder.
        await removeTree(tmp);
      } else {
        await rm(dir, { recursive: true, force: true });
        try {
          await renameRetry(tmp, dir);
        } catch (e) {
          if (!(readyHere(dir) && findShell(dir, platform))) throw e;
          await removeTree(tmp);
        }
      }
      return true;
    } catch (e) {
      await removeTree(tmp);
      throw e;
    } finally {
      finishBuild(tmp);
    }
  });
}

/** The one command that adds the system libraries the headless Chromium needs on Linux (it asks for an admin password). */
export const INSTALL_DEPS = `sudo npx playwright-core@${PLAYWRIGHT_VERSION} install-deps chromium-headless-shell`;

/** The libraries `ldd` says it can't find ("libnss3.so => not found"), in order. */
export function missingLibraries(ldd: string): string[] {
  return [...ldd.matchAll(/^\s*(\S+)\s*=>\s*not found/gm)].map((m) => m[1]!);
}

const MISSING_LIBS = `This Linux is missing libraries the browser needs. Ask an administrator to run: ${INSTALL_DEPS}`;

/** The libraries `ldd` can't find for `file` (doctor's check); none when ldd can't be run or says nothing missing. */
export function lddMissing(file: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile("ldd", [file], { timeout: 10_000, windowsHide: true }, (_err, stdout) => resolve(missingLibraries(String(stdout ?? ""))));
  });
}

/** What a failed launch says, in plain words. */
export function launchError(message: string): string {
  if (/Host system is missing dependencies/i.test(message)) return MISSING_LIBS;
  return message.split(/\r?\n/)[0]!.trim() || "the browser would not start";
}

type Launch = (opts: { channel?: string; executablePath?: string }) => Promise<Browser>;

/**
 * A headless browser: the installed Chrome or Edge, and when that won't launch (a managed Chrome that forbids remote
 * debugging, say) or none is installed, Rushes' own headless Chromium, fetched first if need be. playwright-core is
 * loaded only here, so the desk and the MCP server never pay for it.
 */
export async function launchBrowser(
  o: {
    base?: string;
    launch?: Launch;
    installed?: () => Installed | null;
    platform?: NodeJS.Platform;
    /** Linux: the libraries Rushes' own shell can't find (lddMissing unless a test gives one). */
    missingLibs?: (file: string) => Promise<string[]>;
  } = {},
): Promise<Browser> {
  const platform = o.platform ?? process.platform;
  const launch: Launch =
    o.launch ?? (async (opts) => (await import("playwright-core")).chromium.launch({ headless: true, ...opts }));
  const found = (o.installed ?? installedBrowser)();
  if (found) {
    try {
      return await launch({ channel: found.channel });
    } catch {
      /* fall through to Rushes' own */
    }
  }
  try {
    const info = await ensureBrowser({ base: o.base, installed: () => null, platform });
    if (!info.path) throw new Error("Rushes has no browser of its own yet");
    try {
      return await launch({ executablePath: info.path });
    } catch (e) {
      // A Linux without the shell's libraries doesn't always say "missing dependencies" (a slim container says "Target
      // page, context or browser has been closed"): ask ldd, as doctor does, and say what to run.
      if (platform === "linux" && (await (o.missingLibs ?? lddMissing)(info.path).catch(() => [])).length) throw new Error(MISSING_LIBS);
      throw e;
    }
  } catch (e) {
    throw new Error(launchError(e instanceof Error ? e.message : String(e)));
  }
}
