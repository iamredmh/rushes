// §47: the words and figures the desk and the agent both read from a reference: which films see it, the measured row,
// the prompt line and the study request. No zod here, so the desk can load it without the schemas.
import type { Measured, Reference } from "./references.js";

export const PIN_TEXT_MAX = 80;
export const STUDY_SECTIONS = ["Pace", "Type", "Motion", "Colour and light", "Sound", "End card", "What to take", "What not to copy"] as const;

/** A study mark older than this is taken as abandoned: an agent outside the desk that stopped leaves no other sign. */
export const STUDY_STALE_MS = 15 * 60_000;

/** §47.2: whether a study of the reference is being written now (the References button's dot). */
export function studyingNow(r: Pick<Reference, "studying">, now = Date.now()): boolean {
  return !!r.studying && now - Date.parse(r.studying.since) < STUDY_STALE_MS;
}

/** The references a film sees: its own and the project-wide ones. With no film, every one. */
export function refsFor(refs: readonly Reference[], film: string | null): Reference[] {
  return film ? refs.filter((r) => r.films.length === 0 || r.films.includes(film)) : [...refs];
}

const ratio = (w: number, h: number) => {
  const known: [string, number][] = [["16:9", 16 / 9], ["9:16", 9 / 16], ["1:1", 1], ["4:5", 4 / 5], ["4:3", 4 / 3], ["21:9", 21 / 9], ["2.39:1", 2.39]];
  const r = w / h;
  return known.find(([, v]) => Math.abs(v - r) < 0.02)?.[0] ?? `${w}×${h}`;
};

/** "62.4 s · 16:9 · 31 cuts a minute · 1.9 s average shot · −14.2 LUFS": the measured row as the desk and agent read it. */
export function measuredLine(m: Measured | null): string {
  if (!m) return "";
  const parts: string[] = [];
  if (m.duration) parts.push(`${m.duration.toFixed(1)} s`);
  if (m.width && m.height) parts.push(ratio(m.width, m.height));
  if (m.cutsPerMin !== null) parts.push(`${m.cutsPerMin} cuts a minute`);
  if (m.avgShot !== null) parts.push(`${m.avgShot} s average shot`);
  if (m.lufs !== null) parts.push(`${m.lufs.toFixed(1).replace("-", "−")} LUFS`);
  return parts.join(" · ");
}

/** §47.4: the line after the brand line on Send and Plan requests. Empty with none for the film. */
export function referencesLine(refs: readonly Reference[]): string {
  if (!refs.length) return "";
  const named = refs.slice(0, 8).map((r) => {
    const bits = [r.pins.length ? `${r.pins.length} ${r.pins.length === 1 ? "pin" : "pins"}` : "", r.study ? "studied" : ""].filter(Boolean);
    return `${r.title}${bits.length ? ` (${bits.join(", ")})` : ""}`;
  });
  const more = refs.length > 8 ? `, and ${refs.length - 8} more` : "";
  return `References for this film: ${named.join(", ")}${more}. Read them with rushes_get_references before changing pace, type or motion.`;
}

/** §47.5: what Ask the agent to study it sends: the reference, its pins, and the sections to write. */
export function studyPrompt(r: Reference): string {
  const pins = r.pins.length ? ` The user pinned: ${r.pins.map((p) => `${p.t.toFixed(1)} s "${p.text || "this"}"`).join("; ")}.` : "";
  return `Study the reference "${r.title}" (id ${r.id}) for this film. Read it with rushes_get_references, passing study "${r.id}" so the desk shows you're writing it: its file, its measured figures and one frame a shot.${pins} Then write your study with rushes_study_reference, in these sections: ${STUDY_SECTIONS.join(", ")}. "What to take" is instructions you can follow on this film; "What not to copy" covers anything that would make it a copy (their characters, exact layouts, music). Name the pins you used.`;
}
