import { shotNoteLabel } from "./shotNotes.js";
import {
  NoteSchema, ReplySchema, type Lane, type LaneStage, type Note, type NotesFile, type Picks, type Project, type Script, type Stage, type Variant,
} from "./schema.js";
import { InvalidError, NotFoundError, RushesError } from "./errors.js";
import { labelOfId, versionFormats } from "./formats.js";
import { noteOnFilm } from "./films.js";
import { newId } from "./ids.js";
import { checkedAfterReply, keepNote, noteState, sendBackNote, setStatus, type NoteState } from "./noteState.js";

export interface NewNote {
  stage: Stage;
  video?: string | null;
  version?: string | null;
  on?: string | null;
  scope: Note["scope"];
  t?: number | null;
  tOut?: number | null;
  frame?: number | null;
  text: string;
  box?: Note["box"];
  /** §25.4: a point on a visual's image, as fractions of it (and, Red 4 Dec 2026, on a cut's frame). */
  pin?: Note["pin"];
  /** Red, 4 Dec 2026 (Draw): freehand strokes on a cut's frame. */
  drawing?: Note["drawing"];
  /** §39: who left it on a share link, when a guest did. */
  guest?: Note["guest"];
  grab?: string | null;
  /** Stamped by the server (Task 2) from the version's shots; passed through here. */
  shot?: Note["shot"];
  /** §38.4: stamped by the server on a storyboard note: the still the box or pin was drawn on. */
  still?: string | null;
  /** User-owned, like text (§14.5): the quick marks on a range note on an audio tab. */
  marks?: Note["marks"];
  /** §21.3: a Format id, or null for every format. User-owned, like text. */
  format?: string | null;
  /** §47.6: the reference beside the cut when the note was left, stamped by the server. */
  beside?: Note["beside"];
  by?: Note["by"];
}

/**
 * Characters that show as nothing (or reorder what's around them) but an agent still reads: zero-width and other
 * format characters, direction overrides, and the invisible "tag" letters. A guest's note loses them, so the words
 * you see on the card are all the words the agent gets (audit 2026-11-30). The zero-width joiner stays: emoji use it.
 */
const HIDDEN = /(?!\u200D)[\p{Cf}\u180E]/gu;
export const visibleText = (s: string): string => s.replace(HIDDEN, "");

export function addNote(file: NotesFile, input: NewNote, now = new Date()): Note {
  // A guest's note (a share link: anyone with it) is shown exactly as the agent will read it.
  if (input.guest && typeof input.text === "string") {
    input = { ...input, text: visibleText(input.text), guest: { ...input.guest, name: visibleText(String(input.guest.name ?? "")) } };
    if (input.text.trim() === "") throw new InvalidError("Note is invalid: it has no visible text");
  }
  // Ids are short and random (24 bits), so a long file can draw one a note already has, and a reply
  // for one note would then land on the other. Draw again, as the log does.
  let id = newId("n");
  while (file.notes.some((n) => n.id === id)) id = newId("n");
  const parsed = NoteSchema.safeParse({ ...input, id, createdAt: now.toISOString() });
  if (!parsed.success) throw new InvalidError("Note is invalid", parsed.error.issues);
  file.notes.push(parsed.data);
  return parsed.data;
}

function find(file: NotesFile, id: string): Note {
  const n = file.notes.find((x) => x.id === id);
  if (!n) throw new NotFoundError("note", id);
  return n;
}

/** Fields the agent owns. Status is shared. */
export interface Reply {
  id: string;
  reply?: string;
  status?: Note["status"];
  fixT?: number | null;
  fixVersion?: string | null;
}

export function applyReply(file: NotesFile, r: Reply, now = new Date()): Note {
  const n = find(file, r.id);
  if (r.reply !== undefined) {
    n.reply = r.reply;
    const text = r.reply.trim();
    if (text !== "") n.replies.push({ by: "agent", text, at: now.toISOString() });
  }
  const before = { state: noteState(n), fixVersion: n.fixVersion };
  // A status is a move in the note's lifecycle (noteState.ts): done to todo reopens it, which leaves its batch.
  setStatus(n, r.status);
  if (r.fixT !== undefined) n.fixT = r.fixT;
  if (r.fixVersion !== undefined) n.fixVersion = r.fixVersion;
  // The fix check: resolved with a fixVersion, the user has a fix to look at.
  n.checked = checkedAfterReply(n, before);
  return n;
}

