import { z } from "zod";
import { FORMAT_ID_RE, MAX_FORMATS, isPictureSize, labelOfId, ratioId, ratioLabel } from "./formats.js";
import { ProjectBrandSchema, type ProjectBrand } from "./brand.js";
import { ReferencesFileSchema, type ReferencesFile } from "./references.js";
import { oneLineOf } from "./labels.js";
import { LOG_AREAS, LOG_BY, LOG_KINDS, LOG_MAX, LOG_TEXT_MAX } from "./logText.js";

/**
 * An object in one of the project's files. Every write parses the whole file through its schema,
 * and a plain z.object drops the fields it doesn't know, so an older Rushes saving a file that a
 * newer one wrote would quietly delete what the newer one added. This keeps them, at every depth.
 * The type stays the plain shape on purpose: the code reads only the fields it declares, and an
 * index signature on every type would ripple through the whole dashboard.
 */
function fileObject<T extends z.ZodRawShape>(shape: T): z.ZodObject<T> {
  return z.looseObject(shape) as unknown as z.ZodObject<T>;
}

export const STAGES =["script", "picture", "voice", "music", "sfx", "mix", "visuals", "storyboard"] as const;
export const StageSchema = z.enum(STAGES);
export type Stage = z.infer<typeof StageSchema>;

export const LaneStageSchema = z.enum(["voice", "music", "sfx"]);
export type LaneStage = z.infer<typeof LaneStageSchema>;

const id = z.string().min(1).max(64);
const seconds = z.number().nonnegative();

export const ProjectIdSchema = z.string().regex(/^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);

export const ShotSchema = fileObject({
  n: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  start: z.number().nonnegative(),
  tag: z.string().trim().max(24).default(""),
});
export type Shot = z.infer<typeof ShotSchema>;

/** §36.3: the four proxy qualities, by id: 1080p High, 1080p Low, 720p High, 720p Low. */
export const PROXY_PRESETS = ["1080h", "1080l", "720h", "720l"] as const;
export const ProxyPresetSchema = z.enum(PROXY_PRESETS);
export type ProxyPreset = z.infer<typeof ProxyPresetSchema>;
/** §36.3: the quality a project starts with: it fits a 5–6 Mbps link. */
export const DEFAULT_PROXY_PRESET: ProxyPreset = "1080l";
export const DEFAULT_PROXY_PRESETS: readonly ProxyPreset[] = [DEFAULT_PROXY_PRESET];

export const ProxySchema = fileObject({
  /** Manifest path: "proxies/<film-slug>_<version>_proxy-<preset>.mp4" (§36.4), or §19.5's "…_proxy.mp4". */
  file: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  createdAt: z.string(),
  // §36.4: the quality it was made at. Absent on a §19.5 proxy, shown as "1080p (older)".
  preset: ProxyPresetSchema.optional(),
});
export type Proxy = z.infer<typeof ProxySchema>;

/** §37.3: where a §19.5 proxy (made before presets) is kept in a version's `proxies`. Never played. */
export const LEGACY_PROXY = "legacy" as const;
export type ProxySlot = ProxyPreset | typeof LEGACY_PROXY;
/** §37.3: a version's proxies, at most one per quality, keyed by preset id (and `legacy`). */
export const ProxiesSchema = fileObject({
  "1080h": ProxySchema.optional(),
  "1080l": ProxySchema.optional(),
  "720h": ProxySchema.optional(),
  "720l": ProxySchema.optional(),
  legacy: ProxySchema.optional(),
});
export type Proxies = z.infer<typeof ProxiesSchema>;

/**
 * §37.3: §36's one `proxy` per version moves into `proxies`, under its preset (or `legacy` for a §19.5 proxy with
 * none). `proxy` is dropped on the next write. Runs on every parse, so it is idempotent.
 */
function migrateVersion(raw: unknown): unknown {
  if (!isRecord(raw) || !("proxy" in raw)) return raw;
  const { proxy, ...rest } = raw;
  if (!isRecord(proxy)) return rest;
  const slot = typeof proxy.preset === "string" && (PROXY_PRESETS as readonly string[]).includes(proxy.preset) ? proxy.preset : LEGACY_PROXY;
  const proxies = isRecord(rest.proxies) ? rest.proxies : {};
  return proxies[slot] === undefined ? { ...rest, proxies: { ...proxies, [slot]: proxy } } : { ...rest, proxies };
}

// §21.3: another render of the same cut at another aspect ratio. Its id is its label with ":" as "x".
export const FormatSchema = fileObject({
  id: z.string().max(16).regex(FORMAT_ID_RE),
  label: z.string().min(3).max(16),
  file: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  duration: seconds.nullable().default(null),
  fps: z.number().positive().nullable().default(null),
  addedAt: z.string(),
});
export type Format = z.infer<typeof FormatSchema>;

/** §42.4: one check a final render passed or failed ("No frozen or repeated frames"). */
export const FinalCheckSchema = fileObject({ name: z.string().min(1).max(200), ok: z.boolean(), detail: z.string().max(300).default("") });
export const FinalSchema = fileObject({
  at: z.string(),
  checks: z.array(FinalCheckSchema).max(20).default([]),
  // Where the final went: a link (a Drive file) and/or a file in the project.
  delivery: fileObject({ url: z.string().max(1000).nullable().default(null), file: z.string().max(1000).nullable().default(null) }).nullable().default(null),
});
export type Final = z.infer<typeof FinalSchema>;

// What a cut was made from (`source` below). Its limits are checked where it comes in (the route), as a label's are, so a
// hand-edited file with a longer one still loads.
export const VersionSourceSchema = fileObject({ file: z.string().optional(), commit: z.string().optional() });
export type VersionSource = z.infer<typeof VersionSourceSchema>;

