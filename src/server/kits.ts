// §46.7: kits. One .rushes-kit file (a zip) for backing up or sharing how you work: brand packs, whole with their files,
// and optionally a project's house rules. Never permissions, agent rules, sign-ins or anything machine-specific.
//
//   kit.json                         { format: 1, name, createdAt, packs, rules, missingFonts }
//   packs/<slug>/pack.json           the pack as it was (BrandPackSchema)
//   packs/<slug>/files/…             the files it names
//
// Importing shows every item first (New, Same, Update, Clash) and names the kit's exact bytes (a digest), so what lands
// is what was reviewed. Every change is kept in the import history with what it replaced, so it can be undone, unless
// the item has been edited since.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { BRAND_SLUG_RE, BrandPackSchema, type BrandPack } from "../core/brand.js";
import { RushesError } from "../core/errors.js";
import { renameRetry } from "../core/fsRetry.js";
import { addRule } from "../core/rules.js";
import type { Store } from "../core/store.js";
import { readZip, writeZip, type ZipEntry } from "../core/zip.js";
import { userConfigDir } from "./agent/rules.js";
import { brandsDir, packDir, packFilePath, readPack, writePack } from "./brands.js";

export const KIT_EXT = ".rushes-kit";
export const KIT_HISTORY_MAX = 50;

