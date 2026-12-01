// §34: the ACP adapters ("connectors") are fetched once, ahead of time, into the user's cache folder, never at Send time.
// Installed with --omit=optional, so the native agent each adapter bundles (about 350 MB each) is left out: the adapter
// runs the user's own claude or codex instead (CLAUDE_CODE_EXECUTABLE, CODEX_PATH). Run from the cache folder with the
// npm that came with this Node, so a project's own .npmrc can't send the download elsewhere.
import { readFileSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { renameRetry } from "../../core/fsRetry.js";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { AgentId } from "../../core/schema.js";
import { findOnPath, killTree, npmCliScript, spawnEnv, spawnProgram } from "./spawn.js";

/*
 * Checked 17 Nov 2026 with `npm view <pkg> version`:
 *   @agentclientprotocol/claude-agent-acp 0.107.3   (used; engines node >=22)
 *   @agentclientprotocol/codex-acp        2.7.0     (used)
 *   older names, not used: @zed-industries/claude-code-acp 0.16.2, @zed-industries/claude-agent-acp 0.23.1,
 *                          @zed-industries/codex-acp 0.16.0
 * The Claude adapter's README says to set CLAUDE_CODE_EXECUTABLE to use a Claude CLI you already have.
 * The Codex adapter's README names CODEX_PATH for the same purpose.
 * §34, checked 19 Nov 2026 on the Mac mini: installed with --omit=optional (77 MB and 21 MB, against about 700 MB with the
 * bundled agents), both start, open a session and answer a prompt with the user's own claude 2.1.328 and codex 0.163.0.
 */
export const ADAPTERS: Record<AgentId, { pkg: string; version: string }> = {
  claude: { pkg: "@agentclientprotocol/claude-agent-acp", version: "0.107.3" },
  codex: { pkg: "@agentclientprotocol/codex-acp", version: "2.7.0" },
};

/** How long one fetch may take before it's given up (a slow link, a proxy that never answers). */
export const FETCH_MS = 15 * 60_000;

/** The user's cache folder for Rushes: $XDG_CACHE_HOME/rushes, else the platform's own. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const x = env.XDG_CACHE_HOME;
  if (x && isAbsolute(x)) return join(x, "rushes");
  if (platform === "darwin") return join(home, "Library", "Caches", "rushes");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "rushes", "Cache");
  return join(home, ".cache", "rushes");
}

/** This adapter version's own folder. */
export function connectorDir(agent: AgentId, base = cacheDir()): string {
  return join(base, "connectors", `${agent}-${ADAPTERS[agent].version}`);
}

/** Written last, after the install: a folder without it is never used. */
const READY = ".rushes-ready";

/** The adapter's JS entry (its package's bin), when its folder is complete. */
export function connectorEntry(agent: AgentId, base = cacheDir()): string | null {
  const dir = connectorDir(agent, base);
  const pkgDir = join(dir, "node_modules", ...ADAPTERS[agent].pkg.split("/"));
  try {
    readFileSync(join(dir, READY));
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin ? Object.values(pkg.bin)[0] : undefined;
    return bin ? join(pkgDir, bin) : null;
  } catch {
    return null;
  }
}

export type ConnectorState = "ready" | "fetching" | "missing" | "failed";
export interface ConnectorStatus {
  state: ConnectorState;
  /** Why the last fetch failed, in plain words. */
  error?: string;
}

// §42.5: what a graceful exit must not leave behind: the install folders being built and the npm running in them. A killed
// process (SIGKILL, a crash, the power) can't tidy up, so the next start sweeps what it left (sweepStale).
const activeTmp = new Set<string>();
const npmChildren = new Set<ReturnType<typeof spawnProgram>>();
let exitHooked = false;
function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => {
    for (const c of npmChildren) {
      try { killTree(c, "SIGKILL"); } catch { /* already gone */ }
    }
    for (const t of activeTmp) {
      try { rmSync(t, { recursive: true, force: true }); } catch { /* the next start sweeps it */ }
    }
  });
}

