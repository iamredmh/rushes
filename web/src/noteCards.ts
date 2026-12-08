// Desk views, round 3, task N (Red, 4 Dec 2026): what the notes panel's cards and headings say. The list is grouped by where
// each note stands (To do, With your agent, Check, Done: the desk's own note states, noteState.ts, and the fix check),
// and each card names who wrote it and the mark it carries, numbered as the picture numbers it (markNumbers).
import { markNumbers, NOTE_STATE_LABEL, noteState, toCheck } from "./desk.js";
import type { Note } from "./types.js";

/** The list's groups, in the order they show. "check" is a done note the agent fixed, waiting on your Keep or Send back. */
export const NOTE_GROUPS = ["todo", "sent", "check", "done"] as const;
export type NoteGroup = (typeof NOTE_GROUPS)[number];

export const NOTE_GROUP_LABEL: Readonly<Record<NoteGroup, string>> = {
  // Agreed 4 Dec 2026 (design package, "Already agreed"): the notes are grouped by where they stand. Red, 8 Dec 2026: To do
  // (the list being worked through) and Check, as the filter names them.
  todo: "To do",
  sent: NOTE_STATE_LABEL.sent,
  check: "Check",
  done: NOTE_STATE_LABEL.done,
};

export const noteGroup = (n: Pick<Note, "status" | "batch" | "checked">): NoteGroup => (toCheck(n) ? "check" : noteState(n));

/** The items in their groups, each group in the order given; groups with nothing in them are left out. */
export function groupNotes<T>(items: readonly T[], note: (item: T) => Note): { group: NoteGroup; items: T[] }[] {
  const by = new Map<NoteGroup, T[]>(NOTE_GROUPS.map((g) => [g, []]));
  for (const it of items) by.get(noteGroup(note(it)))!.push(it);
  return NOTE_GROUPS.filter((g) => by.get(g)!.length > 0).map((group) => ({ group, items: by.get(group)! }));
}

/** Who wrote a note: you, a guest on a share link (by name), or the agent. */
export interface NoteAuthor {
  kind: "you" | "guest" | "agent";
  name: string;
  /** The one letter in the circle. */
  initial: string;
}

export function noteAuthor(n: Pick<Note, "by" | "guest">): NoteAuthor {
  if (n.guest) return { kind: "guest", name: n.guest.name, initial: firstLetter(n.guest.name) };
  if (n.by === "agent") return { kind: "agent", name: "Agent", initial: "A" };
  return { kind: "you", name: "You", initial: "Y" };
}

/** The first letter of a name, as one character even outside the Basic Multilingual Plane, upper case. */
const firstLetter = (name: string): string => (Array.from(name.trim())[0] ?? "?").toLocaleUpperCase();

/** What mark a note carries on the picture: a box, a pin or (Task D) a drawing. Read defensively: older notes have none. */
export function markKind(n: Note): "Box" | "Pin" | "Drawing" | null {
  if (n.box) return "Box";
  if (n.pin) return "Pin";
  const drawing = (n as Note & { drawing?: unknown }).drawing;
  return drawing != null ? "Drawing" : null;
}

/**
 * Each marked note's label, "Box 1", "Pin 2", "Drawing 3", numbered among the notes on the cut being watched (`version`), as
 * the picture numbers them. A note on another cut, or one with no mark, has none.
 */
export function markLabels(notes: readonly Note[], version: string | null): Map<string, string> {
  const onCut = notes.filter((n) => n.stage === "picture" && n.version === version && markKind(n) !== null);
  const numbers = markNumbers(onCut);
  const out = new Map<string, string>();
  for (const n of onCut) out.set(n.id, `${markKind(n)} ${numbers.get(n.id)}`);
  return out;
}

// ---- Design package, task N (Red, 4 Dec 2026): the New chip. ----
// A card says New when someone else wrote the note (a guest on a share link, or the agent) after you last opened this
// project on this device. Your own notes are never New. The last visit is the one piece of data this needs, and it is
// kept in this browser's localStorage, per project ("rushes:<project>:last-visit", an ISO time), never on the server:
// read once when the desk first loads the project, then moved on to now, so the chips hold for the whole visit and
// clear on the next one. With no visit recorded yet (a first open on this device) nothing is New.

/** Where the last visit to a project is kept in localStorage. */
export const lastVisitKey = (projectId: string): string => `rushes:${projectId}:last-visit`;

/** The storage lastVisit reads and writes: localStorage's shape, so a test can hand it a Map-backed one. */
export interface VisitStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * The time (ms) this project was last opened on this device, before now; null for a first visit or storage that can't be
 * read. Records `now` as the new last visit.
 */
export function takeLastVisit(store: VisitStore | undefined, projectId: string, now: number): number | null {
  let before: number | null = null;
  try {
    const raw = store?.getItem(lastVisitKey(projectId)) ?? null;
    const t = raw === null ? NaN : Date.parse(raw);
    before = Number.isFinite(t) ? t : null;
  } catch {
    before = null;
  }
  try {
    store?.setItem(lastVisitKey(projectId), new Date(now).toISOString());
  } catch {
    // A refused write (a private window): the next visit just has nothing to compare with.
  }
  return before;
}

/** One reading per project per page load, so every view's notes panel agrees and the chips last the whole visit. */
const visits = new Map<string, number | null>();
export function lastVisit(projectId: string, store: VisitStore | undefined = safeLocalStorage(), now = Date.now()): number | null {
  if (!visits.has(projectId)) visits.set(projectId, takeLastVisit(store, projectId, now));
  return visits.get(projectId)!;
}
/** For tests: forget what this page load read. */
export const forgetVisits = (): void => visits.clear();

const safeLocalStorage = (): VisitStore | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Whether a note is New: written by a guest or the agent after `since` (the last visit); never your own, never on a first visit. */
export function isNewNote(n: Pick<Note, "by" | "guest" | "createdAt">, since: number | null): boolean {
  if (since === null || noteAuthor(n).kind === "you") return false;
  const at = Date.parse(n.createdAt);
  return Number.isFinite(at) && at > since;
}
