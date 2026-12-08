// Rules the server and the desk both apply, written once. This file imports nothing, types included, so the desk's
// bundle takes it as it is (test/core/shared.test.ts checks that). The desk kept its own copies of these in
// web/src/lib.ts, held equal by tests; now both sides import this one (audit 2026-11-30). Inputs are described by
// their shape rather than the schema's types, which would pull zod in.

/** Does this line fit its slot at reading speed? "tight" means over 80% of the slot. */
export type FitState = "ok" | "tight" | "over";
export function fit(text: string, slotSeconds: number, wordsPerSecond: number): { words: number; seconds: number; ratio: number; state: FitState } {
  const words = (text.trim().match(/\S+/g) ?? []).length;
  const seconds = words / wordsPerSecond;
  const ratio = slotSeconds > 0 ? seconds / slotSeconds : Infinity;
  const state: FitState = ratio > 1 ? "over" : ratio > 0.8 ? "tight" : "ok";
  return { words, seconds, ratio, state };
}

/** A script row counts as changed when the user's version differs from the agent's line. */
export function isChanged(s: { proposed: string | null; current: string }): boolean {
  return s.proposed !== null && s.proposed.trim() !== s.current.trim();
}

/** The last shot whose start is at or before `t`, or null when `t` is before the first shot. */
export function shotAt(shots: readonly { start: number; n: number; name: string }[], t: number): { n: number; name: string } | null {
  let found: { start: number; n: number; name: string } | null = null;
  for (const s of shots) {
    if (s.start <= t && (!found || s.start > found.start)) found = s;
  }
  return found ? { n: found.n, name: found.name } : null;
}

/** "Rise" | "Fall" | "Louder 3 dB" | "Quieter 3 dB". */
export function markLabel(m: { kind: "rise" | "fall" | "louder" | "quieter"; db?: number }): string {
  const label = m.kind === "rise" ? "Rise" : m.kind === "fall" ? "Fall" : m.kind === "louder" ? "Louder" : "Quieter";
  return m.db === undefined ? label : `${label} ${m.db} dB`;
}

/** §19.6, §29: a sound's level in dB, −24..12 in 0.5 dB steps (PUT /api/picks refuses anything else). */
export const LEVEL_MIN = -24;
export const LEVEL_MAX = 12;
export const LEVEL_STEP = 0.5;

type Levels = { voice?: number; music?: number; sfx?: number };
const SOUNDS = ["voice", "music", "sfx"] as const;
/**
 * §29: whether a film's levels are still the last balance's own (or none are set): the Balance button shows pressed,
 * and the server balances again by itself when the take in use changes.
 */
export function balanceOwned(own: { levels: Levels; balanced?: { levels: Levels } | null }): boolean {
  const b = own.balanced;
  return b ? SOUNDS.every((k) => (own.levels[k] ?? 0) === (b.levels[k] ?? 0)) : SOUNDS.every((k) => (own.levels[k] ?? 0) === 0);
}

/** The picks one film plays: its own entry, or nothing picked. With no film named, the project-wide set. */
export function picksForVideo<
  P extends { videos?: Record<string, { lanes?: Record<string, string>; levels?: Levels; use?: Record<string, unknown>; balanced?: unknown } | undefined> },
>(picks: P, videoId: string | null | undefined): P {
  if (!videoId) return picks;
  const own = picks.videos && Object.hasOwn(picks.videos, videoId) ? picks.videos[videoId] : undefined;
  return { ...picks, lanes: { ...(own?.lanes ?? {}) }, levels: { ...(own?.levels ?? {}) }, use: { ...(own?.use ?? {}) }, balanced: own?.balanced, sections: {}, videos: {} } as P;
}

/** The films a read, bed or pass is on: its `videos`, or an older project's one `video`, or none. */
export function variantFilms(v: { videos?: string[] | null; video?: string | null }): string[] {
  return v.videos ?? (v.video === undefined || v.video === null ? [] : [v.video]);
}

/**
 * §31.2.4: whether a read, bed or pass is on a film. One on no film is on the project's first film (`videos[0]`):
 * nothing is on no film, and the one-time move (§31.4) writes that down.
 */
export function onFilm(v: { videos?: string[] | null; video?: string | null }, videoId: string, videos: readonly { id: string }[]): boolean {
  const films = variantFilms(v);
  return films.length === 0 ? videos.length === 0 || videos[0].id === videoId : films.includes(videoId);
}

/** The lanes one film hears: each keeps only the variants on that film (see onFilm); a lane left with none is dropped. */
export function lanesForVideo<L extends { variants: { videos?: string[] | null; video?: string | null }[] }>(lanes: L[], videoId: string | null | undefined, videos: readonly { id: string }[]): L[] {
  if (!videoId) return lanes;
  return lanes.map((l) => ({ ...l, variants: l.variants.filter((v) => onFilm(v, videoId, videos)) })).filter((l) => l.variants.length > 0);
}

/** Whether something that names `own` (a film id, or none) is on `film`. On no film is on the first film. */
export function ownsFilm(own: string | null | undefined, film: string, videos: readonly { id: string }[]): boolean {
  return own ? own === film : videos.length === 0 || videos[0].id === film;
}

/**
 * §31.5: whether a note shows on `film`. A note on a visual shows on every film (Visuals are shared, §31.2.3); any
 * other note is its film's, and one that names none is the first film's. With no film named, every note.
 */
export function noteOnFilm(note: { stage: string; video?: string | null }, film: string | null | undefined, videos: readonly { id: string }[]): boolean {
  if (!film || note.stage === "visuals") return true;
  return ownsFilm(note.video, film, videos);
}

/** §21.6, §15.5: the extensions a cut or a format may have, lower-case, no dot. Anything else isn't video. */
export const VIDEO_EXT: ReadonlySet<string> = new Set(["mp4", "mov", "m4v", "webm", "mkv"]);

/**
 * §16.3: the only extensions Open will act on, lower-case and without the dot. Anything else is refused before any
 * stat or spawn: Rushes never opens a script, app or archive, since on macOS opening those can run code. svg is left
 * out on purpose: an SVG often opens in a browser and can carry script.
 */
export const OPEN_SAFE_EXT: ReadonlySet<string> = new Set([
  "md", "txt", "pdf", "srt", "vtt",
  "png", "jpg", "jpeg", "gif", "webp",
  "mp4", "mov", "m4v", "webm", "mkv",
  "wav", "mp3", "m4a", "aac", "flac", "ogg",
  "prproj", "drp",
]);

/** §41: the house rules the agent follows now (on, in the order they were made). */
export const activeRules = <R extends { status: string }>(file: { rules: R[] }): R[] => file.rules.filter((r) => r.status === "on");

/** §41: what leads every prompt the agent gets: the rules that are on, numbered. Empty with none on. */
// §46.4: the project's brand style adds its own rules after the house rules, numbered with them and each marked with the
// style it comes from. The project's own rules come first and win where the two disagree.
export function rulesPreamble(file: { rules: { text: string; status: string }[] }, styleRules: readonly string[] = []): string {
  const lines = [...activeRules(file).map((r) => r.text), ...styleRules];
  if (!lines.length) return "";
  const head = "House rules for this project. Follow them in every change, on every film:";
  const wins = styleRules.length && lines.length > styleRules.length ? ["Where a house rule and a brand rule disagree, the house rule wins."] : [];
  return [head, ...lines.map((t, i) => `${i + 1}. ${t}`), ...wins].join("\n");
}
