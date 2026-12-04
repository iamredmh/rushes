// Assets, round 2 (Red, 4 Dec 2026): a cut card's chip and made-from, its Open in Review, and a take row's In use.
import { describe, expect, it } from "vitest";
import { cutChip, cutMadeFrom, cutMadeFromLine, cutReview, cutSource, soundFilm, soundInUse, soundReview } from "../../web/src/assetStatus.js";
import type { Asset, Note, Picks, Video } from "../../web/src/types.js";

const version = (id: string, extra: object = {}) => ({ id, file: `renders/hero_${id}.mp4`, duration: 30, fps: 30, addedAt: "2026-12-01T10:00:00.000Z", note: "", label: "", shots: [], proxies: {}, width: 1920, height: 1080, formats: [], ...extra });
const film = (id: string, versions: ReturnType<typeof version>[], lockedVersion: string | null = null) =>
  ({ id, name: id === "hero" ? "Hero" : "Cutdown", versions, lockedVersion }) as unknown as Video;
const cut = (v: string, extra: Partial<Asset> = {}) => ({ kind: "cut", video: "hero", version: v, ...extra }) as Asset;
type N = Pick<Note, "stage" | "video" | "version" | "status" | "batch" | "checked" | "fixVersion">;
const note = (o: Partial<N>): N => ({ stage: "picture", video: "hero", version: "v1", status: "todo", batch: null, checked: null, fixVersion: null, ...o });

describe("cutChip", () => {
  const videos = [film("hero", [version("v1"), version("v2")])];
  it("says how many fixed notes wait to be checked on the cut", () => {
    const notes = [note({ status: "done", checked: false, fixVersion: "v2" }), note({ status: "done", checked: true, fixVersion: "v2" })];
    expect(cutChip(cut("v2"), videos, notes)).toMatchObject({ text: "1 to check", tone: "check" });
    expect(cutChip(cut("v1"), videos, notes)).toBeNull();
  });
  it("ignores another film's notes", () => {
    const notes = [note({ video: "cutdown", status: "done", checked: false, fixVersion: "v2" })];
    expect(cutChip(cut("v2"), [...videos, film("cutdown", [version("v2")])], notes)).toBeNull();
  });
  it("shows Final for a final every check passed, then Locked for the locked cut", () => {
    const fin = { at: "2026-12-02T10:00:00.000Z", checks: [{ name: "Loudness", ok: true, detail: "" }], delivery: null };
    expect(cutChip(cut("v2"), [film("hero", [version("v1"), version("v2", { final: fin })])], [])).toMatchObject({ text: "Final", tone: "ok" });
    expect(cutChip(cut("v1"), [film("hero", [version("v1"), version("v2")], "v1")], [])).toMatchObject({ text: "Locked", tone: "ok" });
  });
  it("puts no chip on a format row or a file with no cut behind it", () => {
    expect(cutChip(cut("v1", { format: "9x16" }), [film("hero", [version("v1")], "v1")], [])).toBeNull();
    expect(cutChip(cut("v9"), videos, [])).toBeNull();
    expect(cutChip({ kind: "image" } as Asset, videos, [])).toBeNull();
  });
});

describe("cutMadeFrom", () => {
  const videos = [film("hero", [version("v1"), version("v2"), version("v3")])];
  it("names the notes the cut answered and the cut they were on", () => {
    const notes = [note({ status: "done", fixVersion: "v2" }), note({ status: "done", fixVersion: "v2" })];
    expect(cutMadeFrom(cut("v2"), videos, notes)).toBe("2 notes on v1");
  });
  it("lists every cut the notes came from", () => {
    const notes = [note({ fixVersion: "v3" }), note({ version: "v2", fixVersion: "v3" })];
    expect(cutMadeFrom(cut("v3"), videos, notes)).toBe("2 notes on v1, v2");
  });
  it("says nothing for a cut that answered no notes", () => {
    expect(cutMadeFrom(cut("v1"), videos, [note({ fixVersion: "v2" })])).toBeNull();
  });
});

