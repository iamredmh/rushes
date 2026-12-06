// §46: brand packs and the project's brand. A pack is one brand (colours, type, logos, guidelines) with its styles, one
// per kind of film. Packs are the user's own, kept outside every project (src/server/brands.ts); a project only names
// the pack and style it uses, in .rushes/brand.json. These are the shapes and the pure parts: what the agent is told.
import { z } from "zod";

/** A pack's or style's slug: its folder name and how a project names it. */
export const BRAND_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const slug = z.string().regex(BRAND_SLUG_RE);
const name = z.string().trim().min(1).max(120);
const line = z.string().trim().min(1).max(300);

/**
 * A file of the pack, named from the pack's own folder: always under files/, never absolute, never climbing out. So a
 * pack works on any computer (the portability rule) and nothing in one can point Rushes at a file elsewhere.
 */
export const PackFileSchema = z
  .string()
  .max(300)
  .regex(/^files\/[^\\:\0]+$/, "a pack's file is named files/<name>")
  .refine((p) => p.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "a pack's file stays inside its folder");

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const BrandStyleSchema = z.object({
  slug,
  name,
  lowerThird: z.object({ file: PackFileSchema, inSec: z.number().nonnegative().max(10).default(0.4), holdSec: z.number().positive().max(30).default(3), outSec: z.number().nonnegative().max(10).default(0.3), position: z.string().max(60).default("bottom-left") }).optional(),
  endCard: z.object({ file: PackFileSchema, holdSec: z.number().positive().max(30).default(3), sound: PackFileSchema.optional() }).optional(),
  captions: z.object({ font: z.string().max(120), size: z.number().positive().max(400), colour: hex, box: hex.nullable().default(null), position: z.string().max(60).default("bottom"), wordsPerLine: z.number().int().positive().max(20).default(6) }).optional(),
  sounds: z.array(z.object({ name, file: PackFileSchema, db: z.number().min(-60).max(12).default(0), when: z.string().max(120).optional() })).max(50).default([]),
  motion: z.array(line).max(50).default([]),
  rules: z.array(line).max(50).default([]),
  examples: z.array(z.object({ file: PackFileSchema, caption: z.string().max(200).optional() })).max(50).default([]),
});
export type BrandStyle = z.infer<typeof BrandStyleSchema>;

export const BrandPackSchema = z.object({
  schema: z.literal(1),
  slug,
  name,
  rev: z.number().int().nonnegative().default(0),
  colours: z.array(z.object({ name, hex })).max(40).default([]),
  type: z.array(z.object({ role: name, family: z.string().trim().min(1).max(120), file: PackFileSchema.optional() })).max(20).default([]),
  logos: z.array(z.object({ name, file: PackFileSchema, on: z.enum(["light", "dark", "any"]).default("any") })).max(40).default([]),
  guidelines: z.array(z.object({ name, file: PackFileSchema })).max(40).default([]),
  styles: z.array(BrandStyleSchema).max(30).default([]),
});
export type BrandPack = z.infer<typeof BrandPackSchema>;

/** §46.4: at most this many save offers wait on the desk at once. */
export const BRAND_OFFERS_MAX = 3;
export const BRAND_OFFER_KINDS = ["rule", "motion", "lowerThird", "endCard", "sound", "example"] as const;
export type BrandOfferKind = (typeof BRAND_OFFER_KINDS)[number];
/** What each kind of offer is called on the desk and in the activity log. */
export const BRAND_OFFER_WORDS: Record<BrandOfferKind, string> = { rule: "a rule", motion: "a motion rule", lowerThird: "a lower third", endCard: "an end card", sound: "a sound effect", example: "an example" };
/** The files each kind can bring, by extension. */
export const BRAND_OFFER_EXT: Record<BrandOfferKind, readonly string[]> = {
  rule: [],
  motion: [],
  lowerThird: ["html", "htm", "svg", "png", "webm", "mov"],
  endCard: ["html", "htm", "svg", "png", "jpg", "jpeg", "webp", "mp4", "mov", "webm"],
  sound: ["wav", "mp3", "m4a", "aif", "aiff"],
  example: ["png", "jpg", "jpeg", "webp", "gif", "mp4", "mov", "webm"],
};