/** Fields the user owns. Status is shared. */
export interface UserEdit {
  id: string;
  text?: string;
  box?: Note["box"];
  /** §25.4: a point on a visual's image (and, Red 4 Dec 2026, on a cut's frame). */
  pin?: Note["pin"];
  /** Red, 4 Dec 2026 (Draw): freehand strokes on a cut's frame. */
  drawing?: Note["drawing"];
  grab?: string | null;
  scope?: Note["scope"];
  t?: number | null;
  tOut?: number | null;
  /** User-owned, like text (§14.5): applyReply never touches this. */
  marks?: Note["marks"];
  /** §21.3: a Format id, or null for every format. User-owned, like text. */
  format?: string | null;
  status?: Note["status"];
}

export function applyUserEdit(file: NotesFile, e: UserEdit, check?: (next: Note, prev: Note) => void): Note {
  const n = find(file, e.id);
  const next = { ...n };
  for (const k of ["text", "box", "pin", "drawing", "grab", "scope", "t", "tOut", "marks", "status", "format"] as const) {
    if (e[k] !== undefined) (next as Record<string, unknown>)[k] = e[k];
  }
  const parsed = NoteSchema.safeParse(next);
  if (!parsed.success) throw new InvalidError("Note edit is invalid", parsed.error.issues);
  check?.(parsed.data, n);
  // Status and batch move together, by the lifecycle's rules (noteState.ts); the rest is the user's edit.
  const life = { status: n.status, batch: n.batch };
  setStatus(life, e.status);
  // The fix check: a note reopened has nothing left to check.
  Object.assign(n, { ...parsed.data, ...life, checked: noteState(life) === "done" ? n.checked : null });
  return n;
}

/**
 * Red, 4 Dec 2026 ("Add a little cross that removes it"): how many removed notes the file keeps, newest last, for Undo.
 * An older one is gone for good once more than this many are removed after it.
 */
export const REMOVED_KEEP = 50;

/**
 * Takes a note out of the list, whatever its state (a note the agent has in an open batch too: the batch's own list of
 * ids keeps it, and every reader of a batch skips a note that isn't there). Kept whole in `removed`, with its place in the
 * list, so restoreNote can put it back exactly. Its thread goes with it (the replies are part of the note).
 */
export function removeNote(file: NotesFile, id: string, now = new Date()): Note {
  const i = file.notes.findIndex((x) => x.id === id);
  if (i === -1) throw new NotFoundError("note", id);
  const [n] = file.notes.splice(i, 1);
  file.removed = [...(file.removed ?? []).filter((r) => r.note.id !== id), { note: n, at: now.toISOString(), index: i }].slice(-REMOVED_KEEP);
  return n;
}

/** Undo of removeNote: the note as it was removed, same id and fields, back at its place in the list (or the end). */
export function restoreNote(file: NotesFile, id: string): Note {
  if (file.notes.some((x) => x.id === id)) throw new RushesError("That note is already there.", 409, "note_exists");
  const removed = file.removed ?? [];
  const k = removed.findIndex((r) => r.note.id === id);
  if (k === -1) throw new NotFoundError("removed note", id);
  const [r] = removed.splice(k, 1);
  if (removed.length > 0) file.removed = removed;
  else delete file.removed;
  file.notes.splice(Math.min(r.index, file.notes.length), 0, r.note);
  return r.note;
}

/** Whether `id` is a note the user removed (and could still put back): a reply to it is skipped, not refused. */
export const wasRemoved = (file: NotesFile, id: string): boolean => !file.notes.some((n) => n.id === id) && (file.removed ?? []).some((r) => r.note.id === id);

/** The fix check's Keep: the user checked the agent's fix and keeps it. A note with nothing to check is refused. */
export function keepFix(file: NotesFile, id: string): Note {
  const n = find(file, id);
  try {
    keepNote(n);
  } catch {
    throw new RushesError("There's no fix to check on this note.", 409, "nothing_to_check");
  }
  return n;
}

/** The fix check's Send back: a done note goes back to to do, with the user's line (what's still wrong) in its replies. */
export function sendBackFix(file: NotesFile, id: string, text: string, now = new Date()): Note {
  const n = find(file, id);
  if (noteState(n) !== "done") throw new RushesError("Only a done note can be sent back.", 409, "not_done");
  sendBackNote(n, text, now);
  return n;
}

export interface NoteFormatCheck {
  next: Pick<Note, "stage" | "video" | "version" | "format" | "box"> & Partial<Pick<Note, "pin" | "drawing">>;
  /** The note as it was, for an edit. */
  prev?: Pick<Note, "format" | "box"> & Partial<Pick<Note, "pin" | "drawing">>;
  /** The edit draws the box again (so it belongs to the format it's drawn on now). */
  boxRedrawn?: boolean;
}

