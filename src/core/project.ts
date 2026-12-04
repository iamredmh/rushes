import { basename } from "node:path";
import { variantFilms, type Cue, type FileEntry, type FileKind, type Final, type Format, type Lane, type LaneStage, type Note, type Project, type Variant, type Version, type VersionSource, type Video } from "./schema.js";
import { newProjectId, slugify, uniqueId } from "./ids.js";
import { InvalidError, NotFoundError, RushesError } from "./errors.js";
import { checkCueFile } from "./cues.js";
import { MAX_FORMATS, durationWarning, ratioId, sameShape, settleLabel, versionFormats } from "./formats.js";
import { oneLineOf } from "./labels.js";
import type { Store } from "./store.js";

/** Sets `p.id` when missing. Returns whether it changed anything. */
export function ensureProjectId(p: Project): boolean {
  if (p.id) return false;
  p.id = newProjectId();
  return true;
}

// One in-flight (or settled) promise per store, so the server's own startup ensure and the
// app's lazy one (a request that lands before startup's own ensure completes) always converge
// on the same call: whichever runs first registers the promise here, synchronously, before any
// `await` yields control, so a second caller for the same store only ever awaits it, never
// triggers a second store.update (which would otherwise bump project.json's rev a second time
// even though ensureProjectId itself is a no-op once the id is already set).
const ensuring = new WeakMap<Store, Promise<string>>();

/** The project's id, generated and persisted the first time this is called for a given store. */
export function ensureProjectIdOnce(store: Store): Promise<string> {
  let p = ensuring.get(store);
  if (!p) {
    p = (async () => {
      const project = await store.read("project");
      if (project.id) return project.id;
      const { data } = await store.update("project", ensureProjectId);
      return data.id!;
    })();
    ensuring.set(store, p);
  }
  return p;
}

export interface AddVersionInput {
  /** Video id or display name. A new video is created when no id matches. */
  video: string;
  /** Manifest path (already passed through toManifestPath). */
  file: string;
  note?: string;
  /** §22.4: a short label, 48 characters at most (checked by the caller). Stored on one clean line. */
  label?: string;
  duration?: number | null;
  fps?: number | null;
  /** §21.3: the primary render's picture size as shown, when known. */
  width?: number | null;
  height?: number | null;
  /** §42.4: a final render, with its checks and delivery. */
  final?: Final | null;
  /** What the cut was made from (round 3): its source file (a manifest path) and commit. Either may be left out. */
  source?: VersionSource;
}

/** §26: a film is in play unless it has been shelved. */
export const inPlay = (video: Pick<Video, "shelved">): boolean => !video.shelved;

/** §26: a note is in play unless it is on a shelved film. A note on no film, or on a film that is gone, always is. */
export function noteInPlay(note: Pick<Note, "video">, project: Pick<Project, "videos">): boolean {
  if (!note.video) return true;
  const film = project.videos.find((v) => v.id === note.video);
  return !film || inPlay(film);
}

/**
 * §26: shelves a film (keeping the time it was first shelved), or restores it by removing the mark. Nothing else about the
 * film changes: its cuts, notes, picks, takes and lock stay as they were. The same call twice is the same as once.
 */
export function shelveFilm(p: Project, videoRef: string, shelved: boolean, now = new Date()): Video {
  const video = resolveVideo(p, videoRef);
  if (shelved) {
    if (!video.shelved) video.shelved = now.toISOString();
  } else {
    delete video.shelved;
  }
  return video;
}

