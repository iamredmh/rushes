// §46: brand packs. The packs are the user's own files, outside every project; a project names the pack and style it
// uses; the agent may set it, reads it with every file's absolute path, and gets the style's rules after the house rules.
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BrandPackSchema, brandFileKind, brandPathReached, type BrandPack } from "../../src/core/brand.js";
import { createApp } from "../../src/server/app.js";
import { brandsDir, importBrandFolder, listPacks, packDir, readPack, realPackFile, resolveBrand, setProjectBrand, slugOf, writePack } from "../../src/server/brands.js";
import { tmpProject } from "../helpers/tmp.js";

const pack = (over: Partial<BrandPack> = {}): BrandPack =>
  BrandPackSchema.parse({
    schema: 1,
    slug: "lumen",
    name: "Lumen",
    colours: [{ name: "Ink", hex: "#1C1917" }],
    logos: [{ name: "Wordmark", file: "files/wordmark.svg" }],
    guidelines: [{ name: "brand.md", file: "files/brand.md" }],
    styles: [
      {
        slug: "demo-video",
        name: "Demo video",
        lowerThird: { file: "files/lower-third.html" },
        endCard: { file: "files/end-card.html", holdSec: 2.5 },
        sounds: [{ name: "Whoosh", file: "files/whoosh.wav", db: -18, when: "lower third in" }],
        rules: ["Lower thirds hold 3 s."],
      },
      { slug: "announcement", name: "Announcement card" },
    ],
    ...over,
  });

const files = { "wordmark.svg": "<svg/>", "brand.md": "# Lumen", "lower-third.html": "<div>{{name}}</div>", "end-card.html": "<div/>", "whoosh.wav": "RIFF" };

beforeEach(async () => rm(brandsDir(), { recursive: true, force: true }));

describe("packs on disk", () => {
  it("a pack's files stay inside its folder", () => {
    for (const bad of ["../x.svg", "/etc/passwd", "files/../../x", "logo.svg", "files/", "files/a\\b", "files/./a"]) {
      expect(BrandPackSchema.safeParse({ schema: 1, slug: "x", name: "X", logos: [{ name: "L", file: bad }] }).success, bad).toBe(false);
    }
    expect(BrandPackSchema.safeParse({ schema: 1, slug: "Bad Name", name: "X" }).success).toBe(false);
  });

  it("writes a pack in the user's own folder, 0600, bumps its rev, and lists it", async () => {
    const a = await writePack(pack(), files);
    expect(a.rev).toBe(0);
    expect((await writePack(pack({ name: "Lumen Studio" }))).rev).toBe(1);
    if (process.platform !== "win32") {
      expect((await stat(join(packDir("lumen"), "pack.json"))).mode & 0o777).toBe(0o600);
      expect((await stat(packDir("lumen"))).mode & 0o777).toBe(0o700);
    }
    await writePack(pack({ slug: "aster", name: "Aster", styles: [] }));
    expect((await listPacks()).map((p) => p.name)).toEqual(["Aster", "Lumen Studio"]);
    // A folder whose pack.json is broken is left out, as is one named for another pack.
    await mkdir(join(brandsDir(), "broken"), { recursive: true });
    await writeFile(join(brandsDir(), "broken", "pack.json"), "{nope");
    expect(await readPack("broken")).toBeNull();
    expect((await listPacks()).length).toBe(2);
  });

  it("a link out of the pack's folder is refused", async () => {
    await writePack(pack(), files);
    const outside = join(brandsDir(), "..", "secret.txt");
    await writeFile(outside, "secret");
    await symlink(outside, join(packDir("lumen"), "files", "link.txt"));
    await expect(realPackFile("lumen", "files/link.txt")).rejects.toThrow(/isn't a file of the pack/);
    expect(await realPackFile("lumen", "files/brand.md")).toMatch(/brand\.md$/);
    await expect(realPackFile("lumen", "files/../pack.json")).rejects.toThrow();
  });
});

describe("the project's brand", () => {
  it("names a pack and style; one the computer hasn't got is missing; a pack with one style needs no style", async () => {
    const { store } = await tmpProject("film");
    await writePack(pack(), files);
    await expect(setProjectBrand(store, { pack: "nope" }, "agent")).rejects.toThrow(/not found/);
    await expect(setProjectBrand(store, { pack: "lumen", style: "nope" }, "agent")).rejects.toThrow(/not found/);
    const set = await setProjectBrand(store, { pack: "lumen", style: "demo-video" }, "agent");
    expect(set.found?.style?.name).toBe("Demo video");
    expect(await store.read("brand")).toMatchObject({ pack: "lumen", style: "demo-video", setBy: "agent" });
    await writePack(pack({ slug: "solo", name: "Solo", styles: [{ slug: "only", name: "Only", sounds: [], motion: [], rules: [], examples: [] }] }));
    expect((await setProjectBrand(store, { pack: "solo" }, "user")).style).toBe("only");
    expect(await resolveBrand({ pack: "gone", style: "x", setBy: "user", setAt: null })).toMatchObject({ missing: true, found: null });
    expect((await setProjectBrand(store, { pack: null }, "user")).pack).toBeNull();
  });
});

async function setup() {
  const { store, root } = await tmpProject("film");
  const app = createApp(store, {});
  const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
  const send = async (who: "user" | "agent", method: string, path: string, json?: unknown) => {
    const headers: Record<string, string> = json === undefined ? {} : { "content-type": "application/json" };
    if (who === "user") headers["x-rushes-project"] = id;
    const res = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as any };
  };
  return { store, root, app, user: (m: string, p: string, j?: unknown) => send("user", m, p, j), agent: (m: string, p: string, j?: unknown) => send("agent", m, p, j) };
}

