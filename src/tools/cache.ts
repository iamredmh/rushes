// §34, §42.5, §43.8: what Rushes fetches lives in the user's cache folder: the agent connectors, and its own ffmpeg and
// browser when the computer has none. One process at a time fetches a folder (a lock folder beside it); the fetch builds
// in `<folder>.tmp-<pid>-<time>` and renames it into place with a ready mark written last, so a half-done fetch is never
// used; what a killed process left is swept by the next fetch. Moved here from connectors.ts, unchanged in behaviour.
import type { ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { killTree } from "../server/agent/spawn.js";

/** How long one fetch may take before it's given up (a slow link, a proxy that never answers). */
export const FETCH_MS = 15 * 60_000;

/** Written last, after the fetch: a folder without it is never used. */
export const READY = ".rushes-ready";

/** The user's cache folder for Rushes: $XDG_CACHE_HOME/rushes, else the platform's own. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const x = env.XDG_CACHE_HOME;
  if (x && isAbsolute(x)) return join(x, "rushes");
  if (platform === "darwin") return join(home, "Library", "Caches", "rushes");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "rushes", "Cache");
  return join(home, ".cache", "rushes");
}

/** Whether a fetched folder is complete: its ready mark is there. */
export function isReady(dir: string): boolean {
  return existsSync(join(dir, READY));
}

// §42.5: what a graceful exit must not leave behind: the folders being built and the programs running in them. A killed
// process (SIGKILL, a crash, the power) can't tidy up, so the next fetch sweeps what it left (sweepBuilds).
const activeBuilds = new Set<string>();
const children = new Set<ChildProcess>();
let exitHooked = false;
function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => {
    for (const c of children) {
      try { killTree(c, "SIGKILL"); } catch { /* already gone */ }
    }
    for (const t of activeBuilds) {
      try { rmSync(t, { recursive: true, force: true }); } catch { /* the next fetch sweeps it */ }
    }
  });
}

/** A new build folder's name for `dir` (not made yet). Removed if this process exits before finishBuild. */
export function buildFolder(dir: string): string {
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  hookExit();
  activeBuilds.add(tmp);
  return tmp;
}

/** The build is over (renamed into place, or removed): stop tracking it. */
export function finishBuild(tmp: string): void {
  activeBuilds.delete(tmp);
}

/** Ended with this process (SIGKILL, its whole tree), so a fetch never carries on, and finishes, with nobody to tidy it. */
export function trackChild(child: ChildProcess): void {
  children.add(child);
  hookExit();
  child.once("close", () => children.delete(child));
}

/** Removes a tree without ever throwing: a busy folder (an indexer, an antivirus) is retried, then left for the sweep. */
export async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => undefined);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** A fetch started this long ago is over: it was killed at FETCH_MS, so anything older was abandoned (a reused pid, say). */
const STALE_MS = FETCH_MS + 5 * 60_000;
/** How often a process waiting on another's fetch looks again. */
const LOCK_POLL_MS = 500;
/** A lock folder with no owner note yet is only this new when it was made a moment ago. */
const LOCK_NEW_MS = 10_000;

/**
 * §42.5: deletes the build folders a killed process left in `root`: `*.tmp-<pid>-<time>` whose process is gone, or that
 * is older than any fetch can run. A folder a live process is building now is left alone. Never throws. Returns the
 * names it removed.
 */
export async function sweepBuilds(root: string, now = Date.now()): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    const m = /\.tmp-(\d+)-(\d+)$/.exec(name);
    if (!m) continue;
    const dir = join(root, name);
    if (activeBuilds.has(dir)) continue;
    if (pidAlive(Number(m[1])) && now - Number(m[2]) <= STALE_MS) continue;
    await removeTree(dir);
    removed.push(name);
  }
  return removed;
}

/** Whether the lock folder's owner is gone or has held it longer than a fetch can take. */
async function lockStale(lock: string, now = Date.now()): Promise<boolean> {
  try {
    const [pid, at] = (await readFile(join(lock, "owner"), "utf8")).trim().split(" ").map(Number);
    return !pidAlive(pid) || now - at > STALE_MS;
  } catch {
    // No owner note: the folder was made a moment ago (its owner is writing the note), or its owner died before writing it.
    const info = await stat(lock).catch(() => null);
    return !info || now - info.mtimeMs > LOCK_NEW_MS;
  }
}

/**
 * §42.5: one process at a time fetches `dir`. The desks, the MCP servers and the CLI all start together, and each used to
 * download its own copy. The others now wait for the one fetching (`${dir}.lock`), and use its result: `ready()` is asked
 * before each try and returns it once there. A lock whose owner has died is taken over.
 */
export async function withFetchLock<T>(dir: string, ready: () => T | null, work: () => Promise<T>): Promise<T> {
  const lock = `${dir}.lock`;
  const deadline = Date.now() + STALE_MS;
  await mkdir(dirname(lock), { recursive: true });
  for (;;) {
    const done = ready();
    if (done !== null) return done;
    try {
      await mkdir(lock);
      await writeFile(join(lock, "owner"), `${process.pid} ${Date.now()}\n`);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if ((await lockStale(lock)) || Date.now() > deadline) {
      await removeTree(lock);
      continue;
    }
    await sleep(LOCK_POLL_MS);
  }
  try {
    // The one before may have finished between the last look and taking the lock.
    const done = ready();
    return done !== null ? done : await work();
  } finally {
    await removeTree(lock);
  }
}
