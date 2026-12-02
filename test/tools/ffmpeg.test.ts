// §43.8: one resolver for ffmpeg and ffprobe. A good copy on the search path wins; otherwise Rushes fetches its own,
// pinned by SHA-256, into its cache folder. No test runs a real ffmpeg or reaches GitHub: find, run, download and the
// pinned digests are fakes (the fake download writes a gzip of a few known bytes, and the pins carry that file's digest).
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FFMPEG_ASSETS, FFMPEG_RELEASE, assetKey, assetUrl, defaultDownload, downloadCommand, downloadError, ensureFfmpeg, judge,
  needsFfmpegFetch, ownDir, ownPath, resetTools, resolveTool, toolPath, type Downloader, type ToolName, type ToolsEnv,
} from "../../src/tools/ffmpeg.js";
import { READY } from "../../src/tools/cache.js";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "rushes-ffmpeg-"));
});
afterEach(async () => {
  resetTools();
  await rm(tmp, { recursive: true, force: true });
});

const GZ = gzipSync(Buffer.from("not really ffmpeg, but a few known bytes"));
const SHA = createHash("sha256").update(GZ).digest("hex");
/** The real sizes (so the MB sum is the real one), with the fake file's digest. */
const fakeAssets = Object.fromEntries(
  Object.entries(FFMPEG_ASSETS).map(([k, v]) => [k, { ffmpeg: { sha256: SHA, bytes: v.ffmpeg.bytes }, ffprobe: { sha256: SHA, bytes: v.ffprobe.bytes } }]),
) as typeof FFMPEG_ASSETS;

type Answer = { version: string; encoders?: string } | "won't run";
/** What each copy says: Rushes' own (in the cache's tools folder, or the folder it's built in) or one on the search path. */
function fakeRun(table: { path?: Partial<Record<ToolName, Answer>>; own?: Partial<Record<ToolName, Answer>> }) {
  return vi.fn(async (file: string, args: string[]) => {
    const tool = basename(file).replace(/\.exe$/, "") as ToolName;
    const a = (file.includes(`${sep}tools${sep}`) ? table.own : table.path)?.[tool];
    if (!a || a === "won't run") return { code: null, out: `spawn ${file} ENOENT` };
    return { code: 0, out: args.includes("-encoders") ? (a.encoders ?? "") : a.version };
  });
}
const onPath = (...tools: ToolName[]) => (t: ToolName) => (tools.includes(t) ? `/fake/bin/${t}` : null);
const fakeDownload = (): Downloader & ReturnType<typeof vi.fn> => vi.fn(async (_url: string, dest: string) => writeFile(dest, GZ)) as never;
const OWN: Partial<Record<ToolName, Answer>> = {
  ffmpeg: { version: "ffmpeg version 6.1.1 Copyright (c) 2000-2023", encoders: " V....D libx264              libx264 H.264" },
  ffprobe: { version: "ffprobe version 6.1.1 Copyright (c) 2007-2023" },
};
const GOOD_71: Partial<Record<ToolName, Answer>> = {
  ffmpeg: { version: "ffmpeg version 7.1 Copyright", encoders: " V....D libx264  H.264" },
  ffprobe: { version: "ffprobe version 7.1 Copyright" },
};

function setup(o: Partial<ToolsEnv> = {}): void {
  resetTools({ base: tmp, platform: "darwin", arch: "arm64", env: { PATH: "/fake/bin" }, assets: fakeAssets, download: fakeDownload(), ...o });
}

describe("judge", () => {
  it("5.1 and newer with libx264 is good; older, without libx264, or not running is not", () => {
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 7.1 Copyright" }, " V....D libx264  H.264")).toEqual({ ok: true, version: "7.1", why: null });
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 4.4.2-0ubuntu0.22.04.1" }, " V....D libx264")).toMatchObject({ ok: false, why: "older than 5.1" });
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 6.1" }, " V....D libopenh264")).toMatchObject({ ok: false, why: "built without libx264" });
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version N-112345-gabc" }, null)).toMatchObject({ ok: true, version: null });
    expect(judge("ffprobe", { code: 0, out: "ffprobe version 6.1.1" }, null)).toEqual({ ok: true, version: "6.1", why: null });
    expect(judge("ffprobe", { code: null, out: "spawn ENOENT" }, null)).toMatchObject({ ok: false, why: "didn't run" });
  });

  it("5.0 is older, 5.1 isn't; a static build's suffix and an 'n' prefix are read", () => {
    expect(judge("ffprobe", { code: 0, out: "ffprobe version 5.0.3" }, null)).toMatchObject({ ok: false, why: "older than 5.1" });
    expect(judge("ffprobe", { code: 0, out: "ffprobe version 5.1" }, null)).toMatchObject({ ok: true, version: "5.1" });
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 7.0.2-static https://johnvansickle.com/ffmpeg/" }, "libx264")).toMatchObject({ ok: true, version: "7.0" });
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version n6.1.1" }, "libx264")).toMatchObject({ ok: true, version: "6.1" });
    expect(judge("ffmpeg", { code: 1, out: "dyld: Library not loaded" }, null)).toMatchObject({ ok: false, why: "didn't run" });
    // libx264rgb alone is not libx264.
    expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 6.1" }, " V....D libx264rgb")).toMatchObject({ ok: false, why: "built without libx264" });
  });
});