describe("brand over HTTP", () => {
  it("the agent sets it (an Activity line says so) and reads every file as an absolute path", async () => {
    await writePack(pack(), files);
    const { agent } = await setup();
    expect((await agent("GET", "/api/brand/agent")).json.brand).toBeNull();
    expect((await agent("GET", "/api/brands")).json.packs.map((p: { slug: string }) => p.slug)).toEqual(["lumen"]);
    const put = await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ label: "Lumen · Demo video", setBy: "agent", rules: ["Lower thirds hold 3 s. (Lumen · Demo video)"] });
    const log = (await agent("GET", "/api/log")).json.entries.filter((e: { kind: string }) => e.kind === "brand");
    expect(log.map((e: { text: string; by: string }) => [e.text, e.by])).toEqual([["Brand set: Lumen · Demo video", "agent"]]);
    const got = (await agent("GET", "/api/brand/agent")).json.brand;
    expect(got.style.lowerThird.file).toBe(join(packDir("lumen"), "files", "lower-third.html"));
    expect(got.style.sounds[0]).toMatchObject({ name: "Whoosh", db: -18, file: join(packDir("lumen"), "files", "whoosh.wav") });
    expect(got.otherStyles).toEqual([{ slug: "announcement", name: "Announcement card" }]);
    expect((await agent("PUT", "/api/brand", { pack: "nope" })).status).toBe(404);
  });

  it("Send's prompt: house rules, then the style's rules marked with it, then the brand line; batches carry it", async () => {
    await writePack(pack(), files);
    const { user, agent } = await setup();
    await user("POST", "/api/rules", { text: "Never end on a chord." });
    await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
    await user("POST", "/api/notes", { stage: "script", scope: "whole", text: "Tighten the opening" });
    const prompt: string = (await user("POST", "/api/batches", {})).json.batch.prompt;
    expect(prompt.startsWith(
      "House rules for this project. Follow them in every change, on every film:\n1. Never end on a chord.\n2. Lower thirds hold 3 s. (Lumen · Demo video)\nWhere a house rule and a brand rule disagree, the house rule wins.\n\n" +
        "Brand: Lumen · Demo video. Use its lower third, end card and sound effects. Read it with rushes_get_brand before changing anything visual or adding sound.\n\n",
    )).toBe(true);
    expect((await user("GET", "/api/batches/latest")).json.brand).toEqual({ pack: "lumen", style: "demo-video", label: "Lumen · Demo video", rules: ["Lower thirds hold 3 s. (Lumen · Demo video)"] });
  });

  it("a pack the computer hasn't got adds nothing to the prompt", async () => {
    await writePack(pack(), files);
    const { user, agent } = await setup();
    await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
    await rm(packDir("lumen"), { recursive: true });
    expect((await user("GET", "/api/brand")).json).toMatchObject({ pack: "lumen", missing: true, label: null });
    await user("POST", "/api/notes", { stage: "script", scope: "whole", text: "Tighten" });
    expect((await user("POST", "/api/batches", {})).json.batch.prompt).not.toMatch(/Brand: |House rules/);
  });

  it("serves a pack's files to the desk, never as a page that could run", async () => {
    await writePack(pack(), files);
    const { app } = await setup();
    const html = await app.request("/api/brands/lumen/files/lower-third.html");
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toBe("application/octet-stream");
    expect(html.headers.get("content-security-policy")).toContain("sandbox");
    expect(await html.text()).toBe("<div>{{name}}</div>");
    expect((await app.request("/api/brands/lumen/files/..%2Fpack.json")).status).toBeGreaterThanOrEqual(400);
    expect((await app.request("/api/brands/lumen/files/nope.wav")).status).toBe(404);
  });
});

