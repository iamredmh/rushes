// Desk views, round 3, task N (Red, 4 Dec 2026): Undo, at the foot of the tool strip and on Cmd/Ctrl+Z, takes back the last
// change you made to notes in this session. Only what the server can put back exactly: a note you marked done goes back
// to To do, a note you reopened goes back to Done, a note you removed with its cross comes back as it was, and a note you
// added is removed again (Red, 4 Dec 2026: "Add a little cross that removes it"). The server has no way to take back a
// Keep or a Send back, so any other change to notes (a Keep, a Send back, a format switched) ends what can be undone
// before it: Undo never skips over a newer change to take back an older one. The list lives for the page, per project.
import { api, projectId, watchWrites } from "./api.js";
import { noteState } from "./desk.js";
import type { Note } from "./types.js";

export interface UndoStep {
  /** The project the change was made in (a tab can move between projects). */
  project: string | null;
  /** What Undo will take back, for its tooltip: "Undo marking done: Title lands…". */
  label: string;
  run(): Promise<void>;
}

const steps: UndoStep[] = [];
// Red, 4 Dec 2026 ("there should be a way to undo if I've just drawn on screen with the pen tool"): a mark waiting on the
// note being written (a drawing's last stroke, a box, a pin) comes off first, before any change to notes. Set by the
// picture while one waits; it is not a change to notes, so it never ends the list.
let waiting: UndoStep | null = null;
const listeners = new Set<() => void>();
// Undo's own request is in flight: the write it makes is not a new change.
let undoing = false;

const changed = () => listeners.forEach((fn) => fn());

/** Called when the undo list changes; returns the unsubscribe. */
export function onUndoChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A change Undo can take back, made just now. */
export function recordUndo(step: UndoStep): void {
  steps.push(step);
  changed();
}

/** The mark waiting on the note being written, which Undo takes back first; returns what clears it (only if it is still this one). */
export function setWaitingUndo(step: UndoStep): () => void {
  waiting = step;
  changed();
  return () => {
    if (waiting !== step) return;
    waiting = null;
    changed();
  };
}

/** Every change to notes through the API lands here first (api.ts): a change nothing records ends what can be undone. */
export function noteWritten(): void {
  if (undoing || steps.length === 0) return;
  steps.length = 0;
  changed();
}

/** Whether a request changes notes: a write to /api/notes or a note under it. */
export const writesNotes = (method: string, path: string): boolean => method !== "GET" && /^\/api\/notes(?:[/?]|$)/.test(path);

/**
 * Red, 4 Dec 2026: where Undo says what it did and has the page read again. The desk sets it (App); without it, a note
 * added can still be taken back, quietly, and a removal says nothing.
 */
export interface UndoHost {
  toast(message: string, ms?: number, action?: { label: string; run(): void } | null): void;
  refresh(): void;
}
let host: UndoHost | null = null;
export function setUndoHost(h: UndoHost | null): void {
  host = h;
}

/** The note a write answered with, when it added one (POST /api/notes, from any tab). */
const addedNote = (method: string, path: string, answer: unknown): Pick<Note, "id" | "text"> | null => {
  if (method !== "POST" || path.replace(/\?.*$/, "") !== "/api/notes") return null;
  const n = (answer as { note?: { id?: unknown; text?: unknown } } | null)?.note;
  return n && typeof n.id === "string" && typeof n.text === "string" ? { id: n.id, text: n.text } : null;
};

watchWrites((method, path, answer) => {
  if (writesNotes(method, path)) noteWritten();
  // Red, 4 Dec 2026: a note just added can be taken back: Undo removes it again.
  const added = undoing ? null : addedNote(method, path, answer);
  if (added) recordUndo(addUndo(added));
});

/** The step Undo would take back now in this project, or null. */
export function nextUndo(project: string | null = projectId()): UndoStep | null {
  if (waiting && waiting.project === project) return waiting;
  const top = steps.at(-1);
  return top && top.project === project ? top : null;
}

/** Takes back the last change; false when there was nothing to undo. Throws what the server said if it failed. */
export async function undoLast(project: string | null = projectId()): Promise<boolean> {
  const step = nextUndo(project);
  if (!step) return false;
  if (step === waiting) {
    // The picture puts the next waiting step (the stroke before) once this one has run.
    await step.run();
    return true;
  }
  steps.pop();
  changed();
  undoing = true;
  try {
    await step.run();
  } finally {
    undoing = false;
  }
  return true;
}

/** Empties the list (tests). */
export function clearUndo(): void {
  steps.length = 0;
  waiting = null;
  changed();
}

/** A note's words, cut short for a tooltip. */
export const shortText = (text: string, max = 32): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/**
 * The undo for ticking a note's dot (done, or reopened), given the note as it was before: null when the server can't put
 * it back exactly. A to-do note that was never sent goes back to To do; a done note with no fix to check, never kept,
 * goes back to Done. A sent note marked done would come back unsent, and a fix to check or kept would lose its check,
 * so those can't be undone.
 */
export function statusUndo(before: Pick<Note, "id" | "text" | "status" | "batch" | "checked">, toast: (message: string) => void, after: () => void): UndoStep | null {
  const state = noteState(before);
  const project = projectId();
  const back = (status: "todo" | "done") => async () => {
    try {
      await api.patch(`/api/notes/${before.id}`, { status });
    } catch (e) {
      toast(`Couldn't undo that: ${(e as Error).message}`);
    }
    after();
  };
  if (state === "todo") return { project, label: `Undo marking done: ${shortText(before.text)}`, run: back("todo") };
  if (state === "done" && before.checked === null) return { project, label: `Undo reopening: ${shortText(before.text)}`, run: back("done") };
  return null;
}

/** Red, 4 Dec 2026: the undo for adding a note: it is removed again. */
export function addUndo(note: Pick<Note, "id" | "text">): UndoStep {
  return {
    project: projectId(),
    label: `Undo add note: ${shortText(note.text)}`,
    async run() {
      try {
        await api.del(`/api/notes/${note.id}`);
      } catch (e) {
        host?.toast(`Couldn't undo that: ${(e as Error).message}`);
      }
      host?.refresh();
    },
  };
}

/**
 * Red, 4 Dec 2026 ("In order to remove a note, we just have a little cross on it… Add a little cross that removes it"):
 * removes a note, no asking, and says "Note removed" with Undo, which puts it back exactly (same id, same text, same
 * mark). Undo on the tool strip and Cmd/Ctrl+Z do the same while it is the last change. Throws what the server said.
 */
export async function removeNote(note: Pick<Note, "id" | "text">, after: () => void): Promise<void> {
  await api.del(`/api/notes/${note.id}`);
  const project = projectId();
  const step: UndoStep = {
    project,
    label: `Undo remove note: ${shortText(note.text)}`,
    async run() {
      try {
        await api.post(`/api/notes/${note.id}/restore`, {});
      } catch (e) {
        host?.toast(`Couldn't put that note back: ${(e as Error).message}`);
      }
      after();
    },
  };
  recordUndo(step);
  // The toast's Undo is this note's, whatever has happened since: from the list while it is still the last change.
  host?.toast("Note removed", 6000, { label: "Undo", run: () => void (nextUndo(project) === step ? undoLast(project) : step.run()) });
}
