// A note's lifecycle, as one small state machine. Pure (no Node imports): the server, the dashboard and the
// agent's tools all read a note's state here, so they can never disagree about it.
//
// It is stored as two fields, `status` and `batch`, and every note file from before still loads: a state is only
// ever worked out from them, never written down.
//
//   todo  --send-->    sent   Send filed it in a batch: the agent has it.
//   todo  --resolve--> done   Fixed, or ticked off, before it was ever sent.
//   sent  --resolve--> done   The agent (or the user) marked it done. It keeps its batch, as history.
//   sent  --recall-->  todo   The send was stopped: the note leaves its batch, so the next Send takes it again.
//                             (§35.7: a turn that ends leaves its unanswered notes sent, its batch marked unfinished.)
//   done  --reopen-->  todo   Not fixed after all. It leaves its batch, so the next Send takes it again.
//
// Prior art: a Review Board issue (open, resolved, dropped) and a Kitsu task (waiting for approval, retake,
// approved) are both a status read with whose turn it is; here, a batch means it is the agent's turn.
//
// The fix check: a flag beside the table, `checked`, not a state of its own. A done note the agent fixed in a cut waits
// for the user to look at the fix (Before / After), then Keep it or Send it back.
//
//   checked null    Nothing to check: every note from before, any note not done, a note the user ticked done
//                   themselves, and a note the agent resolved with no fixVersion.
//   checked false   To check: the agent resolved it with a fixVersion (rushes_reply, POST /api/replies), or named a
//                   new fixVersion on a note already done.
//   checked true    Kept: the user checked the fix and kept it. A quiet mark on the card.
//
//   done (to check) --keep-->      done (checked true)
//   done            --send back--> todo  The reopen move, with the user's line ("What's still wrong?") added to the
//                                        note's replies, so the next Send takes the note with it. checked: null.
//   Any move that leaves done (reopen) clears checked to null.
import type { Note } from "./schema.js";

export const NOTE_STATES = ["todo", "sent", "done"] as const;
export type NoteState = (typeof NOTE_STATES)[number];

export type NoteEvent = { type: "send"; batch: string } | { type: "resolve" } | { type: "reopen" } | { type: "recall" };

/** Every move a note can make: from a state, on an event, to a state. A move not listed is refused. */
export const NOTE_TRANSITIONS: Readonly<Record<NoteState, Readonly<Partial<Record<NoteEvent["type"], NoteState>>>>> = {
  todo: { send: "sent", resolve: "done" },
  sent: { resolve: "done", recall: "todo" },
  done: { reopen: "todo" },
};

/** Each state in words, for a marker's or a dot's name and tooltip, and for an agent. */
export const NOTE_STATE_LABEL: Readonly<Record<NoteState, string>> = { todo: "To do", sent: "With your agent", done: "Done" };

/** A to-do note is sent once a batch holds it; done wins over both. */
export function noteState(n: Pick<Note, "status" | "batch">): NoteState {
  return n.status === "done" ? "done" : n.batch !== null ? "sent" : "todo";
}

export const canMove = (from: NoteState, event: NoteEvent["type"]): boolean => NOTE_TRANSITIONS[from][event] !== undefined;

/** Makes the move on the note's stored fields, or throws when the table has no such move from its state. */
export function moveNote(n: Pick<Note, "status" | "batch">, event: NoteEvent): void {
  const from = noteState(n);
  if (!canMove(from, event.type)) throw new Error(`can't ${event.type} a note that is ${from}`);
  if (event.type === "send") n.batch = event.batch;
  else if (event.type === "resolve") n.status = "done";
  else if (event.type === "recall") n.batch = null;
  else {
    n.status = "todo";
    n.batch = null;
  }
}

/**
 * Status as a person or an agent sets it ("todo" or "done"), made as moves: done to todo reopens, todo to done
 * resolves, and the status a note already has changes nothing.
 */
export function setStatus(n: Pick<Note, "status" | "batch">, status: Note["status"] | undefined): void {
  if (status === undefined || status === n.status) return;
  moveNote(n, { type: status === "done" ? "resolve" : "reopen" });
}

