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

/** .rushes/brand.json: the pack and style this project uses, by name only. Null pack: none. */
export const ProjectBrandSchema = z.looseObject({
  schema: z.literal(1),
  rev: z.number().int().nonnegative(),
  pack: slug.nullable().default(null),
  style: slug.nullable().default(null),
  setBy: z.enum(["user", "agent"]).nullable().default(null),
  setAt: z.string().nullable().default(null),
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

/** "Caffeine · Demo video", or the pack's name alone when the project uses no style of it. */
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