export const VersionSchema = z.preprocess(migrateVersion, fileObject({
    id,
    file: z.string().min(1),
    duration: seconds.nullable().default(null),
    fps: z.number().positive().nullable().default(null),
    addedAt: z.string(),
    note: z.string().default(""),
    // §22.3: a short label the agent writes, shown in the version list. The 48-character limit is
    // enforced where labels come in (the route, the tool, the CLI). A hand-edited longer one still
    // loads, and shortLabel shows it cut (§22.9, R2). Not the same thing as a format's `label`
    // (its aspect ratio, "9:16").
    label: z.string().default(""),
    shots: z.array(ShotSchema).max(200).default([]),
    // §19.5, §37.3: lightweight H.264 copies for smooth preview, one per quality. Set only once a render has completed.
    proxies: ProxiesSchema.default({}),
    // §21.3 (R2): the primary render's picture size as shown, read when the cut is added. Null for a
    // cut from before formats until its first format is registered.
    width: z.number().int().positive().nullable().default(null),
    height: z.number().int().positive().nullable().default(null),
    // §21.3: the other renders of this cut, one per aspect ratio. The primary (`file`) is a format too.
    formats: z.array(FormatSchema).max(8).default([]),
    // §42.4: set when this cut is a final render: the checks the agent ran on it and where it was delivered. It is Final
    // when every check passed; otherwise it stays a preview, and the failed checks say why. Absent on a preview.
    final: FinalSchema.nullable().optional(),
    // Red, 4 Dec 2026 (desk views round 3): what the cut was made from, when the agent says: `file`, the source it
    // rendered (an HTML page, a project or edit file; a project path when it is inside the project), and `commit`, the
    // commit it was rendered from. The Cuts bin and Assets show it as Made from. Absent on every older cut.
    source: VersionSourceSchema.optional(),
  })
  .superRefine((v, ctx) => {
    // One shape per ratio: no two formats share an id, and none repeats the primary's.
    // A bad width or height is reported by its own field check; the ratio is only worked out for a real size.
    const primary = v.width !== null && v.height !== null && isPictureSize(v.width, v.height) ? ratioId(ratioLabel(v.width, v.height)) : null;
    const seen = new Set<string>(primary ? [primary] : []);
    v.formats.forEach((f, i) => {
      if (f.label !== labelOfId(f.id)) ctx.addIssue({ code: "custom", path: ["formats", i, "label"], message: `label "${f.label}" doesn't match id "${f.id}"` });
      if (seen.has(f.id)) ctx.addIssue({ code: "custom", path: ["formats", i, "id"], message: `${v.id} already has ${f.label}` });
      seen.add(f.id);
    });
  }));
export type Version = z.infer<typeof VersionSchema>;

export const VideoSchema = fileObject({
  id,
  name: z.string().min(1),
  versions: z.array(VersionSchema).default([]),
  lockedVersion: z.string().nullable().default(null),
  // §26: the time a film was shelved. Absent (or null) means it is in play; restoring removes the key.
  shelved: z.string().max(40).nullable().optional(),
  // §42.3: the film's live HTML preview, which plays in Picture in seconds while its next render is made. `page` is the
  // project path of its HTML; `at` when the agent last updated it (ahead of the newest cut's addedAt: the render is still
  // to come); `label` what changed. Absent for a film with none.
  live: fileObject({
    page: z.string().min(1),
    at: z.string(),
    label: z.string().max(200).default(""),
  }).nullable().optional(),
});
export type Video = z.infer<typeof VideoSchema>;

export const CueSchema = fileObject({
  id,
  name: z.string().min(1),
  t: seconds,
  // §23: the sample placed at this cue, as a manifest path (CUE_FILE_MAX in cues.ts). Optional and
  // absent on every older cue, so a 0.2.x project loads and writes back unchanged.
  file: z.string().min(1).max(1024).optional(),
});
export type Cue = z.infer<typeof CueSchema>;

export const VariantSchema = fileObject({
  id,
  name: z.string().min(1),
  file: z.string().min(1),
  meta: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  cues: z.array(CueSchema).default([]),
  // The films (video ids) this read, bed or pass is on: only those films' tabs list it. One bed is
  // often fitted to several films. Absent on a variant on no film yet, and on every older one.
  videos: z.array(id).optional(),
  // The one film an older project named (0.7.x). Read as `videos: [video]`; set films replace it.
  video: id.optional(),
  // §27.6, all absent on a take from before it. When it arrived:
  addedAt: z.string().optional(),
  // the cut that was current, per film it is on (film id -> version id), so a take made for an
  // older cut can be told from one made for this one. No entry for a film that had no cut then.
  madeFor: z.record(z.string(), z.string()).optional(),
  // and when it was put away (hidden, never deleted).
  putAway: z.string().optional(),
});
export type Variant = z.infer<typeof VariantSchema>;

export const LaneSchema = fileObject({
  id,
  stage: LaneStageSchema,
  name: z.string().min(1),
  variants: z.array(VariantSchema).default([]),
});
export type Lane = z.infer<typeof LaneSchema>;

export const FileKindSchema = z.enum(["doc", "image", "caption", "export", "delivery", "edit"]);
export type FileKind = z.infer<typeof FileKindSchema>;

