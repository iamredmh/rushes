// Desk views, round 3, task N (Red, 4 Dec 2026): what the notes panel's cards and headings say. The list is grouped by where
// each note stands (To do, With your agent, To check, Done: the desk's own note states, noteState.ts, and the fix check),
// and each card names who wrote it and the mark it carries, numbered as the picture numbers it (markNumbers).
import { markNumbers, NOTE_STATE_LABEL, noteState, toCheck } from "./desk.js";
import type { Note } from "./types.js";

/** The list's groups, in the order they show. "check" is a done note the agent fixed, waiting on your Keep or Send back. */
export const NOTE_GROUPS = ["todo", "sent", "check", "done"] as const;
export type NoteGroup = (typeof NOTE_GROUPS)[number];

export const NOTE_GROUP_LABEL: Readonly<Record<NoteGroup, string>> = {
  todo: NOTE_STATE_LABEL.todo,
  sent: NOTE_STATE_LABEL.sent,
  check: "To check",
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
