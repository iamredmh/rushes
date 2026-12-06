// §47: references. Films the user wants this one to learn from, kept with the project: the file (copied in, never
// linked), the link it came from, the moments the user pinned, what Rushes measured, and the agent's study.
//
//   .rushes/references.json            (store file "references")
//   .rushes/references/<id>.<ext>      the reference's file
//   .rushes/references/<id>-shots/     one JPEG a shot, made when first asked for
import { z } from "zod";

export const REFS_MAX = 50;
export const REFS_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const REF_ID_RE = /^ref_[a-z0-9]{6,12}$/;
export const PIN_TEXT_MAX = 80;
export const STUDY_SECTIONS = ["Pace", "Type", "Motion", "Colour and light", "Sound", "End card", "What to take", "What not to copy"] as const;
export const REF_VIDEO_EXT = ["mp4", "mov", "m4v", "webm", "mkv"] as const;
export const REF_IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "gif"] as const;
/** Where a reference's files live, inside .rushes. */
export const REFS_DIR = "references";

const at = z.string().max(40);

export const PinSchema = z.looseObject({
  id: z.string().min(1).max(32),
  t: z.number().nonnegative(),
  text: z.string().max(PIN_TEXT_MAX).default(""),
  by: z.enum(["user", "agent"]),
  at,
});
export type Pin = z.infer<typeof PinSchema>;

export const StudySchema = z.looseObject({
  by: z.enum(["user", "agent"]),
  at,
  sections: z.array(z.object({ head: z.string().trim().min(1).max(60), body: z.string().trim().max(4000) })).max(20),
});
export type Study = z.infer<typeof StudySchema>;

export const MeasuredSchema = z.looseObject({
  duration: z.number().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  /** Shot starts in seconds, the first at 0. Empty for an image. */
  shots: z.array(z.number().nonnegative()).max(5000).default([]),
  cutsPerMin: z.number().nonnegative().nullable(),
  avgShot: z.number().nonnegative().nullable(),
  shortestShot: z.number().nonnegative().nullable(),
  lufs: z.number().nullable(),
});
export type Measured = z.infer<typeof MeasuredSchema>;

export const ReferenceSchema = z.looseObject({
  id: z.string().regex(REF_ID_RE),
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["video", "image", "link"]),
  /** Manifest path of the copied file, under .rushes/references/. Null for a link with no file yet. */
  file: z.string().max(300).nullable().default(null),
  link: z.string().max(2000).nullable().default(null),
  /** The films it's for; empty is every film in the project. */
  films: z.array(z.string().max(64)).max(100).default([]),
  addedBy: z.enum(["user", "agent"]),
  addedAt: at,
  bytes: z.number().int().nonnegative().default(0),
  /** A file still arriving from the desk: what it will be, and how much has come. */
  upload: z.object({ size: z.number().int().positive(), received: z.number().int().nonnegative(), ext: z.string().max(8) }).nullable().default(null),
  measuring: z.enum(["none", "waiting", "running", "done", "failed"]).default("none"),
  measured: MeasuredSchema.nullable().default(null),
  pins: z.array(PinSchema).max(200).default([]),
  study: StudySchema.nullable().default(null),
  /** Earlier studies, newest first (Study again keeps the old one here). */
  history: z.array(StudySchema).max(5).default([]),
});
export type Reference = z.infer<typeof ReferenceSchema>;

export const ReferencesFileSchema = z.looseObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  refs: z.array(ReferenceSchema).max(REFS_MAX).default([]),
});
export type ReferencesFile = z.infer<typeof ReferencesFileSchema>;

/** The references a film sees: its own and the project-wide ones. With no film, every one. */
export function refsFor(refs: readonly Reference[], film: string | null): Reference[] {
  return film ? refs.filter((r) => r.films.length === 0 || r.films.includes(film)) : [...refs];
}

/** A link Rushes keeps: http or https only, never a file:, javascript: or data: one. */
export function cleanLink(link: string | null | undefined): string | null {
  if (!link) return null;
  try {
    const u = new URL(link.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The kind a file's extension makes it, or null when it's neither a video nor an image. */
export function refKindOf(name: string): "video" | "image" | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if ((REF_VIDEO_EXT as readonly string[]).includes(ext)) return "video";
  if ((REF_IMAGE_EXT as readonly string[]).includes(ext)) return "image";
  return null;
}

/**
 * §47.3: shot starts from ffmpeg's scene detection (`select='gt(scene,T)',metadata=print:file=-`, whose stdout has a
 * `pts_time:` per frame it kept), with the first shot at 0. Changes closer than `minShot` to the one before are dropped
 * (a flash or a dissolve is one change, not several).
 */
export function parseSceneTimes(stdout: string, minShot = 0.2): number[] {
  const times = [...stdout.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])).filter((t) => Number.isFinite(t));
  const shots = [0];
  for (const t of times.sort((a, b) => a - b)) if (t - shots[shots.length - 1] >= minShot) shots.push(t);
  return shots;
}

/** The figures a list of shot starts and a length give: cuts a minute, average and shortest shot. */
export function shotFigures(shots: readonly number[], duration: number | null): Pick<Measured, "cutsPerMin" | "avgShot" | "shortestShot"> {
  if (!duration || duration <= 0 || shots.length === 0) return { cutsPerMin: null, avgShot: null, shortestShot: null };
  const ends = [...shots.slice(1), duration];
  const lengths = shots.map((s, i) => Math.max(0, ends[i] - s)).filter((l) => l > 0);
  const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  return {
    cutsPerMin: round(((shots.length - 1) / duration) * 60),
    avgShot: lengths.length ? round(lengths.reduce((a, b) => a + b, 0) / lengths.length, 2) : null,
    shortestShot: lengths.length ? round(Math.min(...lengths), 2) : null,
  };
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
  return `Study the reference "${r.title}" (id ${r.id}) for this film. Read it with rushes_get_references: its file, its measured figures and one frame a shot.${pins} Then write your study with rushes_study_reference, in these sections: ${STUDY_SECTIONS.join(", ")}. "What to take" is instructions you can follow on this film; "What not to copy" covers anything that would make it a copy (their characters, exact layouts, music). Name the pins you used.`;
}