export const FileEntrySchema = fileObject({
  id,
  kind: FileKindSchema,
  file: z.string().min(1),
  name: z.string().min(1).max(120),
  note: z.string().max(500).default(""),
  video: z.string().nullable().default(null),
  addedAt: z.string(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

/**
 * §36.5: `autoProxy` (§19.5) became `alwaysProxy`. On reading, `autoProxy: true` turns the switch on, and the old key is
 * dropped, so the next write leaves it out. Runs on every parse, so it is idempotent.
 */
function migrateProject(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  let out = raw;
  if ("autoProxy" in out) {
    const { autoProxy, ...rest } = out;
    out = rest.alwaysProxy === undefined && autoProxy === true ? { ...rest, alwaysProxy: true } : rest;
  }
  // §37.3: §36's one `proxyPreset` becomes a one-item `proxyPresets`, and the old key is dropped.
  if ("proxyPreset" in out) {
    const { proxyPreset, ...rest } = out;
    out = rest.proxyPresets === undefined && typeof proxyPreset === "string" && (PROXY_PRESETS as readonly string[]).includes(proxyPreset) ? { ...rest, proxyPresets: [proxyPreset] } : rest;
  }
  return out;
}

/** §37.3: ticked qualities in ladder order (best first), each once. */
export function ladderOrder(presets: readonly ProxyPreset[]): ProxyPreset[] {
  return PROXY_PRESETS.filter((p) => presets.includes(p));
}

export const ProjectSchema = z.preprocess(migrateProject, fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  id: ProjectIdSchema.optional(),
  name: z.string().min(1),
  fps: z.number().positive().default(30),
  videos: z.array(VideoSchema).default([]),
  lanes: z.array(LaneSchema).default([]),
  files: z.array(FileEntrySchema).default([]),
  // §36.5: every new cut gets a proxy at each of `proxyPresets` straight away (§37.4). Off by default. Replaces §19.5's autoProxy.
  alwaysProxy: z.boolean().default(false),
  // §37.3: the ticked qualities proxies are made at, in ladder order (best first). Never empty.
  proxyPresets: z.array(ProxyPresetSchema).min(1).default([DEFAULT_PROXY_PRESET]).transform(ladderOrder),
}));
export type Project = z.infer<typeof ProjectSchema>;

export const TakeSchema = fileObject({
  id,
  file: z.string().min(1),
  duration: seconds.nullable().default(null),
  forText: z.string(),
});
export type Take = z.infer<typeof TakeSchema>;

export const SectionStatusSchema = z.enum(["draft", "approved", "flagged"]);
export const SectionSchema = fileObject({
    id,
    start: seconds,
    end: seconds,
    current: z.string(),
    proposed: z.string().nullable().default(null),
    direction: z.string().default(""),
    status: SectionStatusSchema.default("draft"),
    takes: z.array(TakeSchema).default([]),
  })
  .refine((s) => s.end > s.start, { message: "end must be after start", path: ["end"] });
export type Section = z.infer<typeof SectionSchema>;

/**
 * §31.3: one film's script: its reading speed, its sections and the highest s<n> number it ever gave. A schema 1
 * script.json is this, with `schema` and `rev`; a schema 2 one keeps one of these per film.
 */
export const FilmScriptSchema = fileObject({
  wordsPerSecond: z.number().positive().default(2.6),
  sections: z.array(SectionSchema).default([]),
  // The highest s<n> number ever given to a section, so a removed section's id is never handed out
  // again for new words. Absent on a script saved before this; setSections then works it out from
  // the ids it can see.
  sectionCounter: z.number().int().nonnegative().optional(),
});
/**
 * One film's script (§31.3). Every function that reads or changes a script's sections takes one of these. A schema 1
 * script.json is one too (the first film's), so it may carry its `schema` and `rev`.
 */
export type Script = z.infer<typeof FilmScriptSchema> & { schema?: 1; rev?: number };

/** script.json as written before §31: one script for the project. Still how a project with no film yet keeps it. */
export const ScriptV1Schema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  wordsPerSecond: z.number().positive().default(2.6),
  sections: z.array(SectionSchema).default([]),
  sectionCounter: z.number().int().nonnegative().optional(),
});
export type ScriptV1 = z.infer<typeof ScriptV1Schema>;

/** §31.3: script.json schema 2, one script per film, keyed by video id. */
export const ScriptV2Schema = fileObject({
  schema: z.literal(2),
  rev: z.number().int().nonnegative(),
  films: z.record(id, FilmScriptSchema).default({}),
});
export type ScriptV2 = z.infer<typeof ScriptV2Schema>;

/**
 * script.json. A schema 1 file is the first film's script (or, with no film yet, the project's); it is written back
 * as schema 2 by the first change made once there is a film (core/script.ts: filmScriptDraft).
 */
export const ScriptSchema = z.discriminatedUnion("schema", [ScriptV1Schema, ScriptV2Schema]);
export type ScriptFile = z.infer<typeof ScriptSchema>;

export const BoxSchema = fileObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});

// §25.4: a point on an image, as fractions of it. A note on a visual or a storyboard shot has one, and (Red, 4 Dec 2026:
// Point) a note on a cut, as a box is.
export const PinSchema = fileObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

/** Red, 4 Dec 2026 (Draw): the most strokes in one drawing, and the most points in one stroke (the desk simplifies them). */
export const DRAWING_MAX_STROKES = 24;
export const STROKE_MAX_POINTS = 400;
/** Red, 4 Dec 2026 (pen colours): the pen's three colours, so a note can say "in the green circle do this, in the blue one that". */
export const PEN_COLORS = ["green", "red", "blue"] as const;
export const PenColorSchema = z.enum(PEN_COLORS);
export type PenColor = z.infer<typeof PenColorSchema>;
// Red, 4 Dec 2026: freehand strokes on a cut's frame, as fractions of the picture: [x, y] points, several strokes one drawing.
// Each stroke keeps the colour it was drawn in (`colors`, one per stroke); a drawing from before has none and is drawn in
// the desk's mark colour.
export const DrawingSchema = fileObject({
  strokes: z.array(z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(1).max(STROKE_MAX_POINTS)).min(1).max(DRAWING_MAX_STROKES),
  colors: z.array(PenColorSchema).max(DRAWING_MAX_STROKES).optional(),
}).superRefine((d, ctx) => {
  if (d.colors !== undefined && d.colors.length !== d.strokes.length) {
    ctx.addIssue({ code: "custom", path: ["colors"], message: "one colour for each stroke" });
  }
});
export type Drawing = z.infer<typeof DrawingSchema>;

// §14.5/§17.1: a range note on an audio tab can carry up to four quick marks. Louder/quieter
// need a dB amount (chosen from 1, 2, 3, 6 or 9 in the UI, 3 the default); rise/fall never carry
// one. Both rules, plus "no duplicate kinds" and "only on audio-ish stages", are enforced on the
// note as a whole below, since they depend on more than one mark (or on the note's stage).
export const MarkSchema = fileObject({
  kind: z.enum(["rise", "fall", "louder", "quieter"]),
  db: z.number().min(0.5).max(24).optional(),
});
export type Mark = z.infer<typeof MarkSchema>;

