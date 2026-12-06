// §46.1: brand packs on this computer. One folder per pack, made by Rushes:
//
//   <user config dir>/rushes/brands/<pack>/pack.json   (BrandPackSchema)
//   <user config dir>/rushes/brands/<pack>/files/…     logos, fonts, sound effects, templates, examples
//
// The user's own, outside every project (R10): 0700 folders, 0600 files, atomic writes, so nothing inside a project can
// change a pack. A project names the pack and style it uses in .rushes/brand.json (store file "brand"); this module
// turns that name into the pack itself, and into what the agent reads (absolute paths into the pack's folder).
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { BRAND_DESK_FILE_MAX, BRAND_FOLDER_DEPTH, BRAND_FOLDER_MAX_FILES, BRAND_OFFERS_MAX, BRAND_OFFER_EXT, BRAND_PACK_LIMITS, BRAND_SKIP_DIRS, BRAND_SLUG_RE, BrandFillSchema, BrandStyleSchema, brandFileKind, brandPathReached, type BrandFileKind, type BrandFill, type BrandFillInput, type BrandFillKeep, BrandPackSchema, brandLabel, brandLine, brandRules, offerLabel, type BrandOffer, type BrandOfferKind, type BrandPack, type BrandStyle, type ProjectBrand, type ResolvedBrand } from "../core/brand.js";
import { fromManifestPath } from "../core/paths.js";
import { RUSHES_DIR } from "../core/store.js";
import { NotFoundError, RushesError } from "../core/errors.js";
import { renameRetry } from "../core/fsRetry.js";
import type { Store } from "../core/store.js";
import { userConfigDir } from "./agent/rules.js";

export function brandsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(userConfigDir(env), "rushes", "brands");
}

export function packDir(slug: string, env?: NodeJS.ProcessEnv): string {
  if (!BRAND_SLUG_RE.test(slug)) throw new RushesError(`"${slug}" isn't a brand pack's name.`, 400, "invalid");
  return join(brandsDir(env), slug);
}