describe("the Brand page's edits", () => {
  it("only the user edits a style's words; the state carries the brand and the pack's rev", async () => {
    await writePack(pack(), files);
    const { user, agent } = await setup();
    await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
    const before = (await user("GET", "/api/state")).json.brand;
    expect(before).toMatchObject({ pack: "lumen", style: "demo-video", setBy: "agent", label: "Lumen · Demo video", missing: false });
    expect((await agent("PATCH", "/api/brands/lumen/styles/demo-video", { rules: ["x"] })).status).toBe(403);
    const r = await user("PATCH", "/api/brands/lumen/styles/demo-video", { rules: [" Hold 3 s. ", ""], motion: ["One focal point."], lowerThirdHoldSec: 4, sounds: [{ file: "files/whoosh.wav", db: -12 }] });
    expect(r.status).toBe(200);
    const style = (await readPack("lumen"))!.styles[0];
    expect(style).toMatchObject({ rules: ["Hold 3 s."], motion: ["One focal point."], lowerThird: { holdSec: 4 }, sounds: [{ db: -12 }] });
    expect((await user("GET", "/api/state")).json.brand.rev).toBe(before.rev + 1);
    expect((await user("PATCH", "/api/brands/lumen/styles/nope", { rules: [] })).status).toBe(404);
  });
});

