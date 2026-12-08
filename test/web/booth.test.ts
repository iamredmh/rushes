import { describe, expect, it } from "vitest";
import {
  bumpPace, clampSplit, composeParts, fromBoxes, encodeWav, followPos, isBluetooth, joinParts, linesFrom, markStep, pacePos, parseBlock, sameBlocks, sampleAt, sectionStep, startFor, syncStartSample, takeSamples,
  timeAt, timeSections, toBlock, wheelStepper, wordsAt,
} from "../../web/src/booth.js";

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
  it("counts a seek that reads back a hair short of a section's start as that section", () => {
    expect(followPos(lines, 5.999999)).toBe(1);
    expect(followPos(lines, 9.999999)).toBe(2);
    // Further short than that is still the section before.
    expect(followPos(lines, 5.9)).toBeCloseTo(0.98);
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

describe("moving around the script", () => {
  it("turns a position back into film time", () => {
    expect(timeAt(lines, 0)).toBe(1);
    expect(timeAt(lines, 1.5)).toBeCloseTo(7.5);
    expect(timeAt([], 2)).toBe(0);
  });
  it("← goes to the start of the section once past a fifth of it, else the one before; → the next", () => {
    expect(sectionStep(2, 0.5, -1, 3)).toBe(2);
    expect(sectionStep(2, 0.1, -1, 3)).toBe(1);
    expect(sectionStep(0, 0, -1, 3)).toBe(0);
    expect(sectionStep(1, 0.9, 1, 3)).toBe(2);
    expect(sectionStep(2, 0, 1, 3)).toBe(2);
  });
  it("a notch moves one line on screen, back to its start first when partway in", () => {
    // Section 0 wraps onto three lines on screen, section 1 onto two.
    const marks = [0, 0.33, 0.66, 1, 1.5];
    expect(markStep(marks, 0.5, -1, 2)).toBe(0.33);
    expect(markStep(marks, 0.35, -1, 2)).toBe(0);
    expect(markStep(marks, 0.35, 1, 2)).toBe(0.66);
    expect(markStep(marks, 1.6, 1, 2)).toBe(1.5);
    expect(markStep(marks, 0, -1, 2)).toBe(0);
    expect(markStep([], 1, 1, 2)).toBe(0);
  });
});

describe("the prompter text as one block", () => {
  it("splits at blank lines, takes a [direction] line, and joins wrapped lines", () => {
    expect(parseBlock("[Warm]\nEvery film starts\nas a page.\n\n  \nThen you watch it.\r\n\r\n\n")).toEqual([
      { dir: "Warm", text: "Every film starts as a page." },
      { dir: "", text: "Then you watch it." },
    ]);
  });
  it("drops a direction with no words under it, and empty text", () => {
    expect(parseBlock("[Just a note]\n\nWords.")).toEqual([{ dir: "", text: "Words." }]);
    expect(parseBlock("   \n\n ")).toEqual([]);
  });
  it("round-trips through the editor", () => {
    const b = [{ dir: "Lift here", text: "Press send." }, { dir: "", text: "And it's done." }];
    expect(toBlock(b)).toBe("[Lift here]\nPress send.\n\nAnd it's done.");
    expect(sameBlocks(parseBlock(toBlock(b)), b)).toBe(true);
  });
  it("turns the editor's boxes into sections: a pasted block splits, empty boxes go, line breaks become spaces", () => {
    expect(
      fromBoxes([
        { dir: "Warm", text: "One\nline.\n\nTwo." },
        { dir: "", text: "   " },
        { dir: "", text: "[Lift]\nThree." },
      ]),
    ).toEqual([
      { dir: "Warm", text: "One line." },
      { dir: "", text: "Two." },
      { dir: "Lift", text: "Three." },
    ]);
  });
  it("reads a section's direction from the film's script", () => {
    expect(linesFrom([{ start: 0, end: 1, current: "Hi", direction: "Bright" }])[0].dir).toBe("Bright");
  });
});

describe("timing edited sections", () => {
  it("keeps the place of sections that match the film's script, and shares the gap out by words", () => {
    const t = timeSections([{ dir: "", text: lines[0].text }, { dir: "", text: "a new line of four" }, { dir: "", text: "and another one here plus" }, { dir: "", text: lines[2].text }], lines, 20);
    expect([t[0].start, t[0].end, t[3].start, t[3].end]).toEqual([1, 5, 10, 14]);
    expect(t[1].start).toBeCloseTo(5.4);
    expect(t[1].end).toBeLessThan(t[2].start);
    expect(t[2].end).toBeLessThanOrEqual(9.6);
  });
  it("spreads a script with nothing matching across the film", () => {
    const t = timeSections([{ dir: "", text: "one two" }, { dir: "", text: "three four" }], [], 10);
    expect(t[0].start).toBeCloseTo(0.4);
    expect(t[1].end).toBeLessThanOrEqual(9.6);
    expect(t[1].start).toBeGreaterThan(t[0].end);
  });
  it("keeps the order when a new section goes between two that sit close together, borrowing time from the one before", () => {
    const film = linesFrom([
      { start: 0.2, end: 1.2, current: "First." },
      { start: 1.4, end: 2.4, current: "Second." },
    ]);
    const t = timeSections([{ dir: "", text: "First." }, { dir: "", text: "A new one." }, { dir: "", text: "Second." }], film, 4);
    for (let i = 1; i < t.length; i++) {
      expect(t[i].start).toBeGreaterThan(t[i - 1].start);
      expect(t[i - 1].end).toBeLessThanOrEqual(t[i].start);
    }
    expect(t[0].start).toBe(0.2);
    expect(t[0].end).toBeLessThan(1.2);
    expect([t[2].start, t[2].end]).toEqual([1.4, 2.4]);
  });
  it("matches repeated words in order, so a section said twice keeps both places", () => {
    const film = linesFrom([
      { start: 1, end: 2, current: "Again." },
      { start: 5, end: 6, current: "Again." },
    ]);
    const t = timeSections([{ dir: "", text: "Again." }, { dir: "", text: "Again." }], film, 10);
    expect(t.map((s) => s.start)).toEqual([1, 5]);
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

describe("putting a take together", () => {
  it("places each part at its film time from 0:00, a later part replacing the stretch it re-reads", () => {
    const rate = 10;
    const out = composeParts(
      [
        { at: 1, keepFrom: 1, samples: new Float32Array(40).fill(0.1) },
        // Back a section mid-take: a 2 s run-up from 2 s, kept from 4 s.
        { at: 2, keepFrom: 4, samples: new Float32Array(30).fill(0.5) },
      ],
      rate,
    );
    expect(out.length).toBe(50);
    expect(out[5]).toBe(0);
    expect(out[15]).toBeCloseTo(0.1);
    // The run-up (2 s to 4 s) never cuts into the first part.
    expect(out[35]).toBeCloseTo(0.1);
    expect(out[45]).toBeCloseTo(0.5);
  });
  it("joins a script-only take's stretches, leaving the pauses out", () => {
    expect(Array.from(joinParts([new Float32Array([1, 2]), new Float32Array([3])]))).toEqual([1, 2, 3]);
  });
  it("finds the sample of a sound made at a moment on the audio clock", () => {
    expect(sampleAt({ capturedAtCtx: 1, ctx: 3, latency: 0.01, rate: 48000 })).toBe(96480);
    expect(sampleAt({ capturedAtCtx: 5, ctx: 3, latency: 0, rate: 48000 })).toBe(0);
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