/** A pack by its slug, or null when it isn't on this computer or its pack.json doesn't read. */
export async function readPack(slug: string, env?: NodeJS.ProcessEnv): Promise<BrandPack | null> {
  if (!BRAND_SLUG_RE.test(slug)) return null;
  try {
    const parsed = BrandPackSchema.safeParse(JSON.parse(await readFile(join(packDir(slug, env), "pack.json"), "utf8")));
    return parsed.success && parsed.data.slug === slug ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Every pack on this computer, by name. A folder whose pack.json doesn't read is left out. */
export async function listPacks(env?: NodeJS.ProcessEnv): Promise<BrandPack[]> {
  let names: string[];
  try {
    names = (await readdir(brandsDir(env), { withFileTypes: true })).filter((d) => d.isDirectory() && BRAND_SLUG_RE.test(d.name)).map((d) => d.name);
  } catch {
    return [];
  }
  const packs = (await Promise.all(names.map((n) => readPack(n, env)))).filter((p): p is BrandPack => !!p);
  return packs.sort((a, b) => a.name.localeCompare(b.name));
}

async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await renameRetry(tmp, path);
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
}

/**
 * Write a pack's pack.json, and any files given (by their name under files/), bumping its rev. The pack's slug is its
 * folder. Used by Make from a folder, kits and tests; the user's routes edit through it too.
 */
export async function writePack(pack: BrandPack, files: Record<string, Uint8Array | string> = {}, env?: NodeJS.ProcessEnv): Promise<BrandPack> {
  const checked = BrandPackSchema.parse(pack);
  const dir = packDir(checked.slug, env);
  await ensureDir(brandsDir(env));
  await ensureDir(dir);
  for (const [name, data] of Object.entries(files)) {
    const rel = name.startsWith("files/") ? name : `files/${name}`;
    const path = packFilePath(checked.slug, rel, env);
    await ensureDir(join(dir, "files"));
    await writeAtomic(path, data);
  }
  const old = await readPack(checked.slug, env);
  const next = { ...checked, rev: Math.max(checked.rev, (old?.rev ?? -1) + 1) };
  await writeAtomic(join(dir, "pack.json"), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** The absolute path of a pack's file, refusing anything that would leave the pack's files/ folder. */
export function packFilePath(slug: string, rel: string, env?: NodeJS.ProcessEnv): string {
  const parts = rel.split("/");
  if (parts[0] !== "files" || parts.length < 2 || parts.some((p) => !p || p === "." || p === ".." || p.includes("\\") || p.includes("\0"))) {
    throw new RushesError(`"${rel}" isn't a file of the pack.`, 400, "invalid");
  }
  return join(packDir(slug, env), ...parts);
}

/** The same, after following links: a pack's file must really be inside its folder (a link out is refused). */
export async function realPackFile(slug: string, rel: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const path = packFilePath(slug, rel, env);
  if (!existsSync(path)) throw new NotFoundError("file", rel);
  const [real, base] = await Promise.all([realpath(path), realpath(join(packDir(slug, env), "files"))]);
  if (!real.startsWith(base + sep)) throw new RushesError(`"${rel}" isn't a file of the pack.`, 400, "invalid");
  return real;
}

/** What the project names, made into the pack and style on this computer. */
export async function resolveBrand(named: Pick<ProjectBrand, "pack" | "style" | "setBy" | "setAt">, env?: NodeJS.ProcessEnv): Promise<ResolvedBrand> {
  const base = { pack: named.pack, style: named.style, setBy: named.setBy, setAt: named.setAt };
  if (!named.pack) return { ...base, missing: false, found: null };
  const pack = await readPack(named.pack, env);
  if (!pack) return { ...base, missing: true, found: null };
  if (!named.style) return { ...base, missing: false, found: { pack, style: null } };
  const style = pack.styles.find((s) => s.slug === named.style) ?? null;
  return style ? { ...base, missing: false, found: { pack, style } } : { ...base, missing: true, found: null };
}

/** The project's brand, from its brand.json. A file that can't be read is no brand. */
export async function projectBrand(store: Store, env?: NodeJS.ProcessEnv): Promise<ResolvedBrand> {
  const named = await store.read("brand").catch(() => ({ pack: null, style: null, setBy: null, setAt: null }));
  return resolveBrand(named, env);
}

/** §46.4: what a prompt carries: the style's rules (to number with the house rules) and the brand line. */
export async function brandForPrompt(store: Store, env?: NodeJS.ProcessEnv): Promise<{ rules: string[]; line: string }> {
  const b = await projectBrand(store, env).catch(() => null);
  return b ? { rules: brandRules(b), line: brandLine(b) } : { rules: [], line: "" };
}

/** Set (or with a null pack, clear) the project's brand. Refused when the pack or style isn't on this computer. */
export async function setProjectBrand(store: Store, choice: { pack: string | null; style?: string | null }, setBy: "user" | "agent", env?: NodeJS.ProcessEnv, now = new Date()): Promise<ResolvedBrand> {
  let style: string | null = null;
  if (choice.pack) {
    const pack = await readPack(choice.pack, env);
    if (!pack) throw new NotFoundError("brand pack", choice.pack);
    style = choice.style ?? (pack.styles.length === 1 ? pack.styles[0].slug : null);
    if (style && !pack.styles.some((s) => s.slug === style)) throw new NotFoundError(`style of ${pack.name}`, style);
  }
  const next = await store.update("brand", (f) => {
    f.pack = choice.pack;
    f.style = choice.pack ? style : null;
    f.setBy = setBy;
    f.setAt = now.toISOString();
  });
  return resolveBrand(next.data, env);
}

/** A file of the pack as the agent gets it: its absolute path on this computer. */
const abs = (pack: BrandPack, rel: string, env?: NodeJS.ProcessEnv) => packFilePath(pack.slug, rel, env);

function styleForAgent(pack: BrandPack, s: BrandStyle, env?: NodeJS.ProcessEnv) {
  return {
    slug: s.slug,
    name: s.name,
    lowerThird: s.lowerThird ? { ...s.lowerThird, file: abs(pack, s.lowerThird.file, env) } : null,
    endCard: s.endCard ? { ...s.endCard, file: abs(pack, s.endCard.file, env), sound: s.endCard.sound ? abs(pack, s.endCard.sound, env) : null } : null,
    captions: s.captions ?? null,
    sounds: s.sounds.map((x) => ({ ...x, file: abs(pack, x.file, env) })),
    motion: s.motion,
    rules: s.rules,
    examples: s.examples.map((x) => ({ ...x, file: abs(pack, x.file, env) })),
  };
}

/** §46.4: rushes_get_brand. The pack and style the project uses, each file as an absolute path the agent can copy from. */
export function brandForAgent(b: ResolvedBrand, env?: NodeJS.ProcessEnv) {
  if (!b.pack) return { brand: null, why: "This project uses no brand pack. Set one with rushes_use_brand if the user names a brand." };
  if (!b.found) return { brand: null, why: `This project uses ${b.pack}${b.style ? ` · ${b.style}` : ""}, which isn't on this computer. Ask the user to import it.` };
  const { pack, style } = b.found;
  return {
    brand: {
      label: brandLabel(b.found),
      pack: pack.slug,
      name: pack.name,
      folder: packDir(pack.slug, env),
      colours: pack.colours,
      type: pack.type.map((t) => ({ ...t, file: t.file ? abs(pack, t.file, env) : null })),
      logos: pack.logos.map((l) => ({ ...l, file: abs(pack, l.file, env) })),
      guidelines: pack.guidelines.map((g) => ({ ...g, file: abs(pack, g.file, env) })),
      style: style ? styleForAgent(pack, style, env) : null,
      otherStyles: pack.styles.filter((s) => s.slug !== style?.slug).map((s) => ({ slug: s.slug, name: s.name })),
      setBy: b.setBy,
    },
  };
}

/** A pack as the lists show it: its name, styles and how much it holds. */
export function packSummary(p: BrandPack, env?: NodeJS.ProcessEnv) {
  return { slug: p.slug, name: p.name, rev: p.rev, styles: p.styles.map((s) => ({ slug: s.slug, name: s.name })), colours: p.colours, type: p.type.length, logos: p.logos.length, guidelines: p.guidelines.length, fill: hasFill(p.slug, env) };
}

// §46.6: Make from a folder. Copies in what it recognises from a brand folder (anyone's): logos (SVG or PNG with logo,
// mark or wordmark in the name), fonts, and Markdown or PDF guidelines. No brand-specific reading: colours, type and a
// first style are left for the user, or for the agent, which reads the guidelines and offers them.
const IMPORT_MAX_FILES = BRAND_FOLDER_MAX_FILES;
const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const SKIP_DIRS = new Set(BRAND_SKIP_DIRS);

export function slugOf(name: string): string {
  const s = name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
  return BRAND_SLUG_RE.test(s) ? s : "brand";
}

/** Lists a recognised file in the pack: a logo (which ground it suits, from its path), a font (its family), a guideline. */
function addEntry(pack: BrandPack, rel: string, kind: BrandFileKind, file: string): string {
  const label = basename(rel, extname(rel));
  if (kind === "logo") pack.logos.push({ name: label.slice(0, 120), file, on: /dark|white|reverse|knock/i.test(rel) ? "dark" : /light|black|ink/i.test(rel) ? "light" : "any" });
  else if (kind === "font") pack.type.push({ role: label.slice(0, 120), family: label.replace(/[-_](regular|bold|medium|light|italic|semibold|black|thin|variable|vf).*$/i, "").replace(/[-_]/g, " ").slice(0, 120) || label, file });
  else pack.guidelines.push({ name: basename(rel).slice(0, 120), file });
  return label;
}

/** §46.6 from the desk: a new, empty pack with just its name. Its files come one at a time (addPackFile). */
export async function makePack(name: string, env?: NodeJS.ProcessEnv): Promise<BrandPack> {
  const clean = name.trim().slice(0, 120);
  if (!clean) throw new RushesError("Give the brand a name.", 400, "invalid");
  const slug = slugOf(clean);
  const old = await readPack(slug, env);
  if (old) throw new RushesError(`There's already a brand pack called ${old.name}. Choose another name.`, 409, "exists");
  return writePack(BrandPackSchema.parse({ schema: 1, slug, name: clean }), {}, env);
}

/** One file from a folder chosen in the desk, by its path inside that folder: a logo, a font or a guideline, or refused. */
export async function addPackFile(slug: string, rel: string, data: Uint8Array, env?: NodeJS.ProcessEnv): Promise<{ kind: BrandFileKind; name: string }> {
  const pack = await readPack(slug, env);
  if (!pack) throw new NotFoundError("brand pack", slug);
  const kind = brandFileKind(rel);
  if (!kind || !brandPathReached(rel)) throw new RushesError(`"${rel}" isn't a logo, font or guideline Rushes takes.`, 400, "invalid");
  if (data.length > BRAND_DESK_FILE_MAX) throw new RushesError(`"${rel}" is over ${BRAND_DESK_FILE_MAX / 1024 / 1024} MB.`, 413, "too_big");
  const held = kind === "logo" ? pack.logos : kind === "font" ? pack.type : pack.guidelines;
  if (held.length >= BRAND_PACK_LIMITS[kind]) throw new RushesError(`${pack.name} already has ${BRAND_PACK_LIMITS[kind]} of those.`, 409, "full");
  // Flat under files/, unique against what the pack already has: logos/dark/mark.svg and logos/light/mark.svg both stay.
  const have = new Set([...pack.logos, ...pack.type, ...pack.guidelines].map((x) => x.file?.slice("files/".length)));
  const base = rel.split(/[\\/]/).filter(Boolean).join("-").replace(/[^\w.-]/g, "_");
  let n = base;
  for (let i = 2; have.has(n) || existsSync(join(packDir(slug, env), "files", n)); i++) n = base.replace(/(\.\w+)?$/, `-${i}$1`);
  const name = addEntry(pack, rel, kind, `files/${n}`);
  await writePack(pack, { [n]: data }, env);
  return { kind, name };
}

export interface ImportResult {
  pack: BrandPack;
  logos: string[];
  fonts: string[];
  guidelines: string[];
  skipped: string[];
}

export async function importBrandFolder(folder: string, opts: { name?: string; slug?: string } = {}, env?: NodeJS.ProcessEnv): Promise<ImportResult> {
  const { basename, extname, relative } = await import("node:path");
  const { lstat, readFile: read } = await import("node:fs/promises");
  const found: { abs: string; rel: string; kind: "logo" | "font" | "doc" }[] = [];
  const skipped: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > BRAND_FOLDER_DEPTH || found.length >= IMPORT_MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".")) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(abs, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const kind = brandFileKind(e.name);
      if (!kind) continue;
      if ((await lstat(abs)).size > IMPORT_MAX_BYTES) {
        skipped.push(relative(folder, abs));
        continue;
      }
      found.push({ abs, rel: relative(folder, abs), kind });
      if (found.length >= IMPORT_MAX_FILES) return;
    }
  };
  const info = await lstat(folder).catch(() => null);
  if (!info?.isDirectory()) throw new RushesError(`"${folder}" isn't a folder.`, 400, "invalid");
  await walk(folder, 0);
  const name = (opts.name ?? basename(folder)).trim().slice(0, 120) || "Brand";
  const slug = opts.slug ?? slugOf(name);
  if (await readPack(slug, env)) throw new RushesError(`There is already a brand pack called ${slug}. Pass another --name.`, 409, "exists");
  // Flat names under files/, made unique: logos/dark/mark.svg and logos/light/mark.svg both keep theirs.
  const used = new Set<string>();
  const flat = (rel: string) => {
    let n = rel.split(/[\\/]/).join("-").replace(/[^\w.-]/g, "_");
    for (let i = 2; used.has(n); i++) n = n.replace(/(\.\w+)?$/, `-${i}$1`);
    used.add(n);
    return n;
  };
  const files: Record<string, Uint8Array> = {};
  const pack: BrandPack = BrandPackSchema.parse({ schema: 1, slug, name });
  for (const f of found) {
    const n = flat(f.rel);
    files[n] = await read(f.abs);
    addEntry(pack, f.rel, f.kind, `files/${n}`);
  }
  pack.logos = pack.logos.slice(0, BRAND_PACK_LIMITS.logo);
  pack.type = pack.type.slice(0, BRAND_PACK_LIMITS.font);
  pack.guidelines = pack.guidelines.slice(0, BRAND_PACK_LIMITS.doc);
  const keep = new Set([...pack.logos, ...pack.type, ...pack.guidelines].map((x) => x.file?.slice("files/".length)));
  for (const k of Object.keys(files)) if (!keep.has(k)) delete files[k];
  const saved = await writePack(pack, files, env);
  return { pack: saved, logos: saved.logos.map((l) => l.name), fonts: saved.type.map((t) => t.family), guidelines: saved.guidelines.map((g) => g.name), skipped };
}

