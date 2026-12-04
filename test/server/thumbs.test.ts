import { describe, expect, it } from "vitest";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import type { Probe } from "../../src/core/media.js";
import { ProxyJobs, type FfmpegRunner } from "../../src/server/proxy.js";
import { ShotThumbs, THUMB_HEIGHT, thumbArgs, thumbTime } from "../../src/server/thumbs.js";

// Desk views, round 3: the shots' thumbnails on the Picture row.

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PROBE: Probe = { duration: 12, fps: 25, codec: "h264", width: 1920, height: 1080, pixFmt: "yuv420p" };

/** A stand-in ffmpeg that writes a JPEG and records each call's arguments. */
function fakeFfmpeg(calls: string[][]): FfmpegRunner {
  return async (args, o) => {
    calls.push(args);
    o?.onStdout?.(JPG);
    return { code: 0, stderr: "" };
  };
}

async function setup(available = true) {
  const { root, store } = await tmpProject("spring-launch");
  const calls: string[][] = [];
  const jobs = new ProxyJobs(store, { run: fakeFfmpeg(calls), probe: async () => PROBE, available: async () => available });
  const app = createApp(store, { proxyJobs: jobs });
  const call = (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: json === undefined ? headers : { ...headers, "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
  await mkdir(join(root, "renders"), { recursive: true });
  await writeFile(join(root, "renders", "hero.mp4"), "original");
  expect((await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" })).status).toBe(201);
  expect((await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Cliff", start: 4 }] })).status).toBe(200);
  return { root, call, calls };
}

describe("shot thumbnails", () => {
  it("are taken from the middle of the shot, on a frame, never past the cut's last frame", () => {
    expect(thumbTime(0, 4, 25, 12)).toBe(2);
    expect(thumbTime(4, null, 25, null)).toBe(4.52);
    expect(thumbTime(4, 12, 25, 12)).toBe(8);
    expect(thumbTime(11.9, 12, 25, 11.96)).toBeCloseTo(11.92, 6);
    expect(thumbTime(1, 1.07, 25, 12)).toBeCloseTo(1.04, 6);
  });

  it("are small JPEGs read as frames are (local files, video containers only)", () => {
    const args = thumbArgs("/tmp/a.mp4", 2);
    expect(args).toContain("-protocol_whitelist");
    expect(args).toContain("-format_whitelist");
    expect(args.slice(args.indexOf("-vf"), args.indexOf("-vf") + 2)).toEqual(["-vf", `scale=-2:${THUMB_HEIGHT}`]);
    expect(args.slice(args.indexOf("-c:v"), args.indexOf("-c:v") + 2)).toEqual(["-c:v", "mjpeg"]);
    expect(args.at(-1)).toBe("pipe:1");
  });

  it("are made once, kept in .rushes/thumbs/, and answer If-None-Match with 304", async () => {
    const { root, call, calls } = await setup();
    const first = await call("GET", "/api/videos/hero/versions/v1/shots/2/thumb");
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await first.arrayBuffer())).toEqual(JPG);
    const tag = first.headers.get("etag")!;
    expect(tag).toMatch(/^"[0-9a-f]{16}"$/);
    const made = calls.filter((a) => a.includes("mjpeg"));
    expect(made).toHaveLength(1);
    // Shot 2 runs from 4 s to the cut's end (12 s): its middle is 8 s.
    expect(made[0][made[0].indexOf("-ss") + 1]).toBe("8.000000");
    expect(await readdir(join(root, ".rushes", "thumbs"))).toEqual([`hero_v1_2_${tag.slice(1, -1)}.jpg`]);

    const again = await call("GET", "/api/videos/hero/versions/v1/shots/2/thumb");
    expect(again.status).toBe(200);
    expect(calls.filter((a) => a.includes("mjpeg"))).toHaveLength(1);
    const same = await call("GET", "/api/videos/hero/versions/v1/shots/2/thumb", undefined, { "if-none-match": tag });
    expect(same.status).toBe(304);
  });

  it("a moved shot gets a new thumbnail and the old one is cleared away", async () => {
    const { root, call } = await setup();
    const before = (await call("GET", "/api/videos/hero/versions/v1/shots/2/thumb")).headers.get("etag");
    expect((await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Cliff", start: 6 }] })).status).toBe(200);
    const after = (await call("GET", "/api/videos/hero/versions/v1/shots/2/thumb")).headers.get("etag");
    expect(after).not.toBe(before);
    expect(await readdir(join(root, ".rushes", "thumbs"))).toEqual([`hero_v1_2_${after!.slice(1, -1)}.jpg`]);
  });

  it("say no_ffmpeg without ffmpeg, and 404 for a shot or file that isn't there", async () => {
    const off = await setup(false);
    const none = await off.call("GET", "/api/videos/hero/versions/v1/shots/1/thumb");
    expect(none.status).toBe(501);
    expect((await none.json()).error).toBe("no_ffmpeg");

    const { root, call } = await setup();
    expect((await call("GET", "/api/videos/hero/versions/v1/shots/9/thumb")).status).toBe(404);
    expect((await call("GET", "/api/videos/hero/versions/v1/shots/0/thumb")).status).toBe(400);
    expect((await call("GET", "/api/videos/hero/versions/v9/shots/1/thumb")).status).toBe(404);
    const { rm } = await import("node:fs/promises");
    await rm(join(root, "renders", "hero.mp4"));
    const gone = await call("GET", "/api/videos/hero/versions/v1/shots/1/thumb");
    expect(gone.status).toBe(404);
    expect((await gone.json()).error).toBe("missing_file");
  });

  it("make two at a time, and a shot asked for twice at once is made once", async () => {
    const { root } = await tmpProject("spring-launch");
    let running = 0;
    let most = 0;
    let made = 0;
    const run: FfmpegRunner = async (_args, o) => {
      running++;
      made++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 10));
      running--;
      o?.onStdout?.(JPG);
      return { code: 0, stderr: "" };
    };
    const thumbs = new ShotThumbs(root, { run, available: async () => true, tracked: (work) => work(new AbortController().signal) });
    await writeFile(join(root, "cut.mp4"), "x");
    const orig = join(root, "cut.mp4");
    const got = await Promise.all([1, 1, 2, 3, 4, 5].map((n) => thumbs.get("hero", "v1", n, orig, n)));
    expect(got.every((g) => g?.jpg.equals(JPG))).toBe(true);
    expect(made).toBe(5);
    expect(most).toBe(2);
  });
});
