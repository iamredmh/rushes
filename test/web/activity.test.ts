// The Activity pill (Red, 5 Dec 2026): one pill for the agent and the renders. What it says, and when it needs you.
import { describe, expect, test } from "vitest";
import type { RenderRecord } from "../../src/core/renders.js";
import { pillLook } from "../../web/src/activity.js";
import type { NoteLite } from "../../web/src/agent.js";
import type { AgentStatus } from "../../web/src/types.js";

const now = Date.parse("2026-12-05T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const status = (over: Partial<AgentStatus> = {}): AgentStatus => ({
  on: true, agent: "claude", phase: "idle", batches: [], current: { note: null, doing: null }, asks: [], lines: [], error: null, session: null, asked: true,
  permissions: "project-edits", always: [], ...over,
});
const notes: NoteLite[] = [{ id: "n1", batch: "b1", status: "todo", fixVersion: null }, { id: "n2", batch: "b1", status: "todo", fixVersion: null }];
const working = status({ phase: "working", batches: ["b1"], current: { note: "n2", doing: null } });

function render(id: string, over: Partial<RenderRecord> = {}): RenderRecord {
  return {
    id, film: "launch", filmId: "f1", label: "title up", expected: "v4",
    startedAt: iso(now - 60_000), updatedAt: iso(now - 1_000),
    progress: 0.42, etaSec: 90, firstProgress: null, reported: true,
    state: "running", endedAt: null, error: null, version: null, ...over,
  };
}
const ended = (id: string, state: "done" | "failed", ago: number) =>
  render(id, { state, endedAt: iso(now - ago), updatedAt: iso(now - ago), version: state === "done" ? "v4" : null, error: state === "failed" ? "ffmpeg died" : null });

describe("pillLook", () => {
  test("nothing going on: no pill", () => {
    expect(pillLook(null, notes, [], now, null)).toBeNull();
    expect(pillLook(status(), notes, [], now, null)).toBeNull();
  });

  test("one render alone says Rendering and its percentage", () => {
    const l = pillLook(null, notes, [render("a")], now, null)!;
    expect([l.tone, l.text, l.running]).toEqual(["busy", "Rendering 42%", 1]);
    expect(pillLook(null, notes, [render("a", { progress: null })], now, null)!.text).toBe("Rendering");
  });

  test("the agent at work, alone or with renders, says Working, and counts what runs", () => {
    const a = pillLook(working, notes, [], now, null)!;
    expect([a.tone, a.text, a.running]).toEqual(["busy", "Working", 1]);
    const b = pillLook(working, notes, [render("a"), render("b")], now, null)!;
    expect([b.tone, b.text, b.running]).toEqual(["busy", "Working", 3]);
  });

  test("its accessible name carries the agent's line and the renders'", () => {
    expect(pillLook(working, notes, [render("a")], now, null)!.label).toBe("Claude Code · note 2 of 2 · Rendering");
  });

  test("the agent waiting for you turns it amber, whatever else runs", () => {
    const l = pillLook(status({ phase: "waiting" }), notes, [render("a")], now, null)!;
    expect([l.tone, l.text]).toEqual(["todo", "Waiting for you"]);
  });

  test("a failed render not yet seen is red while nothing else runs", () => {
    expect(pillLook(null, notes, [ended("a", "failed", 60_000)], now, null)!.text).toBe("Render failed");
    expect(pillLook(working, notes, [ended("a", "failed", 60_000)], now, null)!.text).toBe("Working");
  });

  test("a run that didn't finish is red; one that did is green Done", () => {
    const f = pillLook(status({ phase: "failed", error: "boom" }), notes, [], now, null)!;
    expect([f.tone, f.text]).toEqual(["over", "Didn't finish"]);
    const d = pillLook(status({ phase: "finished" }), notes, [ended("a", "done", 60_000)], now, null)!;
    expect([d.tone, d.text, d.running]).toEqual(["done", "Done", 0]);
  });

  test("every render quiet past the stall time is amber, unless the agent is at work", () => {
    const quiet = render("a", { updatedAt: iso(now - 30 * 60_000) });
    expect(pillLook(null, notes, [quiet], now, null)!.tone).toBe("warn");
    expect(pillLook(working, notes, [quiet], now, null)!.tone).toBe("busy");
  });
});
