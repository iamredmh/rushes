import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownDir, ownPath, resetTools } from "../../src/tools/ffmpeg.js";
import { READY } from "../../src/tools/cache.js";
import { encodeStarted } from "../helpers/encode.js";
import { tmpProject } from "../helpers/tmp.js";
import { addVersion } from "../../src/core/project.js";
import { VIDEO_FORMATS, type Probe } from "../../src/core/media.js";
import type { Store } from "../../src/core/store.js";
import { EventEmitter } from "node:events";
import { vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  KILL_GRACE_MS,
  PROXY_CONCURRENCY,
  PROXY_PATH,
  ProxyJobs,
  VIDEOTOOLBOX_HONOURS_PEAK,
  chooseEncoder,
  encodeArgs,
  parseEncoders,
  partialPath,
  proxyPath,
  scaleFilter,
  extractFrame,
  frameArgs,
  hasFpsMode,
  makeFfmpegRunner,
  parseFfmpegVersion,
  removePartials,
  scaledSize,
  type FfmpegRunner,
  type ProxyEvent,
  type Spawner,
} from "../../src/server/proxy.js";
import { startServer } from "../../src/server/start.js";

function has(bin: string): boolean {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const FFMPEG = has("ffmpeg") && has("ffprobe");

const exists = (p: string) => access(p).then(() => true, () => false);

/** A project with one cut, "hero" v1, whose original is renders/hero.mov (written unless `missing`). */
async function project(opts: { missing?: boolean; duration?: number | null } = {}) {
  const { root, store } = await tmpProject();
  await mkdir(join(root, "renders"), { recursive: true });
  if (!opts.missing) await writeFile(join(root, "renders", "hero.mov"), "original bytes");
  await store.update("project", (p) => {
    addVersion(p, { video: "hero", file: "renders/hero.mov", duration: opts.duration === undefined ? 2 : opts.duration, fps: 25 });
  });
  return { root, store };
}

const ORIGINAL: Probe = { duration: 2, fps: 25, codec: "prores", width: 3840, height: 2160, pixFmt: "yuv422p10le" };
const PROXY: Probe = { duration: 2, fps: 25, codec: "h264", width: 1920, height: 1080, pixFmt: "yuv420p" };
const fakeProbe = async (abs: string): Promise<Probe> => (/_proxy(-\w+)?\.mp4$/.test(abs) ? PROXY : ORIGINAL);

interface Fake extends FfmpegRunner {
  calls: string[][];
  killed: boolean;
  /** Resolves once an encode has begun, with its output file written (not for `-version`). */
  started: Promise<void>;
}

/**
 * A stand-in for ffmpeg: writes the output file, reports `steps` (out_time_us values) on stdout,
 * then waits on `gate` (or an abort, which it answers like a killed ffmpeg) and exits `code`.
 */
function fakeRunner(opts: { steps?: number[]; code?: number; stderr?: string; gate?: Promise<void>; version?: string } = {}): Fake {
  let begun!: () => void;
  const fake = (async (args, o = {}) => {
    fake.calls.push(args);
    if (args[0] === "-version") {
      o.onStdout?.(Buffer.from(opts.version ?? "ffmpeg version 8.1 Copyright (c) 2000-2026 the FFmpeg developers\n"));
      return { code: 0, stderr: "" };
    }
    await writeFile(args[args.length - 1], "partial bytes");
    begun();
    for (const us of opts.steps ?? []) o.onStdout?.(Buffer.from(`frame=1\nout_time_us=${us}\nprogress=continue\n`));
    const aborted = new Promise<"abort">((res) => {
      if (o.signal?.aborted) res("abort");
      o.signal?.addEventListener("abort", () => res("abort"));
    });
    const r = await Promise.race([opts.gate ?? Promise.resolve(), aborted]);
    if (r === "abort") {
      fake.killed = true;
      return { code: 255, stderr: "Exiting normally, received signal 15." };
    }
    return { code: opts.code ?? 0, stderr: opts.stderr ?? "" };
  }) as Fake;
  fake.calls = [];
  fake.killed = false;
  fake.started = new Promise<void>((res) => (begun = res));
  return fake;
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((res) => (open = res));
  return { promise, open };
}

function listen(store: Store): ProxyEvent[] {
  const events: ProxyEvent[] = [];
  store.on("proxy", (e: ProxyEvent) => events.push(e));
  return events;
}

describe("encodeArgs", () => {
  it("is §36.3's encode for the default preset (1080p Low), as an args array", () => {
    expect(encodeArgs("/in/a.mov", "/out/b.partial.mp4")).toEqual([
      // Follow-up to final review I1: local files only, and only video containers, ahead of the input.
      "-hide_banner", "-y", "-protocol_whitelist", "file", "-format_whitelist", VIDEO_FORMATS, "-i", "/in/a.mov",
      "-vf", "scale=w='if(gt(iw,ih),-2,trunc(min(1080,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(1080,ih)/2)*2,-2)'",
      "-c:v", "libx264", "-preset", "veryfast",
      "-b:v", "4000k", "-maxrate", "4500k", "-bufsize", "2250k",
      "-force_key_frames", "expr:gte(t,n_forced*2)",
      "-pix_fmt", "yuv420p", "-fps_mode", "passthrough",
      "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart",
      "-progress", "pipe:1", "/out/b.partial.mp4",
    ]);
  });

  it("uses -vsync passthrough on ffmpeg before 5.1, and -fps_mode passthrough from 5.1 (ruling A)", () => {
    const old = encodeArgs("/in/a.mov", "/out/b.mp4", { major: 4, minor: 4 });
    expect(old.slice(old.indexOf("yuv420p") + 1, old.indexOf("yuv420p") + 3)).toEqual(["-vsync", "passthrough"]);
    expect(old).not.toContain("-fps_mode");
    expect(encodeArgs("/in/a.mov", "/out/b.mp4", { major: 5, minor: 0 })).toContain("-vsync");
    const current = encodeArgs("/in/a.mov", "/out/b.mp4", { major: 5, minor: 1 });
    expect(current.slice(current.indexOf("yuv420p") + 1, current.indexOf("yuv420p") + 3)).toEqual(["-fps_mode", "passthrough"]);
    expect(current).not.toContain("-vsync");
    expect(encodeArgs("/in/a.mov", "/out/b.mp4", { major: 8, minor: 0 })).toContain("-fps_mode");
    // An unknown version (a git build) is taken as current.
    expect(encodeArgs("/in/a.mov", "/out/b.mp4", null)).toContain("-fps_mode");
  });

  it("reads ffmpeg's version from -version", () => {
    expect(parseFfmpegVersion("ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021")).toEqual({ major: 4, minor: 4 });
    expect(parseFfmpegVersion("ffmpeg version n5.1.3 Copyright")).toEqual({ major: 5, minor: 1 });
    expect(parseFfmpegVersion("ffmpeg version 8.1 Copyright")).toEqual({ major: 8, minor: 1 });
    expect(parseFfmpegVersion("ffmpeg version N-112345-gabcdef Copyright")).toBeNull();
    expect(hasFpsMode({ major: 5, minor: 0 })).toBe(false);
    expect(hasFpsMode({ major: 6, minor: 0 })).toBe(true);
  });

  it("§36.3: sizes by the short edge, never upscaling, keeping sizes even", () => {
    expect(scaledSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(scaledSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
    expect(scaledSize(3840, 2160, 720)).toEqual({ width: 1280, height: 720 });
    expect(scaledSize(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(scaledSize(2000, 2000, 1080)).toEqual({ width: 1080, height: 1080 });
    // Smaller than the preset: kept (an odd side made even), only the bitrate changes.
    expect(scaledSize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(scaledSize(641, 361, 720)).toEqual({ width: 640, height: 360 });
  });
});

describe("ProxyJobs", () => {
  it("dedupes: two starts for the same cut return the same job", async () => {
    const { store } = await project();
    const g = gate();
    const jobs = new ProxyJobs(store, { run: fakeRunner({ gate: g.promise }), probe: fakeProbe, available: async () => true });
    const a = jobs.start("hero", "v1");
    const b = jobs.start("hero", "v1");
    expect(b.id).toBe(a.id);
    expect(jobs.list()).toHaveLength(1);
    g.open();
    await jobs.wait(a.id);
  });

  it("reports monotonic progress, ending at done with the record set", async () => {
    const { root, store } = await project();
    const events = listen(store);
    const run = fakeRunner({ steps: [200_000, 500_000, 400_000, 1_000_000, 1_900_000, 2_500_000] });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const job = jobs.start("hero", "v1");
    const end = await jobs.wait(job.id);
    expect(end.state).toBe("done");
    expect(end.pct).toBe(100);

    const pcts = events.map((e) => e.pct);
    for (let i = 1; i < pcts.length; i++) expect(pcts[i]).toBeGreaterThan(pcts[i - 1]);
    expect(pcts).toEqual([0, 10, 25, 50, 95, 99, 100]);
    expect(events.at(-1)).toEqual({ job: job.id, video: "hero", version: "v1", preset: "1080l", pct: 100, state: "done" });
    expect(events.slice(0, -1).every((e) => e.state === "running")).toBe(true);

    const v = (await store.read("project")).videos[0].versions[0];
    expect(v.proxies["1080l"]).toMatchObject({ file: "proxies/hero_v1_proxy-1080l.mp4", width: 1920, height: 1080, bytes: "partial bytes".length });
    expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
    expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"))).toBe(false);
    // ffmpeg wrote to the partial name, never to the final one.
    expect(run.calls.at(-1)!.at(-1)).toBe(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"));
    expect(jobs.list()).toEqual([]);
  });

  it("cancel kills the job and deletes the partial file", async () => {
    const { root, store } = await project();
    const events = listen(store);
    const run = fakeRunner({ steps: [500_000], gate: new Promise(() => undefined) });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const job = jobs.start("hero", "v1");
    // Wait until ffmpeg has started and written its partial file; if the job ends first, this says why.
    await encodeStarted(run.started, jobs.wait(job.id));
    expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"))).toBe(true);
    const end = await jobs.cancel(job.id);
    expect(end.state).toBe("cancelled");
    expect(run.killed).toBe(true);
    expect(await readdir(join(root, "proxies"))).toEqual([]);
    expect((await store.read("project")).videos[0].versions[0].proxies).toEqual({});
    expect(events.at(-1)).toMatchObject({ job: job.id, state: "cancelled" });
    expect(jobs.list()).toEqual([]);
    await expect(jobs.cancel(job.id)).rejects.toMatchObject({ status: 404 });
  });

  it("a cancel before ffmpeg starts never spawns it", async () => {
    const { store } = await project();
    const run = fakeRunner();
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const job = jobs.start("hero", "v1");
    expect((await jobs.cancel(job.id)).state).toBe("cancelled");
    expect(run.calls.filter((a) => a[0] !== "-version")).toEqual([]);
  });

  it("a runner that exits non-zero gives failed, with a reason, and no record", async () => {
    const { root, store } = await project();
    const events = listen(store);
    const run = fakeRunner({ code: 1, stderr: "frame=  10 fps=0.0\nhero.mov: Invalid data found when processing input\n" });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end.state).toBe("failed");
    expect(end.reason).toBe("ffmpeg stopped: hero.mov: Invalid data found when processing input");
    expect(events.at(-1)).toMatchObject({ state: "failed", reason: end.reason });
    expect((await store.read("project")).videos[0].versions[0].proxies).toEqual({});
    expect(await readdir(join(root, "proxies"))).toEqual([]);
  });

  it("fails visibly when the original is missing, leaving nothing behind (Review Focus 3)", async () => {
    const { root, store } = await project({ missing: true });
    const events = listen(store);
    const run = fakeRunner();
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end).toMatchObject({ state: "failed", reason: "The original file is missing" });
    expect(events.at(-1)).toMatchObject({ state: "failed", reason: "The original file is missing" });
    expect(run.calls.filter((a) => a[0] !== "-version")).toEqual([]);
    expect(await exists(join(root, "proxies"))).toBe(false);
    expect((await store.read("project")).videos[0].versions[0].proxies).toEqual({});
    // The offer comes back: a fresh start is a new job.
    expect(jobs.list()).toEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("fails the same way when the original is unreadable", async () => {
    const { root, store } = await project();
    await chmod(join(root, "renders", "hero.mov"), 0o000);
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: fakeProbe, available: async () => true });
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end).toMatchObject({ state: "failed", reason: "The original file is missing" });
    await chmod(join(root, "renders", "hero.mov"), 0o644);
  });

  it("needNow never waits: null at first, the probe runs in the background, then it's cached per file revision", async () => {
    const { root, store } = await project();
    let probes = 0;
    const probe = async (abs: string) => {
      probes++;
      return fakeProbe(abs);
    };
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe, available: async () => true });
    const file = join(root, "renders", "hero.mov");
    expect(await jobs.needNow(file)).toBeNull();
    await jobs.probesIdle();
    expect(await jobs.needNow(file)).toBe("It's a 4K ProRes file, which browsers struggle with");
    expect(await jobs.needNow(file)).toBe("It's a 4K ProRes file, which browsers struggle with");
    expect(probes).toBe(1);
    await writeFile(file, "a different render, a different size");
    expect(await jobs.needNow(file)).toBeNull();
    await jobs.probesIdle();
    expect(await jobs.needNow(file)).not.toBeNull();
    expect(probes).toBe(2);
    expect(await jobs.needNow(join(root, "nope.mov"))).toBeNull();
  });

  it("needNow is null without ffmpeg, and probes nothing", async () => {
    const { root, store } = await project();
    let probes = 0;
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: async (a) => (probes++, fakeProbe(a)), available: async () => false });
    expect(await jobs.needNow(join(root, "renders", "hero.mov"))).toBeNull();
    await jobs.probesIdle();
    expect(probes).toBe(0);
  });

  it("background probes run two at a time", async () => {
    const { root, store } = await project();
    const files = ["a", "b", "c", "d", "e"].map((n) => join(root, "renders", `${n}.mov`));
    for (const f of files) await writeFile(f, f);
    let running = 0;
    let most = 0;
    const probe = async (abs: string) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 10));
      running--;
      return fakeProbe(abs);
    };
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe, available: async () => true });
    for (const f of files) expect(await jobs.needNow(f)).toBeNull();
    await jobs.probesIdle();
    expect(most).toBe(2);
    for (const f of files) expect(await jobs.needNow(f)).not.toBeNull();
  });

  it("a probe that finds a need announces a change; one that finds none stays quiet", async () => {
    const { root, store } = await project();
    await writeFile(join(root, "renders", "small.mp4"), "small");
    const changes: unknown[] = [];
    store.on("change", (e) => changes.push(e));
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: async (a) => (a.endsWith("small.mp4") ? PROXY : ORIGINAL), available: async () => true });
    await jobs.needNow(join(root, "renders", "small.mp4"));
    await jobs.probesIdle();
    expect(changes).toEqual([]);
    await jobs.needNow(join(root, "renders", "hero.mov"));
    await jobs.probesIdle();
    expect(changes).toEqual([{ file: "project", rev: (await store.read("project")).rev }]);
  });

  it("remembers at most needCacheLimit file revisions, oldest out first", async () => {
    const { root, store } = await project();
    const files = ["a", "b", "c"].map((n) => join(root, "renders", `${n}.mov`));
    for (const f of files) await writeFile(f, f);
    let probes = 0;
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: async (a) => (probes++, fakeProbe(a)), available: async () => true, needCacheLimit: 2 });
    for (const f of files) {
      await jobs.needNow(f);
      await jobs.probesIdle();
    }
    expect(probes).toBe(3);
    // b and c are remembered; a was dropped, so asking again re-probes it.
    expect(await jobs.needNow(files[2])).not.toBeNull();
    expect(await jobs.needNow(files[1])).not.toBeNull();
    expect(probes).toBe(3);
    expect(await jobs.needNow(files[0])).toBeNull();
    await jobs.probesIdle();
    expect(probes).toBe(4);
  });
});

