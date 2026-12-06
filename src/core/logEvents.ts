// §22.5: the words for each thing Rushes logs, one builder per event. Built from short labels and
// names, never from a note's or a reply's text. R9 fixes the wording.
import { clip, oneLineOf, shortLabel, type Labelled } from "./labels.js";
import type { LogEvent } from "./log.js";
import { PICKS_MERGE_MS, clock, type LogArea } from "./logText.js";
import type { RenderRecord } from "./renders.js";
import type { Batch, FileEntry, FileKind, Lane, LaneStage, Note, Picks, Project, Section, Stage, Take, Variant, Video, Visual } from "./schema.js";

/** The tabs' own names, as the dashboard shows them. */
export const TAB_NAMES: Record<Stage, string> = { script: "Script", picture: "Picture", voice: "Voiceover", music: "Music", sfx: "Sound effects", mix: "Mix", visuals: "Visuals", storyboard: "Storyboard" };
/** How a lane's stage starts a line. It's also its default lane's name (project.ts LANE_NAMES), which "to <lane>" leaves out. */
export const STAGE_WORDS: Record<LaneStage, string> = { voice: "Voiceover", music: "Music", sfx: "Sound effects" };
/** §16.1's Assets folders, by the kind of file they hold (web/src/lib.ts FOLDERS; test/core/log.test.ts keeps them equal). */
export const FILE_FOLDERS: Record<FileKind, string> = { doc: "Scripts & docs", image: "Images", caption: "Captions", export: "Exports", delivery: "Delivery", edit: "Edit files" };
const PICK_WORDS: Record<LaneStage, string> = { voice: "voice", music: "music", sfx: "sound effects" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Minor 2: a name is cut to fit, so a long one can't push out what the line is about (its lane,
// its folder, the closing quote). A name: a variant or a pick in quotes. A place: a lane or a film.
const NAME_MAX = 48;
const PLACE_MAX = 40;
/** `s` on one line, cut to `max`; "" when nothing in it shows (minor 3). */
function named(s: string, max: number): string {
  const n = clip(oneLineOf(s), max);
  return n === "…" ? "" : n;
}
/** `“Night drive”`, or `fallback` for a name that shows nothing. */
const quoted = (s: string, fallback: string) => {
  const n = named(s, NAME_MAX);
  return n ? `“${n}”` : fallback;
};

/** "v6" on a one-film project; "Teaser v2" when there are more (R9). */
export function cutName(films: number, video: Pick<Video, "name">, versionId: string): string {
  const film = named(video.name, PLACE_MAX);
  return films > 1 && film ? `${film} ${versionId}` : versionId;
}

/** "9:16", "9:16 and 1:1", "9:16, 1:1 and 4:5". */
function andList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * §25.5: "“Launch carousel” v2 added: shorter headline". Named by the visual, never by a note. Versions of one visual in a
 * burst are one line, as cuts are.
 */
export function visualEvent(visual: Pick<Visual, "id" | "name">, version: Labelled & { label?: string }): LogEvent {
  const name = quoted(visual.name, "A visual");
  // A version with no label of its own says only that it was added: its id is not a description.
  const label = (version.label ?? "").trim() === "" ? "" : shortLabel(version);
  const tail = label ? `: ${label}` : "";
  return {
    area: "visuals", kind: "visual", merge: "count", subject: visual.id,
    text: `${name} ${version.id} added${tail}`,
    ref: visual.id, version: version.id,
    many: (n, subject) => `${n} versions added${subject ? ` to ${name}` : ""}, the latest ${version.id}${tail}`,
  };
}

/** A format's ratio label as stored ("9:16", "2.39:1"): never a free text, so nothing else gets in. */
const RATIO_LABEL = /^\d+(\.\d+)?:\d+(\.\d+)?$/;
const ratioLabels = (labels: readonly string[] = []) => labels.map((l) => oneLineOf(l)).filter((l) => RATIO_LABEL.test(l));

/**
 * "v6 added: launch 1.45x slower". A cut registered with its other shapes in the same call
 * (§21.4 `formats`) is still one line, one write: "v6 and its 9:16 and 1:1 added: launch 1.45x slower".
 */
export function cutEvent(films: number, video: Pick<Video, "id" | "name">, version: Labelled, formatLabels?: readonly string[]): LogEvent {
  const name = cutName(films, video, version.id);
  const label = shortLabel(version);
  const shapes = ratioLabels(formatLabels);
  return {
    area: "picture", kind: "cut", merge: "count", subject: video.id,
    text: shapes.length ? `${name} and its ${andList(shapes)} added: ${label}` : `${name} added: ${label}`,
    video: video.id, version: version.id,
    many: (n, subject) => {
      const film = named(video.name, PLACE_MAX);
      return `${n} cuts added${films > 1 && subject && film ? ` to ${film}` : ""}, the latest ${name}: ${label}`;
    },
  };
}

/**
 * §22.5: "9:16 added to v2" (POST /api/formats). Named as cuts are ("Teaser v2" when there are more
 * films); only the ratio and the cut, never a note. Formats added to one cut in a burst are one line
 * that names each ("9:16, 1:1 and 4:5 added to v2"); to several cuts, "3 formats added". A retried
 * request (the same format of the same cut) is absorbed.
 */
export function formatEvent(films: number, video: Pick<Video, "id" | "name">, versionId: string, format: { id: string; label: string }): LogEvent {
  const name = cutName(films, video, versionId);
  const label = ratioLabels([format.label])[0] ?? "A format";
  const tail = ` added to ${name}`;
  return {
    area: "picture", kind: "format", merge: "count", subject: `${video.id}/${versionId}`,
    text: `${label}${tail}`,
    video: video.id, version: versionId, ref: format.id,
    many: (n, subject, before) => {
      if (!subject) return `${n} formats added`;
      // The line so far names the ratios already in it; add this one when every name still reads as a ratio.
      const head = before?.endsWith(tail) ? before.slice(0, -tail.length) : "";
      const names = head.split(/, | and /);
      if (head && names.every((x) => RATIO_LABEL.test(x)) && names.length + 1 === n && !names.includes(label)) return `${andList([...names, label])}${tail}`;
      return `${n} formats added to ${name}`;
    },
  };
}

/** `Music: “Night drive, driving drop” added to deep-house`; a voice read is a "read". */
export function variantEvent(lane: Pick<Lane, "id" | "stage" | "name">, variant: Pick<Variant, "id" | "name">): LogEvent {
  const word = STAGE_WORDS[lane.stage];
  const [one, many] = lane.stage === "voice" ? ["read", "reads"] : ["variant", "variants"];
  const to = (name: string) => {
    const place = named(name, PLACE_MAX);
    return place && place !== word ? ` to ${place}` : "";
  };
  return {
    area: lane.stage, kind: "variant", merge: "count", subject: lane.name,
    text: `${word}: ${quoted(variant.name, `a ${one}`)} added${to(lane.name)}`,
    ref: `${lane.id}/${variant.id}`,
    many: (n, subject) => `${word}: ${plural(n, one, many)} added${to(subject)}`,
  };
}

/** `Voiceover: take 2 added to S1 “Every launch starts with a…”`. */
export function takeEvent(section: Pick<Section, "id" | "current">, take: Pick<Take, "id">, number: number): LogEvent {
  const where = section.id.toUpperCase();
  const line = oneLineOf(section.current);
  return {
    area: "voice", kind: "take", merge: "count", subject: where,
    text: `Voiceover: take ${number} added to ${where}${line ? ` ${quoted(clip(line, 32), "")}` : ""}`,
    ref: `${section.id}:${take.id}`,
    many: (n, subject) => `Voiceover: ${plural(n, "take", "takes")} added${subject ? ` to ${subject}` : ""}`,
  };
}

/** "Script set: 6 sections". §31.2.1: a film's script line is that film's (`video`), so Activity shows it only there. */
export function scriptEvent(sections: number, video: string | null = null): LogEvent {
  return { area: "script", kind: "script", merge: "replace", ...(video ? { video, subject: video } : {}), text: `Script set: ${plural(sections, "section", "sections")}` };
}

/** `Picks: voice “Vo Jules, full read”, music “Night drive, held back”`, the whole set after the change; for one film, `Picks for “Key”: …`. */
export function picksEvent(project: Pick<Project, "lanes">, lanes: Picks["lanes"], video?: Pick<Video, "id" | "name">): LogEvent {
  const parts: string[] = [];
  for (const lane of project.lanes) {
    const v = lane.variants.find((x) => x.id === lanes[lane.id]);
    if (v) parts.push(`${PICK_WORDS[lane.stage]} ${quoted(v.name, lane.stage === "voice" ? "a read" : "a variant")}`);
  }
  const film = video ? named(video.name, PLACE_MAX) : "";
  const head = film ? `Picks for ${quoted(film, "")}` : "Picks";
  // Per film, so one film's picks never replace another's line in the log.
  const scope = video ? { subject: video.id, video: video.id, version: null } : {};
  return { area: "mix", kind: "picks", merge: "replace", windowMs: PICKS_MERGE_MS, ...scope, text: parts.length ? `${head}: ${parts.join(", ")}` : `${video ? `${head} cleared` : "Picks cleared"}` };
}

/** "Picture locked at v6", "Picture unlocked". */
export function lockEvent(films: number, video: Pick<Video, "id" | "name" | "lockedVersion">): LogEvent {
  const film = named(video.name, PLACE_MAX);
  const text = video.lockedVersion ? `Picture locked at ${cutName(films, video, video.lockedVersion)}` : `Picture unlocked${films > 1 && film ? ` for ${film}` : ""}`;
  return { area: "picture", kind: "lock", merge: "replace", subject: video.id, text, video: video.id, version: video.lockedVersion };
}

/** §26: "Film “Key” shelved", "Film “Key” restored". One line per change; the last state wins, as a lock does. */
/** "Music: “Deep house” on Hero 60s and Teaser 15s"; with no film, "… on no film". */
export function variantFilmsEvent(lane: Pick<Lane, "id" | "stage">, variant: Pick<Variant, "id" | "name">, films: string[]): LogEvent {
  const word = STAGE_WORDS[lane.stage];
  const on = films.length === 0 ? "no film" : films.length === 1 ? films[0] : `${films.slice(0, -1).join(", ")} and ${films[films.length - 1]}`;
  return {
    area: lane.stage, kind: "variant", merge: "replace", subject: `${lane.id}/${variant.id}`,
    text: `${word}: ${quoted(variant.name, lane.stage === "voice" ? "a read" : "a variant")} on ${on}`,
    ref: `${lane.id}/${variant.id}`,
  };
}

export function filmEvent(video: Pick<Video, "id" | "name">, shelved: boolean): LogEvent {
  const text = ["Film", quoted(video.name, ""), shelved ? "shelved" : "restored"].filter(Boolean).join(" ");
  return { area: "picture", kind: "film", merge: "replace", subject: video.id, text, video: video.id, version: null };
}

/** "3 notes sent from Picture"; on Script, "1 note and 2 script edits sent from Script"; from more than one tab, "5 notes sent from several tabs". */
export function notesSentEvent(batch: Pick<Batch, "stage" | "noteIds" | "sectionIds">, video: string | null = null): LogEvent {
  const tab = batch.stage === null ? "" : TAB_NAMES[batch.stage];
  const notes = batch.noteIds.length;
  const edits = batch.sectionIds.length;
  const what = notes && edits
    ? `${plural(notes, "note", "notes")} and ${plural(edits, "script edit", "script edits")}`
    : edits ? plural(edits, "script edit", "script edits") : plural(notes, "note", "notes");
  return {
    area: "notes", kind: "notes-sent", merge: "count", count: Math.max(1, notes + edits), subject: tab, tab: batch.stage, video,
    text: `${what} sent from ${tab || "several tabs"}`,
    many: (n, subject) => `${plural(n, "note", "notes")} sent from ${subject || "several tabs"}`,
  };
}

/**
 * What identifies a reply, so a retried request isn't counted twice while a different one is: its
 * note ids, in order. A very long set is cut to a fingerprint, so the line's `ref` (300 characters)
 * always holds it.
 */
function replyKey(ids: string[]): string {
  const key = [...ids].sort().join(",");
  if (key.length <= 200) return `notes:${key}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return `notes:${ids.length}:${h.toString(36)}:${key.length}`;
}

const doneIn = (text: string) => Number(/\((\d+) done\)/.exec(text)?.[1] ?? 0);

/** "Agent replied to 3 notes (2 done)"; replies in a burst are one line that counts every note (R4, final review I1). */
export function repliesEvent(notes: Pick<Note, "id" | "status" | "stage">[], video: string | null = null): LogEvent {
  const said = (n: number, done: number) => `Agent replied to ${plural(n, "note", "notes")}${done ? ` (${done} done)` : ""}`;
  const done = notes.filter((n) => n.status === "done").length;
  const stages = new Set(notes.map((n) => n.stage));
  return {
    area: "notes", kind: "replies", merge: "count", count: Math.max(1, notes.length), tab: stages.size === 1 ? [...stages][0] : null, video,
    ref: replyKey(notes.map((n) => n.id)),
    text: said(notes.length, done),
    // The line says how many were done as it stood, so this call's are added to that.
    many: (n, _subject, before = "") => said(n, doneIn(before) + done),
  };
}

/**
 * The fix check: the user sent back a note the agent had fixed, as not fixed. "Sent back: Hold the title longer";
 * merged, "2 fixes sent back". The line opens the note's tab, and a retry of the same note isn't counted twice.
 */
export function sentBackEvent(note: Pick<Note, "id" | "text" | "stage" | "video">): LogEvent {
  const what = named(note.text, 80);
  return {
    area: "notes", kind: "sent-back", merge: "count", tab: note.stage, video: note.video ?? null, ref: `note:${note.id}`,
    text: what ? `Sent back: ${what}` : "A fix sent back",
    many: (n) => `${plural(n, "fix", "fixes")} sent back`,
  };
}

/**
 * Red, 4 Dec 2026 ("Add a little cross that removes it"): a note the user removed with its cross, "Note removed: Title
 * lands late", or put back with Undo, "Note put back: …". Merged, "2 notes removed".
 */
export function noteRemovedEvent(note: Pick<Note, "id" | "text" | "stage" | "video">, back = false): LogEvent {
  const what = named(note.text, 80);
  const head = back ? "Note put back" : "Note removed";
  return {
    area: "notes", kind: back ? "note-back" : "note-removed", merge: "count", tab: note.stage, video: note.video ?? null, ref: `note:${note.id}`,
    text: what ? `${head}: ${what}` : head,
    many: (n) => `${plural(n, "note", "notes")} ${back ? "put back" : "removed"}`,
  };
}

/** §46.3: the project's brand pack and style set or cleared. "Brand set: Caffeine · Demo video." */
export function brandEvent(label: string | null): LogEvent {
  return { area: "project", kind: "brand", merge: "replace", text: label ? `Brand set: ${named(label, 120)}` : "Brand cleared" };
}

/** §41: a house rule made, offered, kept, switched, edited or removed. "House rule kept: Never end on a chord." */
export type RuleAction = "added" | "offered" | "kept" | "declined" | "edited" | "on" | "off" | "removed";
export function ruleEvent(action: RuleAction, rule: { id: string; text: string }): LogEvent {
  const what = named(rule.text, 100);
  const head = { added: "House rule added", offered: "House rule offered", kept: "House rule kept", declined: "House rule declined", edited: "House rule edited", on: "House rule on", off: "House rule off", removed: "House rule removed" }[action];
  return { area: "project", kind: "rule", merge: "once", ref: `rule:${rule.id}`, text: what ? `${head}: ${what}` : head };
}

/** "File added: Creative brief (Scripts & docs)"; merged, "2 files added: Scripts & docs". */
export function fileEvent(entry: Pick<FileEntry, "kind" | "name">): LogEvent {
  const folder = FILE_FOLDERS[entry.kind];
  const name = named(entry.name, 60);
  return {
    area: "assets", kind: "files", merge: "count", subject: folder,
    text: name ? `File added: ${name} (${folder})` : `A file added: ${folder}`,
    many: (n, subject) => `${plural(n, "file", "files")} added${subject ? `: ${subject}` : ""}`,
  };
}

/** "Brought in 3 files with v6" (R9). Its variants leave Before the log (R5). */
export function broughtInEvent(added: { lane?: string; variant?: string }[], cut: string | null): LogEvent {
  return {
    area: "assets", kind: "files", merge: "count", count: Math.max(1, added.length), subject: cut ?? "",
    text: `Brought in ${plural(added.length, "file", "files")}${cut ? ` with ${cut}` : ""}`,
    clears: added.filter((a) => a.lane && a.variant).map((a) => `${a.lane}/${a.variant}`),
    many: (n, subject) => `Brought in ${plural(n, "file", "files")}${subject ? ` with ${subject}` : ""}`,
  };
}

/** A line somebody wrote (§22.7): never merged, except that an identical repeat isn't doubled. */
export function lineEvent(text: string, area: LogArea, link: { video?: string | null; version?: string | null; ref?: string | null } = {}): LogEvent {
  return { area, kind: "entry", merge: "once", text, ...link };
}

/** §43.9: what a render's one line says: as it runs, once it has landed, failed, or gone quiet. */
export type RenderPhase = "running" | "done" | "failed" | "quiet";

const MINUTE_MS = 60_000;

/** How long a render took, in words: "under a minute", "5 min", "1 h 20 min", "2 h". */
export function spanWords(ms: number): string {
  if (!(ms >= MINUTE_MS)) return "under a minute";
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * §43.9: "Rendering Hero v3: title up", "Rendered Hero v3: title up · 10:00 to 10:05 (5 min)", "Render failed: Hero v3 ·
 * 10:00 to 10:03 · <error>", "Render went quiet: Hero v3 · no word since 10:04". One line per render (its `ref`, the
 * render's id), never merged, updated in place by log.ts placeRenderLine. Progress is never written.
 */
export function renderEvent(r: RenderRecord, filmName: string, phase: RenderPhase): LogEvent {
  const film = named(filmName, PLACE_MAX) || named(r.film, PLACE_MAX) || "A film";
  const version = r.version ?? r.expected;
  const label = named(r.label, NAME_MAX);
  const what = `${film} ${version}${label ? `: ${label}` : ""}`;
  const start = new Date(r.startedAt);
  const end = new Date(r.endedAt ?? r.updatedAt);
  const span = `${clock(start)} to ${clock(end)}`;
  const text =
    phase === "running" ? `Rendering ${what}`
    : phase === "done" ? `Rendered ${what} · ${span} (${spanWords(end.getTime() - start.getTime())})`
    : phase === "failed" ? `Render failed: ${film} ${version} · ${span} · ${oneLineOf(r.error ?? "") || "The render failed"}`
    : `Render went quiet: ${film} ${version} · no word since ${clock(new Date(r.updatedAt))}`;
  return { area: "picture", kind: "render", merge: "never", text, ref: r.id, video: r.filmId, version: r.version };
}