const MARK_STAGES: readonly Stage[] = ["voice", "music", "sfx", "mix"];

// markLabel, the level range and which film a take or a pick is on are the desk's too: one copy, in shared.ts.
export { markLabel, LEVEL_MIN, LEVEL_MAX, LEVEL_STEP, picksForVideo, variantFilms, onFilm, lanesForVideo } from "./shared.js";

/**
 * One message in a note's thread: the agent's reply. `by: "user"` is an answer written on a note before §35 (0.14.0):
 * still read, so old files load, but never shown and never written now. No length cap here, so stored data always loads.
 */
// The fix check: `back` marks the user's line when they sent a fix back ("What's still wrong?"); the user's answers from before §35
// carry none, and stay hidden.
export const ReplySchema = fileObject({ by: z.enum(["agent", "user"]), text: z.string().trim().min(1), at: z.string(), back: z.literal(true).optional() });
export type NoteReply = z.infer<typeof ReplySchema>;

/** A note from before threads: its one `reply` becomes the thread's first entry, stamped with the note's createdAt. */
function withThread(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || "replies" in raw) return raw;
  const o = raw as { reply?: unknown; createdAt?: unknown };
  if (typeof o.reply !== "string" || o.reply.trim() === "" || typeof o.createdAt !== "string") return raw;
  return { ...o, replies: [{ by: "agent", text: o.reply, at: o.createdAt }] };
}

// §39: someone who isn't the user, who left the note on a share link (Rushes Cloud). Only their name and how it came.
export const GUEST_NAME_MAX = 40;
export const GuestSchema = fileObject({
  // No control characters: a name is shown on cards and printed by `rushes notes`, so it can't carry terminal escapes.
  name: z.string().trim().min(1).max(GUEST_NAME_MAX).regex(/^[^\p{Cc}]*$/u, "a name can't contain control characters"),
  via: z.literal("share"),
});

export const NoteSchema = z.preprocess(withThread, fileObject({
    id,
    stage: StageSchema,
    video: z.string().nullable().default(null),
    version: z.string().nullable().default(null),
    // What the note is about (§5, §17): null on Picture (and the whole mix on Mix); "<lane>/<variant>"
    // for a variant; "<lane>/<variant>:<cue>" for an SFX cue; "vo" for the assembled read (or Mix's
    // VO lane); "<section>:<take>" for a take; a section id for a section. Older notes may carry a
    // bare variant id, "<variant>:<cue>" or a bare cue id; they still resolve. Not checked here,
    // so every older file still loads.
    on: z
      .string()
      .nullable()
      .default(null)
      .describe('What the note is about: null (Picture, or the whole mix), "<lane>/<variant>", "<lane>/<variant>:<cue>", "vo", "<section>:<take>" or a section id.'),
    scope: z.enum(["point", "range", "whole"]),
    t: seconds.nullable().default(null),
    tOut: seconds.nullable().default(null),
    frame: z.number().int().nonnegative().nullable().default(null),
    text: z.string().trim().min(1).max(4000),
    box: BoxSchema.nullable().default(null),
    pin: PinSchema.nullable().default(null),
    // Red, 4 Dec 2026 (Draw): freehand strokes on a cut's frame. Absent on notes from before, and on every other kind of note.
    drawing: DrawingSchema.nullable().optional(),
    grab: z.string().nullable().default(null),
    // §42.2: the frame a Picture note was made on, with its box (pin or drawing) marked, saved by Rushes for the agent (never shown on
    // the card or in Assets): ".rushes/frames/<note>.png". Absent until it is saved, and on notes from before.
    markedFrame: z.string().nullable().optional(),
    // §42.3: made while the Live preview was on screen, ahead of the note's version (the newest cut then). Moves to the
    // next cut when it lands, and gets its marked frame from it.
    live: z.boolean().optional(),
    // §47.6: left while a reference played beside the cut: which one (its id and title, stamped by the server) and where
    // it was, so the agent compares with that moment. Absent on every other note.
    beside: fileObject({ ref: z.string().max(40), title: z.string().max(200), t: seconds }).nullable().optional(),
    shot: fileObject({ n: z.number().int().positive(), name: z.string() }).nullable().default(null),
    // §38.4: on a storyboard note, the still (a project path) the box or pin was drawn on, so a later still doesn't show it.
    still: z.string().nullable().default(null),
    marks: z.array(MarkSchema).max(4).default([]),
    // §21.3: the format this note belongs to (a Format id such as "9x16"), or null for every format:
    // the default, and every note from before formats. The server checks it against the note's version.
    format: z.string().max(16).regex(FORMAT_ID_RE).nullable().default(null),
    status: z.enum(["todo", "done"]).default("todo"),
    reply: z.string().default(""),
    replies: z.array(ReplySchema).default([]),
    fixT: seconds.nullable().default(null),
    fixVersion: z.string().nullable().default(null),
    // The fix check: whether the user has checked a fix the agent made (noteState.ts, beside the table). null: nothing to check
    // (every older note, and any note the agent didn't resolve with a fixVersion); false: to check; true: kept.
    checked: z.boolean().nullable().default(null),
    batch: z.string().nullable().default(null),
    createdAt: z.string(),
    by: z.enum(["user", "agent"]).default("user"),
    // §39: set when a guest left the note on a share link; null for the user's own notes and every older note.
    guest: GuestSchema.nullable().default(null),
  })
  .superRefine((n, ctx) => {
    if (n.scope === "point" && n.t === null) ctx.addIssue({ code: "custom", path: ["t"], message: "a point note needs t" });
    if (n.scope === "range") {
      if (n.t === null || n.tOut === null) ctx.addIssue({ code: "custom", path: ["tOut"], message: "a range note needs t and tOut" });
      else if (n.tOut <= n.t) ctx.addIssue({ code: "custom", path: ["tOut"], message: "tOut must be after t" });
    }
    if (n.scope === "whole" && (n.t !== null || n.tOut !== null))
      ctx.addIssue({ code: "custom", path: ["scope"], message: "a whole-track note has no t or tOut" });

    // §25.4: an image has no time, and a note on one is a region, a point or the whole image.
    // Red, 4 Dec 2026 (Point): a pin goes on a cut's frame too.
    if (n.pin !== null && n.stage !== "visuals" && n.stage !== "storyboard" && n.stage !== "picture") ctx.addIssue({ code: "custom", path: ["pin"], message: "a point belongs to a note on a cut, a visual or a storyboard shot" });
    if (n.pin !== null && n.box !== null) ctx.addIssue({ code: "custom", path: ["pin"], message: "a note is a region or a point, not both" });
    // Red, 4 Dec 2026 (Draw): a drawing is on a cut's frame, and a note has one mark at most: a box, a pin or a drawing.
    if (n.drawing != null && n.stage !== "picture") ctx.addIssue({ code: "custom", path: ["drawing"], message: "a drawing belongs to a note on a cut" });
    if (n.drawing != null && (n.box !== null || n.pin !== null)) ctx.addIssue({ code: "custom", path: ["drawing"], message: "a note has one mark: a box, a pin or a drawing" });
    if (n.stage === "visuals" && n.scope !== "whole") ctx.addIssue({ code: "custom", path: ["scope"], message: "a note on a visual has no time" });
    if (n.stage === "storyboard" && n.scope !== "whole") ctx.addIssue({ code: "custom", path: ["scope"], message: "a note on a storyboard shot has no time" });
    if (n.marks.length > 0 && !MARK_STAGES.includes(n.stage)) {
      ctx.addIssue({ code: "custom", path: ["marks"], message: `marks don't apply to the ${n.stage} stage` });
    }
    const seenKinds = new Set<string>();
    for (let i = 0; i < n.marks.length; i++) {
      const m = n.marks[i];
      if ((m.kind === "louder" || m.kind === "quieter") && m.db === undefined) {
        ctx.addIssue({ code: "custom", path: ["marks", i, "db"], message: `${m.kind} needs a db amount` });
      }
      if ((m.kind === "rise" || m.kind === "fall") && m.db !== undefined) {
        ctx.addIssue({ code: "custom", path: ["marks", i, "db"], message: `${m.kind} doesn't take a db amount` });
      }
      if (seenKinds.has(m.kind)) {
        ctx.addIssue({ code: "custom", path: ["marks", i, "kind"], message: `duplicate mark "${m.kind}"` });
      }
      seenKinds.add(m.kind);
    }
  }));
