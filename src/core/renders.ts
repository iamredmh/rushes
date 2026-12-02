import { slugify } from "./ids.js";

/**
 * Render records (§43.2): what Rushes knows about a render the agent is making - which film, which
 * version it will become, progress, ETA, stalled or failed. Pure functions over a RendersFile; the
 * server owns storage and broadcasting. NOTE: it imports slugify from ids.ts, which pulls in node:crypto;
 * split slugify out before the web app imports this module.
 */

export type RenderState = "running" | "done" | "failed";

export interface RenderRecord {
  id: string;
  /** The film as the agent named it (id or name). */
  film: string;
  /** The film's id once known, else null (a film's first cut has no id yet). */
  filmId: string | null;
  label: string;
  /** The version this render is expected to become, e.g. "v13". */
  expected: string;
  startedAt: string;
  updatedAt: string;
  /** 0..1, or null before any progress report. */
  progress: number | null;
  etaSec: number | null;
  /** Where progress started moving from; ETA is measured against it. */
  firstProgress: { at: string; value: number } | null;
  /** True once the render has reported any progress. */
  reported: boolean;
  state: RenderState;
  endedAt: string | null;
  error: string | null;
  /** The version it landed as. */
  version: string | null;
}

export interface RendersFile {
  renders: RenderRecord[];
}

export interface RenderReport {
  progress?: number;
  etaSec?: number;
  state?: "running" | "failed";
  error?: string;
}

/** Stalled after this long with no update, for a render that has reported progress. */
export const STALL_MS = 600_000;
/** A render that reported progress fails after this long with no update. */
export const REPORTED_FAIL_MS = 7_200_000;
/** A render that never reported progress fails after this long. */
export const SILENT_FAIL_MS = 21_600_000;
/** Ended records are dropped this long after they end. */
export const KEEP_ENDED_MS = 86_400_000;
export const RENDERS_MAX = 50;
/** Progress must have moved for this long before an ETA is worked out from it. */
export const ETA_MIN_MS = 20_000;
/** Longest the server waits before broadcasting a change. */
export const BROADCAST_MS = 500;

const MINUTE_MS = 60_000;

function versionNumber(v: string): number {
  const m = /^v(\d+)$/.exec(v);
  return m ? Number(m[1]) : 0;
}

/** Same film for counting purposes: equal known ids, or the same name as given. */
function sameFilm(r: RenderRecord, film: string, filmId: string | null): boolean {
  return (filmId !== null && r.filmId === filmId) || r.film === film;
}

/** True when the record is for this film: by id, or (id unknown) by the film's id, name or slug of its name. */
export function matchesFilm(r: RenderRecord, film: { id: string; name: string }): boolean {
  if (r.filmId !== null) return r.filmId === film.id;
  return r.film === film.id || r.film === film.name || r.film === slugify(film.name);
}

/** Adds a running record whose `expected` is the film's next version, counting renders already running. */
export function startRender(
  f: RendersFile,
  input: { id: string; film: string; filmId: string | null; label: string; versions: readonly string[] },
  now: Date,
): RenderRecord {
  const highest = input.versions.reduce((n, v) => Math.max(n, versionNumber(v)), 0);
  const running = f.renders.filter((r) => r.state === "running" && sameFilm(r, input.film, input.filmId)).length;
  const iso = now.toISOString();
  const record: RenderRecord = {
    id: input.id,
    film: input.film,
    filmId: input.filmId,
    label: input.label,
    expected: `v${highest + 1 + running}`,
    startedAt: iso,
    updatedAt: iso,
    progress: null,
    etaSec: null,
    firstProgress: null,
    reported: false,
    state: "running",
    endedAt: null,
    error: null,
    version: null,
  };
  f.renders.push(record);
  return record;
}

function end(r: RenderRecord, state: "done" | "failed", now: Date): void {
  const iso = now.toISOString();
  r.state = state;
  r.endedAt = iso;
  r.updatedAt = iso;
  r.etaSec = null;
}

/**
 * Applies a progress/state report to a running record. Null when there is no such render; an ended
 * render is returned unchanged. `changed` is whether anything the chip shows moved (a bare heartbeat
 * still refreshes updatedAt).
 */
