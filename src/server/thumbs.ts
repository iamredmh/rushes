import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renameRetry } from "../core/fsRetry.js";
import { RUSHES_DIR } from "../core/store.js";
import { FRAME_TIMEOUT_MS, extractFrame, frameArgs, type FfmpegRunner } from "./proxy.js";

// Desk views, round 3 (Red, 4 Dec 2026): a frame from each shot on the Picture row. ffmpeg takes one small JPEG from the
// middle of the shot in the cut's original, the server keeps it in .rushes/thumbs/, named for the cut, the shot and a
// hash of the file's revision and the time, and serves it from there after. Without ffmpeg there is none and the row
// keeps its numbered blocks.

/** Inside .rushes/: .rushes/thumbs/<video>_<version>_<shot>_<hash>.jpg */
export const THUMBS_DIR = "thumbs";
/** A thumbnail's height in pixels: twice the tallest the Picture row draws one, for a sharp frame on a Retina screen. */
export const THUMB_HEIGHT = 144;
/** Thumbnails are made this many at a time: a cut of thirty shots asks for all of them at once. */
export const THUMBS_CONCURRENCY = 2;
/** A thumbnail this server writes. */
export const THUMB_FILE = /^[a-z0-9][a-z0-9-]*_v\d+_\d+_[0-9a-f]{16}\.jpg$/;

/** ffmpeg's arguments: frameArgs' safe input (local files, video containers only), scaled down and written as a JPEG. */
export function thumbArgs(orig: string, seconds: number): string[] {
  const args = frameArgs(orig, seconds);
  const at = args.indexOf("-frames:v");
  return [...args.slice(0, at), "-vf", `scale=-2:${THUMB_HEIGHT}`, "-frames:v", "1", "-an", "-pix_fmt", "yuvj420p", "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "pipe:1"];
}

/**
 * Where in a shot its thumbnail is taken: the middle, so a cut or a dissolve at either end isn't what shows. On a frame
 * (fps), and never past the cut's last frame. `end` is the next shot's start, or the cut's length for the last one.
 */
export function thumbTime(start: number, end: number | null, fps: number, duration: number | null): number {
  const to = end !== null && end > start ? end : start + 1;
  let frame = Math.round(((start + to) / 2) * fps);
  if (duration !== null) frame = Math.min(frame, Math.max(0, Math.ceil(duration * fps - 1e-6) - 1));
  return Math.max(0, frame) / fps;
}

export interface ThumbJobs {
  readonly run: FfmpegRunner;
  available(): Promise<boolean>;
  tracked<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export interface Thumb {
  jpg: Buffer;
  /** The hash in its file name: the same picture has the same tag, for If-None-Match. */
  tag: string;
}

/** Makes, keeps and reads the shots' thumbnails for one project. */
export class ShotThumbs {
  private readonly dir: string;
  private readonly flying = new Map<string, Promise<Thumb | null>>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(root: string, private readonly jobs: ThumbJobs) {
    this.dir = join(root, RUSHES_DIR, THUMBS_DIR);
  }

  /** The tag a thumbnail of `orig` at `seconds` has now: its file's size and modified time, and the time in the cut. */
  async tagOf(orig: string, seconds: number): Promise<string | null> {
    const s = await stat(orig).catch(() => null);
    if (!s?.isFile()) return null;
    return createHash("sha256").update(`${s.size}:${s.mtimeMs}:${seconds.toFixed(4)}`).digest("hex").slice(0, 16);
  }

  /** The thumbnail, from .rushes/thumbs/ or made now. Null when the file is missing or ffmpeg couldn't read the frame. */
  async get(video: string, version: string, shot: number, orig: string, seconds: number): Promise<Thumb | null> {
    const tag = await this.tagOf(orig, seconds);
    if (!tag) return null;
    const name = `${video}_${version}_${shot}_${tag}.jpg`;
    if (!THUMB_FILE.test(name)) return null;
    const kept = await readFile(join(this.dir, name)).catch(() => null);
    if (kept && kept.length > 0) return { jpg: kept, tag };
    const flying = this.flying.get(name);
    if (flying) return flying;
    const flight = this.make(video, version, shot, name, tag, orig, seconds).finally(() => this.flying.delete(name));
    this.flying.set(name, flight);
    return flight;
  }

  private async make(video: string, version: string, shot: number, name: string, tag: string, orig: string, seconds: number): Promise<Thumb | null> {
    await this.slot();
    try {
      const jpg = await this.jobs.tracked((signal) => extractFrame(this.jobs.run, orig, seconds, FRAME_TIMEOUT_MS, signal, thumbArgs(orig, seconds)));
      if (!jpg) return null;
      await mkdir(this.dir, { recursive: true });
      const tmp = join(this.dir, `.${name}.${process.pid}.${randomUUID()}.tmp`);
      await writeFile(tmp, jpg);
      await renameRetry(tmp, join(this.dir, name));
      // The shot's older thumbnails (an earlier file, or the shot moved) are never asked for again.
      const prefix = `${video}_${version}_${shot}_`;
      const names = await readdir(this.dir).catch(() => [] as string[]);
      await Promise.all(names.filter((n) => n !== name && n.startsWith(prefix) && THUMB_FILE.test(n)).map((n) => rm(join(this.dir, n), { force: true }).catch(() => undefined)));
      return { jpg, tag };
    } finally {
      this.release();
    }
  }

  private slot(): Promise<void> {
    if (this.running < THUMBS_CONCURRENCY) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((go) => this.waiting.push(go));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}