describe("save offers (§46.4)", () => {
  it("the agent offers; nothing changes until the user keeps it; a file lands in the pack beside the old one", async () => {
    await writePack(pack(), files);
    const { user, agent, root } = await setup();
    // No brand yet: nothing to offer to.
    expect((await agent("POST", "/api/brand/offers", { kind: "rule", text: "Hold 3 s." })).status).toBe(409);
    await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });

    const card = join(root, "renders", "end-card.html");
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(card, "<div>new end card</div>");
    const made = await agent("POST", "/api/brand/offers", { kind: "endCard", path: card, holdSec: 4, why: "The one we built for the launch." });
    expect(made.status).toBe(201);
    expect(made.json.label).toBe("an end card to Lumen · Demo video");
    const offerId = made.json.offer.id;
    expect(made.json.offer.file).toBe(`.rushes/brand-offers/${offerId}.html`);
    // The desk sees it, with its label; the pack hasn't changed.
    const state = (await user("GET", "/api/state")).json.brand;
    expect(state.offers).toMatchObject([{ id: offerId, kind: "endCard", label: "an end card to Lumen · Demo video", why: "The one we built for the launch." }]);
    expect((await readPack("lumen"))!.styles[0].endCard!.file).toBe("files/end-card.html");
    // Its file is there to look at first.
    expect((await user("GET", `/api/brand/offers/${offerId}/file`)).status).toBe(200);

    // A rule and a motion rule; a fourth offer is refused while three wait.
    const rule = (await agent("POST", "/api/brand/offers", { kind: "rule", text: "Captions never cover a face." })).json.offer.id;
    await agent("POST", "/api/brand/offers", { kind: "motion", text: "Ease out, never in.", style: "announcement" });
    expect((await agent("POST", "/api/brand/offers", { kind: "rule", text: "One more." })).status).toBe(409);
    // While three wait, any other offer is refused too.
    expect((await agent("POST", "/api/brand/offers", { kind: "sound", text: "Pop", path: card })).status).toBe(409);

    // Only the user keeps or declines.
    expect((await agent("POST", `/api/brand/offers/${offerId}/keep`, {})).status).toBe(403);
    const kept = await user("POST", `/api/brand/offers/${offerId}/keep`, {});
    expect(kept.status).toBe(200);
    const p = (await readPack("lumen"))!;
    expect(p.styles[0].endCard).toMatchObject({ file: "files/end-card-2.html", holdSec: 4 });
    expect(await stat(join(packDir("lumen"), "files", "end-card.html"))).toBeTruthy();
    expect((await stat(join(root, ".rushes", "brand-offers", `${offerId}.html`)).catch(() => null))).toBeNull();

    expect((await user("POST", `/api/brand/offers/${rule}/decline`, {})).status).toBe(200);
    expect((await readPack("lumen"))!.styles[0].rules).toEqual(["Lower thirds hold 3 s."]);
    const left = (await user("GET", "/api/state")).json.brand.offers;
    expect(left.map((o: { kind: string; style: string }) => [o.kind, o.style])).toEqual([["motion", "announcement"]]);
    await user("POST", `/api/brand/offers/${left[0].id}/keep`, {});
    expect((await readPack("lumen"))!.styles[1].motion).toEqual(["Ease out, never in."]);

    const lines = (await agent("GET", "/api/log")).json.entries.map((e: { text: string }) => e.text);
    expect(lines).toEqual(expect.arrayContaining(["Offered to save an end card to Lumen · Demo video", "Saved an end card to Lumen · Demo video", 'Declined saving a rule ("Captions never cover a face.") to Lumen · Demo video']));
  });

  it("refuses a file of the wrong kind and a rule with no words", async () => {
    await writePack(pack(), files);
    const { agent, root } = await setup();
    await agent("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
    const card = join(root, "card.html");
    await writeFile(card, "<div/>");
    expect((await agent("POST", "/api/brand/offers", { kind: "sound", text: "Pop", path: card })).status).toBe(400);
    expect((await agent("POST", "/api/brand/offers", { kind: "rule" })).status).toBe(400);
    expect((await agent("POST", "/api/brand/offers", { kind: "lowerThird" })).status).toBe(400);
    expect((await agent("POST", "/api/brand/offers", { kind: "rule", text: "x", style: "nope" })).status).toBe(400);
  });
});

describe("make a pack from a folder", () => {
  it("copies in logos, fonts and guidelines it recognises, and nothing else", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const src = await mkdtemp(join(tmpdir(), "rushes-brand-src-"));
    await mkdir(join(src, "logos", "dark"), { recursive: true });
    await mkdir(join(src, "node_modules"), { recursive: true });
    await writeFile(join(src, "logos", "wordmark.svg"), "<svg/>");
    await writeFile(join(src, "logos", "dark", "mark.png"), "png");
    await writeFile(join(src, "Inter-Regular.woff2"), "font");
    await writeFile(join(src, "brand.md"), "# Brand");
    await writeFile(join(src, "photo.png"), "not a logo");
    await writeFile(join(src, "notes.txt"), "no");
    await writeFile(join(src, "node_modules", "logo.svg"), "skipped");
    const r = await importBrandFolder(src, { name: "Aster Labs" });
    expect(r.pack.slug).toBe("aster-labs");
    expect(r.pack.logos.map((l) => [l.name, l.file, l.on])).toEqual([["mark", "files/logos-dark-mark.png", "dark"], ["wordmark", "files/logos-wordmark.svg", "any"]]);
    expect(r.pack.type).toEqual([{ role: "Inter-Regular", family: "Inter", file: "files/Inter-Regular.woff2" }]);
    expect(r.guidelines).toEqual(["brand.md"]);
    expect(await realPackFile("aster-labs", "files/brand.md")).toMatch(/brand\.md$/);
    await expect(importBrandFolder(src, { name: "Aster Labs" })).rejects.toThrow(/already a brand pack/);
    expect(slugOf("Ünïcode & Co!")).toBe("unicode-co");
    await rm(src, { recursive: true, force: true });
  });
});

