// §46.7: kits. The zip reads back what it wrote and refuses what a hostile file would try; a kit plans New, Same, Update
// and Clash, imports only the bytes reviewed, keeps a history, and undoes a change unless it has been edited since.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { BrandPackSchema, type BrandPack } from "../../src/core/brand.js";
import { readZip, safeEntryName, writeZip } from "../../src/core/zip.js";
import { brandsDir, packDir, readPack, writePack } from "../../src/server/brands.js";
import { createApp } from "../../src/server/app.js";
import { importKit, makeKit, openKit, planKit, readHistory, undoKitChanges } from "../../src/server/kits.js";
import { tmpProject } from "../helpers/tmp.js";

const pack = (over: Partial<BrandPack> = {}): BrandPack =>
  BrandPackSchema.parse({
    schema: 1,
    slug: "lumen",
    name: "Lumen",
    type: [{ role: "Headings", family: "Lumen Serif" }],
    logos: [{ name: "Wordmark", file: "files/wordmark.svg" }],
    styles: [{ slug: "demo-video", name: "Demo video", endCard: { file: "files/end-card.html" }, rules: ["End card holds 3 s."] }],
    ...over,
  });
const files = { "wordmark.svg": "<svg/>", "end-card.html": "<div>end</div>" };

beforeEach(async () => {
  await rm(brandsDir(), { recursive: true, force: true });
  await rm(join(brandsDir(), "..", "kits"), { recursive: true, force: true });
});

