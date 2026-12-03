// §43.7: Rushes' own HTML-page-to-MP4 renderer. Any page that can draw a given moment (Live's seek contract:
// window.rushesSeek(t), else the HyperFrames player's window.__player.seek(t)) is rendered to PNG frames across several
// headless browsers at once, one contiguous run of frames per worker, then stitched by ffmpeg. The same pixels as one
// browser, about N times faster. The page must draw the same picture every time for the same t.
import type { Browser, Page } from "playwright-core";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renameRetry } from "../core/fsRetry.js";

/** How long a page gets to open and, with --ready, to show its selector. */
export const PAGE_READY_MS = 60_000;

export interface PageRenderOptions {
  page: string; cwd: string; duration: number; fps: number; width: number; height: number; scale: 1 | 2;
  workers: number | "auto"; ready?: string; out: string;
  /** PAGE_READY_MS unless a test gives less. */
  readyMs?: number;
}
export interface PageRenderDeps {
  launch(): Promise<Browser>;
  ffmpeg: string;
  onProgress(p: number): void;
  log(line: string): void;
  signal?: AbortSignal;
  /** The temporary files and folders this render has on disk now (the frames, then the stitch's own file); [] once gone. */
  onScratch?(paths: string[]): void;
  /** Moves the finished stitch into place: renameRetry (Windows: Defender or the indexer may hold a fresh file a moment). */
  rename?(from: string, to: string): Promise<void>;
}

/** Whether `--page` is a URL (`http://…`, `file://…`) rather than a path. */
export function isUrl(page: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(page);
}

/** A URL as given; a path is taken from `cwd` and becomes a file URL (spaces and all). */
export function pageUrl(page: string, cwd: string): string {
  return isUrl(page) ? page : pathToFileURL(resolve(cwd, page)).href;
}

/** Browsers at once: "auto" is 4, at most a third of the cores, never more than the frames, never fewer than one. */
export function workerCount(requested: number | "auto", cores: number, frames: number): number {
  const want = requested === "auto" ? 4 : requested;
  return Math.max(1, Math.min(want, Math.floor(cores / 3), frames));
}

/** One contiguous [from, to) run of frames per worker, as even as they come. */
export function planRuns(frames: number, workers: number): [number, number][] {
  const runs: [number, number][] = [];
  const per = Math.ceil(frames / workers);
  for (let a = 0; a < frames; a += per) runs.push([a, Math.min(frames, a + per)]);
  return runs;
}

/**
 * Cuts are added where they are, so a file that is already there may be an earlier cut: Rushes never writes over one.
 * The same words for `rushes render`'s own check.
 */
export function outTaken(out: string): string {
  return `${out} is already there. Rushes adds cuts where they are, so writing over it would change an earlier cut. Give a new --out.`;
}

/** The stitch's own file beside `out`, renamed to `out` only when it's done; same extension, so ffmpeg picks the same muxer. */
export function stitchTemp(out: string, pid: number = process.pid, now: number = Date.now()): string {
  const ext = extname(out);
  return join(dirname(out), `${basename(out, ext)}.tmp-${pid}-${now}${ext}`);
}

/** ffmpeg's arguments for the frames: libx264 CRF 16, BT.709, faststart, a Lanczos down-scale from a 2x render. */
export function stitchArgs(o: { fps: number; frameDir: string; scale: 1 | 2; width: number; height: number; out: string }): string[] {
  return [
    // -n: never write over a file (the stitch writes a fresh temporary one).
    "-hide_banner", "-v", "error", "-n", "-framerate", String(o.fps), "-start_number", "0", "-i", join(o.frameDir, "%05d.png"),
    // RGB to YUV is converted as BT.709 on purpose: ffmpeg's default is BT.601, and the tags below only label the file.
    "-vf", o.scale === 2 ? `scale=${o.width}:${o.height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p` : "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", o.out,
  ];
}

const message = (e: unknown): string => String((e as Error)?.message ?? e).replace(/\s+/g, " ").trim();

const STOPPED = "The render was stopped";
const NO_SEEK = "The page has no window.rushesSeek(t) and no HyperFrames player, so Rushes can't draw it at a given time";

/** Live's seek, run in the page. A thrown or rejected seek comes back as its message, not as a Playwright error. */
const SEEK = async (t: number): Promise<string | null> => {
  const w = window as unknown as { rushesSeek?: (t: number) => unknown; __player?: { seek?: (t: number) => unknown } };
  try {
    if (typeof w.rushesSeek === "function") await w.rushesSeek(t);
    else if (w.__player && typeof w.__player.seek === "function") await w.__player.seek(t);
    return null;
  } catch (e) {
    return String((e as Error)?.message ?? e);
  }
};
const CAN_SEEK = (): boolean => {
  const w = window as unknown as { rushesSeek?: unknown; __player?: { seek?: unknown } };
  return typeof w.rushesSeek === "function" || !!(w.__player && typeof w.__player.seek === "function");
};
const IMAGES = (): Promise<unknown> =>
  Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));

