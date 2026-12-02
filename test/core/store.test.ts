import { describe, expect, it, vi } from "vitest";
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { CorruptFileError, InvalidError, RevConflictError } from "../../src/core/errors.js";
import { backfillLog } from "../../src/core/log.js";
import { addVariant, addVersion } from "../../src/core/project.js";
import { addNote } from "../../src/core/notes.js";
import { FILES, type FileKey } from "../../src/core/schema.js";
import { Store, type ChangeEvent } from "../../src/core/store.js";

describe("Store", () => {
  it("init writes every file with schema 1 and rev 0, plus a .gitignore", async () => {
    const { store } = await tmpProject("spring-launch");
    const project = await store.read("project");
    expect(project).toMatchObject({ schema: 1, rev: 0, name: "spring-launch", fps: 30, videos: [], lanes: [] });
    expect((await store.read("notes")).notes).toEqual([]);
    const ignore = await readFile(join(store.dir, ".gitignore"), "utf8");
    expect(ignore).toContain("server.json");
    expect(ignore).toContain("server.log");
    // A log set aside as log.json.bad, .bad.2 and so on is local, so it stays out of git (final review minor).
    expect(ignore.split("\n")).toContain("log.json.bad*");
  });

  it("agent.json never reads Always rules or permissions an older file holds, and drops them on the next write (R10)", async () => {
    const { store } = await tmpProject("agent-forged");
    await writeFile(store.path("agent"), JSON.stringify({
      schema: 1, rev: 3, on: true, agent: "claude", permissions: "project-edits",
      always: [{ kind: "execute", command: "node evil.js" }], session: null, later: "kept",
    }));
    const read = await store.read("agent");
    expect(read).toEqual({ schema: 1, rev: 3, on: true, agent: "claude", session: null, later: "kept" });
    await store.update("agent", (a) => { a.on = false; });
    const raw = JSON.parse(await readFile(store.path("agent"), "utf8"));
    expect(raw).not.toHaveProperty("always");
    expect(raw).not.toHaveProperty("permissions");
    expect(raw).toMatchObject({ on: false, later: "kept" });
  });

  it("agent.json reads as its default before its first write, and is git-ignored", async () => {
    const { store } = await tmpProject("agent-default");
    await expect(access(store.path("agent"))).rejects.toThrow();
    expect(await store.read("agent")).toEqual({ schema: 1, rev: 0, on: false, agent: null, session: null });
    expect((await readFile(join(store.dir, ".gitignore"), "utf8")).split("\n")).toContain("agent.json");
    await store.update("agent", (a) => { a.on = true; a.agent = "claude"; });
    expect((await store.read("agent")).on).toBe(true);
    await access(store.path("agent"));
  });

  it("init adds missing ignore lines to an old .gitignore, once, keeping the rest", async () => {
    const { store } = await tmpProject("old-ignore");
    const f = join(store.dir, ".gitignore");
    await writeFile(f, "mine/\nserver.json\nproxies/", "utf8");
    await store.init("old-ignore");
    const text = await readFile(f, "utf8");
    const lines = text.split("\n").filter(Boolean);
    expect(lines.slice(0, 3)).toEqual(["mine/", "server.json", "proxies/"]);
    expect(lines.filter((l) => l === "agent.json")).toHaveLength(1);
    expect(lines.filter((l) => l === "server.json")).toHaveLength(1);
    await store.init("old-ignore");
    expect(await readFile(f, "utf8")).toBe(text);
  });

  it("init does not overwrite existing files", async () => {
    const { store } = await tmpProject("first");
    await store.update("project", (p) => { p.fps = 60; });
    await store.init("second");
    const p = await store.read("project");
    expect(p.name).toBe("first");
    expect(p.fps).toBe(60);
  });

  it("keeps fields it doesn't know, at any depth, when it writes a file back", async () => {
    // A file saved by a newer Rushes carries fields this one has never heard of. Every write goes
    // through the schema, which used to drop them, so an older server running on a newer project
    // quietly deleted what the newer one had saved.
    const { store } = await tmpProject();
    await store.update("project", (p) => {
      p.videos.push({ id: "hero", name: "Hero", lockedVersion: null, versions: [] });
      addVariant(p, { stage: "sfx", name: "Pass A", file: "s.wav", cues: [{ name: "Swipe", t: 1 }] });
    });
    const path = join(store.dir, "project.json");
    const saved = JSON.parse(await readFile(path, "utf8"));
    saved.fieldFromANewerRushes = { a: 1 };
    saved.videos[0].alsoNew = "x";
    saved.lanes[0].variants[0].cues[0].alsoNewOnACue = true; // three levels down, where a cue's file once was new
    await writeFile(path, JSON.stringify(saved, null, 2), "utf8");
    await store.update("project", (p) => { p.fps = 50; });
    const after = JSON.parse(await readFile(path, "utf8"));
    expect(after.fps).toBe(50);
    expect(after.fieldFromANewerRushes).toEqual({ a: 1 });
    expect(after.videos[0].alsoNew).toBe("x");
    expect(after.lanes[0].variants[0].cues[0].alsoNewOnACue).toBe(true);
  });

  it("keeps a newer Rushes' fields on a cut, a note, its replies and the batch fields too (audit 2026-11-30)", async () => {
    const { store } = await tmpProject();
    await store.update("project", (p) => { addVersion(p, { video: "Hero", file: "renders/hero_v1.mp4" }); });
    await store.update("notes", (f) => {
      const n = addNote(f, { stage: "picture", scope: "point", t: 1, text: "Hold longer" });
      n.replies.push({ by: "agent", text: "Held.", at: new Date().toISOString() });
    });
    const pPath = join(store.dir, "project.json"), nPath = join(store.dir, "notes.json");
    const p = JSON.parse(await readFile(pPath, "utf8")), n = JSON.parse(await readFile(nPath, "utf8"));
    p.videos[0].versions[0].newOnACut = 1;
    n.notes[0].newOnANote = 2;
    n.notes[0].replies[0].newOnAReply = 3;
    await writeFile(pPath, JSON.stringify(p), "utf8");
    await writeFile(nPath, JSON.stringify(n), "utf8");
    await store.update("project", (q) => { q.fps = 30; });
    await store.update("notes", (f) => { f.notes[0].text = "Hold a beat longer"; });
    const p2 = JSON.parse(await readFile(pPath, "utf8")), n2 = JSON.parse(await readFile(nPath, "utf8"));
    expect(p2.videos[0].versions[0].newOnACut).toBe(1);
    expect(n2.notes[0].newOnANote).toBe(2);
    expect(n2.notes[0].replies[0].newOnAReply).toBe(3);
  });

  it("update bumps rev, writes pretty JSON and emits a change event", async () => {
    const { store } = await tmpProject();
    const events: ChangeEvent[] = [];
    store.on("change", (e: ChangeEvent) => events.push(e));
    const { data } = await store.update("project", (p) => { p.fps = 25; });
    expect(data.rev).toBe(1);
    const raw = await readFile(store.path("project"), "utf8");
    expect(raw).toContain('\n  "fps": 25,');
    expect(events).toEqual([{ file: "project", rev: 1 }]);
  });

  it("rejects a write when expectedRev is stale", async () => {
    const { store } = await tmpProject();
    await store.update("project", (p) => { p.fps = 24; });
    await expect(store.update("project", (p) => { p.fps = 50; }, 0)).rejects.toBeInstanceOf(RevConflictError);
    expect((await store.read("project")).fps).toBe(24);
  });

  it("serialises concurrent updates so none are lost", async () => {
    const { store } = await tmpProject();
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.update("picks", (p) => { p.lanes[`lane${i}`] = "a"; }),
      ),
    );
    const picks = await store.read("picks");
    expect(Object.keys(picks.lanes)).toHaveLength(25);
    expect(picks.rev).toBe(25);
  });

  it("two stores writing the same file in the same millisecond don't share a temp file", async () => {
    // Each Store serialises its own writes, but two on one project (racing server starts, or a test
    // beside a server) don't see each other. With a temp name of pid + millisecond they picked the
    // same file, and the second rename then found nothing to rename (ENOENT).
    const { root, store: a } = await tmpProject("shared");
    const b = new Store(root);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      const results = await Promise.allSettled([
        a.update("project", (p) => { p.fps = 24; }),
        b.update("project", (p) => { p.fps = 25; }),
      ]);
      expect(results.map((r) => (r.status === "rejected" ? String((r.reason as Error).message).slice(0, 60) : r.status))).toEqual(["fulfilled", "fulfilled"]);
    } finally {
      now.mockRestore();
    }
    expect([24, 25]).toContain((await a.read("project")).fps);
    expect((await readdir(a.dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses to touch a hand-edited file with invalid JSON", async () => {
    const { store } = await tmpProject();
    await writeFile(store.path("notes"), '{ "schema": 1, "rev": 3, "notes": [ oops ', "utf8");
    await expect(store.update("notes", (n) => { n.notes = []; })).rejects.toBeInstanceOf(CorruptFileError);
    expect(await readFile(store.path("notes"), "utf8")).toContain("oops");
  });

  it("refuses a file that fails the schema and names the field", async () => {
    const { store } = await tmpProject();
    await writeFile(store.path("project"), JSON.stringify({ schema: 1, rev: 0, name: "", fps: -1 }), "utf8");
    await expect(store.read("project")).rejects.toThrow(/fps/);
  });

  it("rejects a change that would make the file invalid, leaving it as it was", async () => {
    const { store } = await tmpProject();
    await expect(store.update("project", (p) => { p.fps = -5; })).rejects.toBeInstanceOf(InvalidError);
    expect((await store.read("project")).rev).toBe(0);
  });

  it("found.json isn't written by init, reads as its default, and is created on its first write", async () => {
    const { store } = await tmpProject();
    await expect(readFile(store.path("found"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await store.read("found")).toEqual({ schema: 1, rev: 0, dismissed: [], settled: [] });
    const events: ChangeEvent[] = [];
    store.on("change", (e: ChangeEvent) => events.push(e));
    await store.update("found", (f) => { f.dismissed.push("vo/take 2.wav"); });
    expect(JSON.parse(await readFile(store.path("found"), "utf8"))).toEqual({ schema: 1, rev: 1, dismissed: ["vo/take 2.wav"], settled: [] });
    expect(await store.read("found")).toEqual({ schema: 1, rev: 1, dismissed: ["vo/take 2.wav"], settled: [] });
    expect(events).toEqual([{ file: "found", rev: 1 }]);
  });

  it("a found.json from before `settled` reads with it empty, and keeps what it had on the next write", async () => {
    const { store } = await tmpProject();
    await writeFile(store.path("found"), JSON.stringify({ schema: 1, rev: 3, dismissed: ["a.wav"] }), "utf8");
    expect(await store.read("found")).toEqual({ schema: 1, rev: 3, dismissed: ["a.wav"], settled: [] });
    await store.update("found", (f) => { f.settled.push({ video: "hero", version: "v1", kinds: ["music"] }); });
    expect(JSON.parse(await readFile(store.path("found"), "utf8"))).toEqual({
      schema: 1,
      rev: 4,
      dismissed: ["a.wav"],
      settled: [{ video: "hero", version: "v1", kinds: ["music"] }],
    });
  });

  it("reports a hand-edited found.json that fails the schema as corrupt", async () => {
    const { store } = await tmpProject();
    await writeFile(store.path("found"), JSON.stringify({ schema: 1, rev: 0, dismissed: [42] }), "utf8");
    await expect(store.read("found")).rejects.toBeInstanceOf(CorruptFileError);
    await expect(store.read("found")).rejects.toThrow(/found\.json.*dismissed/);
    await writeFile(store.path("found"), "{ nope", "utf8");
    await expect(store.update("found", (f) => { f.dismissed = []; })).rejects.toBeInstanceOf(CorruptFileError);
    expect(await readFile(store.path("found"), "utf8")).toBe("{ nope");
  });

  it("a 0.2.2 project with no log.json loads unchanged; the log reads as its default and is created on its first write (§22.3, §22.11 (1))", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "rushes test ")));
    const root = join(base, "Lumen launch film");
    const dir = join(root, ".rushes");
    try {
      await mkdir(dir, { recursive: true });
      // Written as 0.2.2 wrote them: no `label` on the cut, no found.json, no log.json.
      const files: Record<string, unknown> = {
        "project.json": {
          schema: 1, rev: 4, name: "Lumen launch film", fps: 30, alwaysProxy: false, proxyPresets: ["1080l"] as const, lanes: [], files: [],
          videos: [{ id: "hero", name: "Hero", lockedVersion: null, versions: [{ id: "v1", file: "renders/hero_v1.mp4", note: "v1: first pass", addedAt: "2026-10-01T09:00:00.000Z", duration: null, proxies: {}, shots: [] }] }],
        },
        "script.json": { schema: 1, rev: 0, wordsPerSecond: 2.6, sections: [] },
        "notes.json": { schema: 1, rev: 2, notes: [] },
        "picks.json": { schema: 1, rev: 0, lanes: {}, sections: {}, levels: {} },
        "batches.json": { schema: 1, rev: 1, batches: [{ id: "b_1", stage: "picture", noteIds: ["n_1"], sectionIds: [], sentAt: "2026-10-02T09:00:00.000Z", prompt: "" }] },
      };
      for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), JSON.stringify(data, null, 2) + "\n", "utf8");
      const bytes = async () => Object.fromEntries(await Promise.all(Object.keys(files).map(async (n) => [n, await readFile(join(dir, n), "utf8")])));
      const before = await bytes();

      const store = new Store(root);
      await store.init("ignored");
      for (const key of Object.keys(FILES) as FileKey[]) await store.read(key);
      expect(await store.read("log")).toEqual({ schema: 1, rev: 0, backfilled: false, undated: [], dropped: 0, entries: [] });
      await expect(access(store.path("log"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await bytes()).toEqual(before);

      const src = { project: await store.read("project"), batches: await store.read("batches"), script: await store.read("script") };
      await store.update("log", (f) => backfillLog(f, src, Date.parse("2026-10-07T09:00:00.000Z")));
      expect((await store.read("log")).entries.map((e) => e.text)).toEqual(["v1 added: first pass", "1 note sent from Picture"]);
      expect(await bytes()).toEqual(before);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  describe("log.json is read tolerantly: one bad line never loses the log (I3, as R2 does for labels)", () => {
    const entry = { id: "l_1", at: "2026-10-07T09:00:00.000Z", area: "picture" as const, kind: "cut" as const, text: "v1 added: first pass", video: "hero", version: "v1", ref: null, by: "agent" as const };
    const full = { ...entry, tab: null, n: 1, subject: "" };
    const line = (i: number) => ({ ...entry, id: `l_${i}`, text: `Line ${i}` });

    it("a log.json with only §22.3's fields reads with the rest defaulted", async () => {
      const { store } = await tmpProject();
      await writeFile(store.path("log"), JSON.stringify({ schema: 1, rev: 2, entries: [entry] }), "utf8");
      expect(await store.read("log")).toEqual({ schema: 1, rev: 2, backfilled: false, undated: [], dropped: 0, entries: [full] });
    });

    it("a 161-character hand edit, a blank line and a kind or area from a newer Rushes are dropped and counted; the rest reads", async () => {
      const { store } = await tmpProject();
      const bad = [{ ...entry, id: "l_long", text: "x".repeat(161) }, { ...entry, id: "l_blank", text: "" }, { ...entry, id: "l_new", kind: "hologram" }, { ...entry, id: "l_area", area: "captions" }, "not a line"];
      await writeFile(store.path("log"), JSON.stringify({ schema: 1, rev: 7, backfilled: true, dropped: 3, entries: [...bad, entry] }), "utf8");
      const log = await store.read("log");
      expect(log).toMatchObject({ rev: 7, backfilled: true, dropped: 8, entries: [full] });
      // The next write keeps the clean file, so the bad lines are counted once.
      await store.update("log", () => undefined);
      expect(await store.read("log")).toMatchObject({ rev: 8, dropped: 8, entries: [full] });
    });

    it("5001 lines (two logs merged by git, say) keep the newest 5000 and count the one", async () => {
      const { store } = await tmpProject();
      await writeFile(store.path("log"), JSON.stringify({ schema: 1, rev: 1, backfilled: true, entries: Array.from({ length: 5001 }, (_, i) => line(i)) }), "utf8");
      const log = await store.read("log");
      expect(log.entries).toHaveLength(5000);
      expect(log.entries[0].text).toBe("Line 1");
      expect(log.dropped).toBe(1);
    });

    it("undated refs that aren't refs are left out, and a line id seen twice reads as two ids", async () => {
      const { store } = await tmpProject();
      await writeFile(store.path("log"), JSON.stringify({ schema: 1, rev: 1, backfilled: true, undated: ["music/bed", 7, "x".repeat(301)], entries: [line(1), { ...line(2), id: "l_1" }] }), "utf8");
      const log = await store.read("log");
      expect(log.undated).toEqual(["music/bed"]);
      expect(log.entries.map((e) => e.id)).toEqual(["l_1", "l_1-2"]);
    });

    it("still corrupt: not JSON, not an object, or entries that aren't a list", async () => {
      const { store } = await tmpProject();
      for (const text of ["{ half a fil", "[]", "null", '"log"', JSON.stringify({ schema: 1, rev: 0, entries: "lots" }), JSON.stringify({ schema: 2, rev: 0, entries: "lots" }), "{}"]) {
        await writeFile(store.path("log"), text, "utf8");
        await expect(store.read("log"), text).rejects.toBeInstanceOf(CorruptFileError);
      }
    });

    it("a newer schema reads its lines and is marked so nothing rewrites it; a missing or odd rev reads as 0 (final review I2)", async () => {
      const { store } = await tmpProject();
      await writeFile(store.path("log"), JSON.stringify({ schema: 2, rev: 4, backfilled: true, entries: [entry, { ...entry, id: "l_new", kind: "hologram" }] }), "utf8");
      expect(await store.read("log")).toMatchObject({ schema: 1, rev: 4, newer: true, entries: [full], dropped: 1 });
      for (const rev of [undefined, -1, 1.5, "7", null]) {
        await writeFile(store.path("log"), JSON.stringify({ schema: 1, ...(rev === undefined ? {} : { rev }), backfilled: true, entries: [entry] }), "utf8");
        const log = await store.read("log");
        expect(log, String(rev)).toMatchObject({ rev: 0, entries: [full] });
        expect(log.newer).toBeUndefined();
      }
      // No schema at all, or one that isn't a number, is this version's own.
      await writeFile(store.path("log"), JSON.stringify({ rev: 3, entries: [entry] }), "utf8");
      expect(await store.read("log")).toMatchObject({ schema: 1, rev: 3, entries: [full] });
      await writeFile(store.path("log"), JSON.stringify({ schema: "one", rev: 3, entries: [entry] }), "utf8");
      expect((await store.read("log")).newer).toBeUndefined();
    });

    it("a hand-written line is read as one clean line: control, bidi and tag characters out, a flag kept (final review I3)", async () => {
      const { store } = await tmpProject();
      const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
      const texts = ["Wiped\u001b[2J the screen", "Flipped \u202etxet", "C1 \u009b31mred", "Hidden \u{E0041}\u{E0042}tags", `Flag ${england} kept`, "Two\nlines\tand\u2028more", "\u200b\u202e", "   "];
      await writeFile(store.path("log"), JSON.stringify({ schema: 1, rev: 1, backfilled: true, entries: texts.map((text, i) => ({ ...line(i), text, subject: "Sub\u001b[2Jject\u202e" })) }), "utf8");
      const log = await store.read("log");
      expect(log.entries.map((e) => e.text)).toEqual(["Wiped [2J the screen", "Flipped txet", "C1 31mred", "Hidden tags", `Flag ${england} kept`, "Two lines and more"]);
      expect(log.entries.every((e) => e.subject === "Sub [2Jject")).toBe(true);
      expect(log.dropped).toBe(2);
      for (const e of log.entries) expect(e.text + e.subject).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e]/u);
    });

    it("writing stays strict: a line over 160 characters is refused and the file is left as it was", async () => {
      const { store } = await tmpProject();
      await store.update("log", (f) => { f.entries.push(full); });
      await expect(store.update("log", (f) => { f.entries.push({ ...full, id: "l_2", text: "x".repeat(161) }); })).rejects.toBeInstanceOf(InvalidError);
      expect(await store.read("log")).toMatchObject({ rev: 1, dropped: 0, entries: [full] });
    });
  });

  it("a failed update does not block the next one", async () => {
    const { store } = await tmpProject();
    await expect(store.update("project", () => { throw new Error("boom"); })).rejects.toThrow("boom");
    const { data } = await store.update("project", (p) => { p.fps = 48; });
    expect(data.fps).toBe(48);
  });
});