// §46.4: save offers. The agent offers a piece for the project's brand pack; it waits in brand.json with its file copied
// into .rushes/brand-offers/, and the user keeps it (it goes into the pack) or says no (it goes). At most three wait.

/** A file an offer brings, 50 MB at most. */
export const BRAND_OFFER_FILE_MAX = 50 * 1024 * 1024;
const OFFERS_DIR = "brand-offers";

export interface OfferInput {
  kind: BrandOfferKind;
  /** The style to save into; the project's own when left out. */
  style?: string | null;
  text?: string | null;
  /** The file, by path (absolute, or from the project folder). */
  path?: string | null;
  db?: number | null;
  when?: string | null;
  holdSec?: number | null;
  why?: string | null;
}

/** The pack and style an offer goes to: the project's pack, and the style named or the project's own. */
async function offerTarget(store: Store, style: string | null | undefined, env?: NodeJS.ProcessEnv): Promise<{ pack: BrandPack; style: BrandStyle }> {
  const named = await store.read("brand");
  if (!named.pack) throw new RushesError("This project has no brand pack yet. Set one with rushes_use_brand first.", 409, "no_brand");
  const pack = await readPack(named.pack, env);
  if (!pack) throw new RushesError(`The project's brand pack "${named.pack}" isn't on this computer.`, 409, "missing");
  const slug = style ?? named.style;
  const found = pack.styles.find((s) => s.slug === slug);
  if (!found) throw new RushesError(slug ? `${pack.name} has no style "${slug}".` : `Name the style of ${pack.name} to save it to.`, 400, "invalid");
  return { pack, style: found };
}

