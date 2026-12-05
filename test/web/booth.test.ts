import { describe, expect, it } from "vitest";
import { bumpPace, clampSplit, encodeWav, followPos, isBluetooth, linesFrom, pacePos, startFor, stepLine, syncStartSample, takeSamples, wheelStepper, wordsAt } from "../../web/src/booth.js";

const lines = linesFrom([
  { start: 1, end: 5, current: "one two three four five six seven eight nine ten" },
  { start: 6, end: 9, current: "a b c d e f g h i j" },
  { start: 10, end: 14, current: "x y z w v u t s r q" },
]);

describe("the prompter's position", () => {
  it("counts each line's words", () => {
    expect(lines.map((l) => l.words)).toEqual([10, 10, 10]);
  });
  it("follows the cut: a line's start is its index, halfway is half a line on, capped short of the next", () => {
    expect(followPos(lines, 0)).toBe(0);
    expect(followPos(lines, 6)).toBe(1);
    expect(followPos(lines, 7.5)).toBeCloseTo(1.5);
    expect(followPos(lines, 9.5)).toBeCloseTo(1.98);
    expect(followPos(lines, 99)).toBeCloseTo(2.98);
  });
  it("goes at your pace by the words read", () => {
    expect(pacePos(lines, 0)).toBe(0);
    expect(pacePos(lines, 15)).toBeCloseTo(1.5);
    expect(wordsAt(lines, 1.5)).toBeCloseTo(15);
    expect(pacePos(lines, 999)).toBeLessThan(3);
  });
  it("is empty-safe", () => {
    expect(followPos([], 3)).toBe(0);
    expect(pacePos([], 3)).toBe(0);
  });
});

describe("a scroll notch moves one line", () => {
  it("goes back to the start of the line you're on when you're well into it", () => {
    expect(stepLine(lines, 15, -1)).toBe(10);
  });
  it("goes back a whole line near the start of one", () => {
    expect(stepLine(lines, 11, -1)).toBe(0);
  });
  it("skips ahead to the next line's start", () => {
    expect(stepLine(lines, 11, 1)).toBe(20);
  });
  it("never goes before the first line or past the last", () => {
    expect(stepLine(lines, 0, -1)).toBe(0);
    expect(stepLine(lines, 25, 1)).toBe(20);
  });
});

describe("wheelStepper", () => {
  it("steps once for a mouse notch", () => {
    const w = wheelStepper();
    expect(w(100, 0, 1000)).toBe(1);
  });
  it("adds up a trackpad's small steps to one line", () => {
    const w = wheelStepper();
    const got: number[] = [];
    for (let i = 0; i < 10; i++) got.push(w(6, 0, 1000 + i * 16));
    expect(got.filter((x) => x !== 0)).toEqual([1]);
  });
  it("steps at most once every 180 ms", () => {
    const w = wheelStepper();
    expect(w(-100, 0, 1000)).toBe(-1);
    expect(w(-100, 0, 1100)).toBe(0);
    expect(w(-100, 0, 1300)).toBe(-1);
  });
  it("reads line-mode deltas as 40 px a line", () => {
    const w = wheelStepper();
    expect(w(1, 1, 1000)).toBe(1);
  });
});

describe("recording", () => {
  it("starts 2 s before a chosen line, or at 0", () => {
    expect(startFor(lines, null)).toBe(0);
    expect(startFor(lines, 0)).toBe(0);
    expect(startFor(lines, 2)).toBe(8);
  });
  it("finds the sample of the sound made as the first frame showed, which reached the page a latency later", () => {
    expect(syncStartSample({ capturedAtCtx: 10, frameCtx: 13.5, latency: 0.01, rate: 48000 })).toBe(Math.round(3.51 * 48000));
    expect(syncStartSample({ capturedAtCtx: 10, frameCtx: 9, latency: 0.01, rate: 48000 })).toBe(0);
  });
  it("trims before the start and pads with silence up to the film position", () => {
    const rec = Float32Array.from([9, 9, 9, 1, 2, 3]);
    const out = takeSamples(rec, 10, 3, 2);
    expect(out.length).toBe(23);
    expect([...out.slice(0, 20)].every((x) => x === 0)).toBe(true);
    expect([...out.slice(20)]).toEqual([1, 2, 3]);
  });
  it("writes mono 24-bit WAV", () => {
    const wav = encodeWav(Float32Array.from([0, 1, -1, 2]), 48000);
    const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const str = (o: number) => String.fromCharCode(...wav.slice(o, o + 4));
    expect(str(0)).toBe("RIFF");
    expect(str(8)).toBe("WAVE");
    expect(dv.getUint16(22, true)).toBe(1);
    expect(dv.getUint32(24, true)).toBe(48000);
    expect(dv.getUint16(34, true)).toBe(24);
    expect(dv.getUint32(40, true)).toBe(12);
    expect(wav.length).toBe(44 + 12);
    const s = (i: number) => (wav[44 + i * 3] | (wav[45 + i * 3] << 8) | (wav[46 + i * 3] << 16)) << 8 >> 8;
    expect(s(0)).toBe(0);
    expect(s(1)).toBe(0x7fffff);
    expect(s(2)).toBe(-0x7fffff);
    expect(s(3)).toBe(0x7fffff);
  });
  it("knows a Bluetooth microphone by its name", () => {
    expect(isBluetooth("AirPods Pro")).toBe(true);
    expect(isBluetooth("Beats Studio Buds")).toBe(true);
    expect(isBluetooth("Jabra Hands-Free")).toBe(true);
    expect(isBluetooth("MacBook Pro Microphone")).toBe(false);
    expect(isBluetooth("Shure MV7+")).toBe(false);
  });
});

describe("limits", () => {
  it("keeps the divider between 30% and 70%", () => {
    expect(clampSplit(0.1)).toBe(0.3);
    expect(clampSplit(0.9)).toBe(0.7);
    expect(clampSplit(0.55)).toBe(0.55);
  });
  it("moves the pace in steps of 0.05 between 0.60 and 1.60", () => {
    expect(bumpPace(1, 0.05)).toBe(1.05);
    expect(bumpPace(0.6, -0.05)).toBe(0.6);
    expect(bumpPace(1.6, 0.05)).toBe(1.6);
  });
});