export type Note = z.infer<typeof NoteSchema>;
export type Guest = z.infer<typeof GuestSchema>;

// Red, 4 Dec 2026 ("Add a little cross that removes it"): a note the user removed, kept whole with where it stood in the
// list, so Undo puts back exactly that note (same id, same fields) at the same place. Only the newest few are kept
// (REMOVED_KEEP, notes.ts). Never served to the desk or the agent: to them a removed note is simply not there.
export const RemovedNoteSchema = fileObject({
  note: NoteSchema,
  at: z.string(),
  index: z.number().int().nonnegative(),
});
export type RemovedNote = z.infer<typeof RemovedNoteSchema>;

export const NotesFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  notes: z.array(NoteSchema).default([]),
  // Absent until the first note is removed, and on every older file.
  removed: z.array(RemovedNoteSchema).optional(),
});
export type NotesFile = z.infer<typeof NotesFileSchema>;

// §19.6: a Mix lane's level, in dB. −24..12 in 0.5 dB steps (§29: +12, so a quiet take can be brought up to the house balance); PUT /api/picks enforces the range and
// step (a value outside it, or off the step, is a 400), so the stored file is never checked again here.

export const LevelsSchema = fileObject({ voice: z.number(), music: z.number(), sfx: z.number() }).partial().default({});
export type Levels = z.infer<typeof LevelsSchema>;

// What one film hears: its own pick per lane and its own Mix levels. Music, sound effects, the
// voiceover read and the levels belong to a film, so a second film never inherits the first's.
/**
 * §27.6: the one read, bed or effects pass in use for a sound, and when it was picked. `seen` is that
 * sound's per-lane picks as they stood right after the pick: an older Rushes knows only `lanes`, so a
 * pick it makes shows up as `lanes` no longer matching `seen`, and its own rule then decides (picks.ts).
 */
export const UseSchema = fileObject({ lane: id, variant: id, at: z.string(), seen: z.record(z.string(), z.string()).default({}) });
export type Use = z.infer<typeof UseSchema>;
export const InUseSchema = fileObject({ voice: UseSchema, music: UseSchema, sfx: UseSchema }).partial();
export type InUse = z.infer<typeof InUseSchema>;

/**
 * §29: the levels the last balance set, and when. While a film's levels still equal these (or none are set), its
 * levels are the balance's own: a new take in use is balanced again. Once a fader is moved by hand they differ, and
 * nothing moves it back until Balance is pressed.
 */
export const BalancedSchema = fileObject({ levels: LevelsSchema, at: z.string() });
export type Balanced = z.infer<typeof BalancedSchema>;

export const VideoPicksSchema = fileObject({
  lanes: z.record(z.string(), z.string()).default({}),
  levels: LevelsSchema,
  use: InUseSchema.optional(),
  balanced: BalancedSchema.optional(),
});
export type VideoPicks = z.infer<typeof VideoPicksSchema>;

export const PicksSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  // The project-wide picks of a project from before picks were per film. Nothing reads them for a
  // film any more; a write that names no film (an old client, a test) still lands here.
  lanes: z.record(z.string(), z.string()).default({}),
  sections: z.record(z.string(), z.string()).default({}),
  // §19.6: each Mix lane's level in dB, defaulting to 0 (absent). Keyed the same as LaneStage.
  levels: LevelsSchema,
  // §27.6: the take in use per sound. In this top-level place only for the picks of one film as
  // picksForVideo hands them out (and a project from before picks were per film).
  use: InUseSchema.optional(),
  // §29: the project-wide set's last balance, for a project with no cut yet.
  balanced: BalancedSchema.optional(),
  // Each film's own picks and levels, keyed by video id. A film with no entry has picked nothing.
  videos: z.record(z.string(), VideoPicksSchema).default({}),
});
export type Picks = z.infer<typeof PicksSchema>;


