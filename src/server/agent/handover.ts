// §42.1: what a fresh conversation is told first. When Rushes replaces a long conversation with a new one, the agent
// starts without the old one's memory; this short note gives it where the project stands, so it doesn't have to ask
// or guess. Its tools (rushes_get_batch, rushes_list_assets, rushes_get_log, …) still have everything else.
import { localStamp } from "../../core/logText.js";
import { oneLine } from "../../core/labels.js";
import type { Store } from "../../core/store.js";

/** At most this many Activity lines go in. */
const LINES = 10;
/** At most this many films are listed (the ones in play, newest first). */
const FILMS = 12;

/** Thresholds (§42.1): a Send starts a fresh conversation once the kept one is this full, or (fill unknown) this long. */
export const FRESH_AT_FILL = 0.4;
export const FRESH_AT_SENDS = 12;

export interface ConversationSize {
  sends?: number | undefined;
  used?: number | undefined;
  size?: number | undefined;
}

/** Why the kept conversation should be replaced before the next Send, or null to keep it. */
export function freshReason(c: ConversationSize | null | undefined): string | null {
  if (!c) return null;
  if (typeof c.used === "number" && typeof c.size === "number" && c.size > 0) {
    const fill = c.used / c.size;
    return fill >= FRESH_AT_FILL ? `the last one was ${Math.round(fill * 100)}% full` : null;
  }
  const sends = c.sends ?? 0;
  return sends >= FRESH_AT_SENDS ? `after ${sends} sends` : null;
}

/** The "Where things stand" note that leads a fresh conversation's first prompt. */
export async function whereThingsStand(store: Store): Promise<string> {
  const [project, picks, log] = await Promise.all([
    store.read("project"),
    store.read("picks").catch(() => null),
    store.read("log").catch(() => null),
  ]);
  const out: string[] = [
    "This is a fresh conversation: Rushes started it because the last one had grown long. Where things stand:",
  ];
  const films = project.videos.filter((v) => !v.shelved && v.versions.length > 0).slice(-FILMS).reverse();
  for (const v of films) {
    const last = v.versions[v.versions.length - 1]!;
    const bits = [`latest ${last.id}${last.label ? ` (${oneLine(last.label, 60)})` : ""}`];
    if (v.lockedVersion) bits.push(`locked ${v.lockedVersion}`);
    const lanes = picks?.videos[v.id]?.lanes ?? {};
    const picked = Object.entries(lanes).map(([lane, variant]) => `${lane} ${variant}`);
    if (picked.length > 0) bits.push(`picks: ${picked.join(", ")}`);
    out.push(`- ${oneLine(v.name, 80)}: ${bits.join("; ")}`);
  }
  if (films.length === 0) out.push("- No cuts yet.");
  const lines = (log?.entries ?? []).slice(-LINES).reverse();
  if (lines.length > 0) {
    out.push("", "Recent Activity (newest first):");
    for (const e of lines) out.push(`- ${localStamp(new Date(e.at))} ${oneLine(e.text, 200)}`);
  }
  out.push("", "Read the batch and the files you need before changing anything; don't rely on memory of earlier versions.");
  return out.join("\n");
}
