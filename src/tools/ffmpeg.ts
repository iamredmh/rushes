// §43.8: one resolver for ffmpeg and ffprobe, asked by every place Rushes runs either. A good copy on the search path
// always wins: it runs, it's 5.1 or newer, and (ffmpeg) it lists libx264. When one isn't good, Rushes fetches its own
// pair, pinned by SHA-256, from the eugeneware/ffmpeg-static GitHub release into its cache folder (no admin password),
// and judges that copy by the same bar before keeping it. Each tool is resolved on its own: a good ffprobe on the search
// path is still used beside Rushes' own ffmpeg.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { renameRetry } from "../core/fsRetry.js";
import { findOnPath, killTree, spawnProgram } from "../server/agent/spawn.js";
import { FETCH_MS, READY, buildFolder, cacheDir, finishBuild, isReady, removeTree, sweepBuilds, trackChild, withFetchLock } from "./cache.js";

export type ToolName = "ffmpeg" | "ffprobe";
const TOOLS: ToolName[] = ["ffmpeg", "ffprobe"];

/** The eugeneware/ffmpeg-static GitHub release Rushes' own copies come from. */
export const FFMPEG_RELEASE = "b6.1.1";

/*
 * The GitHub release API's `digest` and `size` of each `.gz` asset, checked 2 Dec 2026. Builds, from the release's
 * download script and READMEs: Windows = gyan.dev 6.1.1 essentials; Linux x64/arm64 = johnvansickle 7.0.2 static;
 * macOS x64 = evermeet.cx 6.1.1; macOS arm64 = osxexperts.net. Checked on the Mac mini, 2 Dec 2026: darwin-arm64 is
 * ffmpeg 6.0 with libx264 (ffprobe 6.0 too; it runs as fetched, and encodes H.264).
 */
export const FFMPEG_ASSETS: Record<"darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64" | "win32-x64", Record<ToolName, { sha256: string; bytes: number }>> = {
  "darwin-arm64": {
    ffmpeg: { sha256: "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa", bytes: 19246198 },
    ffprobe: { sha256: "d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be", bytes: 19207077 },
  },
  "darwin-x64": {
    ffmpeg: { sha256: "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106", bytes: 25296431 },
    ffprobe: { sha256: "d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186", bytes: 25239438 },
  },
  "linux-arm64": {
    ffmpeg: { sha256: "754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0", bytes: 25568691 },
    ffprobe: { sha256: "2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8", bytes: 25493573 },
  },
  "linux-x64": {
    ffmpeg: { sha256: "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa", bytes: 29354986 },
    ffprobe: { sha256: "25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067", bytes: 29276839 },
  },
  "win32-x64": {
    ffmpeg: { sha256: "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77", bytes: 29581307 },
    ffprobe: { sha256: "f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d", bytes: 29521644 },
  },
};
type AssetKey = keyof typeof FFMPEG_ASSETS;

/** The release asset for this computer; Windows on Arm runs the x64 build. Null when the release has none. */
export function assetKey(platform: NodeJS.Platform, arch: string): AssetKey | null {
  if (platform === "win32" && arch === "arm64") return "win32-x64";
  const key = `${platform}-${arch}`;
  return key in FFMPEG_ASSETS ? (key as AssetKey) : null;
}

export function assetUrl(tool: ToolName, key: AssetKey): string {
  return `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${tool}-${key}.gz`;
}

/** The folder Rushes' own pair lives in. */
export function ownDir(base: string = cacheDir()): string {
  return join(base, "tools", `ffmpeg-${FFMPEG_RELEASE}`);
}

const exeName = (tool: ToolName, platform: NodeJS.Platform) => (platform === "win32" ? `${tool}.exe` : tool);

/** Rushes' own copy of `tool`, spelt the way `platform` spells paths. */
export function ownPath(tool: ToolName, base: string = cacheDir(), platform: NodeJS.Platform = process.platform): string {
  const p = platform === "win32" ? win32 : posix;
  return p.join(base, "tools", `ffmpeg-${FFMPEG_RELEASE}`, exeName(tool, platform));
}

export interface Verdict {
  ok: boolean;
  version: string | null;
  why: "didn't run" | "older than 5.1" | "built without libx264" | null;
}

