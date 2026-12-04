// Red, 4 Dec 2026 ("Add a little cross that removes it"): removing a note keeps it whole for Undo, which puts it back
// exactly, at its place in the list.
import { describe, expect, it } from "vitest";
import { addNote, applyReply, removeNote, REMOVED_KEEP, restoreNote, wasRemoved } from "../../src/core/notes.js";
import { NotesFileSchema, type NotesFile } from "../../src/core/schema.js";
import type { RushesError } from "../../src/core/errors.js";

const empty = (): NotesFile => ({ schema: 1, rev: 0, notes: [] });
const three = () => {
  const f = empty();
  const ids = ["One", "Two", "Three"].map((text) => addNote(f, { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }).id);
  return { f, ids };
};

describe("removeNote and restoreNote", () => {
  it("removes a note and keeps it whole; restoring puts it back with the same id and fields, at its place", () => {
    const { f, ids } = three();
    applyReply(f, { id: ids[1], reply: "On it.", status: "done", fixVersion: "v2" });
    const before = structuredClone(f.notes[1]);
    const gone = removeNote(f, ids[1], new Date("2026-12-04T10:00:00Z"));
    expect(gone).toEqual(before);
    expect(f.notes.map((n) => n.text)).toEqual(["One", "Three"]);
    expect(f.removed).toEqual([{ note: before, at: "2026-12-04T10:00:00.000Z", index: 1 }]);
    expect(wasRemoved(f, ids[1])).toBe(true);
    // The file still reads.
    expect(NotesFileSchema.safeParse(f).success).toBe(true);

    const back = restoreNote(f, ids[1]);
    expect(back).toEqual(before);
    expect(f.notes.map((n) => n.text)).toEqual(["One", "Two", "Three"]);
    expect(f.notes[1]).toEqual(before);
    expect(f.removed).toBeUndefined();
    expect(wasRemoved(f, ids[1])).toBe(false);
  });

  it("a missing id is not found, for both; a note already back is refused", () => {
    const { f, ids } = three();
    expect(() => removeNote(f, "n_nope")).toThrow(/not found/);
    expect(() => restoreNote(f, "n_nope")).toThrow(/not found/);
    try {
      restoreNote(f, ids[0]);
      expect.unreachable();
    } catch (e) {
      expect((e as RushesError).status).toBe(409);
    }
    removeNote(f, ids[0]);
    restoreNote(f, ids[0]);
    expect(() => restoreNote(f, ids[0])).toThrow();
  });

  it("puts a note back at the end when the list has grown shorter than its place", () => {
    const { f, ids } = three();
    removeNote(f, ids[2]);
    removeNote(f, ids[1]);
    restoreNote(f, ids[2]);
    expect(f.notes.map((n) => n.text)).toEqual(["One", "Three"]);
  });

  it("keeps only the newest removed notes", () => {
    const f = empty();
    const ids = Array.from({ length: REMOVED_KEEP + 2 }, (_, i) => addNote(f, { stage: "script", scope: "whole", text: `Note ${i}` }).id);
    for (const id of ids) removeNote(f, id);
    expect(f.removed).toHaveLength(REMOVED_KEEP);
    expect(() => restoreNote(f, ids[0])).toThrow(/not found/);
    expect(restoreNote(f, ids.at(-1)!).text).toBe(`Note ${REMOVED_KEEP + 1}`);
  });
});