/** `restored` is true when the cut brought a shelved film back (§26): new work means the film is in play again. */
export function addVersion(p: Project, input: AddVersionInput, now = new Date()): { video: Video; version: Version; restored: boolean } {
  const vid = slugify(input.video);
  let video = p.videos.find((v) => v.id === input.video || v.id === vid);
  const restored = !!video?.shelved;
  if (video) delete video.shelved;
  if (!video) {
    video = { id: uniqueId(vid, p.videos.map((v) => v.id)), name: input.video, versions: [], lockedVersion: null };
    p.videos.push(video);
  }
  const n = video.versions.reduce((max, v) => Math.max(max, Number(v.id.replace(/^v/, "")) || 0), 0) + 1;
  const prev = latestVersion(video);
  const duration = input.duration ?? null;
  // Inherited shots are a copy of the previous version's, but one that starts at or past a
  // shorter cut's duration can't belong to it: drop it rather than carry a shot nothing can
  // ever reach (M4). Left alone when the duration isn't known yet.
  const shots = prev ? (duration === null ? prev.shots : prev.shots.filter((s) => s.start < duration)) : [];
  const version: Version = {
    id: `v${n}`,
    file: input.file,
    duration,
    fps: input.fps ?? null,
    addedAt: now.toISOString(),
    note: input.note ?? "",
    label: oneLineOf(input.label ?? ""),
    shots: shots.map((s) => ({ ...s })),
    proxies: {},
    width: input.width ?? null,
    height: input.height ?? null,
    formats: [],
    ...(input.final ? { final: input.final } : {}),
    ...(input.source && (input.source.file || input.source.commit)
      ? { source: { ...(input.source.file ? { file: input.source.file } : {}), ...(input.source.commit ? { commit: input.source.commit } : {}) } }
      : {}),
  };
  video.versions.push(version);
  return { video, version, restored };
}

export function latestVersion(video: Video): Version | undefined {
  return video.versions[video.versions.length - 1];
}

/** The named version, or the newest when `versionId` is undefined. */
function resolveVersion(video: Video, versionId: string | undefined): Version {
  if (versionId === undefined) {
    const v = latestVersion(video);
    if (!v) throw new NotFoundError("version", "(none)");
    return v;
  }
  const v = video.versions.find((x) => x.id === versionId);
  if (!v) throw new NotFoundError("version", versionId);
  return v;
}

export interface AddVariantInput {
  stage: LaneStage;
  /** Lane id. Defaults to the round name, slugged, or the stage name, e.g. "music". Wins over `round`. */
  lane?: string;
  /**
   * Round name for voice reads, e.g. "Round 2 · Gerald, tone". Reads in one round are compared
   * side by side; a new direction gets a new round. With no `lane`, the lane id is this name
   * slugged, and a new lane is created on first use, named for it.
   */
  round?: string;
  name: string;
  file: string;
  meta?: Record<string, string | number>;
  /** The one-line description the lane card shows. Stored as `meta.description`; wins over a `description` inside `meta`. */
  description?: string;
  cues?: { name: string; t: number; file?: string }[];
  /**
   * Video id or name of the film, or films, this is for: only those films' tabs list it. Left out, the
   * film is worked out from the names (see inferFilm); with none found, it is on no film until someone
   * puts it on one (in a project with one film, it is on that one).
   */
  video?: string | string[];
}

/** The words of a name or file name, lower-cased: "f3a SFX pass 3" and "f3a-sfx-v3.wav" both start with "f3a". */
const firstWord = (text: string): string => text.replace(/\.[a-z0-9]{2,4}$/i, "").toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "";

/**
 * The film a variant is for when nobody said: the one film in play whose name starts with the same
 * word as the variant's name or its file's name ("f3a One phone, four buttons" and "f3a SFX pass 3").
 * With none matching, or more than one, no film: the variant is then on no film until someone puts it on one.
 */
export function inferFilm(p: Project, name: string, file: string): string | undefined {
  const words = new Set([firstWord(name), firstWord(basename(file))].filter((w) => w.length >= 2));
  const films = p.videos.filter((v) => inPlay(v) && words.has(firstWord(v.name)));
  return films.length === 1 ? films[0].id : undefined;
}

const LANE_NAMES: Record<LaneStage, string> = { voice: "Voiceover", music: "Music", sfx: "Sound effects" };