/**
 * §21.3 and R7, checked when a note is written: a format must be one of the note's version's;
 * only Picture notes have one; on a cut with two or more formats a box needs a format, and a box
 * kept from before stays on the format it was drawn on (the primary, for a note from before formats).
 */
export function checkNoteFormat({ next, prev, boxRedrawn = false }: NoteFormatCheck, project: Pick<Project, "videos">): void {
  if (next.format !== null && next.stage !== "picture") throw new RushesError("Only Picture notes belong to a format.", 400, "format_not_picture");
  if (next.stage !== "picture") return;
  const version = project.videos.find((v) => v.id === next.video)?.versions.find((v) => v.id === next.version);
  const shapes = version ? versionFormats(version) : [];
  if (next.format !== null && !shapes.some((f) => f.id === next.format)) {
    throw new RushesError(`${next.version ?? "That cut"} has no ${labelOfId(next.format)} format.`, 400, "unknown_format", { format: next.format });
  }
  // Red, 4 Dec 2026: a pin or a drawing is on one frame as a box is, so the same rules hold for each mark.
  const marked = (n: NoteFormatCheck["prev"]) => !!n && (!!n.box || !!n.pin || !!n.drawing);
  if (!marked(next) || !version || version.formats.length === 0) return;
  if (next.format === null) throw new RushesError("A drawn box belongs to one frame, so this note stays on one format.", 400, "box_needs_format");
  if (prev && marked(prev) && !boxRedrawn) {
    // An older note drew its box on the primary. If the primary's size isn't stored, nobody can say
    // which format that is, so the box isn't judged (and no primary is invented).
    const drawnOn = prev.format ?? shapes.find((f) => f.primary)?.id;
    if (drawnOn !== undefined && next.format !== drawnOn) {
      throw new RushesError(`A drawn box belongs to the frame it was drawn on (${labelOfId(drawnOn)}), so this note stays there.`, 400, "box_fixes_format", { format: drawnOn });
    }
  }
}

/** A script line in words, as the Script page and the notes panel name it: "S2 · The scan finds it", cut at 48 characters. */
export function sectionLineLabel(section: { id: string; current: string }): string {
  const words = section.current.trim().replace(/\s+/g, " ");
  return `${section.id.toUpperCase()} · ${words.length > 48 ? `${words.slice(0, 47).trimEnd()}…` : words}`;
}

/** What `onLabel` needs to resolve a note's `on`. `picks` only steers an older bare id on Mix. */
export interface OnContext {
  project: Pick<Project, "lanes">;
  script: Pick<Script, "sections">;
  picks?: Pick<Picks, "lanes">;
}

/**
 * What an audio note is `on`, in words, for export and the CLI (§17): the lane and variant
 * ("Music · Warm keys"), a cue ("Sound effects · Pass A · Cue · Swipe"), a take ("S2 · Take 1"), a
 * section ("S2"), the read ("Assembled read") or, on Mix, "Whole mix" / "Voiceover". Resolved in
 * the same order as the dashboard: the exact lane-qualified variant (`"<lane>/<variant>"`) or cue
 * (`"<lane>/<variant>:<cue>"`) first, then `"vo"`, a take (`"<section>:<take>"`), a section id, and
 * last the older bare forms (a bare variant id, `"<variant>:<cue>"` or a bare cue id). On Script, the line a
 * note is about (§27, 5.8: `on` is its section id), as "S2 · The scan finds it". Null on Picture, on a
 * Script note with no line, or when `on` names nothing that's still there.
 */