describe("the zip", () => {
  it("reads back what it wrote, byte for byte", () => {
    const big = Buffer.alloc(100_000, "a");
    const z = writeZip([{ name: "kit.json", data: Buffer.from("{}") }, { name: "packs/x/files/a.bin", data: big }, { name: "empty", data: Buffer.alloc(0) }]);
    const back = readZip(z);
    expect(back.map((e) => e.name)).toEqual(["kit.json", "packs/x/files/a.bin", "empty"]);
    expect(back[1].data.equals(big)).toBe(true);
    expect(z.length).toBeLessThan(big.length / 10);
  });

  it("refuses names that leave the archive, repeats, and more than it declares", () => {
    for (const bad of ["../x", "/etc/passwd", "a/../../b", "a\\b", "C:/x", "a//b", "./a"]) expect(safeEntryName(bad), bad).toBe(false);
    expect(() => writeZip([{ name: "../x", data: Buffer.from("x") }])).toThrow();
    // A hand-made entry whose name climbs out.
    const evil = writeZip([{ name: "aaaa", data: Buffer.from("x") }]);
    const patched = Buffer.from(evil.toString("latin1").split("aaaa").join("../a"), "latin1");
    expect(() => readZip(patched)).toThrow(/outside the kit/);
    // Twice the same name.
    const twice = Buffer.from(writeZip([{ name: "aa", data: Buffer.from("1") }, { name: "bb", data: Buffer.from("2") }]).toString("latin1").split("bb").join("aa"), "latin1");
    expect(() => readZip(twice)).toThrow(/twice/);
    // More entries than allowed, and an entry bigger than allowed.
    expect(() => readZip(writeZip([{ name: "a", data: Buffer.from("1") }, { name: "b", data: Buffer.from("2") }]), { entries: 1, entryBytes: 10, totalBytes: 10 })).toThrow(/more than 1/);
    expect(() => readZip(writeZip([{ name: "a", data: Buffer.alloc(50, 1) }]), { entries: 5, entryBytes: 10, totalBytes: 100 })).toThrow(/too big/);
    expect(() => readZip(Buffer.from("not a zip"))).toThrow(/isn't a zip/);
    expect(deflateRawSync(Buffer.from("x")).length).toBeGreaterThan(0);
  });
});

describe("kits", () => {
  it("makes a kit with whole packs, the house rules, and the fonts it doesn't carry", async () => {
    await writePack(pack(), files);
    const { bytes, manifest } = await makeKit({ name: "Studio", packs: ["lumen"], rules: ["Captions never cover a face."] });
    expect(manifest.packs[0]).toMatchObject({ slug: "lumen", files: [{ name: "files/end-card.html" }, { name: "files/wordmark.svg" }] });
    expect(manifest.missingFonts).toEqual([{ pack: "Lumen", family: "Lumen Serif" }]);
    const kit = openKit(bytes);
    expect(kit.packs[0].files.get("files/wordmark.svg")!.toString()).toBe("<svg/>");
    expect(kit.manifest.rules).toEqual([{ text: "Captions never cover a face." }]);
    await expect(makeKit({ name: "x", packs: ["nope"] })).rejects.toThrow(/no brand pack/);
  });

  it("plans New, Same, Update and Clash, and imports only what was reviewed", async () => {
    const { store } = await tmpProject("film");
    await writePack(pack(), files);
    const { bytes } = await makeKit({ name: "Studio", packs: ["lumen"], rules: ["Captions never cover a face."] });

    // Same on this computer; the rule is new to the project.
    let plan = await planKit(bytes, (await store.read("rules")).rules);
    expect(plan.items.map((i) => [i.key, i.status, i.choice])).toEqual([["pack:lumen", "same", "skip"], ["rule:0", "new", "add"]]);

    // Elsewhere, with no Lumen: New.
    await rm(brandsDir(), { recursive: true, force: true });
    plan = await planKit(bytes, []);
    expect(plan.items[0].status).toBe("new");
    // A digest that isn't these bytes is refused.
    await expect(importKit(bytes, "0".repeat(64), {}, store)).rejects.toThrow(/changed since/);
    const first = await importKit(bytes, plan.digest, {}, store);
    expect(first.changes.map((c) => [c.type, c.action, c.label])).toEqual([["pack", "added", "Lumen"], ["rule", "added", "Captions never cover a face."]]);
    expect((await readPack("lumen"))!.styles[0].rules).toEqual(["End card holds 3 s."]);
    expect((await store.read("rules")).rules.map((r) => r.text)).toEqual(["Captions never cover a face."]);

    // The kit's maker changes Lumen and sends it again: Update, since this computer's copy is the one imported.
    const home = await makeKit({ name: "Studio", packs: [], rules: [] });
    expect(home.manifest.packs).toEqual([]);
    const theirs = BrandPackSchema.parse({ ...pack(), styles: [{ ...pack().styles[0], rules: ["End card holds 4 s."] }] });
    const kit2 = await kitOf(theirs);
    plan = await planKit(kit2, (await store.read("rules")).rules);
    expect(plan.items[0]).toMatchObject({ status: "update", choice: "replace" });
    expect(plan.items[0].theirs).toContain("  Rule: End card holds 4 s.");
    expect(plan.items[0].yours).toContain("  Rule: End card holds 3 s.");

    // Edit ours: now it's a Clash, skipped unless the user says otherwise; Add puts theirs beside ours.
    await writePack({ ...(await readPack("lumen"))!, colours: [{ name: "Ink", hex: "#111111" }] });
    plan = await planKit(kit2, []);
    expect(plan.items[0]).toMatchObject({ status: "clash", choice: "skip" });
    expect((await importKit(kit2, plan.digest, {}, null)).changes).toEqual([]);
    const beside = await importKit(kit2, plan.digest, { "pack:lumen": "add" }, null);
    expect(beside.changes[0]).toMatchObject({ key: "lumen-2", label: "Lumen (Studio)" });
    expect((await readPack("lumen"))!.colours).toEqual([{ name: "Ink", hex: "#111111" }]);
    expect((await readPack("lumen-2"))!.styles[0].rules).toEqual(["End card holds 4 s."]);
  });

  it("undoes a replace, unless the pack has been edited since; a rule only from its own project", async () => {
    const { store } = await tmpProject("film");
    await writePack(pack(), files);
    const theirs = BrandPackSchema.parse({ ...pack(), styles: [{ ...pack().styles[0], rules: ["Theirs."] }] });
    const kit = await kitOf(theirs, ["Keep it short."]);
    const plan = await planKit(kit, []);
    const entry = await importKit(kit, plan.digest, { "pack:lumen": "replace" }, store);
    expect((await readPack("lumen"))!.styles[0].rules).toEqual(["Theirs."]);
    const [packChange, ruleChange] = entry.changes;

    // Undo the rule from another project: refused. From its own: done.
    const other = await tmpProject("other");
    expect((await undoKitChanges([ruleChange.id], other.store)).refused[0].why).toMatch(/another project/);
    expect((await undoKitChanges([ruleChange.id], store)).undone).toEqual([ruleChange.id]);
    expect((await store.read("rules")).rules).toEqual([]);

    // Edit the replaced pack: undo is refused. Put the edit back: undo restores the earlier pack.
    const replaced = (await readPack("lumen"))!;
    await writePack({ ...replaced, name: "Lumen edited" });
    expect((await undoKitChanges([packChange.id], null)).refused[0].why).toMatch(/edited since/);
    await writePack({ ...replaced });
    expect((await undoKitChanges([packChange.id], null)).undone).toEqual([packChange.id]);
    expect((await readPack("lumen"))!.styles[0].rules).toEqual(["End card holds 3 s."]);
    expect(await readFile(join(packDir("lumen"), "files", "wordmark.svg"), "utf8")).toBe("<svg/>");
    expect((await readHistory())[0].changes.every((c) => c.undone)).toBe(true);
    expect((await undoKitChanges([packChange.id], null)).refused[0].why).toMatch(/undone already/);
  });
});

describe("kits over HTTP", () => {
  it("only the user makes or imports one; the desk sends it in pieces, plans, imports and undoes", async () => {
    const { store } = await tmpProject("film");
    const app = createApp(store, {});
    const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
    const call = (who: "user" | "agent", method: string, path: string, json?: unknown) =>
      app.request(path, { method, headers: { "content-type": "application/json", ...(who === "user" ? { "x-rushes-project": id } : {}) }, body: json === undefined ? undefined : JSON.stringify(json) });
    await writePack(pack(), files);
    await call("user", "POST", "/api/rules", { text: "Keep it short." });

    expect((await call("agent", "POST", "/api/kits/make", { name: "Studio", packs: ["lumen"] })).status).toBe(403);
    const made = await call("user", "POST", "/api/kits/make", { name: "Studio kit", packs: ["lumen"], rules: true });
    expect(made.headers.get("content-disposition")).toContain('filename="studio-kit.rushes-kit"');
    const bytes = Buffer.from(await made.arrayBuffer());
    expect(openKit(bytes).manifest.rules).toEqual([{ text: "Keep it short." }]);

    // Into another computer's library, from the desk in two pieces.
    await rm(brandsDir(), { recursive: true, force: true });
    const up = (await (await call("user", "POST", "/api/kits/incoming", { size: bytes.length })).json()) as { id: string };
    const half = Math.floor(bytes.length / 2);
    expect((await call("user", "POST", `/api/kits/incoming/${up.id}/bytes`, { offset: 5, data: "" })).status).toBe(409);
    await call("user", "POST", `/api/kits/incoming/${up.id}/bytes`, { offset: 0, data: bytes.subarray(0, half).toString("base64") });
    const last = (await (await call("user", "POST", `/api/kits/incoming/${up.id}/bytes`, { offset: half, data: bytes.subarray(half).toString("base64") })).json()) as { done: boolean };
    expect(last.done).toBe(true);
    const plan = ((await (await call("user", "POST", "/api/kits/plan", { id: up.id })).json()) as { plan: { digest: string; items: { status: string }[] } }).plan;
    expect(plan.items.map((i) => i.status)).toEqual(["new", "same"]);
    expect((await call("agent", "POST", "/api/kits/import", { id: up.id, digest: plan.digest })).status).toBe(403);
    const imported = (await (await call("user", "POST", "/api/kits/import", { id: up.id, digest: plan.digest })).json()) as { entry: { changes: { id: string }[] } };
    expect(imported.entry.changes.length).toBe(1);
    expect(await readPack("lumen")).not.toBeNull();
    const history = ((await (await call("user", "GET", "/api/kits/history")).json()) as { history: { kit: string }[] }).history;
    expect(history[0].kit).toBe("Studio kit");
    const undo = (await (await call("user", "POST", "/api/kits/undo", { items: [imported.entry.changes[0].id] })).json()) as { undone: string[] };
    expect(undo.undone.length).toBe(1);
    expect(await readPack("lumen")).toBeNull();
  });
});

/** A kit holding `p` as someone else's computer would make it. */
async function kitOf(p: BrandPack, rules: string[] = []): Promise<Buffer> {
  const away = join(brandsDir(), "..", "kit-maker");
  await rm(away, { recursive: true, force: true });
  // Make it in a separate library, so this computer's packs are untouched.
  const env = { ...process.env, XDG_CONFIG_HOME: away };
  await writePack(p, files, env);
  const { bytes } = await makeKit({ name: "Studio", packs: [p.slug], rules }, env);
  return bytes;
}
