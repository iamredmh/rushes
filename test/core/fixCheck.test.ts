// The fix check (noteState.ts): `checked` on a note, beside the lifecycle table. Keep and Send back.
import { describe, expect, it } from "vitest";
import { applyReply, applyUserEdit, keepFix, sendBackFix } from "../../src/core/notes.js";
import { checkedAfterReply, keepNote, noteState, sendBackNote, toCheck } from "../../src/core/noteState.js";
import { NoteSchema, NotesFileSchema, type NotesFile } from "../../src/core/schema.js";
import { fixPair, fixSideLabel } from "../../web/src/lib.js";
import { noteThread } from "../../web/src/agent.js";

const base = { id: "n1", stage: "picture", video: "vid", version: "v1", scope: "point", t: 2, text: "Logo too small", createdAt: "2026-11-01T10:00:00.000Z" };
const file = (notes: unknown[]): NotesFile => NotesFileSchema.parse({ schema: 1, rev: 0, notes });
const at = new Date("2026-11-29T12:00:00.000Z");

describe("older note files", () => {
  it("load unchanged, with nothing to check", () => {
    const old = { schema: 1, rev: 4, notes: [{ ...base, status: "done", batch: "b_1", fixVersion: "v2", fixT: 2.5, replies: [{ by: "agent", text: "Bigger.", at: base.createdAt }] }] };
    const f = NotesFileSchema.parse(old);
    expect(f.notes[0]).toMatchObject({ status: "done", batch: "b_1", fixVersion: "v2", fixT: 2.5, checked: null });
    expect(toCheck(f.notes[0])).toBe(false);
    // Nothing else is added or changed: the parsed note is the old one plus the defaults it always had.
    expect(f.notes[0].replies).toEqual(old.notes[0].replies);
    expect(f.rev).toBe(4);
  });

  it("a reply from before has no `back`; one written with it keeps it", () => {
    expect(NoteSchema.parse({ ...base, replies: [{ by: "user", text: "The left", at: base.createdAt }] }).replies[0]).not.toHaveProperty("back");
    expect(NoteSchema.parse({ ...base, replies: [{ by: "user", text: "Still small", at: base.createdAt, back: true }] }).replies[0].back).toBe(true);
  });
});

describe("resolved by the agent", () => {
  it("done with a fixVersion: to check", () => {
    const f = file([{ ...base, batch: "b_1" }]);
    applyReply(f, { id: "n1", reply: "Made it bigger.", status: "done", fixVersion: "v2", fixT: 2.4 }, at);
    expect(f.notes[0].checked).toBe(false);
    expect(toCheck(f.notes[0])).toBe(true);
  });

  it("done with no fixVersion: nothing to check", () => {
    const f = file([{ ...base, batch: "b_1" }]);
    applyReply(f, { id: "n1", status: "done" }, at);
    expect(f.notes[0].checked).toBeNull();
  });

  it("a fixVersion named in a later reply on a done note: to check", () => {
    const f = file([{ ...base, batch: "b_1" }]);
    applyReply(f, { id: "n1", status: "done" }, at);
    applyReply(f, { id: "n1", fixVersion: "v2" }, at);
    expect(f.notes[0].checked).toBe(false);
  });

  it("a kept note stays kept through a reply that names no new cut; a new cut is to check again", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: true }]);
    applyReply(f, { id: "n1", reply: "Also nudged it left." }, at);
    expect(f.notes[0].checked).toBe(true);
    applyReply(f, { id: "n1", fixVersion: "v2" }, at);
    expect(f.notes[0].checked).toBe(true);
    applyReply(f, { id: "n1", fixVersion: "v3" }, at);
    expect(f.notes[0].checked).toBe(false);
  });

  it("reopened by the agent: nothing to check", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: false }]);
    applyReply(f, { id: "n1", status: "todo" }, at);
    expect(f.notes[0]).toMatchObject({ status: "todo", batch: null, checked: null });
  });

  it("checkedAfterReply reads the state and fixVersion from before the reply", () => {
    const done = { status: "done" as const, batch: "b_1", checked: null, fixVersion: "v2" };
    expect(checkedAfterReply(done, { state: "sent", fixVersion: null })).toBe(false);
    expect(checkedAfterReply(done, { state: "done", fixVersion: "v2" })).toBeNull();
    expect(checkedAfterReply({ ...done, status: "todo", batch: null }, { state: "done", fixVersion: "v2" })).toBeNull();
  });
});