/**
 * Whether a copy is good enough: `run` is its `-version`, `encoders` its `-encoders` (ffmpeg; null when it couldn't be
 * read, which isn't held against it). A version that can't be read (a git build, `N-112345-g…`) counts as current.
 */
export function judge(tool: ToolName, run: { code: number | null; out: string }, encoders: string | null): Verdict {
  if (run.code !== 0) return { ok: false, version: null, why: "didn't run" };
  const m = /\bversion\s+n?(\d+)\.(\d+)/.exec(run.out);
  const version = m ? `${Number(m[1])}.${Number(m[2])}` : null;
  if (m && (Number(m[1]) < 5 || (Number(m[1]) === 5 && Number(m[2]) < 1))) return { ok: false, version, why: "older than 5.1" };
  if (tool === "ffmpeg" && encoders !== null && !/\blibx264\b/.test(encoders)) return { ok: false, version, why: "built without libx264" };
  return { ok: true, version, why: null };
}

export type OwnState = "ready" | "fetching" | "missing" | "failed" | "unsupported";
export interface ToolInfo {
  tool: ToolName;
  /** Where the copy Rushes uses comes from: the search path, Rushes' own, or nowhere. */
  source: "path" | "rushes" | null;
  path: string | null;
  version: string | null;
  /** Why the search path's copy was passed over; null when it's used or there is none. */
  pathProblem: Verdict["why"];
  own: { state: OwnState; error?: string };
}

export type Downloader = (url: string, dest: string, signal: AbortSignal) => Promise<void>;

export interface ToolsEnv {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
  base: string;
  find(tool: ToolName): string | null;
  run(file: string, args: string[]): Promise<{ code: number | null; out: string }>;
  download: Downloader;
  assets: typeof FFMPEG_ASSETS;
}

/** PATH as Windows spells it too (`Path`). */
function pathOf(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
}

/** How long `-version` or `-encoders` may take. */
const RUN_MS = 10_000;