describe("cutReview", () => {
  const videos = [film("hero", [version("v1")])];
  it("opens the cut on the Timeline, and a format row on its format", () => {
    expect(cutReview(cut("v1"), videos)).toEqual({ tab: "picture", video: "hero", version: "v1" });
    expect(cutReview(cut("v1", { format: "9x16" }), videos)).toEqual({ tab: "picture", video: "hero", version: "v1", format: "9x16" });
  });
  it("goes nowhere for a cut no longer in the project", () => {
    expect(cutReview(cut("v2"), videos)).toBeNull();
  });
});

describe("a take's In use and Open in …", () => {
  const use = (variant: string) => ({ lane: "round-1", variant, at: "2026-12-01T10:00:00.000Z", seen: {} });
  const picks = { schema: 1, rev: 1, lanes: {}, sections: {}, levels: {}, videos: { hero: { lanes: {}, levels: {}, use: { voice: use("a") } }, cutdown: { lanes: {}, levels: {}, use: { voice: use("b") } } } } as Picks;
  const take = (variant: string, extra: Partial<Asset> = {}) => ({ kind: "voice", lane: "round-1", variant, ...extra }) as Asset;
  it("marks the take the film uses", () => {
    expect(soundInUse(take("a"), picks, "hero")).toBe(true);
    expect(soundInUse(take("b"), picks, "hero")).toBe(false);
    expect(soundInUse(take("b"), picks, "cutdown")).toBe(true);
  });
  it("measures a take on other films only against a film it is on", () => {
    expect(soundFilm(take("b", { videos: ["cutdown"] }), "hero")).toBe("cutdown");
    expect(soundInUse(take("b", { videos: ["cutdown"] }), picks, "hero")).toBe(true);
  });
  it("opens the take's tab on its film, at the take", () => {
    expect(soundReview(take("a"), "hero")).toEqual({ tab: "voice", video: "hero", row: "round-1/a" });
    expect(soundReview({ kind: "sfx", lane: "fx", variant: "p1" } as Asset, null)).toEqual({ tab: "sfx", row: "fx/p1" });
    expect(soundReview({ kind: "take", section: "s1" } as Asset, "hero")).toBeNull();
  });
});

// Desk views round 3 (Red, 4 Dec 2026): a version's `source`, what the agent said the cut was made from.
describe("cutSource and cutMadeFromLine", () => {
  it("names the source file and a short commit, with the full path and commit for a tip", () => {
    const s = cutSource({ source: { file: "pages/titles.html", commit: "4f2a9c1e88d0b7a1c2d3e4f5a6b7c8d9e0f1a2b3" } });
    expect(s).toEqual({ text: "titles.html · commit 4f2a9c1", tip: "pages/titles.html · commit 4f2a9c1e88d0b7a1c2d3e4f5a6b7c8d9e0f1a2b3" });
    expect(cutSource({ source: { commit: "main" } })).toEqual({ text: "commit main", tip: "commit main" });
    expect(cutSource({ source: { file: "C:\\work\\titles.html" } })?.text).toBe("titles.html");
  });
  it("shows nothing for a cut with no source, every older cut included", () => {
    expect(cutSource({})).toBeNull();
    expect(cutSource({ source: { file: " ", commit: "" } })).toBeNull();
  });
  it("joins the source and the notes the cut answered into one Made from line, or null with neither", () => {
    const videos = [film("hero", [version("v1"), version("v2", { source: { file: "titles.html", commit: "4f2a9c1" } }), version("v3")])];
    const notes = [note({ status: "done", fixVersion: "v2" })];
    expect(cutMadeFromLine(cut("v2"), videos, notes)).toBe("titles.html · commit 4f2a9c1 · 1 note on v1");
    expect(cutMadeFromLine(cut("v2"), videos, [])).toBe("titles.html · commit 4f2a9c1");
    expect(cutMadeFromLine(cut("v3"), videos, [])).toBeNull();
    expect(cutMadeFromLine(cut("v2", { format: "9x16" }), videos, notes)).toBeNull();
  });
});
