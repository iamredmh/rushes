import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetVisits, groupNotes, isNewNote, lastVisit, lastVisitKey, markKind, markLabels, NOTE_GROUP_LABEL, noteAuthor, noteGroup, takeLastVisit } from "../../web/src/noteCards.js";
import { clearUndo, nextUndo, recordUndo, removeNote, setUndoHost, setWaitingUndo, shortText, statusUndo, undoLast, writesNotes } from "../../web/src/undo.js";
import { api } from "../../web/src/api.js";
import type { Note } from "../../web/src/types.js";

const note = (id: string, over: Partial<Note> = {}): Note => ({
  id, stage: "picture", video: "hero", version: "v2", on: null, scope: "point", t: 1, tOut: null, frame: null, text: "Tighter here.",
  box: null, pin: null, grab: null, shot: null, still: null, guest: null, marks: [], format: null, status: "todo", reply: "", replies: [],
  fixT: null, fixVersion: null, checked: null, batch: null, createdAt: "2026-12-04T10:00:00.000Z", by: "user", ...over,
} as Note);

describe("note groups (Red, 4 Dec 2026)", () => {
  it("puts each note under To send, With your agent, To check or Done", () => {
    expect(noteGroup(note("a"))).toBe("todo");
    expect(noteGroup(note("b", { batch: "b_1" }))).toBe("sent");
    expect(noteGroup(note("c", { status: "done", checked: false, fixVersion: "v2" }))).toBe("check");
    expect(noteGroup(note("d", { status: "done", checked: true, fixVersion: "v2" }))).toBe("done");
    expect(noteGroup(note("e", { status: "done" }))).toBe("done");
    expect(Object.values(NOTE_GROUP_LABEL)).toEqual(["To send", "With your agent", "To check", "Done"]);
  });
  it("keeps the order within a group and leaves out empty groups", () => {
    const list = [note("d1", { status: "done" }), note("t1"), note("c1", { status: "done", checked: false }), note("t2")];
    expect(groupNotes(list, (n) => n).map((g) => [g.group, g.items.map((n) => n.id)])).toEqual([
      ["todo", ["t1", "t2"]],
      ["check", ["c1"]],
      ["done", ["d1"]],
    ]);
  });
});

describe("noteAuthor", () => {
  it("names you, a guest by name, or the agent, each with one initial", () => {
    expect(noteAuthor(note("a"))).toEqual({ kind: "you", name: "You", initial: "Y" });
    expect(noteAuthor(note("b", { guest: { name: "sam", via: "share" } }))).toEqual({ kind: "guest", name: "sam", initial: "S" });
    expect(noteAuthor(note("c", { by: "agent" }))).toEqual({ kind: "agent", name: "Agent", initial: "A" });
  });
});

