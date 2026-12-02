import { describe, expect, test } from "vitest";
import type { RenderRecord } from "../../src/core/renders.js";
import { chipLook, rendersForFilm, rowText } from "../../web/src/renders.js";

const now = Date.parse("2026-12-02T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function base(id: string, over: Partial<RenderRecord> = {}): RenderRecord {
  return {
    id, film: "launch", filmId: "f1", label: "render", expected: "v13",
    startedAt: iso(now - 60_000), updatedAt: iso(now - 1_000),
    progress: null, etaSec: null, firstProgress: null, reported: false,
    state: "running", endedAt: null, error: null, version: null, ...over,
  };
}
const running = (id: string, over: Partial<RenderRecord> = {}) => base(id, { reported: true, progress: 0.3, ...over });
const done = (id: string, endedAt: number, over: Partial<RenderRecord> = {}) =>
  base(id, { state: "done", endedAt: iso(endedAt), updatedAt: iso(endedAt), version: "v13", ...over });
const failed = (id: string, endedAt: number, over: Partial<RenderRecord> = {}) =>
  base(id, { state: "failed", endedAt: iso(endedAt), updatedAt: iso(endedAt), error: "ffmpeg died", ...over });
const silentFor = (min: number) => base("s", { startedAt: iso(now - min * 60_000), updatedAt: iso(now - min * 60_000) });
const stalledFor = (min: number) => running("t", { updatedAt: iso(now - min * 60_000) });

describe("chipLook", () => {
  test("the chip is blue while anything runs, and counts", () => {
    expect(chipLook([running("a"), running("b")], now, null)).toEqual({ tone: "busy", text: "Rendering 2", count: 2 });
    expect(chipLook([running("a")], now, null)?.text).toBe("Rendering");
  });
  test("green for 10 minutes after the last render ends, then gone", () => {
    expect(chipLook([done("a", now - 9 * 60_000)], now, null)?.tone).toBe("done");
    expect(chipLook([done("a", now - 9 * 60_000)], now, null)?.text).toBe("Rendered");
    expect(chipLook([done("a", now - 11 * 60_000)], now, null)).toBeNull();
  });
  test("red until the drop-down is opened, then the 10-minute rule", () => {
    expect(chipLook([failed("a", now - 30 * 60_000)], now, null)?.text).toBe("Render failed");
    expect(chipLook([failed("a", now - 30 * 60_000)], now, null)?.tone).toBe("over");
    expect(chipLook([failed("a", now - 30 * 60_000)], now, now - 1)).toBeNull();
    expect(chipLook([failed("a", now - 5 * 60_000)], now, now - 20 * 60_000)?.text).toBe("Render failed");
  });
  test("a failure seen long ago still shows if it ended after the look", () => {
    expect(chipLook([failed("a", now - 3 * 60_000)], now, now - 4 * 60_000)?.tone).toBe("over");
    expect(chipLook([failed("a", now - 3 * 60_000)], now, now)?.tone).toBe("over"); // seen, but inside the 10 minutes
  });
  test("running wins over an unseen failure; an unseen failure wins over a recent done", () => {
    expect(chipLook([failed("f", now - 60_000), running("r")], now, null)?.tone).toBe("busy");
    expect(chipLook([failed("f", now - 60_000), done("d", now - 30_000)], now, null)?.tone).toBe("over");
  });
  test("the newest end decides once failures are seen", () => {
    const seen = now;
    expect(chipLook([failed("f", now - 5 * 60_000), done("d", now - 2 * 60_000)], now, seen)?.tone).toBe("done");
    expect(chipLook([done("d", now - 5 * 60_000), failed("f", now - 2 * 60_000)], now, now - 2 * 60_000)?.text).toBe("Render failed");
  });
  test("a render that has gone quiet stops the spinner: an amber warning, its words for the tooltip", () => {
    expect(chipLook([stalledFor(12)], now, null)).toEqual({ tone: "warn", text: "No word from the render", count: 1 });
    const two = [stalledFor(12), running("u", { updatedAt: iso(now - 30 * 60_000) })];
    expect(chipLook(two, now, null)).toEqual({ tone: "warn", text: "No word from 2 renders", count: 2 });
  });
  test("one live render among quiet ones keeps the chip blue, counting them all", () => {
    expect(chipLook([stalledFor(12), running("a")], now, null)).toEqual({ tone: "busy", text: "Rendering 2", count: 2 });
    expect(chipLook([stalledFor(12), silentFor(40)], now, null)?.tone).toBe("busy");
  });
  test("nothing at all is no chip", () => {
    expect(chipLook([], now, null)).toBeNull();
  });
});

describe("rowText", () => {
  test("rows say what each render is doing", () => {
    expect(rowText({ ...running("a"), progress: 0.68, etaSec: 70, expected: "v13" }, now)).toEqual({ version: "v13", status: "about 1 min left", pct: 68 });
    expect(rowText(silentFor(3), now).status).toBe("rendering · 3 min");
    expect(rowText(stalledFor(12), now).status).toBe("no word for 12 min");
  });
  test("eta wording", () => {
    expect(rowText(running("a", { etaSec: 300 }), now).status).toBe("about 5 min left");
    expect(rowText(running("a", { etaSec: 40 }), now).status).toBe("under a minute left");
    expect(rowText(running("a", { etaSec: null }), now).status).toBe("");
  });
  test("a silent render has no percentage", () => {
    expect(rowText(silentFor(3), now).pct).toBeNull();
  });
  test("failed shows the error; done shows how long ago", () => {
    expect(rowText(failed("a", now - 60_000), now).status).toBe("ffmpeg died");
    expect(rowText(done("a", now - 4 * 60_000), now).status).toBe("✓ ready · 4 min ago");
    expect(rowText(done("a", now - 20_000), now).status).toBe("✓ ready · just now");
  });
  test("version is what it landed as, else what was expected", () => {
    expect(rowText(done("a", now, { version: "v14", expected: "v13" }), now).version).toBe("v14");
    expect(rowText(running("a", { expected: "v13" }), now).version).toBe("v13");
  });
});

describe("rendersForFilm", () => {
  const film = { id: "f1", name: "Launch" };
  test("the newest running render of the film", () => {
    const a = running("a", { startedAt: iso(now - 5 * 60_000) });
    const b = running("b", { startedAt: iso(now - 1 * 60_000) });
    const other = running("o", { filmId: "f2", startedAt: iso(now) });
    expect(rendersForFilm([a, b, other, done("d", now)], film)?.id).toBe("b");
  });
  test("null when none is running", () => {
    expect(rendersForFilm([done("d", now)], film)).toBeNull();
    expect(rendersForFilm([], film)).toBeNull();
  });
});
