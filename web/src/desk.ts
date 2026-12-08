// §27: the desk's own logic, pure. Where a view sits in the workspaces, what the number keys open,
// and how a sound's takes are grouped.
import { madeForStale, takeState } from "../../src/core/takes.js";
import { NOTE_STATE_LABEL, noteState, unfinishedLine, type NoteState } from "../../src/core/noteState.js";
import type { PlanPage } from "./lib.js";
import type { Batch, InUse, Lane, LaneStage, Note, PenColor, Stage, Variant, Video } from "./types.js";

export type Workspace = "plan" | "review" | "visuals" | "assets";
export type ReviewTab = "timeline" | "voice" | "booth" | "music" | "sfx";
/** The monitor's tool strip (§27, 5.4): one is active, Select unless a note, a range or a mark is under way. Grab is an action.
 *  Red, 4 Dec 2026: Point ("pin") drops a pin and Draw ("pen") draws freehand strokes on the picture. */
export type Tool = "select" | "note" | "range" | "box" | "pin" | "pen" | "grab";
/**
 * Task V (Red, 4 Dec 2026, the mockup's words): what a marking tool says when you pick it. In Theatre the panels over the
 * picture go see-through as the pointer passes, so the hint says so.
 */
export function markHint(mark: "box" | "pin" | "pen", theatre: boolean): string {
  const what = mark === "box" ? "Box: drag on the picture." : mark === "pin" ? "Point: click the picture." : "Draw: drag on the picture.";
  return theatre ? `${what} Panels go see-through as you pass over them.` : what;
}

/** Everything the desk can show: a stage, Assets, one of the planning pages, or (§44) the Booth. */
export type DeskView = Stage | "assets" | "brief" | "storyboard" | "references" | "rules" | "booth";
type Use = NonNullable<InUse["voice"]>;

/** The workspace a view is in, and its tab when that is Review. Picture and the mix are one timeline. */
export function deskPlace(view: DeskView): { workspace: Workspace; tab: ReviewTab | null } {
  switch (view) {
    case "brief":
    case "script":
    case "storyboard":
    case "references":
    case "rules":
      return { workspace: "plan", tab: null };
    case "voice":
    case "booth":
    case "music":
    case "sfx":
      return { workspace: "review", tab: view };
    case "visuals":
      return { workspace: "visuals", tab: null };
    case "assets":
      return { workspace: "assets", tab: null };
    default:
      return { workspace: "review", tab: "timeline" };
  }
}

// §44: 6, once Mix and then the timeline again, opens the Booth.
const KEY_VIEWS: Record<string, DeskView> = { "2": "picture", "3": "voice", "4": "music", "5": "sfx", "6": "booth", "7": "visuals", "8": "assets" };

/** What Shift and a number key opens (Red, 4 Dec 2026: the plain numbers pick the cut's views). They keep the places they had with eight tabs; 6, once Mix, is the timeline. */
export function viewForKey(key: string, planLast: PlanPage): DeskView | null {
  if (key === "1") return planLast;
  return KEY_VIEWS[key] ?? null;
}

/** The view the desk opens for one asked for: the mix plays on the Timeline tab now, so "mix" (a key, a Change Log row) opens that. */
export function deskView(view: DeskView): DeskView {
  return view === "mix" ? "picture" : view;
}

export function viewForTab(tab: ReviewTab): DeskView {
  return tab === "timeline" ? "picture" : tab;
}

/** One read, bed or pass as a sound's tab lists it. */
export interface TakeRow {
  lane: string;
  /** The round's name (its lane's, or the short day takes with no round arrived on). */
  round: string;
  /** Which round it is: its lane, and for takes with no round the full day, so two days that read alike stay apart. */
  roundKey: string;
  variant: Variant;
  /** The cut it was made for on this film, when it recorded one. */
  madeFor: string | null;
  /** Made for an earlier cut than the film has now. */
  stale: boolean;
  inUse: boolean;
}