describe("resolveTool", () => {
  it("a good copy on the search path wins and nothing is fetched", async () => {
    const run = fakeRun({ path: GOOD_71 });
    setup({ find: onPath("ffmpeg", "ffprobe"), run });
    const infos = await ensureFfmpeg();
    expect(infos.map((i) => [i.tool, i.source, i.path, i.version])).toEqual([
      ["ffmpeg", "path", "/fake/bin/ffmpeg", "7.1"],
      ["ffprobe", "path", "/fake/bin/ffprobe", "7.1"],
    ]);
    expect(await toolPath("ffmpeg")).toBe("/fake/bin/ffmpeg");
    expect(await needsFfmpegFetch()).toEqual({ needed: false, mb: 39 });
    // The search path's verdict is worked out once per process.
    expect(run.mock.calls.filter(([f, a]) => f === "/fake/bin/ffmpeg" && a.includes("-version"))).toHaveLength(1);
  });

  it("an ffmpeg without libx264 on the search path: Rushes' own ffmpeg is used, the good ffprobe beside it still is", async () => {
    const download = fakeDownload();
    setup({
      find: onPath("ffmpeg", "ffprobe"),
      run: fakeRun({ path: { ffmpeg: { version: "ffmpeg version 6.1", encoders: " V....D libopenh264" }, ffprobe: { version: "ffprobe version 6.1" } }, own: OWN }),
      download,
    });
    expect(await needsFfmpegFetch()).toEqual({ needed: true, mb: 39 });
    const started: number[] = [];
    await ensureFfmpeg({ onStart: (mb) => started.push(mb) });
    expect(started).toEqual([39]);
    expect(await resolveTool("ffmpeg")).toMatchObject({
      source: "rushes", path: join(ownDir(tmp), "ffmpeg"), version: "6.1", pathProblem: "built without libx264", own: { state: "ready" },
    });
    expect(await resolveTool("ffprobe")).toMatchObject({ source: "path", path: "/fake/bin/ffprobe", own: { state: "ready" } });
    expect(download.mock.calls.map(([url]) => url)).toEqual([assetUrl("ffmpeg", "darwin-arm64"), assetUrl("ffprobe", "darwin-arm64")]);
    // The pair, unzipped, runnable, with the ready mark naming the release, and nothing else.
    expect(readdirSync(ownDir(tmp)).sort()).toEqual([READY, "ffmpeg", "ffprobe"]);
    expect(await readFile(join(ownDir(tmp), "ffmpeg"), "utf8")).toBe("not really ffmpeg, but a few known bytes");
    expect(await readFile(join(ownDir(tmp), READY), "utf8")).toBe(`${FFMPEG_RELEASE}\n`);
    expect(readdirSync(join(tmp, "tools"))).toEqual([`ffmpeg-${FFMPEG_RELEASE}`]);
  });

  it("a copy of its own from an earlier fetch is found without fetching again", async () => {
    setup({ find: onPath(), run: fakeRun({ own: OWN }) });
    await ensureFfmpeg();
    const download = fakeDownload();
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    expect(await resolveTool("ffprobe")).toMatchObject({ source: "rushes", version: "6.1", pathProblem: null, own: { state: "ready" } });
    await ensureFfmpeg();
    expect(download).not.toHaveBeenCalled();
  });

  it("a ready own folder whose ffmpeg has gone is fetched again, once, with the one-time line once", async () => {
    setup({ find: onPath(), run: fakeRun({ own: OWN }) });
    await ensureFfmpeg();
    await rm(join(ownDir(tmp), "ffmpeg"));
    // A later process: the folder is still marked ready.
    const download = fakeDownload();
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    expect(await needsFfmpegFetch()).toEqual({ needed: true, mb: 39 });
    const started: number[] = [];
    const infos = await ensureFfmpeg({ onStart: (mb) => started.push(mb) });
    expect(infos.map((i) => i.source)).toEqual(["rushes", "rushes"]);
    expect(started).toEqual([39]);
    expect(download).toHaveBeenCalledTimes(2);
    expect(readdirSync(ownDir(tmp)).sort()).toEqual([READY, "ffmpeg", "ffprobe"]);
  });

  it("a ready own folder whose ffmpeg won't run is fetched again", async () => {
    const good = "not really ffmpeg, but a few known bytes";
    // Rushes' own copies run only when they hold what the download holds.
    const run = vi.fn(async (file: string, args: string[]) => {
      if ((await readFile(file, "utf8").catch(() => null)) !== good) return { code: null, out: `spawn ${file} EACCES` };
      const a = OWN[basename(file) as ToolName] as { version: string; encoders?: string };
      return { code: 0, out: args.includes("-encoders") ? (a.encoders ?? "") : a.version };
    });
    setup({ find: onPath(), run });
    await ensureFfmpeg();
    await writeFile(join(ownDir(tmp), "ffmpeg"), "broken");
    const download = fakeDownload();
    setup({ find: onPath(), run, download });
    expect(await resolveTool("ffmpeg")).toMatchObject({ source: null, own: { state: "failed" } });
    const infos = await ensureFfmpeg();
    expect(infos.map((i) => i.source)).toEqual(["rushes", "rushes"]);
    expect(download).toHaveBeenCalledTimes(2);
    expect(await readFile(join(ownDir(tmp), "ffmpeg"), "utf8")).toBe(good);
  });

  it("still bad after the one fetch again: no second fetch, no one-time line, and the error names the folder to delete", async () => {
    setup({ find: onPath(), run: fakeRun({ own: OWN }) });
    await ensureFfmpeg();
    await rm(join(ownDir(tmp), "ffmpeg"));
    const download = fakeDownload();
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    await ensureFfmpeg(); // fetched again, once
    await rm(join(ownDir(tmp), "ffmpeg")); // and gone again, in the same process
    const started: number[] = [];
    const words = `Rushes' own ffmpeg in ${ownDir(tmp)} is missing. Delete that folder and Rushes will fetch it again`;
    await expect(ensureFfmpeg({ onStart: (mb) => started.push(mb) })).rejects.toThrow(words);
    await expect(ensureFfmpeg({ onStart: (mb) => started.push(mb) })).rejects.toThrow(words);
    expect(started).toEqual([]);
    expect(download).toHaveBeenCalledTimes(2);
    expect(await needsFfmpegFetch()).toEqual({ needed: false, mb: 39 });
    expect((await resolveTool("ffmpeg")).own).toEqual({ state: "failed", error: words });
  });

  it("a download whose SHA-256 doesn't match is thrown away, and nothing is kept", async () => {
    const wrong = Object.fromEntries(
      Object.entries(fakeAssets).map(([k, v]) => [k, { ...v, ffprobe: { ...v.ffprobe, sha256: "0".repeat(64) } }]),
    ) as typeof FFMPEG_ASSETS;
    setup({ find: onPath(), run: fakeRun({ own: OWN }), assets: wrong });
    await expect(ensureFfmpeg()).rejects.toThrow("didn't match");
    expect(existsSync(ownDir(tmp))).toBe(false);
    expect(readdirSync(join(tmp, "tools")).filter((n) => n.includes(".tmp-"))).toEqual([]);
    expect(readdirSync(join(tmp, "tools")).filter((n) => n.endsWith(".lock"))).toEqual([]);
    expect((await resolveTool("ffmpeg")).own).toMatchObject({ state: "failed", error: expect.stringContaining("didn't match") });
  });

  it("a download that dies halfway leaves no ready copy, and the next call fetches again", async () => {
    let calls = 0;
    const download = vi.fn(async (_url: string, dest: string) => {
      calls++;
      if (calls === 2) {
        await writeFile(dest, GZ.subarray(0, GZ.length >> 1));
        throw new Error("Couldn't download ffmpeg: The connection to github.com failed. Or install ffmpeg 5.1 or newer yourself.");
      }
      await writeFile(dest, GZ);
    });
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    await expect(ensureFfmpeg()).rejects.toThrow("The connection to github.com failed");
    expect(existsSync(ownDir(tmp))).toBe(false);
    expect(await toolPath("ffmpeg")).toBeNull();
    expect((await resolveTool("ffmpeg")).own.state).toBe("failed");
    const infos = await ensureFfmpeg();
    expect(infos.map((i) => i.source)).toEqual(["rushes", "rushes"]);
    expect(download).toHaveBeenCalledTimes(4);
  });

  it("a fetched copy that fails the same bar is not kept", async () => {
    setup({ find: onPath(), run: fakeRun({ own: { ...OWN, ffmpeg: { version: "ffmpeg version 6.1.1", encoders: " V....D libopenh264" } } }) });
    await expect(ensureFfmpeg()).rejects.toThrow("Rushes' own ffmpeg for darwin-arm64 built without libx264");
    expect(existsSync(ownDir(tmp))).toBe(false);
  });

  it("two callers at once fetch once", async () => {
    const download = fakeDownload();
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    const [a, b] = await Promise.all([ensureFfmpeg(), ensureFfmpeg()]);
    expect(a).toEqual(b);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("both downloads share one deadline, so the whole fetch ends within FETCH_MS, never two lots of it", async () => {
    const signals: AbortSignal[] = [];
    const download = vi.fn(async (_url: string, dest: string, signal: AbortSignal) => {
      signals.push(signal);
      await writeFile(dest, GZ);
    });
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download });
    await ensureFfmpeg();
    expect(signals).toHaveLength(2);
    expect(signals[1]).toBe(signals[0]);
    expect(signals[0].aborted).toBe(false);
  });

  it("reports fetching while the fetch runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setup({ find: onPath(), run: fakeRun({ own: OWN }), download: vi.fn(async (_u: string, dest: string) => { await gate; await writeFile(dest, GZ); }) });
    const job = ensureFfmpeg();
    await vi.waitFor(async () => expect((await resolveTool("ffmpeg")).own.state).toBe("fetching"));
    release();
    await job;
    expect((await resolveTool("ffmpeg")).own.state).toBe("ready");
  });

  it("no copy of its own for an unlisted platform: unsupported, never fetched", async () => {
    const download = fakeDownload();
    setup({ platform: "freebsd", arch: "x64", find: onPath(), run: fakeRun({}), download });
    expect((await resolveTool("ffmpeg")).own.state).toBe("unsupported");
    expect(await needsFfmpegFetch()).toEqual({ needed: false, mb: 0 });
    await expect(ensureFfmpeg()).rejects.toThrow(/install ffmpeg 5\.1 or newer yourself/);
    expect(download).not.toHaveBeenCalled();
    expect(assetKey("win32", "arm64")).toBe("win32-x64");
    expect(assetKey("darwin", "x64")).toBe("darwin-x64");
    expect(assetKey("linux", "ia32")).toBeNull();
  });

  it("the search path is the PATH of the env it's given, not the wider list Send to AI searches", async () => {
    const bin = join(tmp, "bin");
    await mkdir(bin);
    const exe = process.platform === "win32" ? ".exe" : "";
    for (const t of ["ffmpeg", "ffprobe"]) {
      await writeFile(join(bin, t + exe), "");
      await chmod(join(bin, t + exe), 0o755);
    }
    // No find given: the default looks on env.PATH only.
    resetTools({ base: join(tmp, "cache"), platform: process.platform, arch: process.arch, env: { PATH: bin }, run: fakeRun({ path: GOOD_71 }) });
    expect(await resolveTool("ffmpeg")).toMatchObject({ source: "path", path: join(bin, "ffmpeg" + exe) });
    resetTools({ base: join(tmp, "cache"), platform: process.platform, arch: process.arch, env: { PATH: join(tmp, "nothing-here") }, run: fakeRun({}) });
    expect(await resolveTool("ffmpeg")).toMatchObject({ source: null, path: null, pathProblem: null, own: { state: "missing" } });
  });
});