/** Make a save offer. Refused with three waiting, or when the piece doesn't fit its kind. */
export async function offerToBrand(store: Store, input: OfferInput, env?: NodeJS.ProcessEnv, now = new Date()): Promise<{ offer: BrandOffer; label: string }> {
  const { pack, style } = await offerTarget(store, input.style, env);
  const waiting = (await store.read("brand")).offers.length;
  if (waiting >= BRAND_OFFERS_MAX) throw new RushesError(`${BRAND_OFFERS_MAX} offers are waiting for the user already. Wait until they've kept or declined one.`, 409, "too_many");
  const needsFile = BRAND_OFFER_EXT[input.kind].length > 0;
  const text = input.text?.trim() || null;
  if ((input.kind === "rule" || input.kind === "motion") && !text) throw new RushesError("A rule offer needs its words (text).", 400, "invalid");
  if (input.kind === "sound" && !text) throw new RushesError("A sound effect offer needs its name (text).", 400, "invalid");
  if (needsFile && !input.path) throw new RushesError(`${offerLabel({ kind: input.kind, text }, "a brand")} needs its file (path).`, 400, "invalid");
  const id = `bo_${randomBytes(6).toString("hex").slice(0, 8)}`;
  let file: string | null = null;
  let name: string | null = null;
  if (needsFile && input.path) {
    const src = isAbsolute(input.path) ? input.path : resolve(store.root, input.path);
    const info = await stat(src).catch(() => null);
    if (!info?.isFile()) throw new RushesError(`"${input.path}" isn't a file Rushes can read.`, 400, "invalid");
    if (info.size > BRAND_OFFER_FILE_MAX) throw new RushesError("An offered file is 50 MB at most.", 400, "invalid");
    const ext = extname(src).slice(1).toLowerCase();
    if (!BRAND_OFFER_EXT[input.kind].includes(ext)) throw new RushesError(`${offerLabel({ kind: input.kind, text }, "a brand")} is one of: ${BRAND_OFFER_EXT[input.kind].join(", ")}.`, 400, "invalid");
    name = basename(src).replace(/[^\w.-]+/g, "-").slice(-120) || `file.${ext}`;
    file = `${RUSHES_DIR}/${OFFERS_DIR}/${id}.${ext}`;
    await mkdir(join(store.root, RUSHES_DIR, OFFERS_DIR), { recursive: true });
    const dest = fromManifestPath(store.root, file);
    await copyFile(src, `${dest}.tmp`);
    await renameRetry(`${dest}.tmp`, dest);
  }
  const offer: BrandOffer = {
    id, at: now.toISOString(), pack: pack.slug, style: style.slug, kind: input.kind, text, file, name,
    db: input.db ?? null, when: input.when?.trim() || null, holdSec: input.holdSec ?? null, why: input.why?.trim() || null,
  };
  try {
    await store.update("brand", (f) => {
      if (f.offers.length >= BRAND_OFFERS_MAX) throw new RushesError(`${BRAND_OFFERS_MAX} offers are waiting for the user already.`, 409, "too_many");
      f.offers.push(offer);
    });
  } catch (e) {
    if (file) await rm(fromManifestPath(store.root, file), { force: true });
    throw e;
  }
  return { offer, label: offerLabel(offer, `${pack.name} · ${style.name}`) };
}