export function reportRender(
  f: RendersFile,
  id: string,
  report: RenderReport,
  now: Date,
): { record: RenderRecord; changed: boolean } | null {
  const r = f.renders.find((x) => x.id === id);
  if (!r) return null;
  if (r.state !== "running") return { record: r, changed: false };
  const before = { progress: r.progress, etaSec: r.etaSec, state: r.state, error: r.error };

  r.updatedAt = now.toISOString();
  if (report.progress !== undefined) {
    const p = Math.min(1, Math.max(0, report.progress));
    const dropped = r.progress !== null && p < r.progress;
    r.progress = p;
    r.reported = true;
    if (r.firstProgress === null || dropped) r.firstProgress = { at: r.updatedAt, value: p };
    const elapsed = now.getTime() - new Date(r.firstProgress.at).getTime();
    const p0 = r.firstProgress.value;
    r.etaSec = elapsed >= ETA_MIN_MS && p > p0 ? Math.round(((1 - p) * (elapsed / 1000)) / (p - p0)) : null;
  }
  if (report.etaSec !== undefined) r.etaSec = report.etaSec;
  if (report.state === "failed") {
    end(r, "failed", now);
    r.error = report.error || "The render failed";
  }

  const changed = r.progress !== before.progress || r.etaSec !== before.etaSec || r.state !== before.state || r.error !== before.error;
  return { record: r, changed };
}

/**
 * A cut landed as `version`. Ends the running render with `renderId`, else the film's oldest running
 * render (which also learns the film's id). Null when nothing matches.
 */
export function landCut(
  f: RendersFile,
  film: { id: string; name: string },
  version: string,
  renderId: string | undefined,
  now: Date,
): RenderRecord | null {
  const r =
    renderId !== undefined
      ? f.renders.find((x) => x.id === renderId && x.state === "running")
      : f.renders.find((x) => x.state === "running" && matchesFilm(x, film));
  if (!r) return null;
  end(r, "done", now);
  r.filmId = film.id;
  r.version = version;
  return r;
}

/** Fails running records that have gone quiet too long, then prunes. Returns the records it failed. */
export function sweep(f: RendersFile, now: Date): RenderRecord[] {
  const failed: RenderRecord[] = [];
  for (const r of f.renders) {
    if (r.state !== "running") continue;
    const quiet = now.getTime() - new Date(r.updatedAt).getTime();
    const limit = r.reported ? REPORTED_FAIL_MS : SILENT_FAIL_MS;
    if (quiet <= limit) continue;
    end(r, "failed", now);
    r.error = `No word from the render for ${limit / 3_600_000} hours`;
    failed.push(r);
  }
  prune(f, now);
  return failed;
}

/** Drops ended records a day after they end, then the oldest ended ones past the cap. Running records stay. */
function prune(f: RendersFile, now: Date): void {
  const endedAt = (r: RenderRecord) => new Date(r.endedAt ?? r.updatedAt).getTime();
  f.renders = f.renders.filter((r) => r.state === "running" || now.getTime() - endedAt(r) <= KEEP_ENDED_MS);
  const excess = f.renders.length - RENDERS_MAX;
  if (excess <= 0) return;
  const oldest = f.renders
    .filter((r) => r.state !== "running")
    .sort((a, b) => endedAt(a) - endedAt(b))
    .slice(0, excess);
  const drop = new Set(oldest);
  f.renders = f.renders.filter((r) => !drop.has(r));
}

/** How the chip should show a record at `now` (ms): running, silent (never reported), stalled, done or failed. */
export function renderLook(
  r: RenderRecord,
  now: number,
): { kind: "running" | "silent" | "stalled" | "done" | "failed"; minutes: number } {
  if (r.state !== "running") return { kind: r.state, minutes: 0 };
  if (!r.reported) return { kind: "silent", minutes: Math.floor((now - new Date(r.startedAt).getTime()) / MINUTE_MS) };
  const quiet = now - new Date(r.updatedAt).getTime();
  return { kind: quiet >= STALL_MS ? "stalled" : "running", minutes: Math.floor(quiet / MINUTE_MS) };
}
