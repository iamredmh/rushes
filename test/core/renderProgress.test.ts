import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { progressReader } from "../../src/core/renderProgress.js";
import { modulesPulledIn } from "../helpers/imports.js";

describe("progressReader", () => {
  test("a percentage, a count, and ffmpeg's time against its Duration", () => {
    const r = progressReader();
    expect(r.push("Rendering frames  68%\n")).toBe(0.68);
    expect(r.push("Rendered 120/300\r")).toBe(0.4);
    const f = progressReader();
    f.push("  Duration: 00:00:40.00, start: 0.000000, bitrate: 1 kb/s\n");
    expect(f.push("frame=  300 fps= 60 q=28.0 size=  1024kB time=00:00:10.00 bitrate= 838.9kbits/s speed=2x\r")).toBe(0.25);
  });
  test("a given duration wins over ffmpeg's Duration line", () => {
    const r = progressReader({ duration: 20 });
    r.push("Duration: 00:01:00.00\n");
    expect(r.push("time=00:00:05.00 ")).toBe(null);
    expect(r.push("\r")).toBe(0.25);
  });
  test("nonsense is not progress", () => {
    const r = progressReader();
    expect(r.push("CPU 250%\nfps 30000/1001\non 2/12/2026\ntime=N/A\n")).toBeNull();
    expect(r.latest()).toBeNull();
  });
  test("colour codes and a line split across chunks still read", () => {
    const r = progressReader();
    expect(r.push("\x1b[32m4")).toBeNull();
    expect(r.push("2%\x1b[0m\n")).toBe(0.42);
  });
  test("progress can go back down (a second pass starts over)", () => {
    const r = progressReader();
    expect(r.push("90%\n")).toBe(0.9);
    expect(r.push("10%\n")).toBe(0.1);
    expect(r.latest()).toBe(0.1);
  });
  test("pulls nothing into the web bundle", () => {
    expect(modulesPulledIn(readFileSync("src/core/renderProgress.ts", "utf8"))).toEqual([]);
  });
});