describe("paths and pins", () => {
  it("ownPath keeps a Windows cache folder with spaces whole, and adds .exe", () => {
    expect(ownPath("ffmpeg", "C:\\Users\\Jane Doe\\AppData\\Local\\rushes\\Cache", "win32")).toBe("C:\\Users\\Jane Doe\\AppData\\Local\\rushes\\Cache\\tools\\ffmpeg-b6.1.1\\ffmpeg.exe");
    expect(ownPath("ffprobe", "/home/jane doe/.cache/rushes", "linux")).toBe("/home/jane doe/.cache/rushes/tools/ffmpeg-b6.1.1/ffprobe");
  });

  it("asset URLs name the pinned release", () => {
    expect(assetUrl("ffprobe", "win32-x64")).toBe("https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-win32-x64.gz");
    for (const v of Object.values(FFMPEG_ASSETS)) for (const a of Object.values(v)) expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the download", () => {
  it("the download goes through the proxy when one is set and Node can", () => {
    const flags = new Set(["--use-env-proxy"]);
    expect(downloadCommand("https://x/y.gz", "/t/y.gz", { HTTPS_PROXY: "http://proxy:8080" }, flags).args.slice(0, 2)).toEqual(["--use-env-proxy", "--input-type=module"]);
    expect(downloadCommand("https://x/y.gz", "/t/y.gz", {}, flags).args[0]).toBe("--input-type=module");
    expect(downloadCommand("https://x/y.gz", "/t/y.gz", { http_proxy: "http://p:1" }, new Set()).args[0]).toBe("--input-type=module");
    expect(downloadCommand("https://x/y.gz", "/t/y.gz", {}, flags).args.slice(-2)).toEqual(["https://x/y.gz", "/t/y.gz"]);
    expect(downloadError("TypeError: fetch failed ECONNREFUSED", { HTTPS_PROXY: "http://p:1" }, new Set(), "v22.12.0"))
      .toBe("The connection to github.com failed (this Node can't use HTTPS_PROXY: Node 22.21 or newer can). Or install ffmpeg 5.1 or newer yourself.");
  });

  it("says what went wrong in plain words", () => {
    const none = new Set<string>();
    expect(downloadError("getaddrinfo ENOTFOUND github.com", {}, none, "v22.23.4")).toBe("Couldn't reach github.com: check the internet connection. Or install ffmpeg 5.1 or newer yourself.");
    expect(downloadError("HTTP 404\n", {}, none, "v22.23.4")).toBe("GitHub answered 404. Or install ffmpeg 5.1 or newer yourself.");
    expect(downloadError("first\nsomething odd happened.\n", {}, none, "v22.23.4")).toBe("something odd happened. Or install ffmpeg 5.1 or newer yourself.");
    // A proxy Node could use is not blamed on Node.
    expect(downloadError("ECONNRESET", { HTTPS_PROXY: "http://p:1" }, new Set(["--use-env-proxy"]), "v22.23.4")).toBe("The connection to github.com failed. Or install ffmpeg 5.1 or newer yourself.");
  });

  describe("defaultDownload, against a server on this computer", () => {
    let server: Server;
    let origin: string;
    beforeEach(async () => {
      server = createServer((req, res) => {
        if (req.url === "/moved") return void res.writeHead(302, { location: "/ok" }).end();
        if (req.url === "/ok") return void res.writeHead(200).end(GZ);
        res.writeHead(404).end();
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address();
      origin = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    });
    afterEach(async () => new Promise<void>((r) => server.close(() => r())));

    it("follows a redirect and writes the body; a 404 says what GitHub answered", async () => {
      const dest = join(tmp, "dir with space", "x.gz");
      await mkdir(join(tmp, "dir with space"));
      await defaultDownload(`${origin}/moved`, dest, new AbortController().signal);
      expect(createHash("sha256").update(await readFile(dest)).digest("hex")).toBe(SHA);
      await expect(defaultDownload(`${origin}/missing`, join(tmp, "y.gz"), new AbortController().signal)).rejects.toThrow(
        "Couldn't download ffmpeg: GitHub answered 404. Or install ffmpeg 5.1 or newer yourself.",
      );
    });

    it("a server that isn't there is a failed connection, in plain words", async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await expect(defaultDownload(`${origin}/ok`, join(tmp, "z.gz"), new AbortController().signal)).rejects.toThrow(
        /^Couldn't download ffmpeg: The connection to github\.com failed.*\. Or install ffmpeg 5\.1 or newer yourself\.$/,
      );
      server = createServer().listen(0, "127.0.0.1");
    });

    it("a deadline that has already passed starts nothing and says so", async () => {
      const dest = join(tmp, "never.gz");
      await expect(defaultDownload(`${origin}/ok`, dest, AbortSignal.abort())).rejects.toThrow(
        /^Couldn't download ffmpeg: The connection to github\.com failed.*\. Or install ffmpeg 5\.1 or newer yourself\.$/,
      );
      expect(existsSync(dest)).toBe(false);
    });
  });
});
