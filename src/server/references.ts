// §47: references on disk, and what Rushes measures of them. Files are copied into .rushes/references/ (never linked,
// like Live mirrors, §42), named for the reference's id, so nothing a reference names can point outside the project.
// Measuring runs in the background, one reference at a time, with the ffmpeg Rushes already has: ffprobe for length and
// shape, scene detection for the shots, ebur128 for loudness. One JPEG a shot is made when first asked for.
import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, open, rm, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import { renameRetry } from "../core/fsRetry.js";
import { NotFoundError, RushesError } from "../core/errors.js";
import { probe } from "../core/media.js";
import { fromManifestPath } from "../core/paths.js";
import {
  REFS_DIR, REFS_MAX, REFS_MAX_BYTES, refKindOf, parseSceneTimes, shotFigures,
  type Measured, type Reference, type ReferencesFile,
} from "../core/references.js";
import { RUSHES_DIR, type Store } from "../core/store.js";
import { parseEbur128 } from "./loudness.js";
import { defaultFfmpeg, type FfmpegRunner } from "./proxy.js";
import { thumbArgs } from "./thumbs.js";

/** A chunk of a file arriving from the desk, decoded. Base64 in JSON, so writes stay JSON (the desk's CSRF rule). */
export const CHUNK_MAX_BYTES = 8 * 1024 * 1024;
/** The scene-change threshold: ffmpeg's score above which a frame starts a new shot. */
export const SCENE_THRESHOLD = 0.3;
const MEASURE_TIMEOUT_MS = 10 * 60_000;
const SHOTS_MAX_FRAMES = 120;

export const newRefId = () => `ref_${randomBytes(6).toString("hex").slice(0, 8).replace(/[^a-z0-9]/g, "0")}`;
export const newPinId = () => `p_${randomBytes(4).toString("hex")}`;

const relFile = (id: string, ext: string) => `${RUSHES_DIR}/${REFS_DIR}/${id}.${ext}`;

/** The reference's file on disk, checked to be ours: under .rushes/references, a plain file, not a link. */
export async function refFilePath(root: string, ref: Reference): Promise<string> {
  if (!ref.file) throw new NotFoundError("reference file", ref.id);
  const abs = fromManifestPath(root, ref.file);
  const dir = join(root, RUSHES_DIR, REFS_DIR) + sep;
  const info = await lstat(abs).catch(() => null);
  if (!abs.startsWith(dir) || !info?.isFile() || info.isSymbolicLink()) throw new NotFoundError("reference file", ref.id);
  return abs;
}

export function usage(file: ReferencesFile): { count: number; bytes: number } {
  return { count: file.refs.length, bytes: file.refs.reduce((n, r) => n + r.bytes + (r.upload?.size ?? 0), 0) };
}

/** Refused when one more reference, or `bytes` more, would pass the limits. */
export function checkRoom(file: ReferencesFile, bytes: number, adding = true): void {
  const u = usage(file);
  if (adding && u.count >= REFS_MAX) throw new RushesError(`A project keeps at most ${REFS_MAX} references. Remove one first.`, 409, "refs_full");
  if (u.bytes + bytes > REFS_MAX_BYTES) throw new RushesError("References are limited to 2 GB a project. Remove one first.", 409, "refs_full");
}

/**
 * §47.4: rushes_add_reference with a path. The agent's file (absolute, or in the project) is copied in. Only videos and
 * images, plain files, within the limits.
 */
export async function copyInReference(store: Store, src: string, init: { title: string; films: string[]; link: string | null; by: "user" | "agent" }): Promise<Reference> {
  const abs = isAbsolute(src) ? src : resolve(store.root, src);
  const info = await stat(abs).catch(() => null);
  if (!info?.isFile()) throw new RushesError(`"${src}" isn't a file Rushes can read.`, 400, "invalid");
  const kind = refKindOf(abs);
  if (!kind) throw new RushesError("A reference is a video (mp4, mov, m4v, webm, mkv) or an image (png, jpg, webp, gif).", 400, "invalid");
  checkRoom(await store.read("references"), info.size);
  const id = newRefId();
  const ext = extname(abs).slice(1).toLowerCase();
  await mkdir(join(store.root, RUSHES_DIR, REFS_DIR), { recursive: true });
  const dest = fromManifestPath(store.root, relFile(id, ext));
  const tmp = `${dest}.${process.pid}.tmp`;
  await copyFile(abs, tmp);
  await renameRetry(tmp, dest);
  const ref: Reference = {
    id, title: init.title, kind, file: relFile(id, ext), link: init.link, films: init.films, addedBy: init.by, addedAt: new Date().toISOString(),
    bytes: info.size, upload: null, measuring: "waiting", measured: null, pins: [], study: null, studying: null, history: [],
  };
  try {
    await store.update("references", (f) => {
      checkRoom(f, info.size);
      f.refs.push(ref);
    });
  } catch (e) {
    await rm(dest, { force: true });
    throw e;
  }
  return ref;
}