/** How a fetch runs npm. Tests inject a fake. */
export type NpmRunner = (args: string[], cwd: string) => Promise<{ code: number | null; out: string }>;

/** npm from this Node (`node npm-cli.js`), else `npm` on the search path. Output kept for the error message. */
export const defaultNpm: NpmRunner = (args, cwd) =>
  new Promise((resolve) => {
    const script = npmCliScript();
    const file = script ? process.execPath : findOnPath("npm");
    if (!file) return resolve({ code: null, out: "npm isn't installed with this Node" });
    const child = spawnProgram(file, script ? [script, ...args] : args, { cwd, env: spawnEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    // §42.5: ended with this process, so an install never carries on (and finishes) with nobody left to tidy it.
    npmChildren.add(child);
    hookExit();
    child.once("close", () => npmChildren.delete(child));
    let out = "";
    const keep = (d: Buffer) => { out = (out + d.toString()).slice(-8192); };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), FETCH_MS);
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: null, out: e.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });

/** The last line of npm's output that says what went wrong, for the desk. */
function npmError(out: string): string {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = lines.filter((l) => /^npm (error|ERR!)/.test(l)).map((l) => l.replace(/^npm (error|ERR!)\s*/, ""));
  return (err.find((l) => /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|network|proxy|E404|EACCES|ENOSPC/i.test(l)) ?? err[0] ?? lines.at(-1) ?? "npm failed").slice(0, 300);
}