/** An offer's file on disk, or null. */
export function offerFilePath(root: string, offer: BrandOffer): string | null {
  return offer.file ? fromManifestPath(root, offer.file) : null;
}

async function takeOffer(store: Store, id: string): Promise<BrandOffer> {
  let taken: BrandOffer | null = null;
  await store.update("brand", (f) => {
    const i = f.offers.findIndex((o) => o.id === id);
    if (i < 0) throw new NotFoundError("brand offer", id);
    taken = f.offers[i];
    f.offers.splice(i, 1);
  });
  return taken!;
}

/** A name for the file in the pack that doesn't overwrite one already there. */
function freeName(pack: BrandPack, name: string, env?: NodeJS.ProcessEnv): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? name : `${stem}-${n}${ext}`;
    if (!existsSync(packFilePath(pack.slug, `files/${candidate}`, env))) return candidate;
  }
  return `${stem}-${randomBytes(3).toString("hex")}${ext}`;
}

/** Keep an offer: it goes into the pack's style (its file copied into the pack), and leaves the desk. */
export async function keepOffer(store: Store, id: string, env?: NodeJS.ProcessEnv): Promise<{ label: string; pack: BrandPack }> {
  const offer = (await store.read("brand")).offers.find((o) => o.id === id);
  if (!offer) throw new NotFoundError("brand offer", id);
  const pack = await readPack(offer.pack, env);
  if (!pack) throw new RushesError(`The brand pack "${offer.pack}" isn't on this computer any more.`, 409, "missing");
  const style = pack.styles.find((s) => s.slug === offer.style);
  if (!style) throw new RushesError(`${pack.name} has no style "${offer.style}" any more.`, 409, "missing");
  const files: Record<string, Uint8Array> = {};
  let rel: string | null = null;
  const src = offerFilePath(store.root, offer);
  if (src) {
    const name = freeName(pack, offer.name ?? basename(src), env);
    files[name] = await readFile(src);
    rel = `files/${name}`;
  }
  const add = (list: string[], text: string | null) => {
    if (text && !list.includes(text)) list.push(text);
  };
  switch (offer.kind) {
    case "rule":
      add(style.rules, offer.text);
      break;
    case "motion":
      add(style.motion, offer.text);
      break;
    case "lowerThird":
      style.lowerThird = { inSec: 0.4, holdSec: 3, outSec: 0.3, position: "bottom-left", ...style.lowerThird, ...(offer.holdSec ? { holdSec: offer.holdSec } : {}), file: rel! };
      break;
    case "endCard":
      style.endCard = { holdSec: offer.holdSec ?? style.endCard?.holdSec ?? 3, ...(style.endCard?.sound ? { sound: style.endCard.sound } : {}), file: rel! };
      break;
    case "sound":
      style.sounds.push({ name: offer.text ?? offer.name ?? "Sound", file: rel!, db: offer.db ?? 0, ...(offer.when ? { when: offer.when } : {}) });
      break;
    case "example":
      style.examples.push({ file: rel!, ...(offer.text ? { caption: offer.text } : {}) });
      break;
  }
  const saved = await writePack(pack, files, env);
  await takeOffer(store, id);
  if (src) await rm(src, { force: true });
  return { label: offerLabel(offer, `${pack.name} · ${style.name}`), pack: saved };
}