export interface TakeGroups {
  /** Added since this sound's take in use was picked (or nothing is in use yet): newest round first. */
  fresh: TakeRow[];
  inUse: TakeRow | null;
  /** Everything else, by round, newest round first. */
  earlier: { round: string; takes: TakeRow[] }[];
  /** Put away: hidden until asked for, never deleted. */
  away: TakeRow[];
}

/** The desk's short date, "14 Nov": a shelved film's day, and the day a round of takes with no name arrived. */
export const shortDate = (iso: string, timeZone?: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone });

/**
 * A sound's takes in the order its tab shows them. `lanes` are the film's own (filmLanes); `use` is its take in use for the
 * sound. Takes added with no round sit in the stage's own lane (id = the stage): they are shown as a round per local day
 * they arrived ("14 Nov"), newest day first, and those with no date under the lane's name. `timeZone` sets "local" (tests).
 */
export function takeGroups(lanes: Lane[], stage: LaneStage, use: Use | undefined, video: Pick<Video, "id" | "versions"> | undefined, timeZone?: string): TakeGroups {
  const out: TakeGroups = { fresh: [], inUse: null, earlier: [], away: [] };
  const rounds = lanes.filter((l) => l.stage === stage);
  const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone });
  for (let i = rounds.length - 1; i >= 0; i--) {
    const l = rounds[i];
    // The rounds this lane shows as: itself, or (the stage's own lane) one per day, newest first, the undated last.
    const parts: { key: string; round: string; variants: Variant[] }[] = [];
    if (l.id !== stage) parts.push({ key: "", round: l.name, variants: l.variants });
    else {
      const byDay = new Map<string, { key: string; round: string; variants: Variant[] }>();
      const undated: Variant[] = [];
      for (const v of l.variants) {
        if (v.addedAt === undefined) {
          undated.push(v);
          continue;
        }
        const k = dayKey(v.addedAt);
        if (!byDay.has(k)) byDay.set(k, { key: k, round: shortDate(v.addedAt, timeZone), variants: [] });
        byDay.get(k)!.variants.push(v);
      }
      parts.push(...[...byDay.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)));
      if (undated.length > 0) parts.push({ key: "", round: l.name, variants: undated });
    }
    for (const part of parts) {
      const rest: TakeRow[] = [];
      for (const variant of part.variants) {
        // The server's own answer (src/core/takes.ts), so the lists and an agent's rushes_get_picks agree.
        const state = takeState(variant, l.id, use);
        const inUse = state === "in-use";
        const row: TakeRow = {
          lane: l.id,
          round: part.round,
          roundKey: `${l.id}\n${part.key}`,
          variant,
          madeFor: (video && variant.madeFor?.[video.id]) ?? null,
          stale: video ? madeForStale(variant, video) : false,
          inUse,
        };
        if (state === "in-use") out.inUse = row;
        else if (state === "put-away") out.away.push(row);
        else if (state === "new") out.fresh.push(row);
        else rest.push(row);
      }
      if (rest.length > 0) out.earlier.push({ round: part.round, takes: rest });
    }
  }
  return out;
}

/** A take's key on its tab and its clip id in the engine: "<lane>/<variant>", the `on` a note on it saves. */
export const takeKey = (row: Pick<TakeRow, "lane" | "variant">): string => `${row.lane}/${row.variant.id}`;

/** What a sound's tab plays with nothing selected: the take in use, else the first take waiting, else the newest earlier one. */
export function defaultTake(g: TakeGroups): TakeRow | null {
  return g.inUse ?? g.fresh[0] ?? g.earlier[0]?.takes[0] ?? null;
}

/** One heading on a sound's tab and the takes under it. */
export interface TakeSection {
  kind: "fresh" | "inUse" | "earlier";
  /** "New · Round 3", "In use · Round 2", "Earlier · Round 1". */
  heading: string;
  takes: TakeRow[];
}

const SECTION_WORD: Record<TakeSection["kind"], string> = { fresh: "New", inUse: "In use", earlier: "Earlier" };