/** Send: the batch's notes that are still to do and unsent are filed in it. Ones sent before, or done, stay as they are. */
export function markSent(notes: Pick<Note, "id" | "status" | "batch">[], batch: { id: string; noteIds: readonly string[] }): void {
  const ids = new Set(batch.noteIds);
  for (const n of notes) if (ids.has(n.id) && noteState(n) === "todo") moveNote(n, { type: "send", batch: batch.id });
}

/** Recall: every sent note of these batches goes back to to do. Done notes stay. Returns the ids moved. */
export function recallNotes(notes: Pick<Note, "id" | "status" | "batch">[], batchIds: readonly string[]): string[] {
  const batches = new Set(batchIds);
  const moved: string[] = [];
  for (const n of notes) {
    if (n.batch !== null && batches.has(n.batch) && noteState(n) === "sent") {
      moveNote(n, { type: "recall" });
      moved.push(n.id);
    }
  }
  return moved;
}

/**
 * Recall one note: sent goes back to to do with no batch; the rest of its batch stays. With `batch`, only while
 * the note is still in that batch (one filed again elsewhere is left alone). True when it moved.
 */
export function recallNote(notes: Pick<Note, "id" | "status" | "batch">[], id: string, batch?: string): boolean {
  const n = notes.find((x) => x.id === id);
  if (!n || noteState(n) !== "sent" || (batch !== undefined && n.batch !== batch)) return false;
  moveNote(n, { type: "recall" });
  return true;
}

/**
 * §35's migration: a note left in the old Needs you state (§28.5): still sent, and the last word in its thread is the
 * agent's. With no question phase it would read "With your agent" for good; on start it goes back to to do.
 */
export function leftAsking(n: Pick<Note, "status" | "batch" | "replies">): boolean {
  return noteState(n) === "sent" && n.replies.at(-1)?.by === "agent";
}

/**
 * §35.7: the status line on a note the agent's turn ended without answering (still sent, its batch marked `unfinished`):
 * the first line of what the agent last said, or that the run ended first.
 */
export const unfinishedLine = (said: string | null | undefined): string =>
  said ? `Not finished: ${said}` : "The run ended before this note was answered";

type Checkable = Pick<Note, "status" | "batch" | "checked">;

/** The fix check: a done note the agent fixed in a cut, waiting for the user's Keep or Send back. */
export const toCheck = (n: Checkable): boolean => noteState(n) === "done" && n.checked === false;

/**
 * The fix check after the agent's reply (applyReply), given the state and fixVersion the note had before it: to check
 * when it is done with a fixVersion that is new (just resolved, or a new cut named); cleared once it isn't done; as it
 * was otherwise (a kept note stays kept through a reply that names no new cut).
 */
export function checkedAfterReply(n: Pick<Note, "status" | "batch" | "checked" | "fixVersion">, before: { state: NoteState; fixVersion: string | null }): Note["checked"] {
  if (noteState(n) !== "done") return null;
  if (n.fixVersion && (before.state !== "done" || n.fixVersion !== before.fixVersion)) return false;
  return n.checked;
}

/** Keep: the user checked the fix and keeps it. Only a note to check can be kept. */
export function keepNote(n: Checkable): void {
  if (!toCheck(n)) throw new Error(`can't keep a note that is ${noteState(n)}${n.checked === true ? " and already kept" : n.checked === null ? " with nothing to check" : ""}`);
  n.checked = true;
}

/**
 * Send back: the fix isn't right. A done note reopens to to do (it leaves its batch, so the next Send takes it), the
 * user's line, when they wrote one, is added to its replies, and there is nothing left to check.
 */
export function sendBackNote(n: Pick<Note, "status" | "batch" | "checked" | "replies">, text: string, now = new Date()): void {
  moveNote(n, { type: "reopen" });
  n.checked = null;
  const line = text.trim();
  if (line !== "") n.replies.push({ by: "user", text: line, at: now.toISOString(), back: true });
}

/** The note with its state, as the server hands it out. A copy: the stored note never carries one. */
export const withState = <T extends Pick<Note, "status" | "batch">>(n: T): T & { state: NoteState } => ({ ...n, state: noteState(n) });