/** Runs a copy, no shell, for at most RUN_MS; stdout and stderr together. A copy that can't start is code null. */
function runTool(file: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnProgram>;
    try {
      child = spawnProgram(file, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      return resolve({ code: null, out: (e as Error).message });
    }
    let out = "";
    const keep = (d: Buffer) => { out = (out + d.toString()).slice(-1_000_000); };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_MS);
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: null, out: e.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

function defaults(o: Partial<ToolsEnv> = {}): ToolsEnv {
  const env = o.env ?? process.env;
  return {
    env,
    platform: process.platform,
    arch: process.arch,
    base: cacheDir(env),
    // The process's own PATH, not searchPath(): a copy only Send to AI's wider list would find isn't on the search path.
    find: (tool) => findOnPath(tool, { path: pathOf(env) }),
    run: runTool,
    download: defaultDownload,
    assets: FFMPEG_ASSETS,
    ...o,
  };
}

let tools: ToolsEnv | null = null;
const current = (): ToolsEnv => (tools ??= defaults());
/** The search path's verdict per tool, once per process. */
let onPathMemo = new Map<ToolName, Promise<{ path: string | null; verdict: Verdict | null }>>();
/** Rushes' own copy per tool, once found. */
let ownMemo = new Map<ToolName, { path: string; version: string | null }>();
let fetching: Promise<void> | null = null;
let failure: string | null = null;
/** Whether this process has already fetched a ready own folder again because a copy in it had gone bad: once only. */
let refetched = false;

/** Tests: forget memos, fetches in flight and failures; optionally replace parts of the env. */
export function resetTools(env?: Partial<ToolsEnv>): void {
  tools = env ? defaults(env) : null;
  onPathMemo = new Map();
  ownMemo = new Map();
  fetching = null;
  failure = null;
  refetched = false;
}

/** Which ready mark a folder has (so a fetch can tell the bad one it replaces from one another process just made). */
function readyStamp(dir: string): string | null {
  try {
    const s = statSync(join(dir, READY));
    return `${s.ino}:${s.mtimeMs}`;
  } catch {
    return null;
  }
}

/** A copy in a ready own folder that's gone or won't run: the words name the folder, which the user can delete. */
const badOwn = (tool: ToolName, dir: string, why: string) => `Rushes' own ${tool} in ${dir} ${why}. Delete that folder and Rushes will fetch it again`;

/** `-version`, and for ffmpeg `-encoders`, judged. */
async function check(t: ToolsEnv, tool: ToolName, file: string): Promise<Verdict> {
  const v = await t.run(file, ["-version"]);
  let encoders: string | null = null;
  if (tool === "ffmpeg" && v.code === 0) {
    const e = await t.run(file, ["-hide_banner", "-encoders"]);
    encoders = e.code === 0 ? e.out : null;
  }
  return judge(tool, v, encoders);
}

function onPath(tool: ToolName): Promise<{ path: string | null; verdict: Verdict | null }> {
  let memo = onPathMemo.get(tool);
  if (!memo) {
    const t = current();
    const path = t.find(tool);
    memo = path ? check(t, tool, path).then((verdict) => ({ path, verdict })) : Promise.resolve({ path: null, verdict: null });
    onPathMemo.set(tool, memo);
  }
  return memo;
}

const ownBin = (t: ToolsEnv, tool: ToolName) => join(ownDir(t.base), exeName(tool, t.platform));

/** Rushes' own copy, looked for on every call until found; its version is read once, when it's found. */
async function own(tool: ToolName): Promise<{ state: OwnState; error?: string; path?: string; version?: string | null }> {
  const t = current();
  const key = assetKey(t.platform, t.arch);
  if (!key) return { state: "unsupported" };
  const found = ownMemo.get(tool);
  if (found && existsSync(found.path)) return { state: "ready", ...found };
  ownMemo.delete(tool);
  const dir = ownDir(t.base);
  const file = ownBin(t, tool);
  // A ready folder whose copy has since gone or won't run (deleted by a cleaner, a broken disk): ensureFfmpeg fetches it
  // again, once per process.
  if (isReady(dir)) {
    if (!existsSync(file)) return { state: "failed", error: badOwn(tool, dir, "is missing") };
    const v = await check(t, tool, file);
    if (v.ok) {
      ownMemo.set(tool, { path: file, version: v.version });
      return { state: "ready", path: file, version: v.version };
    }
    const why = v.why === "older than 5.1" ? "is older than 5.1" : v.why === "built without libx264" ? "was built without libx264" : "didn't run";
    return { state: "failed", error: badOwn(tool, dir, why) };
  }
  if (fetching) return { state: "fetching" };
  return failure ? { state: "failed", error: failure } : { state: "missing" };
}

/** Which copy of `tool` Rushes uses, and why. */
export async function resolveTool(tool: ToolName): Promise<ToolInfo> {
  const [p, o] = await Promise.all([onPath(tool), own(tool)]);
  const ownState = { state: o.state, ...(o.error ? { error: o.error } : {}) };
  if (p.path && p.verdict?.ok) return { tool, source: "path", path: p.path, version: p.verdict.version, pathProblem: null, own: ownState };
  const pathProblem = p.verdict?.why ?? null;
  if (o.path) return { tool, source: "rushes", path: o.path, version: o.version ?? null, pathProblem, own: ownState };
  return { tool, source: null, path: null, version: null, pathProblem, own: ownState };
}

/** The path every call site runs: the search path's copy when it's good, else Rushes' own, else null. */
export async function toolPath(tool: ToolName): Promise<string | null> {
  return (await resolveTool(tool)).path;
}

const megabytes = (key: AssetKey | null, assets: typeof FFMPEG_ASSETS) =>
  key ? Math.ceil((assets[key].ffmpeg.bytes + assets[key].ffprobe.bytes) / 1_000_000) : 0;

/** Whether ensureFfmpeg would download, and how much (MB of 1,000,000 bytes). */
export async function needsFfmpegFetch(): Promise<{ needed: boolean; mb: number }> {
  const t = current();
  const key = assetKey(t.platform, t.arch);
  const infos = await Promise.all(TOOLS.map(resolveTool));
  // A ready own folder gone bad is fetched again once per process; after that ensureFfmpeg only says which folder to delete.
  const gaveUp = refetched && isReady(ownDir(t.base));
  return { needed: key !== null && !gaveUp && infos.some((i) => i.source === null), mb: megabytes(key, t.assets) };
}

/**
 * Both tools, fetching Rushes' own pair first when either isn't good on the search path and there's no own copy yet.
 * One fetch at a time: a second call waits for the first. Rejects with plain words; the next call tries again.
 */
export async function ensureFfmpeg(o: { onStart?: (mb: number) => void } = {}): Promise<ToolInfo[]> {
  const t = current();
  let infos = await Promise.all(TOOLS.map(resolveTool));
  if (infos.every((i) => i.source !== null)) return infos;
  const key = assetKey(t.platform, t.arch);
  if (!key) throw new Error(`Rushes has no ffmpeg of its own for ${t.platform} ${t.arch}: install ffmpeg 5.1 or newer yourself`);
  // A tool with no copy beside a ready own folder: a copy in that folder has gone or won't run. Fetch it again, once per
  // process; after that, the words name the folder to delete, and nothing is fetched or announced again.
  const dir = ownDir(t.base);
  const bad = !fetching && isReady(dir) ? readyStamp(dir) : null;
  if (bad !== null && refetched) {
    const missing = infos.find((i) => i.source === null)!;
    throw new Error(missing.own.error ?? `Rushes' own ${missing.tool} is missing`);
  }
  if (!fetching) {
    o.onStart?.(megabytes(key, t.assets));
    failure = null;
    if (bad !== null) refetched = true;
    const job = fetchOwn(t, key, bad).finally(() => { if (fetching === job) fetching = null; });
    fetching = job;
    job.catch((e: Error) => { if (tools === t) failure = e.message; });
  }
  await fetching;
  infos = await Promise.all(TOOLS.map(resolveTool));
  const missing = infos.find((i) => i.source === null);
  if (missing) throw new Error(missing.own.error ?? `Rushes' own ${missing.tool} is missing`);
  return infos;
}

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("error", reject).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex")));
  });