export const BatchSchema = fileObject({
  id,
  // The tab the batch's items all come from, or null when it spans tabs (Send sends every tab).
  stage: StageSchema.nullable(),
  noteIds: z.array(z.string()).default([]),
  sectionIds: z.array(z.string()).default([]),
  sentAt: z.string(),
  prompt: z.string(),
  // §38.7: a request (Send to agent from a Plan page): no notes, just the prompt, and how Activity names its turn
  // ("the EU only brief"). Absent on a batch of notes.
  label: z.string().max(80).optional(),
  // §31.2.2: the film whose notes Send sent. Absent on a batch from before, and on one sent with no film yet.
  video: z.string().nullable().optional(),
  // I3: the hand-over was refused while Send to AI was on and nothing started (not signed in, not installed), so the
  // notes still wait in this batch for Send again. Kept in the file, not the server's memory, so a restart can't strand
  // them. Cleared when the batch is handed over again. `copied`: refused because Send to AI was off (or not set up), so
  // the desk copied the prompt instead; the desk offers it to the agent only once Send to AI is on.
  undelivered: fileObject({ at: z.string(), why: z.string(), copied: z.boolean().optional() }).nullable().optional(),
  // §35.7: the agent's turn on this batch ended with notes of it not answered (no reply, not done). Those notes stay sent
  // in the batch, and `said` is the first line of the agent's last message in that turn (null when it said nothing), for
  // the note's status line. Cleared when the batch goes to the agent again (Send again).
  unfinished: fileObject({ at: z.string(), said: z.string().nullable() }).nullable().optional(),
});
export type Batch = z.infer<typeof BatchSchema>;

export const BatchesFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  batches: z.array(BatchSchema).default([]),
});
export type BatchesFile = z.infer<typeof BatchesFileSchema>;

// §20.6: the found files the user dismissed ("Not these"), as manifest paths. The candidates
// themselves live in the server's memory; only this list is kept. Created on its first write.
export const FoundFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  dismissed: z.array(z.string().max(1024)).max(10000).default([]),
  // §20.7: the kinds an agent's `include` settled for a cut (the anchor: its video and version
  // ids), so the scoring never also adds a file of that kind for that cut, on any later scan,
  // start-up or restart. Files from before this field read as empty.
  settled: z
    .array(
      fileObject({
        video: z.string().max(200),
        version: z.string().max(200),
        kinds: z.array(z.enum(["voice", "music", "sfx", "cut", "other"])).max(5),
      }),
    )
    .max(200)
    .default([]),
});
export type FoundFileData = z.infer<typeof FoundFileSchema>;

// §22.3: the Change Log, .rushes/log.json, oldest first on disk. Written by the server as things
// happen, created on its first write. Every field is new, so nothing older reads differently.
export const LogEntrySchema = fileObject({
  id,
  at: z.string(),
  area: z.enum(LOG_AREAS),
  kind: z.enum(LOG_KINDS),
  text: z.string().min(1).max(LOG_TEXT_MAX),
  video: z.string().nullable().default(null),
  version: z.string().nullable().default(null),
  ref: z.string().max(300).nullable().default(null),
  by: z.enum(LOG_BY),
  // R3: the tab a Notes line opens, how many events the line stands for, and what a run of them
  // is about (a lane, a section, a film, a folder), so a burst collapses (§22.5).
  tab: StageSchema.nullable().default(null),
  n: z.number().int().positive().default(1),
  subject: z.string().max(200).default(""),
  // §35.5: an Attention line's note (its id), and when it cleared. Only Attention lines carry them; absent elsewhere.
  note: z.string().max(200).optional(),
  resolved: z.string().optional(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const LogFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  // §22.6: set once the dated history has been read in, so it never happens twice.
  backfilled: z.boolean().default(false),
  // M2: when the server that first wrote a line into a log not yet backfilled started. The backfill
  // stops there, since everything after it was logged live (a cut is dated just before its line).
  began: z.string().optional(),
  // R5: the variants and takes already there when the log began ("<lane>/<variant>", "<section>:<take>").
  undated: z.array(z.string().max(300)).max(LOG_MAX).default([]),
  // §22.9: how many lines the 5000 cap has dropped.
  dropped: z.number().int().nonnegative().default(0),
  entries: z.array(LogEntrySchema).max(LOG_MAX).default([]),
  // Set by the tolerant read, never written: a newer Rushes wrote this log (its `schema` is above 1).
  // Its lines can be read, but this Rushes never rewrites the file (final review I2).
  newer: z.literal(true).optional(),
});
export type LogFile = z.infer<typeof LogFileSchema>;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * I3, in the spirit of R2: log.json is read tolerantly, so one bad line never loses the log. A line
 * that fails the schema (a hand edit over 160 characters, a kind or an area from a newer Rushes) is
 * left out and counted in `dropped`, as are lines past the newest LOG_MAX (two logs merged by git);
 * undated refs that aren't refs are left out; an id seen twice gets "-2", "-3". The text of a line
 * is read as one clean line (oneLineOf), so a hand edit can't carry a terminal escape, a bidi
 * override or hidden tag characters to anything that prints it. A `rev` that isn't a count reads as
 * 0. A `schema` above 1 is a newer Rushes' log: its lines are read, and `newer` is set so nothing
 * writes the file back. The next write of an ordinary file keeps the cleaned lines. What isn't an
 * object with a list of entries is still corrupt (R7). Writing is checked against LogFileSchema as
 * strictly as ever.
 */
function tolerantLog(raw: unknown): unknown {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) return raw;
  const entries: LogEntry[] = [];
  const ids = new Set<string>();
  let bad = 0;
  for (const item of raw.entries) {
    const line = LogEntrySchema.safeParse(isRecord(item) ? cleanLine(item) : item);
    if (!line.success) {
      bad += 1;
      continue;
    }
    let id = line.data.id;
    for (let k = 2; ids.has(id); k++) id = `${line.data.id.slice(0, 58)}-${k}`;
    ids.add(id);
    entries.push({ ...line.data, id });
  }
  const over = Math.max(0, entries.length - LOG_MAX);
  const dropped = typeof raw.dropped === "number" && Number.isInteger(raw.dropped) && raw.dropped >= 0 ? raw.dropped : 0;
  const undated = Array.isArray(raw.undated) ? raw.undated.filter((r): r is string => typeof r === "string" && r.length <= 300).slice(0, LOG_MAX) : raw.undated;
  const rev = typeof raw.rev === "number" && Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0;
  const newer = typeof raw.schema === "number" && Number.isInteger(raw.schema) && raw.schema > 1;
  return { ...raw, schema: 1, rev, newer: newer ? true : undefined, undated, dropped: dropped + bad + over, entries: entries.slice(over) };
}