/** Decline an offer: it and its file go; the pack is untouched. */
export async function declineOffer(store: Store, id: string, env?: NodeJS.ProcessEnv): Promise<{ label: string }> {
  const offer = await takeOffer(store, id);
  const src = offerFilePath(store.root, offer);
  if (src) await rm(src, { force: true });
  const pack = await readPack(offer.pack, env).catch(() => null);
  const style = pack?.styles.find((s) => s.slug === offer.style);
  return { label: offerLabel(offer, pack ? `${pack.name} · ${style?.name ?? offer.style}` : offer.pack) };
}


// §46.6 Fill it in with the agent: the proposal waits in the pack's folder as fill.json, one at a time (a new one
// replaces it). The user keeps what they want, edited; only then does the pack change.
const FILL_FILE = "fill.json";
const fillPath = (slug: string, env?: NodeJS.ProcessEnv) => join(packDir(slug, env), FILL_FILE);

export function hasFill(slug: string, env?: NodeJS.ProcessEnv): boolean {
  return existsSync(fillPath(slug, env));
}

export async function readFill(slug: string, env?: NodeJS.ProcessEnv): Promise<BrandFill | null> {
  try {
    return BrandFillSchema.parse(JSON.parse(await readFile(fillPath(slug, env), "utf8")));
  } catch {
    return null;
  }
}

