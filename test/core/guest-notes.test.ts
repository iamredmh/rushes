import { describe, expect, it } from "vitest";
import { addNote } from "../../src/core/notes.js";
import { notesMarkdown } from "../../src/core/exportNotes.js";
import { NoteSchema, type NotesFile, type Project } from "../../src/core/schema.js";

// §39: a note a guest left on a share link carries who left it, as a field, not in the text.
const file = (): NotesFile => ({ schema: 1, rev: 0, notes: [] });
const project = (): Project => ({ schema: 1, rev: 0, name: "Lumen", fps: 25, videos: [], lanes: [], files: [], alwaysProxy: false, proxyPresets: ["1080l"] as const });

describe("guest notes (§39)", () => {
  it("keeps a guest's name and that it came by a share link", () => {
    const f = file();
    const n = addNote(f, { stage: "picture", scope: "point", t: 3.1, text: "More of the cliff", guest: { name: " Sam ", via: "share" } });
    expect(n.guest).toEqual({ name: "Sam", via: "share" });
    expect(n.text).toBe("More of the cliff");
  });

  it("is null on the user's own notes and on every older note", () => {
    expect(addNote(file(), { stage: "picture", scope: "point", t: 1, text: "Mine" }).guest).toBeNull();
    const older = NoteSchema.parse({ id: "n_1", stage: "mix", scope: "whole", text: "Old", createdAt: "2026-10-01T00:00:00Z" });
    expect(older.guest).toBeNull();
  });

  it("refuses a guest with no name, a name over 40 characters, control characters, or another route in", () => {
    const bad = [{ name: "\u001b[31mRed", via: "share" }, { name: "Sam\nSmith", via: "share" }, { name: "  ", via: "share" }, { name: "x".repeat(41), via: "share" }, { name: "Sam", via: "email" }, { name: "Sam" }];
    for (const guest of bad) expect(() => addNote(file(), { stage: "picture", scope: "point", t: 1, text: "x", guest } as never)).toThrow(/invalid/i);
  });

  it("a guest's note and name lose characters that show as nothing but an agent reads (audit 2026-11-30)", () => {
    const f = file();
    const hidden = "Hold the title\u200B\u202E longer\u{E0049}\u{E0047}\u{E004E}\u{E004F}\u{E0052}\u{E0045}";
    const n = addNote(f, { stage: "picture", scope: "point", t: 1, text: hidden, guest: { name: "Sa\u200Bm", via: "share" } });
    expect(n.text).toBe("Hold the title longer");
    expect(n.guest!.name).toBe("Sam");
    // Emoji joined with the zero-width joiner stay whole.
    expect(addNote(f, { stage: "picture", scope: "point", t: 1, text: "Love it \u{1F468}\u200D\u{1F469}\u200D\u{1F467}", guest: { name: "Jo", via: "share" } }).text).toContain("\u200D");
    expect(() => addNote(f, { stage: "picture", scope: "point", t: 1, text: "\u200B\u2060\u{E0041}", guest: { name: "Jo", via: "share" } })).toThrow(/no visible text/);
    // The user's own notes are left as typed.
    expect(addNote(f, { stage: "picture", scope: "point", t: 1, text: "a\u200Bb" }).text).toBe("a\u200Bb");
  });
  it("names the guest in the exported notes", () => {
    const f = file();
    addNote(f, { stage: "mix", scope: "whole", text: "Louder at the end", guest: { name: "Sam", via: "share" } });
    expect(notesMarkdown(project(), f.notes, new Date(2026, 10, 28, 9, 0))).toContain("· to do — Sam (guest, from a share link): Louder at the end");
  });
});