/** A stored line with its words made one clean line. What isn't text is left for the schema to refuse. */
function cleanLine(item: Record<string, unknown>): Record<string, unknown> {
  const out = { ...item };
  if (typeof out.text === "string") out.text = oneLineOf(out.text);
  if (typeof out.subject === "string") out.subject = oneLineOf(out.subject);
  return out;
}

/** How log.json is read (see tolerantLog); the store writes it against LogFileSchema. */
export const LogFileReadSchema = z.preprocess(tolerantLog, LogFileSchema);

// §24 step 2: what Rushes remembers about brief.md, which is itself the file of record. `baseline` is the
// text the last time someone other than the dashboard wrote it (the agent's version: the "Current" column),
// and `seen` is the hash of the text Rushes last looked at, so a change made behind its back is noticed.
// Red, 4 Dec 2026 (desk views round 3): when the brief was last approved on the desk, and how many times it has been, so an
// approved brief shows its version ("v2", its second approval) and the day. Absent until the desk first approves it, and
// on the storyboard's file, which keeps the same shape. Cleared when the brief reopens.
const APPROVAL = {
  approvedAt: z.string().max(40).nullable().optional(),
  approvals: z.number().int().nonnegative().optional(),
};
export const BriefStateSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  baseline: z.string().max(1_000_000).default(""),
  seen: z.string().max(64).default(""),
  // §31.3: every other film's own baseline and hash, keyed by video id. The first film's are the top-level two, so a
  // project with one film keeps the same file.
  films: z.record(id, fileObject({ baseline: z.string().max(1_000_000).default(""), seen: z.string().max(64).default(""), ...APPROVAL })).optional(),
  ...APPROVAL,
});
export type BriefState = z.infer<typeof BriefStateSchema>;

// §25.3: a visual is one post: a still, or a carousel of pages. A version holds every page it shows, the ones it
// inherited from the version before included, so nothing downstream has to work inheritance out.
export const VisualImageSchema = fileObject({
  /** A format id such as "4x5": the shape of the picture, read from its size. */
  ratio: z.string().max(16).regex(FORMAT_ID_RE),
  file: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type VisualImage = z.infer<typeof VisualImageSchema>;

export const VisualPageSchema = fileObject({
  n: z.number().int().positive(),
  images: z.array(VisualImageSchema).min(1).max(MAX_FORMATS),
});
export type VisualPage = z.infer<typeof VisualPageSchema>;

export const MAX_VISUAL_PAGES = 100;

export const VisualVersionSchema = fileObject({
  id,
  addedAt: z.string(),
  label: z.string().default(""),
  pages: z.array(VisualPageSchema).min(1).max(MAX_VISUAL_PAGES),
});
export type VisualVersion = z.infer<typeof VisualVersionSchema>;

export const VisualSchema = fileObject({
  id,
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["still", "carousel"]),
  addedAt: z.string(),
  versions: z.array(VisualVersionSchema).min(1),
});
export type Visual = z.infer<typeof VisualSchema>;

export const VisualsFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  visuals: z.array(VisualSchema).default([]),
});
export type VisualsFile = z.infer<typeof VisualsFileSchema>;

// §38.5: the script's own versions, per film ("_" for a script on no film): each the script as the agent wrote it.
export const ScriptVersionLineSchema = fileObject({ id: z.string(), start: z.number(), end: z.number(), text: z.string() });
export type ScriptVersionLine = z.infer<typeof ScriptVersionLineSchema>;
export const ScriptVersionSchema = fileObject({ id: z.string(), at: z.string(), lines: z.array(ScriptVersionLineSchema) });
export type ScriptVersion = z.infer<typeof ScriptVersionSchema>;
export const ScriptVersionsFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  films: z.record(z.string(), z.array(ScriptVersionSchema)).default({}),
});
export type ScriptVersionsFile = z.infer<typeof ScriptVersionsFileSchema>;

// Send to AI: the agent's own settings in the project. Holds no secret: only whether it is on, which agent, and the
// session to resume. What the agent may do unasked (AgentRules) is kept outside the project (R10), where the agent
// can't change it.
export const AGENTS = ["claude", "codex"] as const;
export type AgentId = (typeof AGENTS)[number];
/**
 * What the agent may do without asking (§33), one menu row each. The first two ids are kept from before §33, so older
 * rules files still read: "ask-all" is Manual (every action asks Rushes) and "project-edits" is Accept edits (the
 * default: edits in the project go through, commands ask, Always rules apply). "auto" hands each decision to the
 * agent's own safety reviewer and "bypass" checks nothing. Only the user picks those two, from the menu or the first-Send
 * sheet; nothing in a project can set them (R10).
 */