/**
 * The headings a sound's tab shows above Put away, in order: New (a heading per round, newest first), In use, then
 * Earlier (a heading per round). `shuffle` reorders each heading's takes (Blind); it never moves a take between headings.
 */
export function takeSections(g: TakeGroups, shuffle: (takes: TakeRow[]) => TakeRow[] = (t) => t): TakeSection[] {
  const out: TakeSection[] = [];
  const push = (kind: TakeSection["kind"], round: string, takes: TakeRow[]) => out.push({ kind, heading: `${SECTION_WORD[kind]} · ${round}`, takes: shuffle(takes) });
  // New is newest round first already; consecutive takes of one round (one lane, one day) share a heading.
  let run: TakeRow[] = [];
  for (const t of g.fresh) {
    if (run.length > 0 && run[0].roundKey !== t.roundKey) {
      push("fresh", run[0].round, run);
      run = [];
    }
    run.push(t);
  }
  if (run.length > 0) push("fresh", run[0].round, run);
  if (g.inUse) push("inUse", g.inUse.round, [g.inUse]);
  for (const r of g.earlier) push("earlier", r.round, r.takes);
  return out;
}

export function takeCount(g: TakeGroups): { all: number; fresh: number } {
  const earlier = g.earlier.reduce((n, r) => n + r.takes.length, 0);
  return { all: g.fresh.length + (g.inUse ? 1 : 0) + earlier + g.away.length, fresh: g.fresh.length };
}

/**
 * §27, 5.7: what a new note is about, as the selection says. A take carries `tOut` when a range is marked on it, and the
 * whole mix a time when the note is at a moment of it; neither field is needed for the rest.
 */
export type Selection =
  | { kind: "frame"; t: number }
  | { kind: "range"; t: number; tOut: number }
  | { kind: "shot"; n: number; name: string; t: number }
  | { kind: "take"; stage: LaneStage; on: string; name: string; t: number | null; tOut?: number | null }
  | { kind: "mix"; t?: number | null; tOut?: number | null }
  | { kind: "line"; id: string; label: string };

export interface NoteTarget {
  stage: Stage;
  on: string | null;
  scope: "point" | "range" | "whole";
  t: number | null;
  tOut: number | null;
  /** The note box's target line: "00:00:11:00 · 03 The scan", "Voice · George · retimed", "The whole mix". */
  label: string;
  /** The label's two parts (final review I6): its time ("00:00:11:00", a range "00:00:01:00–00:00:02:00"), beside the
   *  target menu, or null; and what the note is on, by name ("03 The scan", "Voice · George · retimed"), on its own line. */
  when: string | null;
  name: string;
}

const two = (n: number) => String(n).padStart(2, "0");

