// §43.7: Rushes' own HTML renderer. The pure parts are checked directly; the real-browser tests launch only an installed
// Chrome or Edge and use the ffmpeg on PATH, so nothing here fetches anything or touches Rushes' cache.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { renameRetry } from "../../src/core/fsRetry.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installedBrowser } from "../../src/tools/browser.js";
import { PAGE_READY_MS, pageUrl, planRuns, renderPage, stitchArgs, workerCount, type PageRenderDeps, type PageRenderOptions } from "../../src/render/page.js";

const found = spawnSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], { encoding: "utf8" });
const ffmpeg = found.status === 0 ? found.stdout.split(/\r?\n/)[0].trim() : "";
const ffprobe = ffmpeg ? ffmpeg.replace(/ffmpeg(\.exe)?$/, (m) => m.replace("ffmpeg", "ffprobe")) : "";
const chrome = installedBrowser();
const real = !chrome || !ffmpeg;

describe("the pure parts", () => {
  it("pageUrl: a path with spaces becomes a file URL; a URL is kept", () => {
    if (process.platform === "win32") expect(pageUrl("film.html", "C:\\My Films")).toBe("file:///C:/My%20Films/film.html");
    else expect(pageUrl("film.html", "/tmp/My Films")).toBe("file:///tmp/My%20Films/film.html");
    expect(pageUrl("http://127.0.0.1:5173/film.html", "/x")).toBe("http://127.0.0.1:5173/film.html");
  });
  it("workers: auto is 4, at most a third of the cores, never more than the frames", () => {
    expect(workerCount("auto", 24, 1000)).toBe(4);
    expect(workerCount(8, 9, 1000)).toBe(3);
    expect(workerCount("auto", 2, 1000)).toBe(1);
    expect(workerCount(4, 24, 2)).toBe(2);
    expect(planRuns(10, 3)).toEqual([[0, 4], [4, 8], [8, 10]]);
  });
  it("the stitch is render.mjs's: libx264 CRF 16, BT.709, faststart, Lanczos at 2x", () => {
    const frames = join("/f", "%05d.png"); // \f\%05d.png on Windows, which ffmpeg reads there
    expect(stitchArgs({ fps: 30, frameDir: "/f", scale: 2, width: 1920, height: 1080, out: "/o.mp4" })).toEqual([
      "-hide_banner", "-v", "error", "-n", "-framerate", "30", "-start_number", "0", "-i", frames,
      "-vf", "scale=1920:1080:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p",
      "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", "/o.mp4",
    ]);
    expect(stitchArgs({ fps: 24, frameDir: "/f", scale: 1, width: 64, height: 36, out: "/o.mp4" })).toEqual([
      "-hide_banner", "-v", "error", "-n", "-framerate", "24", "-start_number", "0", "-i", frames,
      "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
      "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", "/o.mp4",
    ]);
  });
  it("a page waits 60 s to be ready", () => expect(PAGE_READY_MS).toBe(60_000));
  it("an out that is already there is refused before a browser starts, and left as it was", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rushes-pagetest-"));
    try {
      const out = join(dir, "hero.mp4");
      writeFileSync(out, "an earlier cut");
      let launched = false;
      await expect(renderPage(
        { page: "x.html", cwd: dir, duration: 1, fps: 10, width: 64, height: 36, scale: 1, workers: 1, out },
        { launch: async () => { launched = true; throw new Error("no"); }, ffmpeg: "ffmpeg", onProgress: () => {}, log: () => {} },
      )).rejects.toThrow(`${out} is already there. Rushes adds cuts where they are, so writing over it would change an earlier cut. Give a new --out.`);
      expect(launched).toBe(false);
      expect(readFileSync(out, "utf8")).toBe("an earlier cut");
      expect(readdirSync(dir)).toEqual(["hero.mp4"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(real)("real browser and ffmpeg", () => {
  const cwd = resolve(".");
  let dir: string;
  let start: number;
  let closed: number;
  const leaked = () => readdirSync(tmpdir()).filter((n) => n.startsWith("rushes-render-") && !before.has(n));
  let before: Set<string>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "rushes-pagetest-"));
    before = new Set(readdirSync(tmpdir()));
    start = Date.now();
    closed = 0;
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const deps = (extra: Partial<PageRenderDeps> = {}): PageRenderDeps => ({
    launch: async () => {
      const b = await (await import("playwright-core")).chromium.launch({ headless: true, channel: chrome!.channel });
      b.on("disconnected", () => closed++);
      return b;
    },
    ffmpeg,
    onProgress: () => {},
    log: () => {},
    ...extra,
  });
  const opts = (extra: Partial<PageRenderOptions> = {}): PageRenderOptions => ({
    page: "test/fixtures/render/clock.html", cwd, duration: 0.5, fps: 10, width: 64, height: 36, scale: 1, workers: 2, out: join(dir, "sub folder", "out.mp4"), ...extra,
  });

  it("renders a page that draws any moment to an H.264 file, progress rising to 0.95", async () => {
    const seen: number[] = [];
    const scratch: string[][] = [];
    const r = await renderPage(opts(), deps({ onProgress: (p) => seen.push(p), onScratch: (paths) => scratch.push(paths) }));
    // What a second Ctrl-C must remove at once: the frames' folder, then the stitch's own file too; nothing once it's over.
    expect(scratch[0]).toEqual([expect.stringContaining(join(tmpdir(), "rushes-render-"))]);
    expect(scratch[1]).toEqual([scratch[0]![0], expect.stringMatching(/out\.tmp-\d+-\d+\.mp4$/)]);
    expect(scratch.at(-1)).toEqual([]);
    expect(r.frames).toBe(5);
    expect(r.out).toBe(join(dir, "sub folder", "out.mp4"));
    const p = spawnSync(ffprobe, ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,nb_read_frames,color_space,color_primaries,color_transfer", "-of", "json", r.out], { encoding: "utf8" });
    const s = JSON.parse(p.stdout).streams[0];
    expect(s).toMatchObject({ codec_name: "h264", width: 64, height: 36, nb_read_frames: "5", color_space: "bt709", color_primaries: "bt709", color_transfer: "bt709" });
    expect(seen.at(-1)).toBe(0.95);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(leaked()).toEqual([]);
    expect(closed).toBe(1);
  }, 60_000); // the file's first render: on a Windows runner the first browser and ffmpeg start took over 15 s
  it("a page with no seek hook is refused in plain words, and no frames are left", async () => {
    await expect(renderPage(opts({ page: "test/fixtures/render/no-seek.html" }), deps())).rejects.toThrow("The page has no window.rushesSeek(t) and no HyperFrames player, so Rushes can't draw it at a given time");
    expect(leaked()).toEqual([]);
    expect(closed).toBe(1);
  });
  it("a --ready that never appears ends in plain words", async () => {
    await expect(renderPage(opts({ ready: "body[data-ready]", readyMs: 1000 }), deps())).rejects.toThrow("The page never showed body[data-ready] (waited 1 s)");
    expect(Date.now() - start).toBeLessThan(15_000);
    expect(leaked()).toEqual([]);
  });
  it("a seek that throws is fatal and says the page's own words", async () => {
    await expect(renderPage(opts({ page: "test/fixtures/render/throws.html" }), deps())).rejects.toThrow("the title card is missing");
    expect(leaked()).toEqual([]);
    expect(closed).toBe(1);
  });
  it("stopping mid-render throws 'The render was stopped' and removes the frames", async () => {
    const ac = new AbortController();
    let ticks = 0;
    await expect(
      renderPage(opts({ page: "test/fixtures/render/slow.html", duration: 10, fps: 10, workers: 1 }), deps({ signal: ac.signal, onProgress: () => { ticks++; ac.abort(); } })),
    ).rejects.toThrow("The render was stopped");
    expect(ticks).toBeGreaterThan(0);
    expect(closed).toBe(1);
    expect(leaked()).toEqual([]);
    expect(Date.now() - start).toBeLessThan(10_000);
  }, 30_000);
  it("a throwing progress callback does not break the render", async () => {
    await expect(renderPage(opts({ page: "test/fixtures/render/slow.html", duration: 3, fps: 10, workers: 1 }), deps({ onProgress: () => { throw new Error("boom"); } }))).resolves.toMatchObject({ frames: 30 });
  }, 30_000);
  it.skipIf(process.platform === "win32")("an ffmpeg that fails says why and leaves no partial file", async () => {
    const fake = join(dir, "fake-ffmpeg.sh");
    await writeFile(fake, '#!/bin/sh\nfor a; do last="$a"; done\necho partial > "$last"\necho "no such encoder" >&2\nexit 1\n');
    await chmod(fake, 0o755);
    const o = opts();
    await expect(renderPage(o, deps({ ffmpeg: fake }))).rejects.toThrow("ffmpeg stopped: no such encoder");
    expect(existsSync(o.out)).toBe(false);
    expect(readdirSync(join(dir, "sub folder"))).toEqual([]); // its temporary file is gone too
    expect(leaked()).toEqual([]);
  });
  it.skipIf(process.platform === "win32")("a failed stitch never touches a file of the same name: only its own temporary file goes", async () => {
    const fake = join(dir, "fake-ffmpeg.sh");
    await writeFile(fake, '#!/bin/sh\nfor a; do last="$a"; done\necho partial > "$last"\necho "no such encoder" >&2\nexit 1\n');
    await chmod(fake, 0o755);
    const o = opts();
    // A file of the same name turns up while the frames are drawn (the stitch starts right after 0.95).
    const onProgress = (p: number) => { if (p === 0.95) writeFileSync(o.out, "an earlier cut"); };
    await expect(renderPage(o, deps({ ffmpeg: fake, onProgress }))).rejects.toThrow("ffmpeg stopped: no such encoder");
    expect(readFileSync(o.out, "utf8")).toBe("an earlier cut");
    expect(readdirSync(join(dir, "sub folder"))).toEqual(["out.mp4"]);
  });
  it("a rename Windows refuses for a moment (EBUSY: Defender, the indexer) is tried again, and the render lands", async () => {
    const o = opts();
    let refused = 0;
    const flaky = async (from: string, to: string) => {
      if (refused++ === 0) throw Object.assign(new Error("EBUSY: resource busy or locked, rename"), { code: "EBUSY" });
      await rename(from, to);
    };
    const r = await renderPage(o, deps({ rename: (from, to) => renameRetry(from, to, 8, "win32", flaky) }));
    expect(refused).toBe(2);
    expect(r.out).toBe(o.out);
    expect(existsSync(o.out)).toBe(true);
    expect(readdirSync(join(dir, "sub folder"))).toEqual(["out.mp4"]);
    expect(leaked()).toEqual([]);
  });
  it.skipIf(process.platform === "win32")("a temporary file that can't be removed never hides why the render failed", async () => {
    const fake = join(dir, "fake-ffmpeg.sh");
    await writeFile(fake, '#!/bin/sh\nfor a; do last="$a"; done\nmkdir "$last"; touch "$last/held"; chmod 500 "$last"\necho "no such encoder" >&2\nexit 1\n');
    await chmod(fake, 0o755);
    const o = opts();
    try {
      // The stitch's "file" is a folder rmSync (force, not recursive) refuses: the original error still comes through.
      await expect(renderPage(o, deps({ ffmpeg: fake }))).rejects.toThrow("ffmpeg stopped: no such encoder");
    } finally {
      for (const n of readdirSync(join(dir, "sub folder"))) await chmod(join(dir, "sub folder", n), 0o755).catch(() => {});
    }
    expect(existsSync(o.out)).toBe(false);
  });
  it("a good stitch is renamed into place only if nothing has taken the name meanwhile", async () => {
    const o = opts();
    const onProgress = (p: number) => { if (p === 0.95) writeFileSync(o.out, "an earlier cut"); };
    await expect(renderPage(o, deps({ onProgress }))).rejects.toThrow(`${o.out} is already there`);
    expect(readFileSync(o.out, "utf8")).toBe("an earlier cut");
    expect(readdirSync(join(dir, "sub folder"))).toEqual(["out.mp4"]);
    expect(leaked()).toEqual([]);
  });
  it("the stitch converts with BT.709: a solid #2B69F6 decodes back to itself", async () => {
    const o = opts({ page: "test/fixtures/render/blue.html", duration: 0.1, workers: 1 });
    const r = await renderPage(o, deps());
    const d = spawnSync(ffmpeg, ["-v", "error", "-i", r.out, "-vf", "scale=in_color_matrix=bt709:in_range=tv,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer" });
    const px = d.stdout; // 64x36 rgb24
    const i = (18 * 64 + 32) * 3;
    for (const [k, want] of [[0, 0x2b], [1, 0x69], [2, 0xf6]] as const) expect(Math.abs(px[i + k] - want)).toBeLessThanOrEqual(4);
  });
});
