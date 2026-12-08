// §45.2-45.3: Other computers. An add-on, off until the user turns it on in Settings: then Rushes fetches its link helper
// (rushes-link, link/ in this repo, built per platform in CI and attached to each release), checks it against the
// release's SHA-256 list, and runs it. The helper joins the user's own Tailscale account and answers this computer's
// Rushes on 127.0.0.1 with a token it writes to control.json; everything here talks to it through that.
//
//   <user config dir>/rushes/link/        the helper's Tailscale identity, control.json, helper.log (0700)
//   <user config dir>/rushes/link.json    on/off, the login service, forgotten computers, what each computer last had
//   <cache dir>/link/<version>/           the fetched helper, with the ready mark written last (cache.ts)
//
// The helper asks Rushes itself which desks this computer has, and to start or stop one (`rushes link host-desks`,
// `host-start`, `host-stop`, below), so it knows nothing about projects.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createWriteStream, openSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { arch as osArch, hostname } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { RushesError } from "../core/errors.js";
import { ProjectIdSchema } from "../core/schema.js";
import { renameRetry } from "../core/fsRetry.js";
import { ensureServer } from "../mcp/ensure.js";
import { buildFolder, cacheDir, FETCH_MS, finishBuild, isReady, READY, removeTree, sweepBuilds, withFetchLock } from "../tools/cache.js";
import { VERSION } from "../version.js";
import { userConfigDir } from "./agent/rules.js";
import { deskRunning, listDesks } from "./desks.js";
import { installService, removeService, serviceSpec, type Runner } from "./linkService.js";

/** Where every Rushes computer listens inside the account (the helper's own constant). */
export const LINK_PORT = 46580;
/** Every Rushes computer's name in the account starts this. */
export const NODE_PREFIX = "rushes-";
const RELEASES = "https://github.com/iamredmh/rushes/releases/download";

export const linkDir = (env: NodeJS.ProcessEnv = process.env) => join(userConfigDir(env), "rushes", "link");
export const linkFile = (env: NodeJS.ProcessEnv = process.env) => join(userConfigDir(env), "rushes", "link.json");

// ---- the settings file ----

const RemoteDeskSchema = z.object({
  id: ProjectIdSchema,
  name: z.string().min(1).max(300),
  films: z.number().int().nonnegative().default(0),
  running: z.boolean().default(false),
  missing: z.boolean().default(false),
  port: z.number().int().positive().nullable().default(null),
  changedAt: z.string().max(40).nullable().default(null),
});
export type RemoteDesk = z.infer<typeof RemoteDeskSchema>;

const KIND = z.enum(["laptop", "desktop", "unknown"]);
export type ComputerKind = z.infer<typeof KIND>;

const KnownSchema = z.object({
  name: z.string().min(1).max(200),
  kind: KIND.default("unknown"),
  host: z.string().max(200).default(""),
  lastSeen: z.string().max(40).nullable().default(null),
  desks: z.array(RemoteDeskSchema).max(500).default([]),
});

const LinkFileSchema = z.object({
  schema: z.literal(1),
  on: z.boolean().default(false),
  service: z.boolean().default(false),
  forgotten: z.array(z.string().max(100)).max(200).default([]),
  known: z.record(z.string().max(100), KnownSchema).default({}),
});
type LinkFile = z.infer<typeof LinkFileSchema>;