/** Hours, minutes, seconds and frames: "00:00:11:00", at the nearest frame. */
export function timecode(t: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps));
  const frames = Math.round(Math.max(0, t) * rate);
  const f = frames % rate;
  const s = Math.floor(frames / rate);
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}:${two(f)}`;
}

const SOUND_NAMES: Record<LaneStage, string> = { voice: "Voice", music: "Music", sfx: "Effects" };

/** The stage, `on`, scope and times a note is saved with for a selection, and the words that name it. `shot` is the shot at the time. */
export function noteTarget(s: Selection, shot: { n: number; name: string } | null, fps = 30): NoteTarget {
  const tc = (t: number) => timecode(t, fps);
  const when = (t: number | null | undefined, tOut: number | null | undefined) => (t == null ? null : tOut == null ? tc(t) : `${tc(t)}–${tc(tOut)}`);
  const timed = (t: number | null | undefined, tOut: number | null | undefined) => ({
    scope: (t == null ? "whole" : tOut == null ? "point" : "range") as NoteTarget["scope"],
    t: t ?? null,
    tOut: t == null ? null : (tOut ?? null),
  });
  const named = (shotHere: { n: number; name: string } | null) => (shotHere ? `${two(shotHere.n)} ${shotHere.name}` : "");
  /** The label from its time and its name, " · " between them when it has both. */
  const parts = (at: string | null, name: string) => ({ label: at && name ? `${at} · ${name}` : (at ?? name), when: at, name });
  switch (s.kind) {
    case "frame":
      return { stage: "picture", on: null, scope: "point", t: s.t, tOut: null, ...parts(tc(s.t), named(shot)) };
    case "range":
      return { stage: "picture", on: null, scope: "range", t: s.t, tOut: s.tOut, ...parts(when(s.t, s.tOut), named(shot)) };
    case "shot":
      return { stage: "picture", on: null, scope: "point", t: s.t, tOut: null, ...parts(tc(s.t), named(s)) };
    case "take":
      return { stage: s.stage, on: s.on, ...timed(s.t, s.tOut), ...parts(when(s.t, s.tOut), `${SOUND_NAMES[s.stage]} · ${s.name}`) };
    case "mix":
      return { stage: "mix", on: null, ...timed(s.t, s.tOut), ...parts(when(s.t, s.tOut), "The whole mix") };
    case "line":
      return { stage: "script", on: s.id, scope: "whole", t: null, tOut: null, ...parts(null, s.label) };
  }
}

type Unsent = { notes: Note[]; inPlay: ReadonlySet<string>; scriptTodo: number; briefChanged: number; storyboardChanged: number };
const waitingNote = (i: Unsent) => (n: Note) => n.status === "todo" && (!n.video || i.inPlay.has(n.video));

/** Of what waits to be sent, the edits that are not notes: changed script lines, the brief's and the storyboard's changes. */
export function unsentEdits(i: Unsent): number {
  const waiting = waitingNote(i);
  const scriptRows = i.scriptTodo - i.notes.filter((n) => n.stage === "script" && waiting(n)).length;
  return Math.max(0, scriptRows) + i.briefChanged + i.storyboardChanged;
}

/**
 * What Send would send that has not been sent yet (§27, 5.7 and 5.9): to-do notes with no batch (on films in play, or on
 * no film), the changed script rows (the script tab's to-do less its own notes), and the brief's and storyboard's
 * changes. Send's count and the status bar's line are this one number.
 */
export function unsentCount(i: Unsent): number {
  const waiting = waitingNote(i);
  return i.notes.filter((n) => waiting(n) && n.batch === null).length + unsentEdits(i);
}

/**
 * I3, Send again: the batches Send filed whose hand-over was refused while Send to AI was on (not signed in, not
 * installed), with notes still waiting in them. Those notes read "With your agent" but no agent has them, and Send's
 * count leaves them out, so the panel offers Send again for them. Oldest first, with how many notes wait in each. A batch
 * `copied` while Send to AI was off counts only once it is on (`on`): until then its prompt was the user's to paste.
 */
export function undeliveredBatches(batches: readonly Batch[], notes: readonly Note[], on = false): { batch: Batch; notes: number }[] {
  return batches
    .filter((b) => !!b.undelivered && (on || !b.undelivered.copied))
    .map((batch) => ({ batch, notes: notes.filter((n) => n.batch === batch.id && noteState(n) === "sent").length }))
    .filter((x) => x.notes > 0);
}

/**
 * §35.7: the batches whose agent turn ended with notes of them unanswered, those notes still sent in them, with how many
 * wait in each. Oldest first. Send again offers them, as it does undelivered ones.
 */
export function unfinishedBatches(batches: readonly Batch[], notes: readonly Note[]): { batch: Batch; notes: number }[] {
  return batches
    .filter((b) => !!b.unfinished)
    .map((batch) => ({ batch, notes: notes.filter((n) => n.batch === batch.id && noteState(n) === "sent").length }))
    .filter((x) => x.notes > 0);
}

/** §35.7: each unfinished batch's status line, by batch id, for the cards of its notes ("Not finished: …"). */
export function unfinishedLines(batches: readonly Batch[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of batches) if (b.unfinished) out[b.id] = unfinishedLine(b.unfinished.said);
  return out;
}

/**
 * Send again's row (I3, §35.7): the notes it would hand over again, and its one line. Notes that never reached the agent
 * say why in the to-do colour; notes the agent's turn ended without answering say so in the sent colour. Null for none.
 */
export function sendAgainOffer(
  batches: readonly Batch[],
  notes: readonly Note[],
  agent: { on: boolean; name: string } = { on: false, name: "your agent" },
): { count: number; text: string; tone: "todo" | "sent"; batches: Batch[] } | null {
  const undelivered = undeliveredBatches(batches, notes, agent.on);
  const unfinished = unfinishedBatches(batches, notes);
  const all = [...undelivered, ...unfinished].sort((a, b) => a.batch.sentAt.localeCompare(b.batch.sentAt));
  if (all.length === 0) return null;
  const count = all.reduce((sum, x) => sum + x.notes, 0);
  const n = (k: number, verb: [string, string]) => (k === 1 ? `1 note ${verb[0]}` : `${k} notes ${verb[1]}`);
  if (unfinished.length === 0) {
    // Copied while Send to AI was off, and it's on now: they never went to the agent.
    if (undelivered.every((x) => x.batch.undelivered?.copied)) {
      return { count, text: `${n(count, ["was", "were"])} copied as a prompt, not sent to ${agent.name}`, tone: "todo", batches: all.map((x) => x.batch) };
    }
    const why = undelivered[undelivered.length - 1].batch.undelivered?.why ?? "";
    return { count, text: `${n(count, ["didn't", "didn't"])} reach the agent${why ? `: ${why}` : ""}`, tone: "todo", batches: all.map((x) => x.batch) };
  }
  if (undelivered.length === 0) {
    const said = unfinished[unfinished.length - 1].batch.unfinished?.said ?? null;
    return { count, text: `${n(count, ["wasn't", "weren't"])} answered${said ? `: ${said}` : " before the run ended"}`, tone: "sent", batches: all.map((x) => x.batch) };
  }
  return { count, text: `${n(count, ["is", "are"])} waiting to go to the agent again`, tone: "todo", batches: all.map((x) => x.batch) };
}

/**
 * §27, 5.5 and 5.7 (ruled in the final review, I4): a note is to do (amber), sent (blue: a to-do note in a batch Send
 * made, so the agent has it) or done (green). A sent note is still to do: the To do filter keeps it. The lifecycle is the
 * server's own (src/core/noteState.ts), so the desk, the server and an agent read the same state.
 */
export { NOTE_STATE_LABEL, noteState, toCheck, type NoteState } from "../../src/core/noteState.js";
/** A marker's name and tooltip: the note's text, after "With your agent · " while the agent has it. */
export const markTitle = (state: NoteState, text: string): string => (state === "sent" ? `${NOTE_STATE_LABEL.sent} · ${text}` : text);

/** A note's marker on the ruler: where it starts and, for a range, how wide, as percentages of the cut. */
export interface RulerMark {
  id: string;
  left: number;
  width: number | null;
  status: NoteState;
}

/** A time as a percentage of `length`, clamped to the timeline (0 to 100), whatever the file on screen reports; 0 with no length. */
export const pctOf = (s: number, length: number): number => (length > 0 ? Math.min(100, Math.max(0, (s / length) * 100)) : 0);

/** The ruler's markers, one per note with a time (placed on the cut on screen by the caller), clamped to the cut. With a
 *  `view` (the timeline zoomed in), the percentages are of the stretch on screen. */
export function rulerMarks(notes: Note[], length: number, view?: TimeView): RulerMark[] {
  const at = (s: number) => (view ? viewPct(Math.min(length, Math.max(0, s)), view) : pctOf(s, length));
  return notes
    .filter((n) => n.t !== null)
    .map((n) => {
      const left = at(n.t!);
      return { id: n.id, left, width: n.tOut !== null ? at(n.tOut) - left : null, status: noteState(n) };
    });
}

/**
 * Red, 4 Dec 2026: a mark on the picture (a box, a pin or a drawing) and its note card carry the same number, so "Box 1" on
 * the card is the 1 on the picture. Numbered in time order (then oldest first) among this cut's notes that have a mark;
 * notes without a mark get no number. Only the selected note's mark is ever drawn, never all of them at once.
 */
export function markNumbers(notes: readonly Note[]): Map<string, number> {
  const marked = (n: Note) => n.box !== null || n.pin !== null || (n as Note & { drawing?: unknown }).drawing != null;
  const order = notes
    .filter(marked)
    .slice()
    .sort((a, b) => (a.t ?? -1) - (b.t ?? -1) || a.createdAt.localeCompare(b.createdAt));
  return new Map(order.map((n, i) => [n.id, i + 1]));
}

/**
 * The stretch of the cut the timeline shows, in seconds: the whole cut, or less once zoomed in (Red, 16 Nov: Premiere's
 * zoom bar under the timeline). Every lane places its marks with `viewPct`, so they all zoom and scroll together.
 */
export interface TimeView {
  start: number;
  end: number;
}

/** The shortest stretch the timeline zooms in to: two seconds, or the whole cut when it is shorter. */
export const minSpan = (length: number): number => Math.min(length, 2);

/** The whole cut. */
export const fullView = (length: number): TimeView => ({ start: 0, end: Math.max(0, length) });

/** True when the view shows the whole cut. */
export const isFull = (v: TimeView, length: number): boolean => v.start <= 1e-6 && v.end >= length - 1e-6;

/**
 * A time as a percentage across the stretch on screen. Not clamped to 0 to 100 (a mark off screen sits past the lane's
 * edge, which clips it), only to a little either side so a long range's width stays right.
 */
export function viewPct(s: number, v: TimeView): number {
  const span = v.end - v.start;
  if (!(span > 0)) return 0;
  return Math.min(110, Math.max(-10, ((s - v.start) / span) * 100));
}

/** The time under a point `frac` (0 to 1) across the lane. */
export const viewTime = (frac: number, v: TimeView): number => v.start + Math.min(1, Math.max(0, frac)) * (v.end - v.start);

/** A view held inside the cut, at least `minSpan` long, its length kept when it is only moved. */
export function clampView(v: TimeView, length: number): TimeView {
  if (!(length > 0)) return fullView(0);
  const span = Math.min(length, Math.max(minSpan(length), v.end - v.start));
  const start = Math.min(length - span, Math.max(0, v.start));
  return { start, end: start + span };
}

/** Zoomed by `factor` (under 1 zooms in) about the time `anchor`, which stays where it is on screen. */
export function zoomView(v: TimeView, length: number, factor: number, anchor = (v.start + v.end) / 2): TimeView {
  const span = Math.min(length, Math.max(minSpan(length), (v.end - v.start) * factor));
  const frac = v.end > v.start ? (anchor - v.start) / (v.end - v.start) : 0.5;
  return clampView({ start: anchor - frac * span, end: anchor - frac * span + span }, length);
}

/** Moved along the cut by `by` seconds, its length kept. */
export const panView = (v: TimeView, length: number, by: number): TimeView => clampView({ start: v.start + by, end: v.end + by }, length);

/**
 * Where the view goes so the playhead `t` stays on screen, as Premiere pages: past the right edge, the next page starts at
 * the playhead; before the left edge (a jump back), the playhead lands a tenth of the way in. A playhead already on
 * screen leaves the view as it is.
 */
export function followView(v: TimeView, length: number, t: number): TimeView {
  if (t >= v.start && t <= v.end) return v;
  const span = v.end - v.start;
  return clampView(t > v.end ? { start: t, end: t + span } : { start: t - span * 0.1, end: t + span * 0.9 }, length);
}

/** A point on the picture, as fractions of it. */
export type StrokePoint = [number, number];
/** As src/core/schema.ts allows: the most strokes in one drawing, and the most points in one stroke. */
export const DRAWING_MAX_STROKES = 24;
export const STROKE_MAX_POINTS = 400;

/**
 * Red, 4 Dec 2026 (Draw): a stroke as it is saved: clamped to the picture, rounded to 4 places, and simplified
 * (Ramer-Douglas-Peucker, within `tolerance` of the line drawn) so a long scribble stays small. Never more than
 * STROKE_MAX_POINTS points: a stroke that is still longer is simplified harder until it fits.
 */
export function simplifyStroke(points: readonly StrokePoint[], tolerance = 0.002): StrokePoint[] {
  const clamp = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
  const pts: StrokePoint[] = [];
  for (const [x, y] of points) {
    const p: StrokePoint = [clamp(x), clamp(y)];
    const last = pts[pts.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
  }
  if (pts.length <= 2) return pts;
  const far = (p: StrokePoint, a: StrokePoint, b: StrokePoint) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    return len === 0 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
  };
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    let at = -1;
    let most = tolerance;
    for (let k = i + 1; k < j; k++) {
      const d = far(pts[k], pts[i], pts[j]);
      if (d > most) {
        most = d;
        at = k;
      }
    }
    if (at >= 0) {
      keep[at] = true;
      stack.push([i, at], [at, j]);
    }
  }
  const out = pts.filter((_, i) => keep[i]);
  return out.length > STROKE_MAX_POINTS ? simplifyStroke(out, tolerance * 2) : out;
}

/** An SVG path for strokes in a 0-100 box (the picture's), one "M ... L ..." run per stroke; a dot for a one-point stroke. */
export function strokePath(strokes: readonly (readonly StrokePoint[])[]): string {
  const n = (v: number) => String(Math.round(v * 10000) / 100);
  return strokes
    .filter((s) => s.length > 0)
    .map((s) => (s.length === 1 ? `M${n(s[0][0])} ${n(s[0][1])}h0` : s.map(([x, y], i) => `${i === 0 ? "M" : "L"}${n(x)} ${n(y)}`).join("")))
    .join("");
}

/** Red, 4 Dec 2026 (pen colours): the pen's three colours, as src/core/schema.ts allows, in the order the flyout shows them. */
export const PEN_COLORS: readonly PenColor[] = ["green", "red", "blue"];
/** Red's default. */
export const PEN_DEFAULT: PenColor = "red";
export const PEN_NAME: Record<PenColor, string> = { green: "Green", red: "Red", blue: "Blue" };
export const isPenColor = (v: unknown): v is PenColor => typeof v === "string" && (PEN_COLORS as readonly string[]).includes(v);

/** A drawing waiting on the note being written: its strokes, and the colour each was drawn in. */
export interface PenDrawing {
  strokes: StrokePoint[][];
  colors: PenColor[];
}

/** The drawing with one more stroke in `color`; past DRAWING_MAX_STROKES the oldest stroke goes. */
export function addStroke(d: PenDrawing | null, stroke: StrokePoint[], color: PenColor): PenDrawing {
  const keep = DRAWING_MAX_STROKES - 1;
  return { strokes: [...(d?.strokes ?? []).slice(-keep), stroke], colors: [...(d?.colors ?? []).slice(-keep), color] };
}

/**
 * Red, 4 Dec 2026 ("there should be a way to undo if I've just drawn on screen with the pen tool"): the drawing without its
 * last stroke; null once the last one is gone, so the waiting drawing goes too.
 */
export function dropStroke(d: PenDrawing | null): PenDrawing | null {
  if (!d || d.strokes.length <= 1) return null;
  return { strokes: d.strokes.slice(0, -1), colors: d.colors.slice(0, -1) };
}

/** The colours a drawing uses, each once, in the pen's order (the Drawing chip's dots). Older drawings have none. */
export const penColorsUsed = (colors: readonly PenColor[] | undefined): PenColor[] => PEN_COLORS.filter((c) => colors?.includes(c));

/** A mark waiting on the note being written, which Undo takes back before any change to notes (Red, 4 Dec 2026). */
export type WaitingMark = "stroke" | "box" | "pin";
export const WAITING_UNDO: Record<WaitingMark, string> = { stroke: "Undo stroke", box: "Undo box", pin: "Undo point" };