describe("start-up clean-up (Review Focus 1)", () => {
  it("removePartials deletes only *.partial.mp4", async () => {
    const { root } = await tmpProject();
    await mkdir(join(root, "proxies"));
    await writeFile(join(root, "proxies", "x.partial.mp4"), "half");
    await writeFile(join(root, "proxies", "hero_v1_proxy-1080l.mp4"), "whole");
    expect(await removePartials(root)).toEqual(["x.partial.mp4"]);
    expect(await readdir(join(root, "proxies"))).toEqual(["hero_v1_proxy-1080l.mp4"]);
  });

  it("a stray proxies/x.partial.mp4 is deleted when the server starts", async () => {
    const { root } = await tmpProject();
    await mkdir(join(root, "proxies"));
    await writeFile(join(root, "proxies", "x.partial.mp4"), "half");
    await writeFile(join(root, "proxies", "hero_v1_proxy-1080l.mp4"), "whole");
    const s = await startServer(root, { port: 0 });
    try {
      expect(await exists(join(root, "proxies", "x.partial.mp4"))).toBe(false);
      expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("closing the server cancels a running job and deletes its partial file", async () => {
    const { root } = await project();
    const run = fakeRunner({ gate: new Promise(() => undefined) });
    const s = await startServer(root, { port: 0, proxy: { run, probe: fakeProbe, available: async () => true } });
    const res = await fetch(`${s.url}/api/videos/hero/versions/v1/proxy`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(202);
    await encodeStarted(run.started);
    expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"))).toBe(true);
    await s.close();
    expect(run.killed).toBe(true);
    expect(await readdir(join(root, "proxies"))).toEqual([]);
  });
});

describe.skipIf(!FFMPEG)("ProxyJobs with real ffmpeg", () => {
  it("makes an h264 proxy of a ProRes cut with the same frame count", async () => {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"));
    const orig = join(root, "renders", "hero.mov");
    execFileSync("ffmpeg", [
      "-hide_banner", "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "prores_ks", "-profile:v", "1", "-c:a", "pcm_s16le", "-shortest", orig,
    ]);
    await store.update("project", (p) => {
      addVersion(p, { video: "hero", file: "renders/hero.mov", duration: 2, fps: 25 });
    });
    const events = listen(store);
    const jobs = new ProxyJobs(store);
    expect(await jobs.needNow(orig)).toBeNull();
    await jobs.probesIdle();
    expect(await jobs.needNow(orig)).toBe("It's a ProRes file, which browsers struggle with");
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end).toMatchObject({ state: "done", pct: 100 });

    const proxy = join(root, "proxies", "hero_v1_proxy-1080l.mp4");
    const info = await stat(proxy);
    const record = (await store.read("project")).videos[0].versions[0].proxies["1080l"];
    expect(record).toMatchObject({ file: "proxies/hero_v1_proxy-1080l.mp4", width: 640, height: 360, bytes: info.size });

    const count = (file: string) =>
      execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames", "-of", "csv=p=0", file]).toString().trim();
    expect(count(proxy)).toBe("h264,50");
    expect(count(orig)).toBe("prores,50");

    const pcts = events.map((e) => e.pct);
    for (let i = 1; i < pcts.length; i++) expect(pcts[i]).toBeGreaterThan(pcts[i - 1]);
    expect(events.at(-1)?.state).toBe("done");
    expect(await readdir(join(root, "proxies"))).toEqual(["hero_v1_proxy-1080l.mp4"]);
  });

  // Follow-up to final review I1: a cut registered before the fix that is really a playlist is
  // neither probed nor proxied; every ordinary video container still is.
  it("refuses to probe or proxy an ffconcat playlist named .mp4; avi, mpegts, mxf, mov, mkv and webm still proxy", async () => {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"));
    const make = (name: string, args: string[], size = "64x36") =>
      execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=25:duration=1`, ...args, join(root, "renders", name)]);
    make("inner.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]);
    await writeFile(join(root, "renders", "cat.mp4"), "ffconcat version 1.0\nfile inner.mp4\n");
    const cuts: [string, string[], string?][] = [
      ["a.avi", ["-c:v", "mpeg4"]],
      ["a.ts", ["-c:v", "mpeg2video"]],
      ["a.mxf", ["-c:v", "mpeg2video", "-pix_fmt", "yuv420p", "-b:v", "5M", "-f", "mxf"], "720x576"],
      ["a.mov", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]],
      ["a.mkv", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]],
      ["a.webm", ["-c:v", "libvpx-vp9", "-b:v", "200k"]],
    ];
    for (const [name, args, size] of cuts) make(name, args, size);
    await store.update("project", (p) => {
      addVersion(p, { video: "cat", file: "renders/cat.mp4" });
      for (const [name] of cuts) addVersion(p, { video: `film ${name.replace(".", " ")}`, file: `renders/${name}` });
    });
    const jobs = new ProxyJobs(store);
    // The cut probe reads nothing of the playlist (without the list, it read inner.mp4's 1 s).
    expect(await jobs.probe(join(root, "renders", "cat.mp4"))).toMatchObject({ duration: null, codec: null, width: null });
    const refused = await jobs.wait(jobs.start("cat", "v1").id);
    expect(refused.state).toBe("failed");
    expect(existsSync(join(root, "proxies", "cat_v1_proxy-1080l.mp4"))).toBe(false);
    for (const [name] of cuts) {
      const video = `film-${name.replace(".", "-")}`;
      expect((await jobs.probe(join(root, "renders", name))).codec, name).not.toBeNull();
      expect((await jobs.wait(jobs.start(video, "v1").id)).state, name).toBe("done");
      expect(existsSync(join(root, "proxies", `${video}_v1_proxy-1080l.mp4`)), name).toBe(true);
    }
  }, 60_000);
});

describe("ProxyJobs, risky paths (fix round 1)", () => {
  it("detects ffmpeg 4.x once and encodes with -vsync passthrough", async () => {
    const { store } = await project();
    const run = fakeRunner({ version: "ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021 the FFmpeg developers\n" });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    expect((await jobs.wait(jobs.start("hero", "v1").id)).state).toBe("done");
    expect((await jobs.wait(jobs.start("hero", "v1").id)).state).toBe("done");
    const encodes = run.calls.filter((a) => a[0] !== "-version");
    expect(encodes).toHaveLength(2);
    for (const args of encodes) {
      expect(args).toContain("-vsync");
      expect(args).not.toContain("-fps_mode");
    }
    expect(run.calls.filter((a) => a[0] === "-version")).toHaveLength(1);
  });

  it("encodes with -fps_mode passthrough on a current ffmpeg", async () => {
    const { store } = await project();
    const run = fakeRunner();
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    await jobs.wait(jobs.start("hero", "v1").id);
    expect(run.calls.find((a) => a[0] !== "-version")).toContain("-fps_mode");
  });

  for (const duration of [null, 0]) {
    it(`with a ${duration === null ? "null" : "0"} duration, progress stays at 0 until done`, async () => {
      const { store } = await project({ duration });
      const events = listen(store);
      const nothingKnown = async (abs: string): Promise<Probe> => (/_proxy(-\w+)?\.mp4$/.test(abs) ? PROXY : { ...ORIGINAL, duration });
      const run = fakeRunner({ steps: [500_000, 1_000_000, 1_500_000] });
      const jobs = new ProxyJobs(store, { run, probe: nothingKnown, available: async () => true });
      await jobs.wait(jobs.start("hero", "v1").id);
      expect(events.map((e) => [e.state, e.pct])).toEqual([["running", 0], ["done", 100]]);
    });
  }

  it("refuses a hand-edited id that would put a file outside proxies/", async () => {
    const { root, store } = await project();
    await store.update("project", (p) => {
      p.videos.push({ id: "../x", name: "Escape", lockedVersion: null, versions: [{ ...p.videos[0].versions[0] }] });
    });
    const run = fakeRunner();
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const end = await jobs.wait(jobs.start("../x", "v1").id);
    expect(end).toMatchObject({ state: "failed", reason: "Rushes can't name a proxy for this cut" });
    expect(run.calls.filter((a) => a[0] !== "-version")).toEqual([]);
    expect((await readdir(root)).filter((n) => n.includes("proxy"))).toEqual([]);
    expect(await exists(join(root, "proxies"))).toBe(false);
  });

  it("records the proxy only after the file is renamed into place", async () => {
    const { root, store } = await project();
    const seen: { final: boolean; partial: boolean }[] = [];
    store.on("change", () => {
      // Checked synchronously at the moment project.json is written.
      seen.push({
        final: existsSync(join(root, "proxies", "hero_v1_proxy-1080l.mp4")),
        partial: existsSync(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4")),
      });
    });
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: fakeProbe, available: async () => true });
    await jobs.wait(jobs.start("hero", "v1").id);
    expect(seen).toEqual([{ final: true, partial: false }]);
  });

  it("a cancel that lands while the proxy is being recorded returns done and kills nothing", async () => {
    const { root, store } = await project();
    let signal: AbortSignal | undefined;
    const base = fakeRunner();
    const run = (async (args, o) => {
      if (args[0] !== "-version") signal = o?.signal;
      return base(args, o);
    }) as FfmpegRunner;
    let jobs!: ProxyJobs;
    let jobId = "";
    let cancelling: Promise<unknown> | undefined;
    const probe = async (abs: string) => {
      // The probe of the finished file runs inside the commit: cancel right there.
      if (/_proxy(-\w+)?\.mp4$/.test(abs) && !cancelling) cancelling = jobs.cancel(jobId);
      return fakeProbe(abs);
    };
    jobs = new ProxyJobs(store, { run, probe, available: async () => true });
    jobId = jobs.start("hero", "v1").id;
    const end = await jobs.wait(jobId);
    expect(cancelling).toBeDefined();
    expect(await cancelling).toMatchObject({ state: "done" });
    expect(end.state).toBe("done");
    expect(signal?.aborted).toBe(false);
    expect((await store.read("project")).videos[0].versions[0].proxies["1080l"]?.file).toBe("proxies/hero_v1_proxy-1080l.mp4");
    expect(await exists(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
  });

  it("when recording fails after the rename, a first proxy's file is removed", async () => {
    const { root, store } = await project();
    const real = store.update.bind(store);
    store.update = (async (k: any, fn: any, rev?: number) => {
      if (k === "project") throw new Error("disk full");
      return real(k, fn, rev);
    }) as typeof store.update;
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: fakeProbe, available: async () => true });
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end).toMatchObject({ state: "failed", reason: "Couldn't record the proxy: disk full" });
    expect(await readdir(join(root, "proxies"))).toEqual([]);
  });

  it("when recording a re-render fails after the rename, the file the record points at is kept", async () => {
    const { root, store } = await project();
    const jobs = new ProxyJobs(store, { run: fakeRunner(), probe: fakeProbe, available: async () => true });
    await jobs.wait(jobs.start("hero", "v1").id);
    const before = (await store.read("project")).videos[0].versions[0].proxies["1080l"];
    expect(before?.file).toBe("proxies/hero_v1_proxy-1080l.mp4");

    const real = store.update.bind(store);
    store.update = (async (k: any, fn: any, rev?: number) => {
      if (k === "project") throw new Error("disk full");
      return real(k, fn, rev);
    }) as typeof store.update;
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end).toMatchObject({ state: "failed", reason: "Couldn't record the proxy: disk full" });
    expect(await readdir(join(root, "proxies"))).toEqual(["hero_v1_proxy-1080l.mp4"]);
    expect((await store.read("project")).videos[0].versions[0].proxies["1080l"]).toEqual(before);
  });

  it("once closing, start refuses a new job (503 closing) and the running one is cancelled", async () => {
    const { store } = await project();
    const jobs = new ProxyJobs(store, { run: fakeRunner({ gate: new Promise(() => undefined) }), probe: fakeProbe, available: async () => true });
    const running = jobs.start("hero", "v1");
    await jobs.close();
    expect(jobs.isClosing).toBe(true);
    expect(jobs.list()).toEqual([]);
    expect(() => jobs.start("hero", "v1")).toThrow(expect.objectContaining({ status: 503, code: "closing" }));
    await expect(jobs.cancel(running.id)).rejects.toMatchObject({ status: 404 });
  });

  it("dedupes identical frame extractions in flight", async () => {
    const { store } = await project();
    let frames = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const run: FfmpegRunner = async (args, o) => {
      if (args[0] === "-version") return { code: 0, stderr: "" };
      frames++;
      await held;
      o?.onStdout?.(Buffer.from("png bytes"));
      return { code: 0, stderr: "" };
    };
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const a = jobs.frame("/abs/hero.mov", 0.4);
    const b = jobs.frame("/abs/hero.mov", 0.4);
    const c = jobs.frame("/abs/hero.mov", 0.8);
    release();
    expect((await a)?.toString()).toBe("png bytes");
    expect(await b).toBe(await a);
    await c;
    expect(frames).toBe(2);
    // Once settled, the same frame runs again rather than being cached forever.
    await jobs.frame("/abs/hero.mov", 0.4);
    expect(frames).toBe(3);
  });
});

/** What the fake ffmpeg and ffprobe answer: 7.1 with libx264. */
const goodRun = async (_file: string, args: string[]) => ({ code: 0, out: args.includes("-encoders") ? " V....D libx264  H.264" : "ffmpeg version 7.1 Copyright" });
/** Lets the runner's one await (which ffmpeg to start) settle before a test acts on the child it started. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe("makeFfmpegRunner: the kill", () => {
  beforeEach(() => resetTools({ find: (t) => `/x/bin/${t}`, run: goodRun }));
  afterEach(() => resetTools());

  /** A child that ignores SIGTERM (or exits on it, with `exitOnTerm`) and records every signal. */
  function fakeChild(exitOnTerm = false) {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; exitCode: number | null; signalCode: string | null; signals: string[]; kill(s: string): boolean };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.signals = [];
    child.kill = (sig: string) => {
      child.signals.push(sig);
      if (sig === "SIGKILL" || exitOnTerm) {
        child.signalCode = sig;
        queueMicrotask(() => child.emit("close", null));
      }
      return true;
    };
    return child;
  }

  it("escalates to SIGKILL 2 s after a SIGTERM that's ignored", async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild();
      let spawned = 0;
      const spawner: Spawner = (cmd, args, opts) => {
        spawned++;
        expect(cmd).toBe("/x/bin/ffmpeg");
        expect(opts.env.LC_ALL).toBe("C");
        return child as unknown as ChildProcess;
      };
      const run = makeFfmpegRunner(spawner);
      const controller = new AbortController();
      const done = run(["-i", "x"], { signal: controller.signal });
      await settle();
      controller.abort();
      expect(child.signals).toEqual(["SIGTERM"]);
      vi.advanceTimersByTime(KILL_GRACE_MS - 1);
      expect(child.signals).toEqual(["SIGTERM"]);
      vi.advanceTimersByTime(1);
      expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(await done).toEqual({ code: 1, stderr: "" });
      expect(spawned).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't SIGKILL a child that exited on SIGTERM", async () => {
    vi.useFakeTimers();
    try {
      const child = fakeChild(true);
      const run = makeFfmpegRunner(() => child as unknown as ChildProcess);
      const controller = new AbortController();
      const done = run(["-i", "x"], { signal: controller.signal });
      await settle();
      controller.abort();
      await done;
      vi.advanceTimersByTime(KILL_GRACE_MS * 2);
      expect(child.signals).toEqual(["SIGTERM"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never spawns when the signal has already aborted", async () => {
    let spawned = 0;
    const run = makeFfmpegRunner(() => {
      spawned++;
      return fakeChild() as unknown as ChildProcess;
    });
    const controller = new AbortController();
    controller.abort();
    expect(await run(["-i", "x"], { signal: controller.signal })).toEqual({ code: 1, stderr: "" });
    expect(spawned).toBe(0);
  });

  it("the proxy runner starts the resolved ffmpeg, not the bare name", async () => {
    resetTools({ find: (t) => `/x/bin/${t}`, run: goodRun });
    const seen: string[] = [];
    const child = fakeChild();
    const done = makeFfmpegRunner(((cmd: string) => { seen.push(cmd); return child as unknown as ChildProcess; }) as Spawner)(["-version"]);
    await settle();
    child.emit("close", 0);
    await done;
    expect(seen).toEqual(["/x/bin/ffmpeg"]);
  });

  it("with no ffmpeg anywhere it still starts the bare name, so a missing one fails as it always has", async () => {
    resetTools({ find: () => null, base: await mkdtemp(join(tmpdir(), "rushes-noffmpeg-")) });
    const seen: string[] = [];
    const child = fakeChild();
    const done = makeFfmpegRunner(((cmd: string) => { seen.push(cmd); return child as unknown as ChildProcess; }) as Spawner)(["-version"]);
    await settle();
    child.emit("close", 1);
    await done;
    expect(seen).toEqual(["ffmpeg"]);
  });

  it("a desk that found no ffmpeg finds Rushes' own copy once it lands", async () => {
    const base = await mkdtemp(join(tmpdir(), "rushes-ownland-"));
    try {
      resetTools({ base, find: () => null, run: goodRun, platform: "darwin", arch: "arm64" });
      const { store } = await project();
      let landed = false;
      // The runner is ffmpeg itself: it can't run before its copy lands.
      const jobs = new ProxyJobs(store, { run: async () => ({ code: landed ? 0 : 1, stderr: "" }) });
      expect(await jobs.available()).toBe(false);
      landed = true;
      // Rushes' own copy lands: the ready marker is written last, as a real fetch does.
      const dir = ownDir(base);
      await mkdir(dir, { recursive: true });
      for (const t of ["ffmpeg", "ffprobe"]) await writeFile(ownPath(t as "ffmpeg", base, "darwin"), "x"); // as the resolver is told, on any runner
      await writeFile(join(dir, READY), "ok\n");
      expect(await jobs.available()).toBe(true);
    } finally {
      resetTools();
      await rm(base, { recursive: true, force: true });
    }
  });

  it("passes stdout through and resolves with the exit code", async () => {
    const child = fakeChild();
    const run = makeFfmpegRunner(() => child as unknown as ChildProcess);
    const chunks: string[] = [];
    const done = run(["-version"], { onStdout: (c) => chunks.push(c.toString()) });
    await settle();
    child.stdout.emit("data", Buffer.from("ffmpeg version 4.4"));
    child.stderr.emit("data", Buffer.from("warning"));
    child.emit("close", 0);
    expect(await done).toEqual({ code: 0, stderr: "warning" });
    expect(chunks).toEqual(["ffmpeg version 4.4"]);
  });
});

describe("ProxyJobs.close stops frame extractions and probes in flight (Minor 12)", () => {
  it("aborts a frame extraction's ffmpeg and a background probe, so neither outlives the server", async () => {
    const { root, store } = await project();
    const signals: AbortSignal[] = [];
    const waitForAbort = (signal: AbortSignal | undefined) =>
      new Promise<void>((res) => {
        if (!signal) return;
        if (signal.aborted) res();
        signal.addEventListener("abort", () => res());
      });
    const run: FfmpegRunner = async (args, o = {}) => {
      if (args[0] === "-version") return { code: 0, stderr: "" };
      if (o.signal) signals.push(o.signal);
      await waitForAbort(o.signal);
      return { code: 255, stderr: "Exiting normally, received signal 15." };
    };
    const probe = async (_abs: string, signal?: AbortSignal): Promise<Probe> => {
      if (signal) signals.push(signal);
      await waitForAbort(signal);
      return { duration: null, fps: null, codec: null, width: null, height: null, pixFmt: null };
    };
    const jobs = new ProxyJobs(store, { run, probe, available: async () => true });
    const frame = jobs.frame(join(root, "renders", "hero.mov"), 1);
    const probed = jobs.probe(join(root, "renders", "hero.mov"));
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(signals.some((s) => s.aborted)).toBe(false);
    await jobs.close();
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(await frame).toBeNull();
    expect((await probed).duration).toBeNull();
  });

  it("a frame or probe asked for once the server is closing starts already stopped", async () => {
    const { root, store } = await project();
    let ran = 0;
    const run: FfmpegRunner = async (args, o = {}) => {
      if (args[0] === "-version") return { code: 0, stderr: "" };
      ran++;
      return o.signal?.aborted ? { code: 255, stderr: "" } : { code: 0, stderr: "" };
    };
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    await jobs.close();
    expect(await jobs.frame(join(root, "renders", "hero.mov"), 1)).toBeNull();
    expect(ran).toBe(0);
  });
});

describe("frame extraction reads local files only (review M3)", () => {
  it("restricts ffmpeg's input protocols to file, ahead of the input", () => {
    const args = frameArgs("/some/where/hero.mp4", 1.5);
    const at = args.indexOf("-protocol_whitelist");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]).toBe("file");
    expect(at).toBeLessThan(args.indexOf("-i"));
  });

  const hasFfmpeg = (() => {
    try {
      execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasFfmpeg)("still reads a frame of a normal render, as before", async () => {
    const { root } = await tmpProject("frames");
    const file = join(root, "hero.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
    const png = await extractFrame(makeFfmpegRunner(), file, 0.5);
    expect(png?.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  });

  // Final review I1: a "cut" that is really a playlist must never make ffmpeg read the files it names.
  it("restricts the input to the video containers, ahead of the input", () => {
    const args = frameArgs("/some/where/hero.mp4", 1.5);
    const at = args.indexOf("-format_whitelist");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]).toBe(VIDEO_FORMATS);
    expect(at).toBeLessThan(args.indexOf("-i"));
  });

  it.skipIf(!hasFfmpeg)("gives no frame from an ffconcat playlist or a GIF named .mp4, and still reads an AVI", async () => {
    const { root } = await tmpProject("frames");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "inner.mp4")]);
    await writeFile(join(root, "cat.mp4"), "ffconcat version 1.0\nfile inner.mp4\n");
    expect(await extractFrame(makeFfmpegRunner(), join(root, "cat.mp4"), 0.5)).toBeNull();
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10:duration=1", "-f", "gif", join(root, "gif.mp4")]);
    expect(await extractFrame(makeFfmpegRunner(), join(root, "gif.mp4"), 0.5)).toBeNull();
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=30:duration=1", "-c:v", "mpeg4", join(root, "a.avi")]);
    expect((await extractFrame(makeFfmpegRunner(), join(root, "a.avi"), 0.5))?.subarray(1, 4).toString()).toBe("PNG");
  });
});

describe("§36 presets, encoder and queue", () => {
  /** A project with `n` cuts of Hero, v1..vn, added a minute apart (v1 oldest). */
  async function many(n: number) {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(join(root, "renders", "hero.mov"), "original bytes");
    await store.update("project", (p) => {
      for (let i = 0; i < n; i++) addVersion(p, { video: "hero", file: "renders/hero.mov", duration: 2, fps: 25 }, new Date(Date.UTC(2026, 10, 26, 12, i)));
    });
    const versions = (await store.read("project")).videos[0].versions;
    return { root, store, versions };
  }

  it("each preset scales by the short edge, never up, with its own capped bitrate and 256 kbps audio", () => {
    const at = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
    // -maxrate is 90% of the stated peak (§36.3), so builds that overshoot it still land near the peak.
    for (const [preset, edge, avg, peak] of [["1080h", 1080, "10000k", "12600k"], ["1080l", 1080, "4000k", "4500k"], ["720h", 720, "3500k", "4050k"], ["720l", 720, "1500k", "1800k"]] as const) {
      const a = encodeArgs("/in/a.mov", "/out/b.mp4", null, preset);
      expect(at(a, "-vf")).toBe(scaleFilter(edge));
      expect(at(a, "-b:v")).toBe(avg);
      expect(at(a, "-maxrate")).toBe(peak);
      // Half a second of the peak (§36.3).
      expect(at(a, "-bufsize")).toBe(`${Number.parseInt(peak) / 2}k`);
      expect(at(a, "-b:a")).toBe("256k");
      expect(a).not.toContain("-crf");
    }
    // The filter: landscape caps the height, portrait and square cap the width, -2 keeps the shape; min() never upscales.
    expect(scaleFilter(720)).toBe("scale=w='if(gt(iw,ih),-2,trunc(min(720,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(720,ih)/2)*2,-2)'");
  });

  it("chooses libx264 unless VideoToolbox is listed and known to hold the peak, which none is today", () => {
    expect(VIDEOTOOLBOX_HONOURS_PEAK).toBe(false);
    expect(chooseEncoder(["libx264", "h264_videotoolbox"])).toBe("libx264");
    expect(chooseEncoder(["libx264", "h264_videotoolbox"], true)).toBe("h264_videotoolbox");
    expect(chooseEncoder(["libx264"], true)).toBe("libx264");
    const vt = encodeArgs("/in/a.mov", "/out/b.mp4", null, "1080l", "h264_videotoolbox");
    expect(vt.slice(vt.indexOf("-c:v"), vt.indexOf("-c:v") + 2)).toEqual(["-c:v", "h264_videotoolbox"]);
    expect(vt).not.toContain("veryfast");
    expect(parseEncoders(" V....D libx264              libx264 H.264\n V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)\n A....D aac   AAC\n ------\n")).toEqual(["libx264", "h264_videotoolbox", "aac"]);
  });

  it("never asks ffmpeg for its encoders while VideoToolbox can't be chosen", async () => {
    const { store } = await project();
    const run = fakeRunner();
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    expect(await jobs.encoder()).toBe("libx264");
    expect(run.calls.some((a) => a.includes("-encoders"))).toBe(false);
  });

  it("a VideoToolbox encode that fails is made again with libx264, once", async () => {
    const { store } = await project();
    const calls: string[][] = [];
    const run: FfmpegRunner = async (args) => {
      calls.push(args);
      if (args[0] === "-version") return { code: 0, stderr: "" };
      await writeFile(args[args.length - 1], "bytes");
      return args.includes("h264_videotoolbox") ? { code: 1, stderr: "Error: cannot create compression session" } : { code: 0, stderr: "" };
    };
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true, videotoolboxHonoursPeak: true, encoders: async () => ["libx264", "h264_videotoolbox"] });
    expect(await jobs.encoder()).toBe("h264_videotoolbox");
    const end = await jobs.wait(jobs.start("hero", "v1").id);
    expect(end.state).toBe("done");
    const encodes = calls.filter((a) => a[0] !== "-version").map((a) => a[a.indexOf("-c:v") + 1]);
    expect(encodes).toEqual(["h264_videotoolbox", "libx264"]);
  });

  it("runs one job at a time, newest cut first; the rest wait queued and say so", async () => {
    const { store, versions } = await many(3);
    const events = listen(store);
    const g = gate();
    const run = fakeRunner({ gate: g.promise });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const order: string[] = [];
    store.on("proxy", (e: ProxyEvent) => e.state === "running" && e.pct === 0 && order.push(e.version));
    // v1 first takes the free slot; then v2 and v3 queue, and v3 (newest) goes before v2.
    const [a, b, c] = versions.map((v) => jobs.start("hero", v.id, { addedAt: v.addedAt }));
    expect([a.state, b.state, c.state]).toEqual(["running", "queued", "queued"]);
    expect(jobs.list().map((j) => [j.version, j.state])).toEqual([["v1", "running"], ["v2", "queued"], ["v3", "queued"]]);
    expect(events.filter((e) => e.state === "queued").map((e) => e.version)).toEqual(["v2", "v3"]);
    const ends = [a, b, c].map((j) => jobs.wait(j.id));
    g.open();
    for (const end of await Promise.all(ends)) expect(end.state).toBe("done");
    expect(order).toEqual(["v1", "v3", "v2"]);
  });

  it("concurrency is an option: two at a time when asked", async () => {
    const { store, versions } = await many(3);
    const g = gate();
    const jobs = new ProxyJobs(store, { run: fakeRunner({ gate: g.promise }), probe: fakeProbe, available: async () => true, concurrency: 2 });
    const started = versions.map((v) => jobs.start("hero", v.id, { addedAt: v.addedAt }));
    expect(jobs.list().filter((j) => j.state === "running")).toHaveLength(2);
    const ends = started.map((j) => jobs.wait(j.id));
    g.open();
    await Promise.all(ends);
    expect(PROXY_CONCURRENCY).toBe(1);
  });

  it("a queued job is cancelled without spawning anything; asking the same cut at another quality is a job of its own (§37.4)", async () => {
    const { store, versions } = await many(2);
    const g = gate();
    const run = fakeRunner({ gate: g.promise });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const first = jobs.start("hero", "v1", { addedAt: versions[0].addedAt });
    const queued = jobs.start("hero", "v2", { addedAt: versions[1].addedAt });
    const other = jobs.start("hero", "v2", { preset: "720l", addedAt: versions[1].addedAt });
    expect(other.id).not.toBe(queued.id);
    expect(jobs.start("hero", "v2", { preset: "720l", addedAt: versions[1].addedAt }).id).toBe(other.id);
    expect(jobs.forCut("hero", "v2").map((j) => j.preset).sort()).toEqual(["1080l", "720l"]);
    expect((await jobs.cancel(queued.id)).state).toBe("cancelled");
    expect((await jobs.cancel(other.id)).state).toBe("cancelled");
    g.open();
    await jobs.wait(first.id);
    expect(run.calls.filter((a) => a[0] !== "-version")).toHaveLength(1);
    expect((await store.read("project")).videos[0].versions[1].proxies).toEqual({});
  });

  it("a second quality of a cut is made beside the first, and neither replaces the other (§37.3)", async () => {
    const { root, store } = await project();
    const run: FfmpegRunner = async (args) => {
      if (args[0] === "-version") return { code: 0, stderr: "" };
      await writeFile(args[args.length - 1], "bytes");
      return { code: 0, stderr: "" };
    };
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const a = jobs.start("hero", "v1", { preset: "1080l" });
    const b = jobs.start("hero", "v1", { preset: "720l" });
    expect(b.id).not.toBe(a.id);
    expect((await jobs.wait(a.id)).state).toBe("done");
    expect((await jobs.wait(b.id)).state).toBe("done");
    const proxies = (await store.read("project")).videos[0].versions[0].proxies;
    expect(proxies["1080l"]).toMatchObject({ file: "proxies/hero_v1_proxy-1080l.mp4", preset: "1080l" });
    expect(proxies["720l"]).toMatchObject({ file: "proxies/hero_v1_proxy-720l.mp4", preset: "720l" });
    expect((await readdir(join(root, "proxies"))).sort()).toEqual(["hero_v1_proxy-1080l.mp4", "hero_v1_proxy-720l.mp4"]);
  });

  it("within one cut the better quality is made first, whatever order they were asked in (§37.4)", async () => {
    const { store, versions } = await many(2);
    const g = gate();
    const run = fakeRunner({ gate: g.promise });
    const jobs = new ProxyJobs(store, { run, probe: fakeProbe, available: async () => true });
    const blocker = jobs.start("hero", "v1", { addedAt: versions[0].addedAt });
    const low = jobs.start("hero", "v2", { preset: "720l", addedAt: versions[1].addedAt });
    const high = jobs.start("hero", "v2", { preset: "1080h", addedAt: versions[1].addedAt });
    const order: string[] = [];
    for (const j of [low, high]) void jobs.wait(j.id).then((e) => order.push(e.preset));
    g.open();
    await Promise.all([blocker, low, high].map((j) => jobs.wait(j.id)));
    expect(order).toEqual(["1080h", "720l"]);
  });

  it("names a proxy by its preset, and still knows §19.5's name", () => {
    expect(proxyPath("hero", "v3", "720l")).toBe("proxies/hero_v3_proxy-720l.mp4");
    expect(partialPath("hero", "v3", "1080h")).toBe("proxies/hero_v3_proxy-1080h.partial.mp4");
    expect(proxyPath("hero", "v3")).toBe("proxies/hero_v3_proxy.mp4");
    for (const ok of ["proxies/hero_v3_proxy.mp4", "proxies/hero_v3_proxy-1080l.mp4", "proxies/hero-60s_v12_proxy-720h.mp4"]) expect(PROXY_PATH.test(ok)).toBe(true);
    for (const bad of ["proxies/hero_v3_proxy-4k.mp4", "renders/hero_v3_proxy-1080l.mp4", "proxies/../hero_v3_proxy-1080l.mp4"]) expect(PROXY_PATH.test(bad)).toBe(false);
  });
});

describe("Red, 4 Dec 2026: a pin and a drawing on the marked frame", () => {
  it("rings a pin, stamps a drawing's strokes as dots, and a bare box is still a box", async () => {
    const { markedFrameArgs, frameArgs } = await import("../../src/server/proxy.js");
    const vf = (args: string[]) => args[args.indexOf("-vf") + 1];
    expect(vf(markedFrameArgs("/a.mp4", 1, { box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }))).toBe(vf(markedFrameArgs("/a.mp4", 1, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 })));
    const pin = vf(markedFrameArgs("/a.mp4", 1, { box: null, pin: { x: 0.5, y: 0.25 }, drawing: null }));
    expect(pin).toBe("drawbox=x=iw*0.5000-w/2:y=ih*0.2500-h/2:w=ih/12:h=ih/12:color=0xff8a3d:t=max(2\\,ih/360),drawbox=x=iw*0.5000-w/2:y=ih*0.2500-h/2:w=max(4\\,ih/90):h=max(4\\,ih/90):color=0xff8a3d:t=fill");
    const drawn = vf(markedFrameArgs("/a.mp4", 1, { drawing: { strokes: [[[0, 0], [0.01, 0]]] } }));
    // 0 to 0.01 every 0.0025: five dots, each a filled orange square.
    expect(drawn.split(",drawbox").length).toBe(5);
    expect(drawn.startsWith("drawbox=x=iw*0.0000-w/2:y=ih*0.0000-h/2:w=max(3\\,ih/180)")).toBe(true);
    expect(markedFrameArgs("/a.mp4", 1, { box: null, pin: null, drawing: null })).toEqual(frameArgs("/a.mp4", 1));
  });

  it("never stamps more than the cap, however long the strokes", async () => {
    const { strokeDots, DRAWING_MAX_DOTS } = await import("../../src/server/proxy.js");
    const zigzag = Array.from({ length: 400 }, (_, i) => [i % 2, (i % 7) / 7] as [number, number]);
    const dots = strokeDots([zigzag, zigzag]);
    expect(dots.length).toBeLessThanOrEqual(DRAWING_MAX_DOTS);
    expect(dots.length).toBeGreaterThan(DRAWING_MAX_DOTS / 2);
    expect(strokeDots([[[0.4, 0.4]]])).toEqual([[0.4, 0.4]]);
  });

  it("draws each stroke in the colour it was drawn in, and an older drawing in the mark colour (Red, 4 Dec 2026)", async () => {
    const { markedFrameArgs, PEN_HEX } = await import("../../src/server/proxy.js");
    const vf = (args: string[]) => args[args.indexOf("-vf") + 1];
    const strokes: [number, number][][] = [[[0, 0], [0.01, 0]], [[0.5, 0.5], [0.51, 0.5]]];
    const dots = vf(markedFrameArgs("/a.mp4", 1, { drawing: { strokes, colors: ["green", "blue"] } })).split(",drawbox");
    // The first stroke's five dots green, then the second's all blue.
    const colour = dots.map((d) => (d.includes(`color=${PEN_HEX.green}:`) ? "g" : d.includes(`color=${PEN_HEX.blue}:`) ? "b" : "?")).join("");
    expect(colour).toMatch(/^g{5}b{5,6}$/);
    const old = vf(markedFrameArgs("/a.mp4", 1, { drawing: { strokes } })).split(",drawbox");
    expect(old.every((d) => d.includes("color=0xff8a3d:"))).toBe(true);
    expect(old).toHaveLength(dots.length);
  });
});

describe("§42.2 markedFrameArgs", () => {
  it("adds an orange drawbox at the box's fractions before the single frame, and is the plain frame with no box", async () => {
    const { frameArgs, markedFrameArgs } = await import("../../src/server/proxy.js");
    expect(markedFrameArgs("/a.mp4", 1.5, null)).toEqual(frameArgs("/a.mp4", 1.5));
    const args = markedFrameArgs("/a.mp4", 1.5, { x: 0.1, y: 0.2, w: 0.3, h: 1.4 });
    const vf = args[args.indexOf("-vf") + 1];
    expect(vf).toBe("drawbox=x=iw*0.1000:y=ih*0.2000:w=iw*0.3000:h=ih*1.0000:color=0xff8a3d:t=max(2\\,ih/360)");
    expect(args.indexOf("-vf")).toBeLessThan(args.indexOf("-frames:v"));
    expect(args.indexOf("-i")).toBeLessThan(args.indexOf("-vf"));
  });
});