/**
 * §46.4: a piece the agent offers to save to the project's brand pack. It waits on the desk until the user keeps it or
 * says no; nothing changes a pack before that. A file comes with it, copied into the project (.rushes/brand-offers/) when
 * offered, so what the user looks at is what lands.
 */
export const BrandOfferSchema = z.looseObject({
  id: z.string().regex(/^bo_[a-z0-9]{6,12}$/),
  at: z.string().max(40),
  pack: slug,
  style: slug,
  kind: z.enum(BRAND_OFFER_KINDS),
  /** The rule or motion rule's words, a sound effect's name, or an example's caption. */
  text: z.string().trim().max(300).nullable().default(null),
  /** Manifest path of the offered file, under .rushes/brand-offers/. */
  file: z.string().max(300).nullable().default(null),
  /** The file's own name, for the pack. */
  name: z.string().max(200).nullable().default(null),
  db: z.number().min(-60).max(12).nullable().default(null),
  when: z.string().max(120).nullable().default(null),
  holdSec: z.number().positive().max(30).nullable().default(null),
  /** The agent's reason, in a line. */
  why: z.string().trim().max(300).nullable().default(null),
});
export type BrandOffer = z.infer<typeof BrandOfferSchema>;

/** "an end card to Lumen · Demo video": what an offer saves, and where. */
export function offerLabel(o: Pick<BrandOffer, "kind" | "text">, where: string): string {
  const what = o.kind === "rule" || o.kind === "motion" ? `${BRAND_OFFER_WORDS[o.kind]} ("${o.text ?? ""}")` : BRAND_OFFER_WORDS[o.kind];
  return `${what} to ${where}`;
}

/** .rushes/brand.json: the pack and style this project uses, by name only. Null pack: none. */
export const ProjectBrandSchema = z.looseObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  pack: slug.nullable().default(null),
  style: slug.nullable().default(null),
  setBy: z.enum(["user", "agent"]).nullable().default(null),
  setAt: z.string().nullable().default(null),
  offers: z.array(BrandOfferSchema).max(BRAND_OFFERS_MAX).default([]),
});
export type ProjectBrand = z.infer<typeof ProjectBrandSchema>;

/** The project's brand as it stands on this computer. */
export interface ResolvedBrand {
  /** What the project names (null: none). */
  pack: string | null;
  style: string | null;
  setBy: "user" | "agent" | null;
  setAt: string | null;
  /** Named but not on this computer, or the style isn't in the pack. */
  missing: boolean;
  found: { pack: BrandPack; style: BrandStyle | null } | null;
}

/** "Lumen · Demo video", or the pack's name alone when the project uses no style of it. */
export function brandLabel(b: { pack: BrandPack; style: BrandStyle | null }): string {
  return b.style ? `${b.pack.name} · ${b.style.name}` : b.pack.name;
}

/** The style's rules the agent follows, each marked with where it comes from. Empty with no style. */
export function brandRules(b: ResolvedBrand): string[] {
  if (!b.found?.style) return [];
  const from = brandLabel(b.found);
  return b.found.style.rules.map((r) => `${r} (${from})`);
}

/** The parts the style has, in the words the brand line uses. */
function partsOf(style: BrandStyle): string[] {
  return [style.lowerThird && "lower third", style.endCard && "end card", style.captions && "captions", style.sounds.length && "sound effects"].filter((p): p is string => !!p);
}

const listed = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * §46.4: the line after the house rules. Empty when the project names no brand or this computer hasn't got it: the agent
 * gets nothing brand-related until it's there.
 */
export function brandLine(b: ResolvedBrand): string {
  if (!b.found) return "";
  const label = brandLabel(b.found);
  const parts = b.found.style ? partsOf(b.found.style) : [];
  const use = parts.length ? ` Use its ${listed(parts)}.` : "";
  return `Brand: ${label}.${use} Read it with rushes_get_brand before changing anything visual or adding sound.`;
}