/** `bad`: the ready mark of a folder whose copy went bad, to replace (another process may have replaced it meanwhile). */
async function fetchOwn(t: ToolsEnv, key: AssetKey, bad: string | null = null): Promise<void> {
  const dir = ownDir(t.base);
  const done = () => (isReady(dir) && (bad === null || readyStamp(dir) !== bad) ? true : null);
  await withFetchLock(dir, done, async () => {
    // The bad folder stops counting as ready first; it's replaced when the new one is renamed into place.
    if (bad !== null) await rm(join(dir, READY), { force: true });
    // One deadline for the whole fetch, both downloads together: cache.ts treats a lock or build folder older than
    // FETCH_MS + 5 min as abandoned, so a fetch that could run 2 x FETCH_MS would be taken over while still alive.
    const deadline = AbortSignal.timeout(FETCH_MS);
    // What an earlier process left (killed mid-fetch) goes now, while no other fetch of this folder is running.
    await sweepBuilds(join(t.base, "tools"));
    const tmp = buildFolder(dir);
    try {
      await mkdir(tmp, { recursive: true });
      const found: Partial<Record<ToolName, string | null>> = {};
      for (const tool of TOOLS) {
        const gz = join(tmp, `${tool}.gz`);
        const bin = join(tmp, exeName(tool, t.platform));
        await t.download(assetUrl(tool, key), gz, deadline);
        if ((await sha256(gz)) !== t.assets[key][tool].sha256) {
          throw new Error(`Couldn't download ffmpeg: the ${tool} file from GitHub didn't match its pinned SHA-256, so it was thrown away`);
        }
        await pipeline(createReadStream(gz), createGunzip(), createWriteStream(bin));
        await chmod(bin, 0o755);
        await rm(gz, { force: true });
      }
      for (const tool of TOOLS) {
        const v = await check(t, tool, join(tmp, exeName(tool, t.platform)));
        if (!v.ok) throw new Error(`Rushes' own ${tool} for ${key} ${v.why}`);
        found[tool] = v.version;
      }
      await writeFile(join(tmp, READY), `${FFMPEG_RELEASE}\n`);
      // Another process may have finished the same fetch meanwhile (its lock taken over as stale): keep its folder.
      if (isReady(dir)) {
        await removeTree(tmp);
      } else {
        await rm(dir, { recursive: true, force: true });
        try {
          await renameRetry(tmp, dir);
          if (tools === t) for (const tool of TOOLS) ownMemo.set(tool, { path: ownBin(t, tool), version: found[tool] ?? null });
        } catch (e) {
          if (!isReady(dir)) throw e;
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

/**
 * Run by a child Node, so a download honours HTTPS_PROXY (`--use-env-proxy`) and NODE_EXTRA_CA_CERTS the way Node does,
 * and runs the same from `dist` and under `tsx`. Arguments: the URL, then the file to write.
 */
const DOWNLOAD_SCRIPT = [
  `import { createWriteStream } from "node:fs"; import { Readable } from "node:stream"; import { pipeline } from "node:stream/promises";`,
  `const [url, dest] = process.argv.slice(1);`,
  `try {`,
  `  const res = await fetch(url, { redirect: "follow" });`,
  `  if (!res.ok || !res.body) { console.error("HTTP " + res.status); process.exit(1); }`,
  `  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));`,
  `} catch (e) { console.error([e.message, e.cause?.code, e.cause?.message].filter(Boolean).join(" ")); process.exit(1); }`,
].join("\n");

const PROXY_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
const hasProxy = (env: NodeJS.ProcessEnv) => PROXY_VARS.some((k) => env[k]);

/** The child Node that downloads `url` to `dest`: through the proxy when one is set and this Node can. */
export function downloadCommand(url: string, dest: string, env: NodeJS.ProcessEnv, flags: ReadonlySet<string>): { file: string; args: string[] } {
  const proxy = hasProxy(env) && flags.has("--use-env-proxy") ? ["--use-env-proxy"] : [];
  return { file: process.execPath, args: [...proxy, "--input-type=module", "-e", DOWNLOAD_SCRIPT, url, dest] };
}

/** What went wrong with a download, in plain words, from the child's stderr. */
export function downloadError(stderr: string, env: NodeJS.ProcessEnv, flags: ReadonlySet<string>, nodeVersion: string): string {
  const http = /\bHTTP (\d{3})\b/.exec(stderr);
  let words: string;
  if (/ENOTFOUND|EAI_AGAIN/.test(stderr)) words = "Couldn't reach github.com: check the internet connection";
  else if (http) words = `GitHub answered ${http[1]}`;
  else if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|proxy/i.test(stderr)) words = "The connection to github.com failed";
  else words = (stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? "the download stopped").slice(0, 200).replace(/\.+$/, "");
  if (hasProxy(env) && !flags.has("--use-env-proxy")) {
    // --use-env-proxy came in Node 22.21 and 24.5: a 23.x or early 24.x needs 24.5.
    const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0);
    words += ` (this Node can't use HTTPS_PROXY: Node ${major >= 23 ? "24.5" : "22.21"} or newer can)`;
  }
  return `${words}. Or install ffmpeg 5.1 or newer yourself.`;
}

/** Downloads in a child Node (downloadCommand), killed at FETCH_MS, on `signal`, or when Rushes exits. */
export const defaultDownload: Downloader = (url, dest, signal) =>
  new Promise((resolve, reject) => {
    const flags = process.allowedNodeEnvironmentFlags;
    // The fetch's deadline already passed (the first download used it up): don't start another.
    if (signal.aborted) return reject(new Error(`Couldn't download ffmpeg: ${downloadError("ETIMEDOUT", process.env, flags, process.version)}`));
    const { file, args } = downloadCommand(url, dest, process.env, flags);
    const child = spawnProgram(file, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    trackChild(child);
    let err = "";
    let timedOut = false;
    child.stderr?.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-8192); });
    const stop = () => { timedOut = true; killTree(child, "SIGKILL"); };
    const timer = setTimeout(stop, FETCH_MS);
    signal.addEventListener("abort", stop, { once: true });
    const fail = (stderr: string) => reject(new Error(`Couldn't download ffmpeg: ${downloadError(stderr, process.env, flags, process.version)}`));
    child.on("error", (e) => { clearTimeout(timer); signal.removeEventListener("abort", stop); fail(e.message); });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (code === 0) resolve();
      else fail(timedOut ? `${err}\nETIMEDOUT` : err);
    });
  });
