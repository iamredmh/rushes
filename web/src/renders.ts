import { matchesFilm, renderLook, type RenderRecord } from "../../src/core/renders.js";

/** How long the chip stays green (or red, once the failure has been seen) after the newest render ends. */
export const RENDERED_KEEP_MS = 600_000;

const MINUTE_MS = 60_000;

const endedAt = (r: RenderRecord): number => new Date(r.endedAt ?? r.updatedAt).getTime();

/**
 * The chip beside the film (§43.4): blue while anything renders (an amber alert icon alone, its words the tooltip, when
 * every running render has gone quiet past the stall time, so a render that died unreported doesn't look busy for hours), red for a failure not yet seen (the
 * drop-down was last opened at `failedSeenAt`, null = never), green or red for 10 minutes after the newest
 * render ends, else nothing.
 */
export function chipLook(
  renders: readonly RenderRecord[],
  now: number,
  failedSeenAt: number | null,
): { tone: "busy" | "warn" | "done" | "over"; text: string; count: number } | null {
  const running = renders.filter((r) => r.state === "running");
  const n = running.length;
  if (n > 0 && running.every((r) => renderLook(r, now).kind === "stalled")) {
    return { tone: "warn", text: n > 1 ? `No word from ${n} renders` : "No word from the render", count: n };
  }
  if (n > 0) return { tone: "busy", text: n > 1 ? `Rendering ${n}` : "Rendering", count: n };

  const unseen = renders.filter((r) => r.state === "failed" && (failedSeenAt === null || endedAt(r) > failedSeenAt));
  if (unseen.length > 0) return { tone: "over", text: "Render failed", count: unseen.length };

  const ended = renders.filter((r) => r.state !== "running");
  if (ended.length === 0) return null;
  const newest = ended.reduce((a, b) => (endedAt(b) > endedAt(a) ? b : a));
  if (now - endedAt(newest) > RENDERED_KEEP_MS) return null;
  return newest.state === "done"
    ? { tone: "done", text: "Rendered", count: 1 }
    : { tone: "over", text: "Render failed", count: 1 };
}

function etaText(etaSec: number | null): string {
  if (etaSec === null) return "";
  if (etaSec < 60) return "under a minute left";
  return `about ${Math.round(etaSec / 60)} min left`;
}

/** One row of the drop-down: the version, what it is doing in words, and its percentage when it has one. */
export function rowText(r: RenderRecord, now: number): { version: string; status: string; pct: number | null } {
  const look = renderLook(r, now);
  const pct = r.progress === null ? null : Math.round(r.progress * 100);
  let status: string;
  switch (look.kind) {
    case "running":
      status = etaText(r.etaSec);
      break;
    case "silent":
      status = `rendering · ${look.minutes} min`;
      break;
    case "stalled":
      status = `no word for ${look.minutes} min`;
      break;
    case "failed":
      status = r.error ?? "";
      break;
    case "done": {
      const ago = Math.floor((now - endedAt(r)) / MINUTE_MS);
      status = ago < 1 ? "✓ ready · just now" : `✓ ready · ${ago} min ago`;
      break;
    }
  }
  return { version: r.version ?? r.expected, status, pct };
}

/** The film's newest running render, or null. */
export function rendersForFilm(renders: readonly RenderRecord[], film: { id: string; name: string }): RenderRecord | null {
  let newest: RenderRecord | null = null;
  for (const r of renders) {
    if (r.state !== "running" || !matchesFilm(r, film)) continue;
    if (newest === null || new Date(r.startedAt).getTime() > new Date(newest.startedAt).getTime()) newest = r;
  }
  return newest;
}