/** A pack for the agent to fill in: what it has, with every file as an absolute path to read. */
export async function packForAgent(slug: string, env?: NodeJS.ProcessEnv) {
  const pack = await readPack(slug, env);
  if (!pack) throw new NotFoundError("brand pack", slug);
  return {
    pack: pack.slug,
    name: pack.name,
    folder: packDir(pack.slug, env),
    colours: pack.colours,
    type: pack.type.map((t) => ({ ...t, path: t.file ? abs(pack, t.file, env) : null })),
    logos: pack.logos.map((l) => ({ ...l, path: abs(pack, l.file, env) })),
    guidelines: pack.guidelines.map((g) => ({ ...g, path: abs(pack, g.file, env) })),
    styles: pack.styles.map((s) => ({ slug: s.slug, name: s.name })),
    waiting: await readFill(slug, env),
  };
}

export async function proposeFill(slug: string, input: BrandFillInput, env?: NodeJS.ProcessEnv): Promise<BrandFill> {
  const pack = await readPack(slug, env);
  if (!pack) throw new NotFoundError("brand pack", slug);
  // A typeface may name one of the pack's own font files, never anything else.
  for (const t of input.type) if (t.file && !pack.type.some((x) => x.file === t.file)) throw new RushesError(`"${t.file}" isn't one of ${pack.name}'s fonts. Leave file out, or use a file from rushes_get_brand.`, 400, "invalid");
  const fill = BrandFillSchema.parse({ ...input, pack: slug, at: new Date().toISOString() });
  await writeAtomic(fillPath(slug, env), `${JSON.stringify(fill, null, 2)}\n`);
  return fill;
}

export async function declineFill(slug: string, env?: NodeJS.ProcessEnv): Promise<void> {
  if (!hasFill(slug, env)) throw new NotFoundError("proposal for", slug);
  await rm(fillPath(slug, env), { force: true });
}

/** Saves what the user kept: colours (same hex is the same colour), typefaces (by font file, else by role), a new style. */
export async function keepFill(slug: string, kept: BrandFillKeep, env?: NodeJS.ProcessEnv): Promise<{ pack: BrandPack; colours: number; type: number; style: string | null; styleSlug: string | null }> {
  const pack = await readPack(slug, env);
  if (!pack) throw new NotFoundError("brand pack", slug);
  if (!hasFill(slug, env)) throw new NotFoundError("proposal for", slug);
  for (const c of kept.colours) {
    const same = pack.colours.find((x) => x.hex.toLowerCase() === c.hex.toLowerCase());
    if (same) same.name = c.name;
    else pack.colours.push({ name: c.name, hex: c.hex.toUpperCase() });
  }
  for (const t of kept.type) {
    if (t.file && !pack.type.some((x) => x.file === t.file)) throw new RushesError(`"${t.file}" isn't one of ${pack.name}'s fonts.`, 400, "invalid");
    const same = t.file ? pack.type.find((x) => x.file === t.file) : pack.type.find((x) => x.role.toLowerCase() === t.role.toLowerCase());
    if (same) Object.assign(same, { role: t.role, family: t.family });
    else pack.type.push({ role: t.role, family: t.family, ...(t.file ? { file: t.file } : {}) });
  }
  let style: string | null = null;
  let styleSlug: string | null = null;
  if (kept.style) {
    const taken = new Set(pack.styles.map((s) => s.slug));
    const base = slugOf(kept.style.name);
    let s = base;
    for (let i = 2; taken.has(s); i++) s = `${base.slice(0, 60)}-${i}`;
    pack.styles.push(BrandStyleSchema.parse({ slug: s, name: kept.style.name, rules: kept.style.rules, motion: kept.style.motion }));
    style = kept.style.name;
    styleSlug = s;
  }
  const saved = await writePack(BrandPackSchema.parse(pack), {}, env);
  await rm(fillPath(slug, env), { force: true });
  return { pack: saved, colours: kept.colours.length, type: kept.type.length, style, styleSlug };
}
