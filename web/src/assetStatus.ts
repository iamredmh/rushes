// Assets, round 2 (Red, 4 Dec 2026): a cut card says where the cut came from and where it stands, and a take row says
// whether it is the one in use, each only as far as the project's own data backs it. Nothing here is invented: the source
// file and commit are the ones the agent gave with the cut (desk views round 3: a version's `source`; older cuts have
// none and show none), and there is no named approver (a lock or a final is the approval the data keeps; guests on a
// share link leave notes, they don't approve).
import type { JumpTarget } from "./changelog.js";
import { finalState } from "./final.js";
import { noteOnFilm, picksForVideo } from "../../src/core/shared.js";
import { toCheck } from "../../src/core/noteState.js";
import type { Asset, LaneStage, Note, Picks, Video } from "./types.js";

/** The small chip on a cut's thumbnail: notes to check on it, or that it is final or locked. */
export interface CutChip {
  text: string;
  tone: "check" | "ok";
  tip: string;
}

type CutNote = Pick<Note, "stage" | "video" | "version" | "status" | "batch" | "checked" | "fixVersion">;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The film and version a cut or delivery file is, when both are still in the project. A format row is its cut's. */
function cutOf(asset: Pick<Asset, "kind" | "video" | "version">, videos: readonly Video[]): { video: Video; version: Video["versions"][number] } | null {
  if (asset.kind !== "cut" && asset.kind !== "delivery") return null;
  const video = videos.find((v) => v.id === asset.video);
  const version = video?.versions.find((v) => v.id === asset.version);
  return video && version ? { video, version } : null;
}

/**
 * What a cut's status chip says, or null. The notes the agent fixed in this cut and you have not checked come first,
 * since they want something of you; then Final (every check of a final render passed), then Locked (picture locked on
 * it). A format row carries none: its cut's card already does.
 */
export function cutChip(asset: Pick<Asset, "kind" | "video" | "version" | "format">, videos: readonly Video[], notes: readonly CutNote[]): CutChip | null {
  if (asset.format !== undefined) return null;
  const cut = cutOf(asset, videos);
  if (!cut) return null;
  const check = notes.filter((n) => n.fixVersion === cut.version.id && noteOnFilm(n, cut.video.id, videos) && toCheck(n)).length;
  if (check > 0) return { text: `${check} to check`, tone: "check", tip: `${plural(check, "note")} fixed in this cut, waiting for you to check` };
  if (finalState(cut.version) === "final") return { text: "Final", tone: "ok", tip: "Final render: every check passed" };
  if (cut.video.lockedVersion === cut.version.id) return { text: "Locked", tone: "ok", tip: "Picture is locked on this cut" };
  return null;
}

/**
 * What a cut was made from, as far as the notes say: the notes the agent answered with this cut ("2 notes on v1"), or
 * null when it answered none (a first cut, or one made without notes). The cut's own note shows as its short label.
 */
export function cutMadeFrom(asset: Pick<Asset, "kind" | "video" | "version" | "format">, videos: readonly Video[], notes: readonly CutNote[]): string | null {
  if (asset.format !== undefined) return null;
  const cut = cutOf(asset, videos);
  if (!cut) return null;
  const fixed = notes.filter((n) => n.fixVersion === cut.version.id && noteOnFilm(n, cut.video.id, videos));
  if (fixed.length === 0) return null;
  const on = [...new Set(fixed.map((n) => n.version).filter((v): v is string => !!v && v !== cut.version.id))];
  return `${plural(fixed.length, "note")}${on.length > 0 ? ` on ${on.join(", ")}` : ""}`;
}

/** A source file's name as the bin and cards show it: its last part ("titles.html"); the full path is its tip. */
const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
/** A commit as shown: a full hash is cut to its first 7 characters, as git shows it; anything else as given. */
const shortCommit = (c: string): string => (/^[0-9a-f]{8,}$/i.test(c) ? c.slice(0, 7) : c);

/**
 * What a cut was made from, as the agent said when it added the cut (a version's `source`): "titles.html · commit
 * 4f2a9c1", with the full path and commit for a tip. Null on a cut with none, every cut from before it included.
 */
export function cutSource(version: Pick<Video["versions"][number], "source">): { text: string; tip: string } | null {
  const s = version.source;
  const file = s?.file?.trim();
  const commit = s?.commit?.trim();
  if (!file && !commit) return null;
  const text = [file ? fileName(file) : null, commit ? `commit ${shortCommit(commit)}` : null].filter(Boolean).join(" · ");
  const tip = [file, commit ? `commit ${commit}` : null].filter(Boolean).join(" · ");
  return { text, tip };
}

/**
 * A cut card's Made from line: its source (cutSource) and the notes it answered (cutMadeFrom), "titles.html · commit
 * 4f2a9c1 · 2 notes on v1", or null when the data has neither.
 */
export function cutMadeFromLine(asset: Pick<Asset, "kind" | "video" | "version" | "format">, videos: readonly Video[], notes: readonly CutNote[]): string | null {
  if (asset.format !== undefined) return null;
  const cut = cutOf(asset, videos);
  if (!cut) return null;
  const parts = [cutSource(cut.version)?.text, cutMadeFrom(asset, videos, notes)].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Where a cut card's Open in Review goes: its film, at that cut, on the Timeline (and the format, on a format row). */
export function cutReview(asset: Pick<Asset, "kind" | "video" | "version" | "format">, videos: readonly Video[]): JumpTarget | null {
  const cut = cutOf(asset, videos);
  if (!cut) return null;
  return { tab: "picture", video: cut.video.id, version: cut.version.id, ...(asset.format !== undefined ? { format: asset.format } : {}) };
}

/** The Review tab a sound file belongs on, by its kind. */
export const SOUND_STAGE: Partial<Record<Asset["kind"], LaneStage>> = { voice: "voice", music: "music", sfx: "sfx" };
/** The tab's name on the desk. */
export const SOUND_TAB: Record<"voice" | "music" | "sfx", string> = { voice: "Voice", music: "Music", sfx: "Effects" };

/** The films a read, bed or pass is on. */
const filmsOf = (asset: Pick<Asset, "video" | "videos">): string[] => asset.videos ?? (asset.video ? [asset.video] : []);

/** The film whose take in use a sound row is measured against: the one asked for if the take is on it, else its first. */
export function soundFilm(asset: Pick<Asset, "video" | "videos">, film: string | null | undefined): string | null {
  const films = filmsOf(asset);
  if (film && (films.length === 0 || films.includes(film))) return film;
  return films[0] ?? film ?? null;
}

/** §27.6: whether this read, bed or pass is the one `film` uses for its sound. */
export function soundInUse(asset: Pick<Asset, "kind" | "lane" | "variant" | "video" | "videos">, picks: Picks, film: string | null | undefined): boolean {
  const stage = SOUND_STAGE[asset.kind];
  if (!stage || !asset.lane || !asset.variant) return false;
  const on = soundFilm(asset, film);
  const u = picksForVideo(picks, on).use?.[stage as "voice" | "music" | "sfx"];
  return u !== undefined && u.lane === asset.lane && u.variant === asset.variant;
}

/** Where a sound row's Open in Voice / Music / Effects goes: that tab, on its film, at that take. */
export function soundReview(asset: Pick<Asset, "kind" | "lane" | "variant" | "video" | "videos">, film: string | null | undefined): JumpTarget | null {
  const stage = SOUND_STAGE[asset.kind];
  if (!stage || !asset.lane || !asset.variant) return null;
  const on = soundFilm(asset, film);
  return { tab: stage, ...(on ? { video: on } : {}), row: `${asset.lane}/${asset.variant}` };
}