export function onLabel(note: Pick<Note, "stage" | "on"> & Partial<Pick<Note, "shot" | "box" | "pin">>, ctx: OnContext): string | null {
  const { stage, on } = note;
  // §38.4: a storyboard note is on a shot: "Shot 03 · Offline", and "· region" or "· point" when one is drawn.
  if (stage === "storyboard") return shotNoteLabel({ on, shot: note.shot ?? null, box: note.box ?? null, pin: note.pin ?? null });
  if (stage === "script") {
    const section = on === null ? undefined : ctx.script.sections.find((s) => s.id === on);
    return section ? sectionLineLabel(section) : null;
  }
  if (stage !== "voice" && stage !== "music" && stage !== "sfx" && stage !== "mix") return null;
  if (on === null) return stage === "mix" ? "Whole mix" : stage === "voice" ? "Assembled read" : null;

  // Mix's own Music and Sound effects lanes; every other tab looks at its own stage only.
  const stages: LaneStage[] = stage === "mix" ? ["music", "sfx"] : [stage];
  const lanes = ctx.project.lanes.filter((l) => stages.includes(l.stage));
  const variantLabel = (l: Lane, v: Variant) => `${l.name} · ${v.name}`;
  const cueLabel = (l: Lane, v: Variant, cueId: string) => {
    const cue = v.cues.find((c) => c.id === cueId);
    return cue ? `${variantLabel(l, v)} · Cue · ${cue.name}` : null;
  };

  // 1. Lane-qualified variant or cue. Lane and variant ids are slugs, so `/` and `:` split cleanly.
  const slash = on.indexOf("/");
  if (slash > 0) {
    const colon = on.indexOf(":", slash);
    const laneId = on.slice(0, slash);
    const variantId = on.slice(slash + 1, colon === -1 ? undefined : colon);
    const lane = lanes.find((l) => l.id === laneId);
    const variant = lane?.variants.find((v) => v.id === variantId);
    const label = lane && variant ? (colon === -1 ? variantLabel(lane, variant) : cueLabel(lane, variant, on.slice(colon + 1))) : null;
    if (label) return label;
  }
  // 2–4. The read, a take, a section.
  if (on === "vo" && (stage === "voice" || stage === "mix")) return stage === "mix" ? "Voiceover" : "Assembled read";
  if (stage === "voice") {
    for (const s of ctx.script.sections) {
      const i = s.takes.findIndex((t) => `${s.id}:${t.id}` === on);
      if (i !== -1) return `${s.id.toUpperCase()} · Take ${i + 1}`;
    }
    if (ctx.script.sections.some((s) => s.id === on)) return on.toUpperCase();
  }
  // 5. Older bare forms. On Mix, a picked variant first, as the dashboard prefers one being heard.
  const picked = (l: Lane, v: Variant) => ctx.picks?.lanes[l.id] === v.id;
  const pairs = lanes.flatMap((l) => l.variants.map((v) => ({ l, v })));
  const ordered = stage === "mix" ? [...pairs.filter((p) => picked(p.l, p.v)), ...pairs.filter((p) => !picked(p.l, p.v))] : pairs;
  const bare = ordered.find((p) => p.v.id === on);
  if (bare) return variantLabel(bare.l, bare.v);
  const colon = on.indexOf(":");
  if (colon > 0) {
    const pass = pairs.find((p) => p.v.id === on.slice(0, colon) && p.v.cues.some((c) => c.id === on.slice(colon + 1)));
    if (pass) return cueLabel(pass.l, pass.v, on.slice(colon + 1));
  }
  const withCue = pairs.find((p) => p.v.cues.some((c) => c.id === on));
  return withCue ? cueLabel(withCue.l, withCue.v, on) : null;
}

export interface NoteFilter {
  stage?: Stage;
  status?: Note["status"];
  /** The lifecycle's state (noteState.ts): "sent" is the to-do notes a Send has given the agent. */
  state?: NoteState;
  batch?: string;
  version?: string;
  format?: string;
  onlyThisFormat?: boolean;
  /** §31.6: one film's notes (the visuals' too: they are on every film). Needs `videos`, so a note on no film is the first film's. */
  video?: string;
  videos?: readonly { id: string }[];
}

export function filterNotes(notes: Note[], f: NoteFilter = {}): Note[] {
  return notes.filter(
    (n) =>
      (f.video === undefined || noteOnFilm(n, f.video, f.videos ?? [])) &&
      (f.stage === undefined || n.stage === f.stage) &&
      (f.status === undefined || n.status === f.status) &&
      (f.state === undefined || noteState(n) === f.state) &&
      (f.batch === undefined || n.batch === f.batch) &&
      (f.version === undefined || n.version === f.version) &&
      (f.format === undefined || (n.stage === "picture" && (n.format === f.format || (!f.onlyThisFormat && n.format === null)))),
  );
}

/**
 * §30: the notes of a batch (or a reply), by the film each is on, so a line about them is written per film and Activity
 * on one film never counts another's. A note on no film (and a batch's script edits) is under null. In first-seen order.
 */
export function byFilm<T>(items: T[], filmOf: (item: T) => string | null | undefined): [string | null, T[]][] {
  const out = new Map<string | null, T[]>();
  for (const item of items) {
    const film = filmOf(item) ?? null;
    const group = out.get(film);
    if (group) group.push(item);
    else out.set(film, [item]);
  }
  return [...out];
}