describe("make a pack in the desk (§46.6)", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  it("the file rule: logos by name, fonts, guidelines; hidden and build folders and deep paths are never reached", () => {
    expect(brandFileKind("logos/Lumen-wordmark.SVG")).toBe("logo");
    expect(brandFileKind("photo.png")).toBeNull();
    expect(brandFileKind("Inter.woff2")).toBe("font");
    expect(brandFileKind("guide.pdf")).toBe("doc");
    expect(brandFileKind("notes.txt")).toBeNull();
    expect(brandPathReached("logos/dark/mark.svg")).toBe(true);
    expect(brandPathReached("a/b/c/mark.svg")).toBe(true);
    expect(brandPathReached("a/b/c/d/mark.svg")).toBe(false);
    expect(brandPathReached(".hidden/mark.svg")).toBe(false);
    expect(brandPathReached("node_modules/x/logo.svg")).toBe(false);
  });

  it("the user names it, then adds a folder's files one at a time; same names stay apart; the agent can't", async () => {
    const { user, agent } = await setup();
    expect((await agent("POST", "/api/brands", { name: "Lumen" })).status).toBe(403);
    expect((await user("POST", "/api/brands", { name: "   " })).status).toBe(400);
    const made = await user("POST", "/api/brands", { name: "Lumen" });
    expect(made.status).toBe(201);
    expect(made.json.pack).toMatchObject({ slug: "lumen", name: "Lumen", logos: 0, styles: [] });
    expect((await user("POST", "/api/brands", { name: "lumen" })).json.message).toMatch(/already a brand pack called Lumen/);

    expect((await user("POST", "/api/brands/lumen/add", { path: "light/logo.svg", data: b64("<svg/>") })).json).toEqual({ kind: "logo", name: "logo" });
    expect((await user("POST", "/api/brands/lumen/add", { path: "dark/logo.svg", data: b64("<svg/>") })).status).toBe(200);
    expect((await user("POST", "/api/brands/lumen/add", { path: "Inter-Bold.ttf", data: b64("font") })).json.kind).toBe("font");
    expect((await user("POST", "/api/brands/lumen/add", { path: "Brand book.pdf", data: b64("%PDF") })).json.kind).toBe("doc");
    expect((await user("POST", "/api/brands/lumen/add", { path: "photo.jpg", data: b64("x") })).status).toBe(400);
    expect((await user("POST", "/api/brands/lumen/add", { path: "../../logo.svg", data: b64("x") })).status).toBe(400);
    expect((await agent("POST", "/api/brands/lumen/add", { path: "mark.svg", data: b64("x") })).status).toBe(403);
    expect((await user("POST", "/api/brands/nope/add", { path: "mark.svg", data: b64("x") })).status).toBe(404);

    const pack = await readPack("lumen");
    expect(pack!.logos.map((l) => [l.file, l.on])).toEqual([["files/light-logo.svg", "light"], ["files/dark-logo.svg", "dark"]]);
    expect(pack!.type[0]).toMatchObject({ family: "Inter", file: "files/Inter-Bold.ttf" });
    expect(pack!.guidelines[0]).toEqual({ name: "Brand book.pdf", file: "files/Brand_book.pdf" });
    expect(await realPackFile("lumen", "files/Brand_book.pdf")).toMatch(/Brand_book\.pdf$/);
    // The same path twice keeps both.
    await user("POST", "/api/brands/lumen/add", { path: "light/logo.svg", data: b64("<svg v2/>") });
    expect((await readPack("lumen"))!.logos.map((l) => l.file)).toContain("files/light-logo-2.svg");
  });
});