const FileEntrySchema = z.object({ name: z.string().max(300), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
export const KitManifestSchema = z.object({
  format: z.literal(1),
  name: z.string().trim().min(1).max(120),
  createdAt: z.string().max(40),
  packs: z.array(z.object({ slug: z.string().regex(BRAND_SLUG_RE), name: z.string().max(120), rev: z.number().int().nonnegative(), files: z.array(FileEntrySchema).max(1000) })).max(50),
  rules: z.array(z.object({ text: z.string().trim().min(1).max(4000) })).max(200).default([]),
  missingFonts: z.array(z.object({ pack: z.string().max(120), family: z.string().max(120) })).max(200).default([]),
});
export type KitManifest = z.infer<typeof KitManifestSchema>;

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Every file a pack names, once each. */
export function packFiles(pack: BrandPack): string[] {
  const all = [
    ...pack.logos.map((l) => l.file),
    ...pack.guidelines.map((g) => g.file),
    ...pack.type.flatMap((t) => (t.file ? [t.file] : [])),
    ...pack.styles.flatMap((s) => [s.lowerThird?.file, s.endCard?.file, s.endCard?.sound, ...s.sounds.map((x) => x.file), ...s.examples.map((x) => x.file)]),
  ];
  return [...new Set(all.filter((f): f is string => !!f))].sort();
}

/** What a pack is, apart from its rev: its words and its files' bytes. Two packs with the same hash are the same. */
export function packHash(pack: BrandPack, files: ReadonlyMap<string, string>): string {
  const { rev: _rev, ...words } = BrandPackSchema.parse(pack);
  return sha256(JSON.stringify(words) + "\n" + [...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([f, h]) => `${f}:${h}`).join("\n"));
}

/** A pack on this computer: its files' hashes (a missing file hashes as missing), and its hash. */
async function localPack(slug: string, env?: NodeJS.ProcessEnv): Promise<{ pack: BrandPack; hash: string } | null> {
  const pack = await readPack(slug, env);
  if (!pack) return null;
  const hashes = new Map<string, string>();
  for (const f of packFiles(pack)) hashes.set(f, await readFile(packFilePath(slug, f, env)).then(sha256, () => "missing"));
  return { pack, hash: packHash(pack, hashes) };
}

/** Make a kit: the packs named (each whole), and the house rules given. */
export async function makeKit(opts: { name: string; packs: string[]; rules?: string[] }, env?: NodeJS.ProcessEnv, now = new Date()): Promise<{ bytes: Buffer; manifest: KitManifest }> {
  const entries: ZipEntry[] = [];
  const manifest: KitManifest = { format: 1, name: opts.name.trim() || "Kit", createdAt: now.toISOString(), packs: [], rules: (opts.rules ?? []).map((text) => ({ text })), missingFonts: [] };
  for (const slug of [...new Set(opts.packs)]) {
    const pack = await readPack(slug, env);
    if (!pack) throw new RushesError(`There's no brand pack "${slug}" on this computer.`, 404, "not_found");
    const files: KitManifest["packs"][number]["files"] = [];
    for (const f of packFiles(pack)) {
      const data = await readFile(packFilePath(slug, f, env)).catch(() => null);
      if (!data) continue;
      files.push({ name: f, size: data.length, sha256: sha256(data) });
      entries.push({ name: `packs/${slug}/${f}`, data });
    }
    entries.push({ name: `packs/${slug}/pack.json`, data: Buffer.from(`${JSON.stringify(pack, null, 2)}\n`) });
    manifest.packs.push({ slug, name: pack.name, rev: pack.rev, files });
    for (const t of pack.type) if (!t.file) manifest.missingFonts.push({ pack: pack.name, family: t.family });
  }
  entries.unshift({ name: "kit.json", data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) });
  return { bytes: writeZip(entries), manifest };
}

interface KitPack {
  pack: BrandPack;
  files: Map<string, Buffer>;
  hash: string;
}

/** A kit's contents, checked: the manifest, each pack whole (every file it names present and matching its hash). */
export function openKit(bytes: Buffer): { manifest: KitManifest; packs: KitPack[]; digest: string } {
  const entries = new Map(readZip(bytes).map((e) => [e.name, e.data]));
  const raw = entries.get("kit.json");
  if (!raw) throw new RushesError("That isn't a kit Rushes can open: it has no kit.json.", 400, "invalid_kit");
  let manifest: KitManifest;
  try {
    manifest = KitManifestSchema.parse(JSON.parse(raw.toString("utf8")));
  } catch {
    throw new RushesError("That isn't a kit Rushes can open: its kit.json isn't one Rushes reads.", 400, "invalid_kit");
  }
  const packs: KitPack[] = manifest.packs.map((m) => {
    const json = entries.get(`packs/${m.slug}/pack.json`);
    const parsed = json ? BrandPackSchema.safeParse(JSON.parse(json.toString("utf8"))) : null;
    if (!parsed?.success || parsed.data.slug !== m.slug) throw new RushesError(`That kit's pack "${m.name}" can't be read.`, 400, "invalid_kit");
    const files = new Map<string, Buffer>();
    const hashes = new Map<string, string>();
    for (const f of packFiles(parsed.data)) {
      const data = entries.get(`packs/${m.slug}/${f}`);
      const listed = m.files.find((x) => x.name === f);
      if (!data) {
        hashes.set(f, "missing");
        continue;
      }
      if (!listed || listed.sha256 !== sha256(data)) throw new RushesError(`That kit's file "${f}" doesn't match its list.`, 400, "invalid_kit");
      files.set(f, data);
      hashes.set(f, listed.sha256);
    }
    return { pack: parsed.data, files, hash: packHash(parsed.data, hashes) };
  });
  return { manifest, packs, digest: sha256(bytes) };
}

// The import history: <user config dir>/rushes/kits/history.json, with the packs an import replaced kept beside it.
export const HistoryChangeSchema = z.object({
  id: z.string().max(40),
  type: z.enum(["pack", "rule"]),
  /** For a pack: its slug on this computer. For a rule: its id in the project. */
  key: z.string().max(200),
  label: z.string().max(300),
  action: z.enum(["added", "replaced"]),
  /** The pack's hash just after the import, to tell whether it's been edited since. */
  after: z.string().max(80).nullable().default(null),
  /** For a replaced pack: where the earlier one is kept. */
  backup: z.string().max(80).nullable().default(null),
  /** For a rule: the project it went into. */
  project: z.string().max(4000).nullable().default(null),
  undone: z.boolean().default(false),
});
export type HistoryChange = z.infer<typeof HistoryChangeSchema>;
export const HistoryEntrySchema = z.object({ id: z.string().max(40), at: z.string().max(40), kit: z.string().max(120), digest: z.string().max(80), changes: z.array(HistoryChangeSchema).max(500) });
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

const kitsDir = (env?: NodeJS.ProcessEnv) => join(userConfigDir(env), "rushes", "kits");
const historyPath = (env?: NodeJS.ProcessEnv) => join(kitsDir(env), "history.json");
const backupDir = (id: string, env?: NodeJS.ProcessEnv) => join(kitsDir(env), "backups", id);

async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(dir, 0o700).catch(() => undefined);
}

export async function readHistory(env?: NodeJS.ProcessEnv): Promise<HistoryEntry[]> {
  const text = await readFile(historyPath(env), "utf8").catch(() => null);
  if (!text) return [];
  const parsed = z.array(HistoryEntrySchema).safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : [];
}