/** The desk starts a file: the reference is made now, with its upload waiting for the bytes. */
export function startUpload(file: ReferencesFile, init: { title: string; name: string; size: number; films: string[]; link: string | null }): Reference {
  const kind = refKindOf(init.name);
  if (!kind) throw new RushesError("A reference is a video (mp4, mov, m4v, webm, mkv) or an image (png, jpg, webp, gif).", 400, "invalid");
  checkRoom(file, init.size);
  const ext = init.name.split(".").pop()!.toLowerCase();
  const ref: Reference = {
    id: newRefId(), title: init.title, kind, file: null, link: init.link, films: init.films, addedBy: "user", addedAt: new Date().toISOString(),
    bytes: 0, upload: { size: init.size, received: 0, ext }, measuring: "none", measured: null, pins: [], study: null, studying: null, history: [],
  };
  file.refs.push(ref);
  return ref;
}

/**
 * One chunk of a file from the desk, written at `offset` (which must be what has come so far). The last one moves the
 * part file into place. Returns the reference's upload state after it.
 */
export async function writeChunk(store: Store, id: string, offset: number, bytes: Buffer): Promise<{ done: boolean; received: number }> {
  if (bytes.length > CHUNK_MAX_BYTES) throw new RushesError("That piece is too big.", 400, "invalid");
  const refs = await store.read("references");
  const ref = refs.refs.find((r) => r.id === id);
  if (!ref) throw new NotFoundError("reference", id);
  if (!ref.upload) throw new RushesError("That reference isn't waiting for a file.", 409, "not_uploading");
  if (offset !== ref.upload.received) throw new RushesError(`Expected the piece at ${ref.upload.received}.`, 409, "wrong_offset", { received: ref.upload.received });
  const received = offset + bytes.length;
  if (received > ref.upload.size) throw new RushesError("More arrived than the file's size.", 400, "invalid");
  const dir = join(store.root, RUSHES_DIR, REFS_DIR);
  await mkdir(dir, { recursive: true });
  const part = join(dir, `${id}.part`);
  const fh = await open(part, offset === 0 ? "w" : "r+");
  try {
    await fh.write(bytes, 0, bytes.length, offset);
  } finally {
    await fh.close();
  }
  const done = received === ref.upload.size;
  const ext = ref.upload.ext;
  if (done) await renameRetry(part, fromManifestPath(store.root, relFile(id, ext)));
  await store.update("references", (f) => {
    const r = f.refs.find((x) => x.id === id);
    if (!r || !r.upload) return;
    if (done) {
      r.file = relFile(id, ext);
      r.bytes = r.upload.size;
      r.upload = null;
      r.measuring = "waiting";
    } else r.upload.received = received;
  });
  return { done, received };
}

/** Takes a reference's files off disk (its file, a half-sent part, its shot frames). */
export async function removeRefFiles(root: string, ref: Reference): Promise<void> {
  const dir = join(root, RUSHES_DIR, REFS_DIR);
  await Promise.all([
    ref.file ? rm(fromManifestPath(root, ref.file), { force: true }) : undefined,
    rm(join(dir, `${ref.id}.part`), { force: true }),
    rm(join(dir, `${ref.id}-shots`), { recursive: true, force: true }),
  ]);
}