/** Removes a tree without ever throwing: a busy folder (an indexer, an antivirus) is retried, then left for the sweep. */
async function removeTree(path: string): Promise<void> {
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
 * §42.5: deletes the install folders a killed process left: `<adapter>.tmp-<pid>-<time>` whose process is gone, or that is
 * older than any fetch can run. A folder a live process is building now is left alone. Never throws. Returns what it removed.
 */
export async function sweepStale(base = cacheDir(), now = Date.now()): Promise<string[]> {
  const root = join(base, "connectors");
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
    if (activeTmp.has(dir)) continue;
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

type Held = { ready: string } | { release: () => Promise<void> };

/**
 * §42.5: one process at a time fetches an adapter version. The desks, the MCP servers and the CLI all start together, and
 * each used to download its own copy (77 MB for Claude), then leave it behind when it was stopped before it could tidy up.
 * The others now wait for the one fetching, and use its result. A lock whose owner has died is taken over.
 */
async function takeLock(agent: AgentId, base: string, dir: string): Promise<Held> {
  const lock = `${dir}.lock`;
  const deadline = Date.now() + STALE_MS;
  await mkdir(dirname(lock), { recursive: true });
  for (;;) {
    const ready = connectorEntry(agent, base);
    if (ready) return { ready };
    try {
      await mkdir(lock);
      await writeFile(join(lock, "owner"), `${process.pid} ${Date.now()}\n`);
      return { release: () => removeTree(lock) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if ((await lockStale(lock)) || Date.now() > deadline) {
      await removeTree(lock);
      continue;
    }
    await sleep(LOCK_POLL_MS);
  }
}

let pending = new Map<string, Promise<string>>();
let failures = new Map<string, string>();

/** Forget fetches in flight and past failures (tests). */
export function resetConnectors(): void {
  pending = new Map();
  failures = new Map();
}

export function connectorStatus(agent: AgentId, base = cacheDir()): ConnectorStatus {
  const dir = connectorDir(agent, base);
  if (connectorEntry(agent, base)) return { state: "ready" };
  if (pending.has(dir)) return { state: "fetching" };
  const error = failures.get(dir);
  return error ? { state: "failed", error } : { state: "missing" };
}

/**
 * The adapter's entry, fetching it first when it isn't there. One fetch per adapter version at a time: a second call
 * waits for the first. Rejects with plain words when npm fails; the next call tries again.
 */
export function ensureConnector(agent: AgentId, o: { base?: string; npm?: NpmRunner; onStart?: () => void } = {}): Promise<string> {
  const base = o.base ?? cacheDir();
  const ready = connectorEntry(agent, base);
  if (ready) return Promise.resolve(ready);
  const dir = connectorDir(agent, base);
  const running = pending.get(dir);
  if (running) return running;
  o.onStart?.();
  const job = fetchConnector(agent, base, o.npm ?? defaultNpm).finally(() => pending.delete(dir));
  pending.set(dir, job);
  failures.delete(dir);
  job.catch((e: Error) => failures.set(dir, e.message));
  return job;
}

async function fetchConnector(agent: AgentId, base: string, npm: NpmRunner): Promise<string> {
  const dir = connectorDir(agent, base);
  const held = await takeLock(agent, base, dir);
  if ("ready" in held) return held.ready;
  try {
    // What an earlier process left (killed mid-fetch) goes now, while no other fetch of this adapter is running.
    await sweepStale(base);
    return await install(agent, base, npm);
  } finally {
    await held.release();
  }
}

async function install(agent: AgentId, base: string, npm: NpmRunner): Promise<string> {
  const { pkg, version } = ADAPTERS[agent];
  const dir = connectorDir(agent, base);
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  hookExit();
  activeTmp.add(tmp);
  await mkdir(tmp, { recursive: true });
  // A package.json of its own, so npm treats the folder as the project and never climbs to a parent's.
  await writeFile(join(tmp, "package.json"), JSON.stringify({ name: "rushes-connector", private: true }) + "\n");
  try {
    const r = await npm(
      ["install", "--no-save", "--no-package-lock", "--no-audit", "--no-fund", "--omit=optional", "--omit=dev", "--ignore-scripts", "--loglevel=error", "--prefix", tmp, `${pkg}@${version}`],
      tmp,
    );
    if (r.code !== 0) throw new Error(`Couldn't download the ${agent === "claude" ? "Claude Code" : "Codex"} connector: ${npmError(r.out)}`);
    await writeFile(join(tmp, READY), `${pkg}@${version}\n`);
    // Another desk on this computer may have finished the same fetch meanwhile: keep its folder.
    if (connectorEntry(agent, base)) {
      await removeTree(tmp);
    } else {
      await rm(dir, { recursive: true, force: true });
      try {
        await renameRetry(tmp, dir);
      } catch (e) {
        if (!connectorEntry(agent, base)) throw e;
        await removeTree(tmp);
      }
    }
  } catch (e) {
    await removeTree(tmp);
    throw e;
  } finally {
    activeTmp.delete(tmp);
  }
  const entry = connectorEntry(agent, base);
  if (!entry) throw new Error(`The ${agent === "claude" ? "Claude Code" : "Codex"} connector downloaded but its start file is missing`);
  return entry;
}

export { renameRetry } from "../../core/fsRetry.js";

/**
 * §34: fetches the connector of every installed agent in the background, so the first Send never waits on a download.
 * The desk server calls it once it is listening. Never under the test runner (NODE_ENV=test), which would reach npm.
 */
export async function prepareConnectors(
  detect: () => Promise<{ id: AgentId; installed: boolean }[]>,
  o: { env?: NodeJS.ProcessEnv; base?: string; ensure?: (agent: AgentId) => Promise<string>; log?: (line: string) => void } = {},
): Promise<void> {
  const env = o.env ?? process.env;
  if (env.NODE_ENV === "test" && env.RUSHES_FETCH_CONNECTORS !== "1") return;
  const base = o.base ?? cacheDir(env);
  const ensure = o.ensure ?? ((a: AgentId) => ensureConnector(a, { base }));
  const log = o.log ?? ((l: string) => console.error(l));
  // §42.5: whatever a killed process left in the cache, even when every adapter is ready and nothing is fetched.
  await sweepStale(base).catch(() => undefined);
  let agents: { id: AgentId; installed: boolean }[];
  try {
    agents = await detect();
  } catch {
    return;
  }
  await Promise.all(
    agents
      .filter((a) => a.installed)
      .map((a) => ensure(a.id).then(() => undefined, (e: Error) => log(`Rushes: ${e.message}. Send to AI tries again on the next Send.`))),
  );
}