export function addVariant(p: Project, input: AddVariantInput, now = new Date()): { lane: Lane; variant: Variant } {
  // The film and (§23) the cues first, so an unknown film or a cue refused for its file leaves the
  // project untouched.
  const videos = input.video === undefined ? [inferFilm(p, input.name, input.file)].filter((v) => v !== undefined) : filmIds(p, input.video);
  const cues: Cue[] = [];
  for (const c of input.cues ?? []) {
    const cue: Cue = { id: uniqueId(slugify(c.name), cues.map((x) => x.id)), name: c.name, t: c.t };
    if (c.file !== undefined) cue.file = checkCueFile(c.name, c.file);
    cues.push(cue);
  }
  // Lane ids are capped at 64 by the schema; a slug can outgrow its source (NFKD splits ligatures).
  const laneId = slugify(input.lane ?? input.round ?? input.stage).slice(0, 64).replace(/-+$/, "");
  let lane = p.lanes.find((l) => l.id === laneId);
  if (lane && lane.stage !== input.stage) throw new InvalidError(`Lane "${laneId}" belongs to ${lane.stage}, not ${input.stage}`);
  if (!lane) {
    lane = { id: laneId, stage: input.stage, name: input.round ?? input.lane ?? LANE_NAMES[input.stage], variants: [] };
    p.lanes.push(lane);
  }
  const variant: Variant = {
    id: uniqueId(slugify(input.name), lane.variants.map((v) => v.id)),
    name: input.name,
    file: input.file,
    meta: input.description === undefined ? { ...input.meta } : { ...input.meta, description: input.description },
    cues,
    addedAt: now.toISOString(),
  };
  if (videos.length > 0) variant.videos = videos;
  for (const film of videos) recordMadeFor(p, variant, film);
  // On no named film, it is still on the film of a one-film project (schema.ts onFilm): the commonest route.
  if (videos.length === 0 && p.videos.length === 1) recordMadeFor(p, variant, p.videos[0].id);
  lane.variants.push(variant);
  return { lane, variant };
}

/** §27.6: note the cut `film` is on now as the one this take was made for. A film with no cut leaves no entry. */
function recordMadeFor(p: Project, variant: Variant, film: string): void {
  const video = p.videos.find((v) => v.id === film);
  const cut = video && latestVersion(video);
  if (cut) (variant.madeFor ??= {})[film] = cut.id;
}

/** Film ids for one ref or several (id or name each), each once, in the order given. Throws on an unknown film. */
function filmIds(p: Project, refs: string | string[]): string[] {
  return [...new Set((Array.isArray(refs) ? refs : [refs]).map((r) => resolveVideo(p, r).id))];
}

/**
 * Put a read, bed or pass on exactly these films (ids or names); an empty list puts it on none.
 * Returns the films it left, so the caller can drop those films' picks of it.
 */
export function setVariantFilms(p: Project, laneId: string, variantId: string, refs: string[]): { lane: Lane; variant: Variant; left: string[] } {
  const lane = p.lanes.find((l) => l.id === laneId);
  const variant = lane?.variants.find((v) => v.id === variantId);
  if (!lane || !variant) throw new NotFoundError("variant", `${laneId}/${variantId}`);
  const videos = filmIds(p, refs);
  const was = variantFilms(variant);
  const left = was.filter((v) => !videos.includes(v));
  delete variant.video;
  if (videos.length > 0) variant.videos = videos;
  else delete variant.videos;
  // §27.6: a film it joins records the cut it has now; one it stays on keeps what it had; one it leaves is forgotten.
  for (const film of videos) if (!was.includes(film) && variant.madeFor?.[film] === undefined) recordMadeFor(p, variant, film);
  if (variant.madeFor) {
    for (const film of Object.keys(variant.madeFor)) if (!videos.includes(film)) delete variant.madeFor[film];
    if (Object.keys(variant.madeFor).length === 0) delete variant.madeFor;
  }
  return { lane, variant, left };
}