/** Scene detection's stdout: one `pts_time:` line a kept frame. */
export function sceneArgs(file: string, threshold = SCENE_THRESHOLD): string[] {
  return ["-hide_banner", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", file, "-an", "-filter:v", `select='gt(scene,${threshold})',metadata=print:file=-`, "-f", "null", "-"];
}

export function loudnessArgsFor(file: string): string[] {
  return ["-hide_banner", "-nostdin", "-nostats", "-protocol_whitelist", "file", "-i", file, "-vn", "-filter:a", "ebur128=peak=true", "-f", "null", "-"];
}

/** §47.3: everything Rushes measures of a reference. Images get their shape only. */
export async function measureReference(abs: string, kind: "video" | "image", run: FfmpegRunner = defaultFfmpeg): Promise<Measured> {
  const p = await probe(abs, { formats: kind === "image" ? "image2,png_pipe,jpeg_pipe,webp_pipe,gif" : undefined }).catch(() => null);
  const base: Measured = { duration: kind === "video" ? (p?.duration ?? null) : null, width: p?.width ?? null, height: p?.height ?? null, shots: [], cutsPerMin: null, avgShot: null, shortestShot: null, lufs: null };
  if (kind === "image") return base;
  const signal = AbortSignal.timeout(MEASURE_TIMEOUT_MS);
  let out = "";
  const scene = await run(sceneArgs(abs), { signal, onStdout: (c) => { out += c.toString(); } });
  const shots = scene.code === 0 ? parseSceneTimes(out) : [0];
  const loud = await run(loudnessArgsFor(abs), { signal });
  const { integrated } = loud.code === 0 ? parseEbur128(loud.stderr) : { integrated: null };
  return { ...base, shots, ...shotFigures(shots, base.duration), lufs: integrated !== null && Number.isFinite(integrated) ? Math.round(integrated * 10) / 10 : null };
}

/** The measuring queue: one at a time, in the order they came, each written back when done. */
export class RefMeasurer {
  private queue: Promise<void> = Promise.resolve();
  constructor(private store: Store, private run: FfmpegRunner = defaultFfmpeg, private onDone?: (ref: Reference) => void) {}

  /** Measure every reference that is waiting (a server that stopped mid-way picks them up again). */
  kick(): Promise<void> {
    this.queue = this.queue.then(() => this.drain()).catch(() => undefined);
    return this.queue;
  }

  private async drain(): Promise<void> {
    for (;;) {
      const next = (await this.store.read("references")).refs.find((r) => r.measuring === "waiting" || r.measuring === "running");
      if (!next || next.kind === "link" || !next.file) return;
      await this.set(next.id, { measuring: "running" });
      try {
        const abs = await refFilePath(this.store.root, next);
        const measured = await measureReference(abs, next.kind, this.run);
        const ref = await this.set(next.id, { measuring: "done", measured });
        if (ref) this.onDone?.(ref);
      } catch {
        await this.set(next.id, { measuring: "failed" });
      }
    }
  }

  private async set(id: string, change: Partial<Reference>): Promise<Reference | null> {
    let out: Reference | null = null;
    await this.store.update("references", (f) => {
      const r = f.refs.find((x) => x.id === id);
      if (r) out = Object.assign(r, change);
    });
    return out;
  }
}

/** One JPEG of shot `n` (the frame just after it starts), made once and kept in .rushes/references/<id>-shots/. */
export async function shotFrame(root: string, ref: Reference, n: number, run: FfmpegRunner = defaultFfmpeg): Promise<string | null> {
  const shots = ref.measured?.shots ?? [];
  if (ref.kind !== "video" || !Number.isInteger(n) || n < 0 || n >= Math.min(shots.length, SHOTS_MAX_FRAMES)) return null;
  const dir = join(root, RUSHES_DIR, REFS_DIR, `${ref.id}-shots`);
  const out = join(dir, `${String(n + 1).padStart(3, "0")}.jpg`);
  if (await stat(out).then((s) => s.size > 0, () => false)) return out;
  const src = await refFilePath(root, ref);
  const end = shots[n + 1] ?? ref.measured?.duration ?? shots[n] + 1;
  const t = Math.min(shots[n] + 0.1, (shots[n] + end) / 2);
  await mkdir(dir, { recursive: true });
  const chunks: Buffer[] = [];
  const res = await run(thumbArgs(src, t), { signal: AbortSignal.timeout(30_000), onStdout: (c) => chunks.push(c) });
  if (res.code !== 0 || !chunks.length) return null;
  const tmp = `${out}.${process.pid}.tmp`;
  await writeFile(tmp, Buffer.concat(chunks));
  await renameRetry(tmp, out);
  return out;
}

/** Every shot's frame, for an agent without video input (rushes_get_references). The folder, or null without any. */
export async function allShotFrames(root: string, ref: Reference, run: FfmpegRunner = defaultFfmpeg): Promise<{ folder: string; frames: string[] } | null> {
  const n = Math.min(ref.measured?.shots.length ?? 0, SHOTS_MAX_FRAMES);
  if (ref.kind !== "video" || n === 0) return null;
  const frames: string[] = [];
  for (let i = 0; i < n; i++) {
    const f = await shotFrame(root, ref, i, run).catch(() => null);
    if (f) frames.push(f);
  }
  return frames.length ? { folder: join(root, RUSHES_DIR, REFS_DIR, `${ref.id}-shots`), frames } : null;
}