describe("fill it in with the agent (§46.6)", () => {
  it("the agent reads any pack with its guidelines' paths, proposes; nothing changes until the user keeps what they want", async () => {
    const { user, agent } = await setup();
    await user("POST", "/api/brands", { name: "Lumen" });
    await user("POST", "/api/brands/lumen/add", { path: "guidelines.md", data: Buffer.from("# Lumen\nInk #1C1917").toString("base64") });
    await user("POST", "/api/brands/lumen/add", { path: "Sans-Bold.woff2", data: Buffer.from("font").toString("base64") });
    const read = await agent("GET", "/api/brands/lumen/agent");
    expect(read.json.guidelines[0].path).toMatch(/lumen[\\/]files[\\/]guidelines\.md$/);
    expect(read.json.waiting).toBeNull();

    expect((await agent("POST", "/api/brands/lumen/fill", {})).status).toBe(400);
    expect((await agent("POST", "/api/brands/lumen/fill", { colours: [{ name: "Ink", hex: "1C1917" }] })).status).toBe(400);
    expect((await agent("POST", "/api/brands/lumen/fill", { type: [{ role: "Body", family: "X", file: "files/other.woff2" }] })).json.message).toMatch(/isn't one of Lumen's fonts/);
    const proposal = {
      colours: [{ name: "Ink", hex: "#1c1917", why: "Colour page" }, { name: "Signal", hex: "#2B69F6" }],
      type: [{ role: "Headings", family: "Sans", file: "files/Sans-Bold.woff2" }, { role: "Body", family: "Serif Text" }],
      style: { name: "Demo video", rules: ["One idea per shot."], motion: ["Ease out, never bounce."] },
      note: "The guidelines don't cover captions.",
    };
    const p = await agent("POST", "/api/brands/lumen/fill", proposal);
    expect(p.status).toBe(201);
    expect(p.json.note).toMatch(/Nothing in the pack changes/);
    expect((await readPack("lumen"))!.colours).toEqual([]);
    expect((await user("GET", "/api/brands")).json.packs[0].fill).toBe(true);
    expect((await user("GET", "/api/brand")).status).toBe(200);
    expect(JSON.stringify((await agent("GET", "/api/log")).json)).toContain("Proposed 2 colours, 2 typefaces and a Demo video style for the Lumen brand pack");

    // The agent can't keep its own proposal; the user keeps some of it, edited.
    expect((await agent("POST", "/api/brands/lumen/fill/keep", { colours: proposal.colours })).status).toBe(403);
    const kept = await user("POST", "/api/brands/lumen/fill/keep", {
      colours: [{ name: "Ink black", hex: "#1c1917" }],
      type: [{ role: "Headings", family: "Sans", file: "files/Sans-Bold.woff2" }],
      style: { name: "Demo video", rules: ["One idea per shot.", "Logo only on the end card."], motion: [] },
    });
    expect(kept.status).toBe(200);
    expect(kept.json).toMatchObject({ colours: 1, type: 1, style: "Demo video" });
    const pack = (await readPack("lumen"))!;
    expect(pack.colours).toEqual([{ name: "Ink black", hex: "#1C1917" }]);
    expect(pack.type.filter((t) => t.file === "files/Sans-Bold.woff2")).toEqual([{ role: "Headings", family: "Sans", file: "files/Sans-Bold.woff2" }]);
    expect(pack.styles.map((s) => [s.slug, s.name, s.rules])).toEqual([["demo-video", "Demo video", ["One idea per shot.", "Logo only on the end card."]]]);
    expect((await user("GET", "/api/brands/lumen/fill")).json.fill).toBeNull();
    expect((await user("POST", "/api/brands/lumen/fill/keep", { colours: [] })).status).toBe(404);

    // A second proposal with the same style name gets its own; No thanks leaves the pack as it was.
    await agent("POST", "/api/brands/lumen/fill", { style: { name: "Demo video" } });
    await user("POST", "/api/brands/lumen/fill/keep", { style: { name: "Demo video" } });
    expect((await readPack("lumen"))!.styles.map((s) => s.slug)).toEqual(["demo-video", "demo-video-2"]);
    await agent("POST", "/api/brands/lumen/fill", { colours: [{ name: "Red", hex: "#FF0000" }] });
    expect((await agent("POST", "/api/brands/lumen/fill/decline", {})).status).toBe(403);
    expect((await user("POST", "/api/brands/lumen/fill/decline", {})).status).toBe(200);
    expect((await readPack("lumen"))!.colours).toHaveLength(1);
  });
});