export interface AddFileInput {
  kind: FileKind;
  /** Manifest path (already passed through toManifestPath). */
  file: string;
  /** Shown in the library. Defaults to the file's base name. */
  name?: string;
  note?: string;
  /** Video id or name this file belongs to, e.g. a delivery or export for a specific film. */
  video?: string;
}

const FILE_NAME_MAX = 120;
// Leaves room for uniqueId's "-2", "-3" ... suffix and the odd longer one, well inside the
// schema's 64-character id cap.
const FILE_SLUG_MAX = 58;

/** `base`, cut to at most `max` characters, preferring to cut at a `-` so the id still reads as
 *  whole words rather than stopping mid-word. */
function trimSlugBase(base: string, max: number): string {
  if (base.length <= max) return base;
  const cut = base.slice(0, max);
  const dash = cut.lastIndexOf("-");
  return dash > max / 2 ? cut.slice(0, dash) : cut;
}

/** Registers a project file (a doc, image, caption, export, delivery or edit file) in the library. */
export function addFile(p: Project, input: AddFileInput, now = new Date()): FileEntry {
  const given = input.name?.trim();
  let name: string;
  if (given) {
    if (given.length > FILE_NAME_MAX) throw new InvalidError("Name is over 120 characters");
    name = given;
  } else {
    const base = basename(input.file);
    name = base.length > FILE_NAME_MAX ? `${base.slice(0, FILE_NAME_MAX - 1)}…` : base;
  }
  const video = input.video ? resolveVideo(p, input.video).id : null;
  const entry: FileEntry = {
    id: uniqueId(trimSlugBase(slugify(name), FILE_SLUG_MAX), p.files.map((f) => f.id)),
    kind: input.kind,
    file: input.file,
    name,
    note: input.note ?? "",
    video,
    addedAt: now.toISOString(),
  };
  p.files.push(entry);
  return entry;
}

/**
 * Finds a video by id, slug or name, so routes, MCP tools and the CLI all accept either
 * "Hero 60s" or "hero-60s". Tried in order: exact id, then `slugify(ref)`, then a
 * case-insensitive exact name match.
 */
export function resolveVideo(p: Project, ref: string): Video {
  const byId = p.videos.find((v) => v.id === ref);
  if (byId) return byId;
  const slug = slugify(ref);
  const bySlug = p.videos.find((v) => v.id === slug);
  if (bySlug) return bySlug;
  const lower = ref.toLowerCase();
  const byName = p.videos.find((v) => v.name.toLowerCase() === lower);
  if (byName) return byName;
  throw new NotFoundError("video", ref);
}

export interface ShotInput {
  name: string;
  start: number;
  tag?: string;
}

/** Replaces a version's shot list: sorted by start, renumbered from 1. */
export function setShots(p: Project, videoId: string, versionId: string | undefined, shots: ShotInput[]): Version {
  const video = resolveVideo(p, videoId);
  const version = resolveVersion(video, versionId);
  if (shots.length > 200) throw new InvalidError("A shot list holds at most 200 shots");
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start === sorted[i - 1].start) throw new InvalidError(`Two shots start at ${sorted[i].start.toFixed(2)} s`);
  }
  if (version.duration !== null) {
    const late = sorted.find((s) => s.start >= version.duration!);
    if (late) throw new InvalidError(`Shot starts at ${late.start.toFixed(2)} s, at or after the cut's duration`);
  }
  version.shots = sorted.map((s, i) => ({ n: i + 1, name: s.name, start: s.start, tag: s.tag ?? "" }));
  return version;
}

/** Locks a video's picture at a version, or unlocks it when `versionId` is null. */
export function lockPicture(p: Project, videoId: string, versionId: string | null): Video {
  const video = resolveVideo(p, videoId);
  if (versionId !== null && !video.versions.some((v) => v.id === versionId)) throw new NotFoundError("version", versionId);
  video.lockedVersion = versionId;
  return video;
}