/**
 * Renders `o.page` to an H.264 file at `o.out`, which must not be there yet: the stitch writes a temporary file beside
 * it and renames it into place only when it's done. Owns the browser it is given: closed on every way out.
 */
export async function renderPage(o: PageRenderOptions, deps: PageRenderDeps): Promise<{ out: string; frames: number; seconds: number }> {
  const started = Date.now();
  const frames = Math.round(o.duration * o.fps);
  if (!(frames > 0)) throw new Error("There is nothing to render: the duration is too short for one frame");
  const readyMs = o.readyMs ?? PAGE_READY_MS;
  const url = pageUrl(o.page, o.cwd);
  const out = resolve(o.cwd, o.out);
  if (existsSync(out)) throw new Error(outTaken(out));
  mkdirSync(dirname(out), { recursive: true });
  const temp = stitchTemp(out);
  const frameDir = mkdtempSync(join(tmpdir(), "rushes-render-"));
  const scratch = (paths: string[]) => { try { deps.onScratch?.(paths); } catch {} };
  scratch([frameDir]);

  let browser: Browser | undefined;
  let ticker: NodeJS.Timeout | undefined;
  let ffmpegChild: ReturnType<typeof spawn> | undefined;
  let stopped = false;
  let stitching = false;
  const stop = () => {
    stopped = true;
    ffmpegChild?.kill();
    void browser?.close().catch(() => {});
  };
  deps.signal?.addEventListener("abort", stop);
  let done = 0;
  const progress = (p: number) => { try { deps.onProgress(p); } catch {} }; // a throwing callback must not end the render
  try {
    if (deps.signal?.aborted) stopped = true;
    if (!stopped) browser = await deps.launch();
    if (stopped) throw new Error(STOPPED);
    const b = browser!;
    ticker = setInterval(() => progress(Math.min(0.95, (done / frames) * 0.95)), 2000);

    const runs = planRuns(frames, workerCount(o.workers, cpus().length, frames));
    const runOne = async ([a, z]: [number, number]) => {
      const context = await b.newContext({ viewport: { width: o.width, height: o.height }, deviceScaleFactor: o.scale });
      const page: Page = await context.newPage();
      page.on("pageerror", (e) => deps.log(`page error: ${e.message}`));
      try {
        await page.goto(url, { timeout: readyMs });
      } catch (e) {
        throw new Error(`Couldn't open the page: ${message(e)}`);
      }
      if (o.ready) {
        try {
          await page.waitForSelector(o.ready, { timeout: readyMs });
        } catch {
          throw new Error(`The page never showed ${o.ready} (waited ${Math.round(readyMs / 1000)} s)`);
        }
      } else await page.evaluate(() => document.fonts.ready.then(() => true));
      if (!(await page.evaluate(CAN_SEEK))) throw new Error(NO_SEEK);
      const draw = async (t: number) => {
        const bad = await page.evaluate(SEEK, t);
        if (bad !== null) throw new Error(bad);
      };
      for (let f = a; f < z; f++) {
        const t = f / o.fps;
        await draw(t);
        await page.evaluate(IMAGES);
        await draw(t);
        await page.screenshot({ path: join(frameDir, `${String(f).padStart(5, "0")}.png`), type: "png" });
        done++;
      }
      await context.close();
    };
    await Promise.all(runs.map(runOne));
    clearInterval(ticker);
    await b.close();
    if (stopped) throw new Error(STOPPED);

    progress(0.95);
    let last = "";
    stitching = true;
    scratch([frameDir, temp]);
    const code = await new Promise<number | null>((res, rej) => {
      ffmpegChild = spawn(deps.ffmpeg, stitchArgs({ fps: o.fps, frameDir, scale: o.scale, width: o.width, height: o.height, out: temp }), { stdio: ["ignore", "ignore", "pipe"] });
      ffmpegChild.stderr!.on("data", (d: Buffer) => { last = String(d).trim().split(/\r?\n/).filter(Boolean).at(-1) ?? last; });
      ffmpegChild.on("error", rej);
      ffmpegChild.on("close", res);
    });
    if (stopped) throw new Error(STOPPED);
    if (code !== 0) throw new Error(`ffmpeg stopped: ${last || `exit ${code}`}`);
    // Something may have taken the name while the frames were drawn: it stays as it is.
    if (existsSync(out)) throw new Error(outTaken(out));
    await (deps.rename ?? renameRetry)(temp, out);
    return { out, frames, seconds: (Date.now() - started) / 1000 };
  } catch (e) {
    if (stitching) {
      // Only the stitch's own file, never `out`; a file Windows holds a moment longer (EBUSY) must not hide why it failed.
      try { rmSync(temp, { force: true }); } catch { /* left beside the output, named .tmp- */ }
    }
    if (stopped) throw new Error(STOPPED);
    throw e;
  } finally {
    clearInterval(ticker);
    deps.signal?.removeEventListener("abort", stop);
    await browser?.close().catch(() => {});
    rmSync(frameDir, { recursive: true, force: true });
    scratch([]);
  }
}