describe("the New chip (design package, task N)", () => {
  const store = (seed: Record<string, string> = {}) => {
    const m = new Map(Object.entries(seed));
    return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  const at = (iso: string) => Date.parse(iso);
  afterEach(() => forgetVisits());

  it("reads the last visit to this project and records this one", () => {
    const s = store({ [lastVisitKey("p1")]: "2026-12-03T09:00:00.000Z" });
    expect(takeLastVisit(s, "p1", at("2026-12-04T10:00:00.000Z"))).toBe(at("2026-12-03T09:00:00.000Z"));
    expect(s.m.get("rushes:p1:last-visit")).toBe("2026-12-04T10:00:00.000Z");
    // Another project keeps its own.
    expect(takeLastVisit(s, "p2", at("2026-12-04T10:00:00.000Z"))).toBeNull();
  });

  it("has no last visit on a first open, from a broken value, or from storage that refuses", () => {
    expect(takeLastVisit(store(), "p", 0)).toBeNull();
    expect(takeLastVisit(store({ [lastVisitKey("p")]: "yesterday-ish" }), "p", 0)).toBeNull();
    const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(takeLastVisit(refusing, "p", 0)).toBeNull();
    expect(takeLastVisit(undefined, "p", 0)).toBeNull();
  });

  it("reads once per page load, so the chips last the whole visit", () => {
    const s = store({ [lastVisitKey("p")]: "2026-12-01T00:00:00.000Z" });
    expect(lastVisit("p", s, at("2026-12-04T10:00:00.000Z"))).toBe(at("2026-12-01T00:00:00.000Z"));
    // A second panel (another view) later in the same visit gets the same answer, not this visit's own time.
    expect(lastVisit("p", s, at("2026-12-04T11:00:00.000Z"))).toBe(at("2026-12-01T00:00:00.000Z"));
    forgetVisits();
    // The next visit compares with the one before it.
    expect(lastVisit("p", s, at("2026-12-05T08:00:00.000Z"))).toBe(at("2026-12-04T10:00:00.000Z"));
  });

  it("is New for a guest's or the agent's note written since the last visit, never your own", () => {
    const since = at("2026-12-04T09:00:00.000Z");
    const later = "2026-12-04T09:30:00.000Z";
    const earlier = "2026-12-04T08:00:00.000Z";
    expect(isNewNote(note("g", { guest: { name: "Sam", via: "share" }, createdAt: later } as Partial<Note>), since)).toBe(true);
    expect(isNewNote(note("a", { by: "agent", createdAt: later }), since)).toBe(true);
    expect(isNewNote(note("y", { createdAt: later }), since)).toBe(false);
    expect(isNewNote(note("old", { by: "agent", createdAt: earlier }), since)).toBe(false);
    expect(isNewNote(note("first", { by: "agent", createdAt: later }), null)).toBe(false);
    expect(isNewNote(note("bad", { by: "agent", createdAt: "not a time" }), since)).toBe(false);
  });
});

describe("markLabels", () => {
  it("labels boxes, pins and drawings on the cut being watched, numbered as markNumbers numbers them", () => {
    const list = [
      note("late", { t: 9, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }),
      note("plain", { t: 1 }),
      note("pin", { t: 3, pin: { x: 0.5, y: 0.5 } } as Partial<Note>),
      { ...note("draw", { t: 5 }), drawing: { strokes: [[[0, 0], [1, 1]]] } } as Note,
      note("old", { t: 2, version: "v1", box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }),
    ];
    expect(Object.fromEntries(markLabels(list, "v2"))).toEqual({ pin: "Pin 1", draw: "Drawing 2", late: "Box 3" });
    expect(markKind(list[1])).toBeNull();
  });
});

describe("undo", () => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  // What the server answers, by path ({} otherwise).
  const answers: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of Object.keys(answers)) delete answers[k];
    vi.stubGlobal("location", { pathname: "/p/abcdefgh/" });
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: { method: string; body?: string }) => {
      calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
      return { ok: true, status: 200, text: async () => JSON.stringify(answers[path] ?? {}) };
    }));
    calls.length = 0;
    clearUndo();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("takes back marking done, and then has nothing left", async () => {
    const after = vi.fn();
    const step = statusUndo(note("n_1", { text: "Title lands a beat late. Bring it in on the swell." }), () => undefined, after);
    expect(step?.label).toBe("Undo marking done: Title lands a beat late. Bring…");
    recordUndo(step!);
    expect(nextUndo()).toBe(step);
    expect(await undoLast()).toBe(true);
    expect(calls).toEqual([{ method: "PATCH", path: "/api/notes/n_1", body: { status: "todo" } }]);
    expect(after).toHaveBeenCalled();
    expect(nextUndo()).toBeNull();
    expect(await undoLast()).toBe(false);
  });

  it("takes back reopening a done note with nothing to check", async () => {
    recordUndo(statusUndo(note("n_2", { status: "done" }), () => undefined, () => undefined)!);
    await undoLast();
    expect(calls[0].body).toEqual({ status: "done" });
  });

  it("offers no undo where the server can't put the note back as it was", () => {
    expect(statusUndo(note("s", { batch: "b_1" }), () => undefined, () => undefined)).toBeNull();
    expect(statusUndo(note("c", { status: "done", checked: false }), () => undefined, () => undefined)).toBeNull();
    expect(statusUndo(note("k", { status: "done", checked: true }), () => undefined, () => undefined)).toBeNull();
  });

  it("ends what can be undone when notes change some other way (a Keep, a Send back)", async () => {
    recordUndo(statusUndo(note("n_3"), () => undefined, () => undefined)!);
    await api.post("/api/notes/n_3/send-back", { reply: "Still late" });
    expect(nextUndo()).toBeNull();
    recordUndo(statusUndo(note("n_4"), () => undefined, () => undefined)!);
    await api.put("/api/picks", {});
    expect(nextUndo()).not.toBeNull();
    await api.post("/api/notes/n_4/keep", {});
    expect(nextUndo()).toBeNull();
  });

  // Red, 4 Dec 2026: "there should be a way to undo if I've just drawn on screen with the pen tool".
  it("takes back a waiting mark first, before any change to notes, and leaves the notes' list as it was", async () => {
    const noted = statusUndo(note("n_5"), () => undefined, () => undefined)!;
    recordUndo(noted);
    let strokes = 2;
    const clear: (() => void)[] = [];
    const wait = () => {
      if (strokes === 0) return;
      clear.push(setWaitingUndo({ project: "abcdefgh", label: "Undo stroke", run: async () => { strokes--; clear.pop()!(); wait(); } }));
    };
    wait();
    expect(nextUndo()?.label).toBe("Undo stroke");
    expect(nextUndo("zzzzzzzz")).toBeNull();
    await undoLast();
    expect(strokes).toBe(1);
    expect(nextUndo()?.label).toBe("Undo stroke");
    await undoLast();
    expect(strokes).toBe(0);
    expect(calls).toEqual([]);
    // The drawing gone, Undo is back to the notes.
    expect(nextUndo()).toBe(noted);
  });

  it("clears a waiting mark only while it is still the one waiting", () => {
    const first = setWaitingUndo({ project: "abcdefgh", label: "Undo box", run: async () => undefined });
    const second = setWaitingUndo({ project: "abcdefgh", label: "Undo point", run: async () => undefined });
    first();
    expect(nextUndo()?.label).toBe("Undo point");
    second();
    expect(nextUndo()).toBeNull();
  });

  it("keeps its own write from ending the list, and leaves another project's steps alone", async () => {
    recordUndo(statusUndo(note("a"), () => undefined, () => undefined)!);
    recordUndo(statusUndo(note("b"), () => undefined, () => undefined)!);
    await undoLast();
    expect(nextUndo()?.label).toContain("Tighter");
    expect(nextUndo("zzzzzzzz")).toBeNull();
  });

  // Red, 4 Dec 2026: "Add a little cross that removes it".
  it("takes back adding a note: it is removed again", async () => {
    const refresh = vi.fn();
    setUndoHost({ toast: () => undefined, refresh });
    recordUndo(statusUndo(note("n_6"), () => undefined, () => undefined)!);
    answers["/api/notes"] = { note: note("n_7", { text: "A second note." }) };
    await api.post("/api/notes", { text: "A second note." });
    expect(nextUndo()?.label).toBe("Undo add note: A second note.");
    calls.length = 0;
    await undoLast();
    expect(calls).toEqual([{ method: "DELETE", path: "/api/notes/n_7", body: {} }]);
    expect(refresh).toHaveBeenCalled();
    // Its own write doesn't count as a new note, and the change before it went with the add.
    expect(nextUndo()).toBeNull();
    setUndoHost(null);
  });

  it("removes a note with Undo in the toast and on the strip; either puts it back", async () => {
    const toasts: { message: string; action: { label: string; run(): void } | null }[] = [];
    setUndoHost({ toast: (message, _ms, action = null) => toasts.push({ message, action }), refresh: () => undefined });
    const after = vi.fn();
    await removeNote(note("n_8", { text: "Logo lands early." }), after);
    expect(calls).toEqual([{ method: "DELETE", path: "/api/notes/n_8", body: {} }]);
    expect(toasts.map((t) => [t.message, t.action?.label])).toEqual([["Note removed", "Undo"]]);
    expect(nextUndo()?.label).toBe("Undo remove note: Logo lands early.");
    calls.length = 0;
    await undoLast();
    expect(calls).toEqual([{ method: "POST", path: "/api/notes/n_8/restore", body: {} }]);
    expect(after).toHaveBeenCalled();
    expect(nextUndo()).toBeNull();

    // The toast's Undo, after some other change ended the list, still puts this note back.
    await removeNote(note("n_9"), after);
    await api.post("/api/notes/n_1/keep", {});
    expect(nextUndo()).toBeNull();
    calls.length = 0;
    toasts.at(-1)!.action!.run();
    await vi.waitFor(() => expect(calls).toEqual([{ method: "POST", path: "/api/notes/n_9/restore", body: {} }]));
    setUndoHost(null);
  });

  it("knows which requests change notes", () => {
    expect(writesNotes("POST", "/api/notes")).toBe(true);
    expect(writesNotes("PATCH", "/api/notes/n_1")).toBe(true);
    expect(writesNotes("GET", "/api/notes")).toBe(false);
    expect(writesNotes("POST", "/api/notesx")).toBe(false);
    expect(shortText("  a   b  ")).toBe("a b");
  });
});