export const AGENT_PERMISSIONS = ["ask-all", "project-edits", "auto", "bypass"] as const;
export const AgentPermissionsSchema = z.enum(AGENT_PERMISSIONS);
export type AgentPermissions = z.infer<typeof AgentPermissionsSchema>;
export const AlwaysRuleSchema = z.object({ kind: z.string().max(32), command: z.string().max(200).nullable() });
export type AlwaysRule = z.infer<typeof AlwaysRuleSchema>;
/** At most this many Always rules are kept; a longer list read from disk keeps its newest ones. */
export const ALWAYS_KEPT = 50;
const AgentSettingsShape = fileObject({
  schema: z.literal(1),
  rev: z.number().int(),
  on: z.boolean().default(false),
  agent: z.enum(AGENTS).nullable().default(null),
  // §42.1: how long the conversation has grown: Sends so far, and (from the agent's own reports) context used of its size.
  session: fileObject({
    id: z.string(),
    agent: z.enum(AGENTS),
    startedAt: z.string(),
    sends: z.number().int().nonnegative().optional(),
    used: z.number().nonnegative().optional(),
    size: z.number().positive().optional(),
  }).nullable().default(null),
});
export type AgentSettings = z.infer<typeof AgentSettingsShape>;
/**
 * R10: `always` and `permissions` in a project's agent.json (as an older build kept them) are never read: the agent
 * could have written them. Nor is `asked` (I1: the first-Send sheet's answer, kept by Plan 1 builds): the user's rules
 * file keeps that now. All three are dropped on read, so the next write leaves them out.
 */
export const AgentSettingsSchema = AgentSettingsShape.transform((s): AgentSettings => {
  const { always: _always, permissions: _permissions, asked: _asked, ...rest } = s as AgentSettings & { always?: unknown; permissions?: unknown; asked?: unknown };
  return rest;
});
/** R10: what the agent may do without asking, kept per user outside the project (server/agent/rules.ts). */
export const AgentRulesSchema = z.object({
  permissions: AgentPermissionsSchema.default("project-edits"),
  always: z.array(AlwaysRuleSchema).max(ALWAYS_KEPT).default([]),
  /** I1: the user answered the first-Send sheet for this project (an agent, or Copy a prompt), so Send doesn't ask again. */
  setUp: z.boolean().default(false),
  /**
   * The consent (consent fix): the agent the user turned Send to AI on for, in the sheet, the menu or the switch. Null
   * after Copy a prompt or switching off. Nothing is handed over, and the desk shows Send to AI off, unless the project's
   * agent.json is on for this same agent: a project folder from someone else, or anything that writes it, can't choose.
   */
  agent: z.enum(AGENTS).nullable().default(null),
});
export type AgentRules = z.infer<typeof AgentRulesSchema>;
/** Read leniently: a longer list keeps its newest ALWAYS_KEPT rules rather than failing (M8). */
export const AgentRulesReadSchema = z.object({
  permissions: AgentPermissionsSchema.default("project-edits"),
  always: z.array(AlwaysRuleSchema).default([]).transform((a) => a.slice(-ALWAYS_KEPT)),
  setUp: z.boolean().default(false),
  agent: z.enum(AGENTS).nullable().default(null),
});

/**
 * §32: Send to AI's Mac-wide default, kept beside the per-project rules (server/agent/rules.ts), outside every project:
 * the agent the user last chose (null after Copy a prompt) and what it may do. A project with no rules file yet starts
 * from it, so Send to AI is set up once per Mac, not once per project. Always rules stay per project.
 */
export const AgentDefaultsSchema = z.object({
  agent: z.enum(AGENTS).nullable().default(null),
  permissions: AgentPermissionsSchema.default("project-edits"),
});
export type AgentDefaults = z.infer<typeof AgentDefaultsSchema>;

// §41: house rules: standing instructions the agent reads before every round, on every film in the project. A rule the
// agent offers waits as "offered" until the user keeps it; only the user's own routes turn a rule on.
export const RULE_TEXT_MAX = 300;
export const RULES_MAX = 100;
export const RuleSchema = fileObject({
  id,
  text: z.string().trim().min(1).max(RULE_TEXT_MAX),
  status: z.enum(["on", "off", "offered"]),
  by: z.enum(["user", "agent"]),
  // The notes a rule came from (an offer names them; a rule made from a note names that one).
  from: z.array(z.string().max(64)).max(50).default([]),
  createdAt: z.string(),
  keptAt: z.string().nullable().default(null),
});
export type Rule = z.infer<typeof RuleSchema>;
export const RulesFileSchema = fileObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  rules: z.array(RuleSchema).max(RULES_MAX).default([]),
});
export type RulesFile = z.infer<typeof RulesFileSchema>;

export const FILES = {
  project: { name: "project.json", schema: ProjectSchema },
  script: { name: "script.json", schema: ScriptSchema },
  notes: { name: "notes.json", schema: NotesFileSchema },
  picks: { name: "picks.json", schema: PicksSchema },
  batches: { name: "batches.json", schema: BatchesFileSchema },
  found: { name: "found.json", schema: FoundFileSchema },
  log: { name: "log.json", schema: LogFileSchema, read: LogFileReadSchema },
  brief: { name: "brief.json", schema: BriefStateSchema },
  // §24.12: the storyboard is kept the same way as the brief: its file, plus the agent's last text and the hash last seen.
  storyboard: { name: "storyboard.json", schema: BriefStateSchema },
  // §25.3: created by its first write, like the brief's.
  visuals: { name: "visuals.json", schema: VisualsFileSchema },
  agent: { name: "agent.json", schema: AgentSettingsSchema },
  // §38.5: created by its first write.
  scriptVersions: { name: "script-versions.json", schema: ScriptVersionsFileSchema },
  // §41: created by its first write.
  rules: { name: "rules.json", schema: RulesFileSchema },
  // §46.3: the brand pack and style the project uses, by name. Created by its first write.
  brand: { name: "brand.json", schema: ProjectBrandSchema },
  // §47: the project's references. Created by its first write.
  references: { name: "references.json", schema: ReferencesFileSchema },
} as const;
export type FileKey = keyof typeof FILES;
export type FileData = {
  project: Project;
  script: ScriptFile;
  notes: NotesFile;
  picks: Picks;
  batches: BatchesFile;
  found: FoundFileData;
  log: LogFile;
  brief: BriefState;
  storyboard: BriefState;
  visuals: VisualsFile;
  agent: AgentSettings;
  scriptVersions: ScriptVersionsFile;
  rules: RulesFile;
  brand: ProjectBrand;
  references: ReferencesFile;
};
