import { describe, expect, it } from "vitest";
import {
  KEEP_ENDED_MS,
  RENDERS_MAX,
  landCut,
  matchesFilm,
  renderLook,
  reportRender,
  startRender,
  sweep,
  type RenderRecord,
  type RendersFile,
} from "../../src/core/renders.js";

const t0 = new Date("2026-12-02T10:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);
const HOUR = 3_600_000;

function start(f: RendersFile, id: string, film = "f1", filmId: string | null = "f1", versions: string[] = ["v1", "v12"], now = t0) {
  return startRender(f, { id, film, filmId, label: id, versions }, now);
}

/** Two running renders on f1: a (v13), b (v14). */
function twoRunning(): RendersFile {
  const f: RendersFile = { renders: [] };
  start(f, "a");
  start(f, "b");
  return f;
}

function record(over: Partial<RenderRecord>): RenderRecord {
  return {
    id: "x", film: "f1", filmId: "f1", label: "x", expected: "v1",
    startedAt: t0.toISOString(), updatedAt: t0.toISOString(), progress: null, etaSec: null,
    firstProgress: null, reported: false, state: "running", endedAt: null, error: null, version: null,
    ...over,
  };
}

describe("renders", () => {
  it("expected is the film's next version, counting renders already running", () => {
    const f: RendersFile = { renders: [] };
    expect(start(f, "a").expected).toBe("v13");
    expect(start(f, "b").expected).toBe("v14");
    expect(startRender(f, { id: "c", film: "New film", filmId: null, label: "first", versions: [] }, t0).expected).toBe("v1");
    expect(f.renders.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(f.renders[0]).toMatchObject({ state: "running", progress: null, reported: false, startedAt: t0.toISOString() });
  });

  it("a cut with no render id ends the film's oldest running render; the other keeps its expected", () => {
    const f = twoRunning();
    expect(landCut(f, { id: "f1", name: "App Store" }, "v13", undefined, at(60_000))?.id).toBe("a");
    expect(f.renders.find((r) => r.id === "a")).toMatchObject({ state: "done", version: "v13" });
    expect(f.renders.find((r) => r.id === "b")).toMatchObject({ state: "running", expected: "v14" });
  });

  it("a cut with a render id ends that one; a film's first cut ends the record named after it and sets filmId", () => {
    const f = twoRunning();
    expect(landCut(f, { id: "f1", name: "App Store" }, "v14", "b", at(1))?.id).toBe("b");
    expect(f.renders.find((r) => r.id === "a")?.state).toBe("running");
    startRender(f, { id: "c", film: "New film", filmId: null, label: "first", versions: [] }, t0);
    expect(landCut(f, { id: "new-film", name: "New film" }, "v1", undefined, at(1))).toMatchObject({ id: "c", filmId: "new-film", state: "done" });
    expect(landCut(f, { id: "zzz", name: "Nothing running" }, "v1", undefined, at(2))).toBeNull();
  });

  it("matchesFilm: by filmId, or by id, name or slug of the name when filmId is unknown", () => {
    const film = { id: "new-film", name: "New Film!" };
    expect(matchesFilm(record({ filmId: "new-film", film: "whatever" }), film)).toBe(true);
    expect(matchesFilm(record({ filmId: "other", film: "new-film" }), film)).toBe(false);
    for (const given of ["new-film", "New Film!", "New-Film"]) {
      expect(matchesFilm(record({ filmId: null, film: given }), film)).toBe(given !== "New-Film");
    }
    expect(matchesFilm(record({ filmId: null, film: "new film" }), film)).toBe(false);
  });

  it("a report on an ended render changes nothing", () => {
    const f = twoRunning();
    landCut(f, { id: "f1", name: "App Store" }, "v13", undefined, at(1));
    expect(reportRender(f, "a", { progress: 0.5 }, at(2))).toMatchObject({ changed: false });
    expect(f.renders[0].progress).toBeNull();
    expect(reportRender(f, "zz", { progress: 0.5 }, at(2))).toBeNull();
  });

  it("a progress report after a failure changes nothing: the render stays failed with its last progress", () => {
    const f = twoRunning();
    reportRender(f, "b", { progress: 0.4 }, at(0));
    reportRender(f, "b", { state: "failed", error: "The render was stopped" }, at(1));
    const before = { ...f.renders.find((r) => r.id === "b")! };
    expect(reportRender(f, "b", { progress: 0.9 }, at(2))).toMatchObject({ changed: false });
    expect(f.renders.find((r) => r.id === "b")).toEqual(before);
    expect(before).toMatchObject({ state: "failed", progress: 0.4, error: "The render was stopped" });
  });

  it("ETA comes from progress only after 20 s of movement, and restarts when progress drops", () => {
    const f = twoRunning();
    reportRender(f, "b", { progress: 0.1 }, at(0));
    expect(reportRender(f, "b", { progress: 0.2 }, at(10_000))!.record.etaSec).toBeNull();
    expect(reportRender(f, "b", { progress: 0.3 }, at(20_000))!.record.etaSec).toBe(70);
    expect(reportRender(f, "b", { progress: 0.05 }, at(25_000))!.record).toMatchObject({ progress: 0.05, etaSec: null });
    expect(reportRender(f, "b", { progress: 1.7 }, at(26_000))!.record.progress).toBe(1);
    expect(reportRender(f, "b", { progress: 0.4, etaSec: 30 }, at(27_000))!.record.etaSec).toBe(30);
    expect(reportRender(f, "b", { progress: -3 }, at(28_000))!.record.progress).toBe(0);
  });

  it("a report marks the render as reported and says whether anything visible changed", () => {
    const f = twoRunning();
    const first = reportRender(f, "a", { progress: 0.2 }, at(1000))!;
    expect(first).toMatchObject({ changed: true, record: { reported: true, updatedAt: at(1000).toISOString() } });
    expect(first.record.firstProgress).toEqual({ at: at(1000).toISOString(), value: 0.2 });
    const again = reportRender(f, "a", { progress: 0.2 }, at(2000))!;
    expect(again.changed).toBe(false);
    expect(again.record.updatedAt).toBe(at(2000).toISOString());
  });

  it("stalled after 10 min, failed after 2 h, for a render that reported progress", () => {
    const f = twoRunning();
    reportRender(f, "a", { progress: 0.2 }, at(0));
    reportRender(f, "b", { progress: 0.2 }, at(0));
    expect(renderLook(f.renders[0], at(9 * 60_000).getTime())).toEqual({ kind: "running", minutes: 9 });
    expect(renderLook(f.renders[0], at(11 * 60_000).getTime())).toEqual({ kind: "stalled", minutes: 11 });
    expect(sweep(f, at(2 * HOUR)).length).toBe(0);
    const failed = sweep(f, at(2 * HOUR + 1));
    expect(failed.map((r) => r.error)).toEqual(["No word from the render for 2 hours", "No word from the render for 2 hours"]);
    expect(f.renders[0]).toMatchObject({ state: "failed", endedAt: at(2 * HOUR + 1).toISOString() });
    expect(renderLook(f.renders[0], at(3 * HOUR).getTime()).kind).toBe("failed");
  });

  it("a render that never reported progress is never stalled, and fails after 6 h", () => {
    const f = twoRunning();
    expect(renderLook(f.renders[0], at(3 * HOUR).getTime())).toEqual({ kind: "silent", minutes: 180 });
    expect(sweep(f, at(6 * HOUR)).length).toBe(0);
    expect(sweep(f, at(6 * HOUR + 1)).map((r) => r.error)).toEqual(["No word from the render for 6 hours", "No word from the render for 6 hours"]);
  });

  it("a failed report ends the record with its error, or a default", () => {
    const f = twoRunning();
    expect(reportRender(f, "b", { state: "failed", error: "ffmpeg exited 1" }, at(5))!.record).toMatchObject({ state: "failed", error: "ffmpeg exited 1", endedAt: at(5).toISOString() });
    expect(reportRender(f, "a", { state: "failed" }, at(6))!.record.error).toBe("The render failed");
  });

  it("ended records go a day after they end; at most 50 are kept, oldest ended first", () => {
    const f: RendersFile = { renders: [] };
    const now = at(10 * KEEP_ENDED_MS);
    for (let i = 0; i < 10; i++) f.renders.push(record({ id: `run${i}`, updatedAt: now.toISOString(), startedAt: now.toISOString() }));
    // 50 ended records, endedAt 1..50 minutes ago; ended[0] is the newest
    for (let i = 0; i < 50; i++) {
      const ended = new Date(now.getTime() - (i + 1) * 60_000).toISOString();
      f.renders.push(record({ id: `end${i}`, state: "done", endedAt: ended, updatedAt: ended, version: "v1" }));
    }
    f.renders.push(record({ id: "old", state: "done", endedAt: new Date(now.getTime() - KEEP_ENDED_MS - 1).toISOString() }));
    expect(f.renders.length).toBe(61);
    expect(sweep(f, now)).toEqual([]);
    expect(f.renders.length).toBe(RENDERS_MAX);
    expect(f.renders.filter((r) => r.state === "running").length).toBe(10);
    const ids = f.renders.map((r) => r.id);
    expect(ids).not.toContain("old");
    expect(ids).toContain("end0");
    expect(ids).not.toContain("end49");
    expect(ids).toContain("end39");
  });
});
