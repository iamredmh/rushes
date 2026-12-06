// §46: brand packs. The packs are the user's own files, outside every project; a project names the pack and style it
// uses; the agent may set it, reads it with every file's absolute path, and gets the style's rules after the house rules.
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BrandPackSchema, type BrandPack } from "../../src/core/brand.js";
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
  const { store } = await tmpProject("film");
  const app = createApp(store, {});
  const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
  const send = async (who: "user" | "agent", method: string, path: string, json?: unknown) => {
    const headers: Record<string, string> = json === undefined ? {} : { "content-type": "application/json" };
    if (who === "user") headers["x-rushes-project"] = id;
    const res = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as any };
  };
  return { store, app, user: (m: string, p: string, j?: unknown) => send("user", m, p, j), agent: (m: string, p: string, j?: unknown) => send("agent", m, p, j) };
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