async function readLinkFile(env: NodeJS.ProcessEnv): Promise<LinkFile> {
  try {
    const parsed = LinkFileSchema.safeParse(JSON.parse(await readFile(linkFile(env), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // none yet
  }
  return { schema: 1, on: false, service: false, forgotten: [], known: {} };
}

let queue: Promise<unknown> = Promise.resolve();
async function updateLinkFile(env: NodeJS.ProcessEnv, change: (f: LinkFile) => LinkFile): Promise<LinkFile> {
  const run = queue.then(async () => {
    const path = linkFile(env);
    const next = change(await readLinkFile(env));
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await renameRetry(tmp, path);
    return next;
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---- this computer ----

let named: { name: string; kind: ComputerKind } | null = null;

/** This computer's own name ("Red's Mac mini") and whether it's a laptop, read once. */
export function thisComputer(platform: NodeJS.Platform = process.platform): { name: string; kind: ComputerKind } {
  if (named) return named;
  let name = hostname().replace(/\.local$/i, "");
  let kind: ComputerKind = "unknown";
  if (platform === "darwin") {
    try {
      name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000 }).trim() || name;
    } catch {
      // the hostname will do
    }
    try {
      kind = /book/i.test(execFileSync("sysctl", ["-n", "hw.model"], { encoding: "utf8", timeout: 2000 })) ? "laptop" : "desktop";
    } catch {
      // unknown
    }
  }
  named = { name: name.slice(0, 200) || "This computer", kind };
  return named;
}

/** The name this computer joins the account under: rushes-, then its name in lower case letters, digits and hyphens. */
export function nodeName(computer: string): string {
  // An apostrophe joins its word, as Tailscale names the computer itself: "Red's Mac mini" is reds-mac-mini.
  const slug = computer
    .replace(/['\u2019\u02bc]/g, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return NODE_PREFIX + (slug || "computer");
}

// ---- the helper: which file, fetching it, running it ----

/** The release file for this platform, or null where there's no helper (32-bit, other systems). */
export function helperAsset(platform: NodeJS.Platform = process.platform, arch: string = osArch()): string | null {
  const a = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  if (!a) return null;
  if (platform === "darwin") return `rushes-link-darwin-${a}`;
  if (platform === "linux") return `rushes-link-linux-${a}`;
  if (platform === "win32" && a === "x64") return "rushes-link-win-x64.exe";
  return null;
}

export const SUMS_FILE = "rushes-link-SHA256SUMS";

export function helperDir(env: NodeJS.ProcessEnv = process.env, version = VERSION): string {
  return join(cacheDir(env), "link", version);
}

/** The helper to run: RUSHES_LINK_BIN when set (development, tests), else the fetched one for this version. */
export function helperBin(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.RUSHES_LINK_BIN) return env.RUSHES_LINK_BIN;
  const asset = helperAsset(platform);
  return asset ? join(helperDir(env), platform === "win32" ? "rushes-link.exe" : "rushes-link") : null;
}

const releaseBase = (env: NodeJS.ProcessEnv) => env.RUSHES_LINK_URL || `${RELEASES}/v${VERSION}`;

const FETCH_FAILED = "Couldn't get the link helper. Check you're online, then try again.";

/** A fetch in progress: bytes so far and the whole, when the server said. */
let progress: { bytes: number; total: number | null } | null = null;
let fetchError: string | null = null;
let fetching: Promise<string> | null = null;

/** Fetches the helper for this version once, checked against the release's SHA-256 list. Resolves to its path. */
export function fetchHelper(env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<string> {
  const bin = helperBin(env);
  if (!bin) return Promise.reject(new RushesError(`Rushes has no link helper for ${process.platform} ${osArch()}.`, 409, "unsupported"));
  if (env.RUSHES_LINK_BIN || isReady(dirname(bin))) return Promise.resolve(bin);
  if (fetching) return fetching;
  fetchError = null;
  progress = { bytes: 0, total: null };
  const job = download(env, bin, fetcher)
    .catch((e: Error) => {
      fetchError = e instanceof RushesError ? e.message : FETCH_FAILED;
      throw e instanceof RushesError ? e : new RushesError(FETCH_FAILED, 502, "fetch_failed");
    })
    .finally(() => {
      progress = null;
      if (fetching === job) fetching = null;
    });
  fetching = job;
  return job;
}

async function download(env: NodeJS.ProcessEnv, bin: string, fetcher: typeof fetch): Promise<string> {
  const dir = dirname(bin);
  const asset = helperAsset()!;
  const base = releaseBase(env);
  return withFetchLock(dir, () => (isReady(dir) ? bin : null), async () => {
    const deadline = AbortSignal.timeout(FETCH_MS);
    await sweepBuilds(join(cacheDir(env), "link"));
    const sums = await fetcher(`${base}/${SUMS_FILE}`, { signal: deadline });
    if (!sums.ok) throw new Error(`the release's SHA-256 list: ${sums.status}`);
    const want = (await sums.text())
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+\*?/))
      .find((p) => p[1] === asset)?.[0]
      ?.toLowerCase();
    if (!want || !/^[0-9a-f]{64}$/.test(want)) throw new RushesError(`Couldn't get the link helper: the release has no SHA-256 for ${asset}.`, 502, "fetch_failed");
    const res = await fetcher(`${base}/${asset}`, { signal: deadline });
    if (!res.ok || !res.body) throw new Error(`${asset}: ${res.status}`);
    const total = Number(res.headers.get("content-length")) || null;
    progress = { bytes: 0, total };
    const tmp = buildFolder(dir);
    try {
      await mkdir(tmp, { recursive: true });
      const file = join(tmp, bin.slice(dir.length + 1));
      const hash = createHash("sha256");
      const counted = Readable.fromWeb(res.body as never).on("data", (d: Buffer) => {
        hash.update(d);
        if (progress) progress.bytes += d.length;
      });
      await pipeline(counted, createWriteStream(file, { mode: 0o755 }));
      if (hash.digest("hex") !== want) {
        throw new RushesError("Couldn't get the link helper: the file didn't match the release's SHA-256, so it was thrown away.", 502, "tampered");
      }
      await chmod(file, 0o755);
      await writeFile(join(tmp, READY), `${VERSION}\n`);
      await removeTree(dir);
      await rename(tmp, dir);
      return bin;
    } finally {
      finishBuild(tmp);
      await removeTree(tmp);
    }
  });
}

const ControlSchema = z.object({ pid: z.number().int(), port: z.number().int().positive(), token: z.string().min(16), version: z.string(), name: z.string() });
type Control = z.infer<typeof ControlSchema>;

async function readControl(env: NodeJS.ProcessEnv): Promise<Control | null> {
  try {
    const parsed = ControlSchema.safeParse(JSON.parse(await readFile(join(linkDir(env), "control.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function call<T>(ctl: Control, method: string, path: string, body?: unknown, timeoutMs = 8000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${ctl.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${ctl.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new RushesError("The link helper isn't answering. Turn Other computers off and on again in Settings.", 502, "link_down");
  }
  const json = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new RushesError(json.message || `The link helper said ${res.status}.`, res.status === 404 ? 404 : 502, "link");
  return json;
}

/** The running helper's control, when one answers. */
export async function helperUp(env: NodeJS.ProcessEnv = process.env): Promise<Control | null> {
  const ctl = await readControl(env);
  if (!ctl) return null;
  try {
    await call(ctl, "GET", "/status", undefined, 1500);
    return ctl;
  } catch {
    return null;
  }
}

/** The arguments the helper runs with, here or from the login service. How to run Rushes isn't one: it's in command.json. */
export function helperArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return ["--dir", linkDir(env), "--name", nodeName(thisComputer().name)];
}

/**
 * Tells the helper how to run this Rushes (<link dir>/command.json, read each time it asks). Written when the helper is
 * started and whenever a desk starts with the add-on on, so a Rushes that moved (an npx cache cleared, an upgrade) is
 * found again, by the login service's helper too.
 */
export async function writeLinkCommand(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const dir = linkDir(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const cli = fileURLToPath(new URL("../cli/index.js", import.meta.url));
  const path = join(dir, "command.json");
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify([process.execPath, cli]), { encoding: "utf8", mode: 0o600 });
  await renameRetry(tmp, path);
}

/** A desk started: with the add-on on, refresh command.json. Never throws. */
export async function linkDeskStarted(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if ((await readLinkFile(env)).on) await writeLinkCommand(env).catch(() => undefined);
}

/** Starts the helper (fetching it first if need be) unless one is running. Resolves once it answers. */
export async function startHelper(env: NodeJS.ProcessEnv = process.env): Promise<Control> {
  const bin = await fetchHelper(env);
  const up = await helperUp(env);
  if (up) return up;
  const dir = linkDir(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
  await writeLinkCommand(env);
  const log = openSync(join(dir, "helper.log"), "a");
  try {
    const child = spawn(bin, helperArgs(env), { detached: true, stdio: ["ignore", log, log], windowsHide: true, env });
    child.on("error", () => undefined);
    child.unref();
  } finally {
    closeSync(log);
  }
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const ctl = await helperUp(env);
    if (ctl) return ctl;
  }
  throw new RushesError(`The link helper didn't start. Its log is ${join(dir, "helper.log")}.`, 502, "link_down");
}

// ---- the state Settings shows ----

export interface LinkSelf {
  host: string;
  dns?: string;
  login?: string;
  user?: string;
}

export interface LinkState {
  on: boolean;
  service: boolean;
  /** missing: not fetched; fetching; ready; unsupported: no helper for this platform. */
  helper: "missing" | "fetching" | "ready" | "unsupported";
  progress: { bytes: number; total: number | null } | null;
  error: string | null;
  running: boolean;
  /** Tailscale's own state while running: NeedsLogin, Starting, Running… */
  state: string | null;
  authURL: string | null;
  self: LinkSelf | null;
  computer: { name: string; kind: ComputerKind };
}

export async function linkState(env: NodeJS.ProcessEnv = process.env): Promise<LinkState> {
  const f = await readLinkFile(env);
  const bin = helperBin(env);
  const helper = !bin ? "unsupported" : fetching ? "fetching" : env.RUSHES_LINK_BIN || isReady(dirname(bin)) ? "ready" : "missing";
  const ctl = f.on ? await helperUp(env) : null;
  let status: { state?: string; authURL?: string; self?: LinkSelf } = {};
  if (ctl) status = await call<typeof status>(ctl, "GET", "/status").catch(() => ({}));
  return {
    on: f.on,
    service: f.service,
    helper,
    progress,
    error: fetchError,
    running: !!ctl,
    state: status.state ?? null,
    authURL: status.authURL || null,
    self: status.state === "Running" ? (status.self ?? null) : null,
    computer: thisComputer(),
  };
}

/** Turn on: fetch and start the helper in the background; Settings follows along through linkState. */
export async function linkOn(env: NodeJS.ProcessEnv = process.env): Promise<LinkState> {
  if (!helperBin(env)) throw new RushesError(`Rushes has no link helper for ${process.platform} ${osArch()}.`, 409, "unsupported");
  await updateLinkFile(env, (f) => ({ ...f, on: true }));
  fetchError = null;
  void startHelper(env).catch((e: Error) => {
    fetchError = e.message;
  });
  // Let a fetch that starts now show as fetching in the answer.
  await new Promise((r) => setTimeout(r, 30));
  return linkState(env);
}

/** Turn off: sign this computer out of the account and stop the helper (and the login service). */
export async function linkOff(env: NodeJS.ProcessEnv = process.env, service: { off: () => Promise<void> } | null = null): Promise<LinkState> {
  const ctl = await helperUp(env);
  if (ctl) {
    await call(ctl, "POST", "/logout", {}, 15000).catch(() => undefined);
    await call(ctl, "POST", "/quit", {}).catch(() => undefined);
  }
  if (service) await service.off().catch(() => undefined);
  await updateLinkFile(env, (f) => ({ ...f, on: false, service: false }));
  fetchError = null;
  return linkState(env);
}

/** Remove helper: off, then the fetched helpers go. Its identity stays (Turn on links as the same computer). */
export async function removeHelper(env: NodeJS.ProcessEnv = process.env, service: { off: () => Promise<void> } | null = null): Promise<LinkState> {
  await linkOff(env, service);
  await removeTree(join(cacheDir(env), "link"));
  return linkState(env);
}

export async function setServiceFlag(env: NodeJS.ProcessEnv, on: boolean): Promise<void> {
  await updateLinkFile(env, (f) => ({ ...f, service: on }));
}

/** The login service's file for this computer, or null where there's none (no helper, another system). */
function spec(env: NodeJS.ProcessEnv) {
  const bin = helperBin(env);
  return bin ? serviceSpec({ platform: process.platform, bin, args: helperArgs(env), log: join(linkDir(env), "helper.log"), env }) : null;
}

/** Keeps the helper running at login (on), or stops doing so (off). The helper running now hands over to the service. */
export async function setLinkService(env: NodeJS.ProcessEnv, on: boolean, runner?: Runner): Promise<LinkState> {
  const s = spec(env);
  if (!s) throw new RushesError("Rushes can't keep the link helper running at login on this computer.", 409, "unsupported");
  if (on) {
    if (!(await readLinkFile(env)).on) throw new RushesError("Turn Other computers on first.", 409, "link_off");
    await fetchHelper(env);
    await writeLinkCommand(env);
    const ctl = await helperUp(env);
    if (ctl && s.start.length) {
      await call(ctl, "POST", "/quit", {}).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
    }
    await installService(s, runner);
    if (!s.start.length) await startHelper(env);
  } else {
    await removeService(s, runner);
    if ((await readLinkFile(env)).on) await startHelper(env).catch(() => undefined);
  }
  await setServiceFlag(env, on);
  return linkState(env);
}

/** What Turn off and Remove helper pass to take the service away too. */
export const serviceOff = (env: NodeJS.ProcessEnv, runner?: Runner) => ({
  off: async () => {
    const s = spec(env);
    if (s && (await readLinkFile(env)).service) await removeService(s, runner);
  },
});

// ---- your other computers ----

export interface OtherComputer {
  id: string;
  name: string;
  kind: ComputerKind;
  host: string;
  online: boolean;
  lastSeen: string | null;
  desks: RemoteDesk[];
}

interface Peer {
  id: string;
  host: string;
  online: boolean;
  lastSeen?: string;
}

const HostDesksSchema = z.object({
  computer: z.object({ name: z.string().min(1).max(200), kind: KIND.catch("unknown") }),
  desks: z.array(z.unknown()).max(500),
});

/** The other computers, online ones asked for their desks now, offline ones as they last were. Empty while off. */
export async function otherComputers(env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<OtherComputer[]> {
  const f = await readLinkFile(env);
  if (!f.on) return [];
  const ctl = await helperUp(env);
  const peers = ctl ? ((await call<{ peers?: Peer[] }>(ctl, "GET", "/peers").catch(() => ({ peers: [] }))).peers ?? []) : [];
  const listed = peers.filter((p) => typeof p.id === "string" && !f.forgotten.includes(p.id));
  const fresh = new Map<string, z.infer<typeof KnownSchema>>();
  await Promise.all(
    listed
      .filter((p) => p.online)
      .map(async (p) => {
        try {
          const got = HostDesksSchema.parse(await call(ctl!, "GET", `/remote/${encodeURIComponent(p.id)}/desks`, undefined, 6000));
          const desks = got.desks.flatMap((d) => {
            const r = RemoteDeskSchema.safeParse(d);
            return r.success ? [r.data] : [];
          });
          fresh.set(p.id, { name: got.computer.name, kind: got.computer.kind, host: p.host, lastSeen: now.toISOString(), desks });
        } catch {
          // Online but not answering (no desk or service running there): shown with what it last had.
        }
      }),
  );
  const next = await updateLinkFile(env, (file) => {
    const known = { ...file.known };
    for (const p of listed) {
      const had = known[p.id];
      const got = fresh.get(p.id);
      if (got) known[p.id] = got;
      else if (had) known[p.id] = { ...had, host: p.host, lastSeen: p.online ? now.toISOString() : (p.lastSeen ?? had.lastSeen) };
      else known[p.id] = { name: p.host.replace(/^rushes-/, ""), kind: "unknown", host: p.host, lastSeen: p.lastSeen ?? (p.online ? now.toISOString() : null), desks: [] };
    }
    return { ...file, known };
  });
  const online = new Map(listed.map((p) => [p.id, p.online && fresh.has(p.id)]));
  return Object.entries(next.known)
    .filter(([id]) => !next.forgotten.includes(id))
    .map(([id, k]) => ({ id, name: k.name, kind: k.kind, host: k.host, online: online.get(id) ?? false, lastSeen: k.lastSeen, desks: online.get(id) ? k.desks : k.desks.map((d) => ({ ...d, running: false })) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

/** Forget a computer: it stays off the list until it links again (as a new machine in the account). */
export async function forgetComputer(env: NodeJS.ProcessEnv, id: string): Promise<void> {
  await updateLinkFile(env, (f) => {
    const known = { ...f.known };
    delete known[id];
    return { ...f, known, forgotten: f.forgotten.includes(id) ? f.forgotten : [...f.forgotten, id].slice(-200) };
  });
}

/** A desk id as Rushes makes them; anything else (an option, a path) is refused before it reaches a command line or URL. */
function deskId(id: string): string {
  if (!ProjectIdSchema.safeParse(id).success) throw new RushesError("That isn't a desk id.", 400, "invalid");
  return id;
}

/** Opens a desk on another computer: starts it there if need be, then a local port streams to it. */
export async function openRemoteDesk(env: NodeJS.ProcessEnv, computer: string, id: string): Promise<{ id: string; url: string; on: string }> {
  deskId(id);
  const ctl = await helperUp(env);
  if (!ctl) throw new RushesError("Other computers isn't running here. Turn it on in Settings.", 409, "link_off");
  const c = encodeURIComponent(computer);
  const started = await call<{ id?: string; port?: number }>(ctl, "POST", `/remote/${c}/desks/${encodeURIComponent(id)}/start`, {}, 90_000);
  if (!started.port) throw new RushesError("That computer started the desk but didn't say where.", 502, "link");
  const fwd = await call<{ port: number }>(ctl, "POST", "/forward", { peer: computer, port: started.port });
  const name = (await readLinkFile(env)).known[computer]?.name ?? "another computer";
  return { id, url: `http://127.0.0.1:${fwd.port}/p/${encodeURIComponent(id)}/?on=${encodeURIComponent(name)}`, on: name };
}

export async function stopRemoteDesk(env: NodeJS.ProcessEnv, computer: string, id: string): Promise<{ id: string; stopped: boolean }> {
  deskId(id);
  const ctl = await helperUp(env);
  if (!ctl) throw new RushesError("Other computers isn't running here. Turn it on in Settings.", 409, "link_off");
  const r = await call<{ stopped?: boolean }>(ctl, "POST", `/remote/${encodeURIComponent(computer)}/desks/${encodeURIComponent(id)}/stop`, {}, 30_000);
  return { id, stopped: !!r.stopped };
}

// ---- what the helper asks of this computer (rushes link host-*) ----

export async function hostDesks(env: NodeJS.ProcessEnv = process.env): Promise<{ computer: { name: string; kind: ComputerKind }; desks: RemoteDesk[] }> {
  const desks = await listDesks({ env });
  return {
    computer: thisComputer(),
    desks: desks.map((d) => ({ id: d.id, name: d.name, films: d.films, running: d.running, missing: d.missing, port: d.running ? d.port : null, changedAt: d.changedAt })),
  };
}

/** Starts a desk here for another computer, with no idle shutdown, and says its port. */
export async function hostStart(id: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id: string; port: number }> {
  deskId(id);
  const d = (await listDesks({ env })).find((x) => x.id === id);
  if (!d) throw new RushesError("That desk isn't on this computer's list.", 404, "not_found");
  if (d.missing) throw new RushesError(`The project folder isn't there any more: ${d.root}`, 409, "missing");
  const client = await ensureServer(d.root, { idleMinutes: null, timeoutMs: 20_000 });
  const port = Number(new URL(client.baseUrl).port);
  return { id, port };
}

export async function hostStop(id: string, env: NodeJS.ProcessEnv = process.env): Promise<{ id: string; stopped: boolean }> {
  deskId(id);
  const d = (await listDesks({ env })).find((x) => x.id === id);
  if (!d) throw new RushesError("That desk isn't on this computer's list.", 404, "not_found");
  const port = await deskRunning(d.root);
  if (port !== null) await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  return { id, stopped: port !== null };
}

/** Tests: forget what this process remembers. */
export function resetLinkForTests(): void {
  named = null;
  progress = null;
  fetchError = null;
  fetching = null;
}


/** Whether the add-on is on (the settings file says so; the helper may still be starting). */
export async function linkIsOn(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return (await readLinkFile(env)).on;
}