async function writeHistory(entries: HistoryEntry[], env?: NodeJS.ProcessEnv): Promise<void> {
  await ensurePrivateDir(kitsDir(env));
  const path = historyPath(env);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(entries.slice(0, KIT_HISTORY_MAX), null, 2)}\n`, { mode: 0o600 });
  await renameRetry(tmp, path);
}

export type ItemStatus = "new" | "same" | "update" | "clash";
export interface PlanItem {
  key: string;
  type: "pack" | "rule";
  name: string;
  status: ItemStatus;
  /** Why it has that status, in a line. */
  why: string;
  /** Add (beside yours), Replace or Skip: what Rushes would do if the user picks nothing. */
  choice: "add" | "replace" | "skip";
  /** For a pack: its words side by side (each style's rules and motion rules), theirs and, when there is one, yours. */
  theirs?: string[];
  yours?: string[];
}
export interface KitPlan {
  digest: string;
  name: string;
  createdAt: string;
  items: PlanItem[];
  missingFonts: KitManifest["missingFonts"];
}

const packWords = (p: BrandPack) => [
  `${p.name}: ${p.styles.length} ${p.styles.length === 1 ? "style" : "styles"}, ${p.colours.length} colours, ${packFiles(p).length} files`,
  ...p.styles.flatMap((s) => [`${s.name}`, ...s.rules.map((r) => `  Rule: ${r}`), ...s.motion.map((r) => `  Motion: ${r}`)]),
];

/** §46.7: what importing the kit would do, item by item, before anything changes. */
export async function planKit(bytes: Buffer, projectRules: readonly { text: string; status: string }[], env?: NodeJS.ProcessEnv): Promise<KitPlan> {
  const kit = openKit(bytes);
  const history = await readHistory(env);
  const items: PlanItem[] = [];
  for (const k of kit.packs) {
    const here = await localPack(k.pack.slug, env);
    if (!here) {
      items.push({ key: `pack:${k.pack.slug}`, type: "pack", name: k.pack.name, status: "new", why: "Not on this computer yet.", choice: "add", theirs: packWords(k.pack) });
      continue;
    }
    if (here.hash === k.hash) {
      items.push({ key: `pack:${k.pack.slug}`, type: "pack", name: k.pack.name, status: "same", why: "You have it already, the same.", choice: "skip", theirs: packWords(k.pack) });
      continue;
    }
    const imported = history.some((h) => h.changes.some((c) => c.type === "pack" && c.key === k.pack.slug && !c.undone && c.after === here.hash));
    items.push(
      imported
        ? { key: `pack:${k.pack.slug}`, type: "pack", name: k.pack.name, status: "update", why: "A newer copy of one you imported, which you haven't changed since.", choice: "replace", theirs: packWords(k.pack), yours: packWords(here.pack) }
        : { key: `pack:${k.pack.slug}`, type: "pack", name: k.pack.name, status: "clash", why: history.some((h) => h.changes.some((c) => c.key === k.pack.slug)) ? "You've changed yours since you imported it." : "You have another pack by this name.", choice: "skip", theirs: packWords(k.pack), yours: packWords(here.pack) },
    );
  }
  const norm = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
  kit.manifest.rules.forEach((r, i) => {
    const have = projectRules.some((x) => x.status !== "offered" && norm(x.text) === norm(r.text));
    items.push({ key: `rule:${i}`, type: "rule", name: r.text, status: have ? "same" : "new", why: have ? "Already a house rule here." : "A house rule for this project.", choice: have ? "skip" : "add" });
  });
  return { digest: kit.digest, name: kit.manifest.name, createdAt: kit.manifest.createdAt, items, missingFonts: kit.manifest.missingFonts };
}

/** A slug and name for a pack added beside one of the same name. */
async function besideSlug(pack: BrandPack, kitName: string, env?: NodeJS.ProcessEnv): Promise<{ slug: string; name: string }> {
  for (let n = 2; n < 100; n++) {
    const slug = `${pack.slug}-${n}`.slice(0, 64);
    if (!existsSync(packDir(slug, env))) return { slug, name: `${pack.name} (${kitName})`.slice(0, 120) };
  }
  throw new RushesError("There are too many packs by that name already.", 409, "conflict");
}

/**
 * §46.7: import the kit as reviewed. Refused unless `digest` names these exact bytes. Each item's choice is the user's;
 * one left out takes the plan's (so a clash is skipped unless they said otherwise). House rules go into `store`'s project.
 */
export async function importKit(bytes: Buffer, digest: string, choices: Record<string, "add" | "replace" | "skip">, store: Store | null, env?: NodeJS.ProcessEnv, now = new Date()): Promise<HistoryEntry> {
  const kit = openKit(bytes);
  if (kit.digest !== digest) throw new RushesError("The kit has changed since you looked at it. Look at it again.", 409, "kit_changed");
  const plan = await planKit(bytes, store ? (await store.read("rules")).rules : [], env);
  const entry: HistoryEntry = { id: `ki_${randomBytes(4).toString("hex")}`, at: now.toISOString(), kit: kit.manifest.name, digest, changes: [] };
  const changeId = () => `kc_${randomBytes(4).toString("hex")}`;
  for (const item of plan.items) {
    const choice = choices[item.key] ?? item.choice;
    if (choice === "skip") continue;
    if (item.type === "pack") {
      const k = kit.packs.find((p) => `pack:${p.pack.slug}` === item.key)!;
      const files = Object.fromEntries([...k.files.entries()]);
      if (choice === "replace" && item.status !== "new") {
        const id = changeId();
        await ensurePrivateDir(join(kitsDir(env), "backups"));
        await cp(packDir(k.pack.slug, env), backupDir(id, env), { recursive: true });
        const old = await readPack(k.pack.slug, env);
        await rm(packDir(k.pack.slug, env), { recursive: true, force: true });
        await writePack({ ...k.pack, rev: Math.max(k.pack.rev, (old?.rev ?? -1) + 1) }, files, env);
        entry.changes.push({ id, type: "pack", key: k.pack.slug, label: k.pack.name, action: "replaced", after: (await localPack(k.pack.slug, env))!.hash, backup: id, project: null, undone: false });
      } else {
        const where = item.status === "new" ? { slug: k.pack.slug, name: k.pack.name } : await besideSlug(k.pack, kit.manifest.name, env);
        await writePack({ ...k.pack, slug: where.slug, name: where.name, rev: 0 }, files, env);
        entry.changes.push({ id: changeId(), type: "pack", key: where.slug, label: where.name, action: "added", after: (await localPack(where.slug, env))!.hash, backup: null, project: null, undone: false });
      }
    } else if (store && item.status === "new") {
      const { result } = await store.update("rules", (f) => addRule(f, { text: item.name }));
      entry.changes.push({ id: changeId(), type: "rule", key: result.id, label: result.text, action: "added", after: null, backup: null, project: store.root, undone: false });
    }
  }
  if (entry.changes.length) await writeHistory([entry, ...(await readHistory(env))], env);
  return entry;
}

/** Undo changes from the import history. One edited since (a pack changed, a rule changed or gone) is refused, and says so. */
export async function undoKitChanges(ids: readonly string[], store: Store | null, env?: NodeJS.ProcessEnv): Promise<{ undone: string[]; refused: { id: string; why: string }[] }> {
  const history = await readHistory(env);
  const undone: string[] = [];
  const refused: { id: string; why: string }[] = [];
  for (const id of ids) {
    const change = history.flatMap((h) => h.changes).find((c) => c.id === id);
    if (!change) {
      refused.push({ id, why: "It isn't in the import history." });
      continue;
    }
    if (change.undone) {
      refused.push({ id, why: "It's undone already." });
      continue;
    }
    if (change.type === "pack") {
      const here = await localPack(change.key, env);
      if (!here || here.hash !== change.after) {
        refused.push({ id, why: here ? `${change.label} has been edited since, so undo would lose that.` : `${change.label} isn't on this computer any more.` });
        continue;
      }
      await rm(packDir(change.key, env), { recursive: true, force: true });
      if (change.action === "replaced" && change.backup) {
        await ensurePrivateDir(brandsDir(env));
        await cp(backupDir(change.backup, env), packDir(change.key, env), { recursive: true });
        await rm(backupDir(change.backup, env), { recursive: true, force: true });
      }
    } else {
      if (!store || store.root !== change.project) {
        refused.push({ id, why: "That house rule went into another project. Undo it from there." });
        continue;
      }
      let gone = false;
      await store.update("rules", (f) => {
        const i = f.rules.findIndex((r) => r.id === change.key && r.text === change.label);
        if (i < 0) gone = true;
        else f.rules.splice(i, 1);
      });
      if (gone) {
        refused.push({ id, why: "That house rule has been changed or removed since." });
        continue;
      }
    }
    change.undone = true;
    undone.push(id);
  }
  if (undone.length) await writeHistory(history, env);
  return { undone, refused };
}