// §46.6 Make from a folder: what Rushes recognises in a brand folder. The same rule for a folder named on the command
// line and one chosen in the desk: logos (SVG or PNG with logo, mark, wordmark or lockup in the name), fonts, and
// Markdown or PDF guidelines. No brand-specific reading.
export type BrandFileKind = "logo" | "font" | "doc";
/** Folders a brand folder's walk never goes into, at any depth. */
export const BRAND_SKIP_DIRS = ["node_modules", ".git", ".rushes", "renders", "out", "dist"];
/** How deep the walk goes below the chosen folder. */
export const BRAND_FOLDER_DEPTH = 3;
/** The most files one pack takes from a folder. */
export const BRAND_FOLDER_MAX_FILES = 200;
/** A file the desk sends, at most: bigger ones are left out (the command line reads files up to 50 MB). */
export const BRAND_DESK_FILE_MAX = 25 * 1024 * 1024;
/** How many of each a pack holds. */
export const BRAND_PACK_LIMITS: Record<BrandFileKind, number> = { logo: 40, font: 20, doc: 40 };

export function brandFileKind(fileName: string): BrandFileKind | null {
  const name = fileName.split(/[\\/]/).pop() ?? "";
  if (/\.(ttf|otf|woff2?)$/i.test(name)) return "font";
  if (/\.(md|pdf)$/i.test(name)) return "doc";
  if (/\.(svg|png)$/i.test(name) && /(logo|mark|wordmark|lockup)/i.test(name)) return "logo";
  return null;
}

/** Whether a path inside the chosen folder (folder/a/b.svg as a/b.svg) is one the walk would reach. */
export function brandPathReached(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (!parts.length || parts.length - 1 > BRAND_FOLDER_DEPTH) return false;
  return parts.every((p, i) => !p.startsWith(".") && (i === parts.length - 1 || !BRAND_SKIP_DIRS.includes(p)));
}

// §46.6 Fill it in with the agent. The agent reads a pack's guidelines and proposes its colours, type and a first style
// (rushes_propose_brand); the proposal waits beside the pack until the user keeps what they want, edited, or says no.
// Nothing in the pack changes before that, and Rushes reads no brand's guidelines itself.
const why = z.string().trim().max(200).optional();
const BrandFillFields = z.object({
  colours: z.array(z.object({ name, hex, why })).max(20).default([]),
  type: z.array(z.object({ role: name, family: z.string().trim().min(1).max(120), file: PackFileSchema.optional(), why })).max(10).default([]),
  style: z.object({ name, rules: z.array(line).max(20).default([]), motion: z.array(line).max(20).default([]), why }).nullable().default(null),
  /** What the guidelines didn't say, so the user knows what's left to fill in. */
  note: z.string().trim().max(400).optional(),
});
export const BrandFillInputSchema = BrandFillFields.refine((f) => f.colours.length || f.type.length || f.style, "propose at least one colour, typeface or a style");
export type BrandFillInput = z.infer<typeof BrandFillInputSchema>;
export const BrandFillSchema = BrandFillFields.extend({ pack: slug, at: z.string() });
export type BrandFill = z.infer<typeof BrandFillSchema>;
/** What the user keeps: the same items, edited, without the reasons. */
export const BrandFillKeepSchema = z.object({
  colours: z.array(z.object({ name, hex })).max(20).default([]),
  type: z.array(z.object({ role: name, family: z.string().trim().min(1).max(120), file: PackFileSchema.optional() })).max(10).default([]),
  style: z.object({ name, rules: z.array(line).max(20).default([]), motion: z.array(line).max(20).default([]) }).nullable().default(null),
});
export type BrandFillKeep = z.infer<typeof BrandFillKeepSchema>;

/** "2 colours, 1 typeface and a Demo video style" for a proposal or what was kept. */
export function fillWords(f: { colours: unknown[]; type: unknown[]; style: { name: string } | null }): string {
  const parts = [
    f.colours.length ? `${f.colours.length} ${f.colours.length === 1 ? "colour" : "colours"}` : "",
    f.type.length ? `${f.type.length} ${f.type.length === 1 ? "typeface" : "typefaces"}` : "",
    f.style ? `a ${f.style.name} style` : "",
  ].filter(Boolean);
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