/** The cut `videoRef`/`versionId` names, defaulting to the newest cut of the only or newest film (§21.4, R16). */
export function resolveCut(p: Project, videoRef?: string, versionId?: string): { video: Video; version: Version } {
  let video: Video | undefined;
  if (videoRef !== undefined) video = resolveVideo(p, videoRef);
  else {
    let newest: string | null = null;
    for (const v of p.videos) {
      const last = latestVersion(v);
      if (last && (newest === null || last.addedAt >= newest)) {
        newest = last.addedAt;
        video = v;
      }
    }
  }
  if (!video) throw new RushesError("There's no cut to add a format to yet. Register one with rushes_add_version first.", 404, "no_cut");
  return { video, version: resolveVersion(video, versionId) };
}

export interface AddFormatInput {
  /** Video id or name. Defaults to the newest cut's film (R16). */
  video?: string;
  /** Defaults to that film's newest version. */
  version?: string;
  /** Manifest path (already passed through toManifestPath). */
  file: string;
  /** The render's picture size as shown (probeVideo applies rotation and pixel shape). */
  width: number;
  height: number;
  duration: number | null;
  fps: number | null;
  /** §21.4: only a hint, for a ratio that isn't a standard one (R10). */
  label?: string;
  /** The primary's own size, read by the caller when the version has none yet (a cut from before formats). */
  primarySize?: { width: number; height: number } | null;
}

export interface AddFormatResult { video: Video; version: Version; format: Format; warning: string | null; labelNote: string | null }

/** A size the probe or the caller gave that isn't a picture size is a refusal, not a crash. */
function checkedLabel(width: number, height: number, hint?: string): { label: string; note: string | null } {
  try {
    return settleLabel(width, height, hint);
  } catch (e) {
    if (e instanceof RangeError) throw new RushesError(`${width}×${height} isn't a picture size.`, 400, "bad_size", { width, height });
    throw e;
  }
}

/**
 * §21.3: registers another shape of a cut. Refuses a ratio the cut already has, and a ninth shape.
 * Atomic: every check runs on local values, and the version is written only once all of them pass.
 */
export function addFormat(p: Project, input: AddFormatInput, now = new Date()): AddFormatResult {
  const { video, version } = resolveCut(p, input.video, input.version);
  let primary: { width: number; height: number } | null = version.width !== null && version.height !== null ? { width: version.width, height: version.height } : null;
  if (!primary) {
    if (!input.primarySize) {
      throw new RushesError(
        `Rushes can't read ${version.id}'s own picture size, so it can't tell a new shape from it. Check that the cut's file is there and that ffprobe is installed.`,
        422, "no_primary_size", { version: version.id },
      );
    }
    primary = { width: input.primarySize.width, height: input.primarySize.height };
    checkedLabel(primary.width, primary.height);
  }
  const { label, note } = checkedLabel(input.width, input.height, input.label);
  const id = ratioId(label);
  const shapes = versionFormats({ ...version, width: primary.width, height: primary.height });
  // The same id, or a ratio within 1% under another label (final review M1): either way, one shape.
  const taken = shapes.find((f) => f.id === id) ?? shapes.find((f) => sameShape(f, input));
  if (taken) {
    throw new RushesError(`${version.id} already has ${taken.label}. Register a re-render as a new version.`, 409, "same_ratio", { version: version.id, id: taken.id, label: taken.label, file: taken.file });
  }
  if (shapes.length >= MAX_FORMATS) {
    throw new RushesError(`${version.id} already has ${MAX_FORMATS} formats, the most one cut can have.`, 400, "too_many_formats", { version: version.id });
  }
  const format: Format = { id, label, file: input.file, width: input.width, height: input.height, duration: input.duration, fps: input.fps, addedAt: now.toISOString() };
  // Every check has passed: now, and only now, the version changes.
  version.width = primary.width;
  version.height = primary.height;
  version.formats.push(format);
  return { video, version, format, warning: durationWarning(label, input.duration, version.duration), labelNote: note };
}

/** The last shot whose start is at or before `t` (the desk's too: one copy, in shared.ts). */
export { shotAt } from "./shared.js";