describe("Keep", () => {
  it("marks a note to check as checked", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: false }]);
    expect(keepFix(f, "n1")).toMatchObject({ status: "done", batch: "b_1", checked: true });
    expect(toCheck(f.notes[0])).toBe(false);
  });

  it("refuses a note with nothing to check, or already kept, and changes nothing", () => {
    const f = file([{ ...base, status: "done", fixVersion: "v2" }, { ...base, id: "n2", status: "done", fixVersion: "v2", checked: true }, { ...base, id: "n3" }]);
    for (const id of ["n1", "n2", "n3"]) expect(() => keepFix(f, id)).toThrow(/no fix to check/);
    expect(f.notes.map((n) => n.checked)).toEqual([null, true, null]);
    expect(() => keepNote({ status: "todo", batch: null, checked: false })).toThrow(/can't keep a note that is todo/);
  });
});

describe("Send back", () => {
  it("reopens the note to to do, out of its batch, with the user's line last in its replies", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: false, replies: [{ by: "agent", text: "Bigger.", at: base.createdAt }] }]);
    const n = sendBackFix(f, "n1", "  Still too small on 9:16  ", at);
    expect(n).toMatchObject({ status: "todo", batch: null, checked: null });
    expect(noteState(n)).toBe("todo");
    expect(n.replies.at(-1)).toEqual({ by: "user", text: "Still too small on 9:16", at: at.toISOString(), back: true });
    // The file still parses, so the next read loads it.
    expect(NotesFileSchema.parse(structuredClone(f)).notes[0].replies.at(-1)?.back).toBe(true);
  });

  it("with no line, it only reopens", () => {
    const n = { status: "done" as const, batch: "b_1", checked: false, replies: [] as { by: "agent" | "user"; text: string; at: string; back?: true }[] };
    sendBackNote(n, "   ", at);
    expect(n).toMatchObject({ status: "todo", batch: null, checked: null, replies: [] });
  });

  it("refuses a note that isn't done", () => {
    const f = file([{ ...base }, { ...base, id: "n2", batch: "b_1" }]);
    expect(() => sendBackFix(f, "n1", "x")).toThrow(/Only a done note/);
    expect(() => sendBackFix(f, "n2", "x")).toThrow(/Only a done note/);
    expect(f.notes.map((n) => n.replies.length)).toEqual([0, 0]);
  });

  it("the user reopening a note to check (its circle) clears the check too", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: false }]);
    applyUserEdit(f, { id: "n1", status: "todo" });
    expect(f.notes[0]).toMatchObject({ status: "todo", batch: null, checked: null });
  });

  it("an edit that leaves a done note done keeps its check", () => {
    const f = file([{ ...base, status: "done", batch: "b_1", fixVersion: "v2", checked: false }]);
    applyUserEdit(f, { id: "n1", text: "Logo far too small" });
    expect(f.notes[0].checked).toBe(false);
  });
});

describe("on the desk", () => {
  const versions = [{ id: "v1" }, { id: "v2" }];
  const done = NoteSchema.parse({ ...base, status: "done", fixVersion: "v2", fixT: 2.4 });

  it("Before / After: the note's cut at its time, the fixing cut at the fix's time", () => {
    expect(fixPair(done, versions)).toEqual({ before: { version: "v1", t: 2 }, after: { version: "v2", t: 2.4 } });
    expect(fixPair({ ...done, fixT: null }, versions)?.after).toEqual({ version: "v2", t: 2 });
    expect(fixSideLabel("before", "v1")).toBe("Before · Cut v1");
    expect(fixSideLabel("after", "v2")).toBe("After · Cut v2");
  });

  it("none for a note not done, fixed in its own cut, on a cut that's gone, or off Picture", () => {
    expect(fixPair({ ...done, status: "todo" }, versions)).toBeNull();
    expect(fixPair({ ...done, fixVersion: "v1" }, versions)).toBeNull();
    expect(fixPair({ ...done, fixVersion: null }, versions)).toBeNull();
    expect(fixPair(done, [{ id: "v1" }])).toBeNull();
    expect(fixPair({ ...done, stage: "voice" }, versions)).toBeNull();
  });

  it("the thread shows the user's sent-back line, in order, and still hides answers from before §35", () => {
    const r = (by: "agent" | "user", text: string, m: number, back?: true) => ({ by, text, at: new Date(2026, 10, 29, 14, m).toISOString(), ...(back ? { back } : {}) });
    const t = noteThread({ reply: "", replies: [r("agent", "Bigger.", 1), r("user", "Old answer", 2), r("user", "Still small", 3, true), r("agent", "Bigger again.", 4)] });
    expect(t.lines.map((l) => [l.by, l.text])).toEqual([["agent", "Bigger."], ["user", "Still small"], ["agent", "Bigger again."]]);
  });
});
