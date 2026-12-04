import { describe, expect, it } from "vitest";
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Store } from "../../src/core/store.js";
import { tmpProject } from "../helpers/tmp.js";
import { createApp, VERSION, type AppOptions } from "../../src/server/app.js";
import type { LoudnessRunner } from "../../src/server/loudness.js";
import { ProjectIdSchema } from "../../src/core/schema.js";
import { addVersion } from "../../src/core/project.js";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { Probe } from "../../src/core/media.js";
import { ProxyJobs, type FfmpegRunner } from "../../src/server/proxy.js";
import { startServer } from "../../src/server/start.js";
import { encodeStarted } from "../helpers/encode.js";
import { sse } from "../helpers/sse.js";

// The smallest valid PNG (1×1, transparent).
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function setup(opts: AppOptions = {}) {
  const { root, store } = await tmpProject("spring-launch");
  const app = createApp(store, opts);
  const call = async (method: string, path: string, json?: unknown, init: RequestInit = {}) => {
    const res = await app.request(path, {
      method,
      headers: json === undefined ? init.headers : { "content-type": "application/json", ...init.headers },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    let parsed: any = null;
    const text = await res.text();
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, json: parsed, headers: res.headers, res };
  };
  return { root, store, call };
}

describe("local-only guard", () => {
  it("rejects a Host that isn't 127.0.0.1 or localhost with 403", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/api/health", { headers: { host: "evil.example" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "forbidden_host", message: expect.any(String) });
    expect((await app.request("http://evil.example:4317/api/state")).status).toBe(403);
    expect((await app.request("/api/health", { headers: { host: "127.0.0.1:4317" } })).status).toBe(200);
    expect((await app.request("/api/health", { headers: { host: "localhost:9" } })).status).toBe(200);
  });

  it("returns 415 for a write that isn't application/json", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/api/notes", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ stage: "picture", scope: "point", t: 1, text: "x" }),
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ error: "unsupported_media_type" });
    expect((await store.read("notes")).notes).toHaveLength(0);
    expect((await app.request("/api/batches", { method: "POST" })).status).toBe(415);
  });

  it("refuses any request a page on another site sends, reads included, but not opening the desk (audit 2026-11-30)", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    for (const site of ["cross-site", "same-site"]) {
      for (const path of ["/api/state", "/api/agent/detect?fresh=1", "/api/health"]) {
        const r = await app.request(path, { headers: { "sec-fetch-site": site, "sec-fetch-mode": "no-cors" } });
        expect(r.status, `${site} ${path}`).toBe(403);
        expect(await r.json()).toMatchObject({ error: "forbidden_site" });
      }
    }
    // A link to the desk from another site still opens it; the desk's own requests and tools without the header pass.
    expect((await app.request("/api/health", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } })).status).toBe(200);
    expect((await app.request("/api/health", { headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" } })).status).toBe(200);
    expect((await app.request("/api/health")).status).toBe(200);
  });

  it("rejects a write from a foreign Origin with 403 and accepts a local one", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const note = JSON.stringify({ stage: "picture", scope: "point", t: 1, text: "x" });
    const evil = await app.request("/api/notes", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: note });
    expect(evil.status).toBe(403);
    expect(await evil.json()).toMatchObject({ error: "forbidden_origin" });
    // Another local dev server's page (same hostname, another port) is another origin: refused.
    const otherPort = await app.request("/api/notes", { method: "POST", headers: { host: "localhost:4317", "content-type": "application/json", origin: "http://localhost:3000" }, body: note });
    expect(otherPort.status).toBe(403);
    expect(await otherPort.json()).toMatchObject({ error: "forbidden_origin" });
    const noPort = await app.request("/api/notes", { method: "POST", headers: { host: "localhost:4317", "content-type": "application/json", origin: "http://localhost" }, body: note });
    expect(noPort.status).toBe(403);
    expect((await store.read("notes")).notes).toHaveLength(0);
    // The desk's own page, on its own port (either local name), is accepted.
    const local = await app.request("/api/notes", { method: "POST", headers: { host: "localhost:4317", "content-type": "application/json; charset=utf-8", origin: "http://localhost:4317" }, body: note });
    expect(local.status).toBe(201);
    expect((await store.read("notes")).notes).toHaveLength(1);
  });
});

describe("every project has an address", () => {
  it("GET / redirects to /p/<id>/", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/");
    expect(res.status).toBe(302);
    const id = (await store.read("project")).id!;
    expect(ProjectIdSchema.safeParse(id).success).toBe(true);
    expect(res.headers.get("location")).toBe(`/p/${id}/`);
  });

  it("GET /p/<id> (no trailing slash) redirects, adding the slash", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const { id } = (await (await app.request("/api/health")).json()) as { id: string };
    const res = await app.request(`/p/${id}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/p/${id}/`);
  });

  it("GET /p/<a well-shaped but foreign id> (no trailing slash) redirects to the slash route with that same id, not this project's own", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const { id: ownId } = (await (await app.request("/api/health")).json()) as { id: string };
    const res = await app.request("/p/zzzzzzzz");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/p/zzzzzzzz/");
    expect(res.headers.get("location")).not.toBe(`/p/${ownId}/`);
  });

  it("GET /p/<id with CRLF> (no trailing slash) never reflects it into Location: it gets the 404 page instead", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request(`/p/${encodeURIComponent("bad\r\nid")}`);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("isn't running on this port");
  });

  it("GET /p/<UPPERCASE> (no trailing slash) gives 404: the id shape is lower-case only", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/p/UPPERCASE");
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  // Windows refuses < > " \ in file names, which this test needs on disk.
  it.skipIf(process.platform === "win32")("GET /p/<id>/ serves the placeholder page when the dashboard isn't built, with the root escaped", async () => {
    const { root } = await tmpProject();
    const odd = join(root, "<b>A&B</b>");
    const store = new Store(odd);
    await store.init("odd");
    const app = createApp(store, { webDir: join(root, "no-dashboard") });
    const { id } = (await (await app.request("/api/health")).json()) as { id: string };
    const res = await app.request(`/p/${id}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toBe(
      `<!doctype html><title>Rushes</title><p>Rushes is running for <code>${odd.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code>. The dashboard isn't built: run <code>npm run build</code>.</p>`,
    );
    expect(html).not.toContain("<b>");
  });

  it("GET /p/<wrong-id>/ gives 404 and says the project isn't running on this port", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/p/zzzzzzzz/");
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain("isn't running on this port");
  });

  it("escapes a mismatched id that's echoed back", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request(`/p/${encodeURIComponent("<script>x</script>")}/`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("<script>x</script>");
  });

  it("health's id matches ProjectIdSchema and carries the project's name", async () => {
    const { store } = await tmpProject("spring-launch");
    const app = createApp(store);
    const json = (await (await app.request("/api/health")).json()) as { id: string; name: string };
    expect(ProjectIdSchema.safeParse(json.id).success).toBe(true);
    expect(json.name).toBe("spring-launch");
  });

  it("the project guard rejects a mismatching x-rushes-project header with 409, accepts the right one, and lets a request with none through", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
    const wrong = await app.request("/api/state", { headers: { "x-rushes-project": "wrongwrg" } });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({ error: "wrong_project" });
    expect((await app.request("/api/state", { headers: { "x-rushes-project": id } })).status).toBe(200);
    expect((await app.request("/api/state")).status).toBe(200);
  });

  it("rejects a mismatching ?project= query param on /api/events with 409", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/api/events?project=wrongwrg");
    expect(res.status).toBe(409);
  });

  it("rejects a wrong project header on POST /api/notes with 409 and writes nothing", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const res = await app.request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-rushes-project": "wrongwrg" },
      body: JSON.stringify({ stage: "picture", scope: "point", t: 1, text: "x" }),
    });
    expect(res.status).toBe(409);
    expect((await store.read("notes")).notes).toHaveLength(0);
  });

  it("the project guard also covers /media and /assets", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    expect((await app.request("/media?path=nope.mp4")).status).toBe(404); // no id: passes the guard, falls through to not-registered
    const wrongMedia = await app.request("/media?path=nope.mp4&project=wrongwrg");
    expect(wrongMedia.status).toBe(409);
    const wrongAssets = await app.request("/assets/app.js?project=wrongwrg");
    expect(wrongAssets.status).toBe(409);
  });

  it("lets any number of SSE clients listen without a warning", async () => {
    const { store } = await tmpProject();
    createApp(store);
    expect(store.getMaxListeners()).toBe(0);
  });
});

describe("API", () => {
  it("health names the app and the project root", async () => {
    const { call, root } = await setup();
    expect((await call("GET", "/api/health")).json).toMatchObject({ ok: true, app: "rushes", root });
  });

  // §31.2.4 rewrote this: one whose film can't be told goes on the first film (nothing is on no film), with a warning.
  it("a variant with no film is put on the film its name starts with, and on the first film, with a warning, when it can't be told in a multi-film project", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "f2a Ten colours", file: `${root}/renders/f2a.mp4` });
    // One film: nothing to warn about, whatever the name.
    const alone = await call("POST", "/api/variants", { stage: "music", name: "Deep house", file: "audio/music/a.wav" });
    expect(alone.json.warning).toBeUndefined();
    await call("POST", "/api/versions", { video: "f3a One phone", file: `${root}/renders/f3a.mp4` });
    // An old agent that cannot name a film still lands on the right one when it names its tracks for it.
    const named = await call("POST", "/api/variants", { stage: "sfx", name: "f3a SFX pass 3", file: "audio/sfx/f3a-sfx-v3.wav" });
    expect(named.json.variant.videos).toEqual(["f3a-one-phone"]);
    expect(named.json.warning).toBeUndefined();
    // Nothing to go on: it is on the first film, and the reply says so and how to fix it.
    const lost = await call("POST", "/api/variants", { stage: "sfx", name: "Pass X", file: "audio/sfx/x.wav" });
    expect(lost.json.variant.videos).toEqual(["f2a-ten-colours"]);
    expect(lost.json.warning).toMatch(/is on f2a Ten colours, the project's first film.*Pass `video`/);
  });

  it("state carries the version the server is running, the same one health reports", async () => {
    const { call } = await setup();
    const state = (await call("GET", "/api/state")).json;
    expect(state.version).toBe(VERSION);
    expect(state.version).toBe((await call("GET", "/api/health")).json.version);
  });

  it("state starts with every tab locked", async () => {
    const { call } = await setup();
    const { json } = await call("GET", "/api/state");
    expect(json.project.name).toBe("spring-launch");
    expect(json.tabs.every((t: any) => !t.unlocked)).toBe(true);
  });

  it("adding a version unlocks Picture and stores a relative path", async () => {
    const { call, root } = await setup();
    const r = await call("POST", "/api/versions", { video: "Hero 60s", file: `${root}/renders/hero v1.mp4`, note: "first cut" });
    expect(r.status).toBe(201);
    expect(r.json.version).toMatchObject({ id: "v1", file: "renders/hero v1.mp4", note: "first cut" });
    const tabs = (await call("GET", "/api/tabs")).json.tabs;
    expect(tabs.find((t: any) => t.stage === "picture").unlocked).toBe(true);
  });

  it("notes: create, list with filters, edit, reply", async () => {
    const { call } = await setup();
    const a = (await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 12.4, frame: 744, text: "Logo lands early" })).json.note;
    await call("POST", "/api/notes", { stage: "music", scope: "whole", on: "deep-house", text: "Make it 110 BPM" });
    expect((await call("GET", "/api/notes?stage=picture")).json.notes).toHaveLength(1);
    const edited = (await call("PATCH", `/api/notes/${a.id}`, { text: "Logo lands a beat early" })).json.note;
    expect(edited.text).toBe("Logo lands a beat early");
    const replied = (await call("POST", "/api/replies", { replies: [{ id: a.id, reply: "Held 0.5 s", status: "done", fixT: 12.9, fixVersion: "v2" }] })).json.notes[0];
    expect(replied).toMatchObject({ status: "done", reply: "Held 0.5 s", fixT: 12.9, text: "Logo lands a beat early" });
    expect((await call("GET", "/api/notes?status=todo")).json.notes).toHaveLength(1);
  });

  it("rejects bad input with 400 and an explanation, and unknown ids with 404", async () => {
    const { call } = await setup();
    const bad = await call("POST", "/api/notes", { stage: "picture", scope: "range", t: 5, tOut: 2, text: "x" });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe("invalid");
    expect(JSON.stringify(bad.json.issues)).toContain("tOut");
    expect((await call("GET", "/api/notes?stage=nope")).status).toBe(400);
    expect((await call("PATCH", "/api/notes/n_missing", { text: "x" })).status).toBe(404);
    expect((await call("POST", "/api/replies", { replies: [] })).status).toBe(400);
  });

  it("returns 500 with the file name when a data file is corrupt, and leaves it alone", async () => {
    const { call, store } = await setup();
    await writeFile(store.path("notes"), "{ not json", "utf8");
    const r = await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" });
    expect(r.status).toBe(500);
    expect(r.json).toMatchObject({ error: "corrupt_file", file: "notes.json" });
  });

  it("script: set sections, edit a row, add a take", async () => {
    const { call } = await setup();
    const set = await call("PUT", "/api/script", { sections: [{ start: 0, end: 13, current: "Your work lives on one laptop." }] });
    expect(set.json.sections[0].id).toBe("s1");
    const edit = await call("PATCH", "/api/script/s1", { proposed: "Your work lives on one machine.", status: "flagged" });
    expect(edit.json.section).toMatchObject({ proposed: "Your work lives on one machine.", status: "flagged" });
    const take = await call("POST", "/api/script/s1/takes", { file: "audio/vo_s1.wav" });
    expect(take.status).toBe(201);
    expect(take.json.take).toMatchObject({ id: "t1", forText: "Your work lives on one laptop." });
    expect((await call("PUT", "/api/script", { sections: [{ start: 0, end: 5, current: "a" }, { start: 4, end: 8, current: "b" }] })).status).toBe(400);
  });

  it("script: PUT merges by id unless replace is set, and GET returns the whole script", async () => {
    const { call } = await setup();
    await call("PUT", "/api/script", { sections: [{ start: 0, end: 10, current: "A" }, { start: 10, end: 20, current: "B" }] });
    await call("POST", "/api/script/s1/takes", { file: "audio/a.wav" });
    const merged = await call("PUT", "/api/script", { sections: [{ id: "s2", start: 10, end: 20, current: "B2" }] });
    expect(merged.status).toBe(200);
    expect(merged.json.sections.map((x: any) => [x.id, x.current])).toEqual([["s1", "A"], ["s2", "B2"]]);
    const got = await call("GET", "/api/script");
    expect(got.status).toBe(200);
    expect(got.json.script.wordsPerSecond).toBe(2.6);
    expect(got.json.script.sections[0].takes).toHaveLength(1);
    const replaced = await call("PUT", "/api/script", { replace: true, sections: [{ id: "s2", start: 0, end: 5, current: "B2" }] });
    expect(replaced.json.sections.map((x: any) => x.id)).toEqual(["s2"]);
    expect((await call("PUT", "/api/script", { replace: "yes", sections: [] })).status).toBe(400);
  });

  it("variants and picks", async () => {
    const { call } = await setup();
    const v = await call("POST", "/api/variants", { stage: "music", name: "Deep house", file: "audio/a.wav", meta: { bpm: 120 } });
    expect(v.json.variant.id).toBe("deep-house");
    const picks = await call("PUT", "/api/picks", { lanes: { music: "deep-house" } });
    expect(picks.json.lanes).toEqual({ music: "deep-house" });
  });

  describe("the take in use (§27.6)", () => {
    const two = async () => {
      const s = await setup();
      await s.call("POST", "/api/versions", { video: "Hero", file: `${s.root}/renders/a.mp4` });
      await s.call("POST", "/api/variants", { stage: "voice", name: "George", file: "audio/g.wav", round: "Round 1", video: "Hero" });
      await s.call("POST", "/api/variants", { stage: "voice", name: "George slow", file: "audio/gs.wav", round: "Round 2", video: "Hero" });
      return s;
    };
    it("PUT /api/picks refuses __proto__ and its kind as a film, so they never reach every object (audit 2026-11-30)", async () => {
      const { call } = await two();
      for (const video of ["__proto__", "constructor", "prototype"]) {
        const r = await call("PUT", "/api/picks", { video, lanes: { "round-2": "george-slow" } });
        expect(r.status, video).toBe(400);
      }
      expect(({} as Record<string, unknown>).lanes).toBeUndefined();
      expect((await call("GET", "/api/health")).status).toBe(200);
      const lanes = await call("PUT", "/api/picks", { lanes: { __proto__: "x", music: "deep-house" } as Record<string, string> });
      expect(lanes.status).toBe(200);
      expect(({} as Record<string, unknown>).music).toBeUndefined();
    });
    it("PUT /api/picks records the take in use and says so in the reply", async () => {
      const { call } = await two();
      const put = await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      expect(put.json.use.voice).toMatchObject({ lane: "round-2", variant: "george-slow" });
      expect(put.json.use.voice.at).toMatch(/^\d{4}-\d\d-\d\dT/);
    });
    it("picking in an older round makes it the one in use without clearing the newer round's pick", async () => {
      const { call } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      const back = await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "george" } });
      expect(back.json.use.voice).toMatchObject({ lane: "round-1", variant: "george" });
      expect(back.json.lanes["round-2"]).toBe("george-slow");
      expect((await call("GET", "/api/picks?video=hero")).json.use.voice.lane).toBe("round-1");
      const state = (await call("GET", "/api/state")).json;
      expect(state.picks.videos.hero.use.voice.lane).toBe("round-1");
    });
    it("works out the take in use for picks saved before it existed", async () => {
      const { call, store } = await two();
      await store.update("picks", (p) => { p.videos.hero = { lanes: { "round-1": "george", "round-2": "george-slow" }, levels: {} }; });
      const got = (await call("GET", "/api/picks?video=hero")).json;
      expect(got.use.voice).toEqual({ lane: "round-2", variant: "george-slow", at: "", seen: {} });
    });
    it("unpicking the lane in use falls back to another picked round, then to nothing", async () => {
      const { call } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "george" } });
      const one = await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": null } });
      expect(one.json.use.voice).toMatchObject({ lane: "round-2", variant: "george-slow" });
      const none = await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": null } });
      expect(none.json.use.voice).toBeUndefined();
    });
    it("a project with no film yet keeps its take in use too", async () => {
      const { call } = await setup();
      await call("POST", "/api/variants", { stage: "music", name: "Pulse", file: "audio/p.wav", round: "Round 1" });
      await call("POST", "/api/variants", { stage: "music", name: "Drift", file: "audio/d.wav", round: "Round 2" });
      await call("PUT", "/api/picks", { lanes: { "round-2": "drift" } });
      const back = await call("PUT", "/api/picks", { lanes: { "round-1": "pulse" } });
      expect(back.json.use.music).toMatchObject({ lane: "round-1", variant: "pulse" });
      expect((await call("GET", "/api/picks")).json.use.music.lane).toBe("round-1");
    });
    it("GET /api/picks lists every take with its state, for one film and per film, as the desk's lists show them", async () => {
      const { call } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      await call("PUT", "/api/variants/round-1/george/put-away", { away: true });
      const states = (takes: { variant: string; state: string }[]) => takes.map((t) => [t.variant, t.state]);
      const one = (await call("GET", "/api/picks?video=hero")).json;
      expect(states(one.takes.voice)).toEqual([["george-slow", "in-use"], ["george", "put-away"]]);
      expect(one.takes.voice[0]).toMatchObject({ lane: "round-2", round: expect.any(String), name: expect.any(String), stale: false });
      const all = (await call("GET", "/api/picks")).json;
      expect(states(all.videos.hero.takes.voice)).toEqual(states(one.takes.voice));
      // The dashboard's own state is unchanged: it works the states out itself.
      expect((await call("GET", "/api/state")).json.picks.videos.hero.takes).toBeUndefined();
    });
    it("PUT /api/variants/:lane/:variant/put-away hides a take and brings it back", async () => {
      const { call } = await two();
      const away = await call("PUT", "/api/variants/round-1/george/put-away", { away: true });
      expect(away.status).toBe(200);
      expect(away.json.variant.putAway).toMatch(/^\d{4}-\d\d-\d\dT/);
      const back = await call("PUT", "/api/variants/round-1/george/put-away", { away: false });
      expect(back.json.variant.putAway).toBeUndefined();
      expect((await call("PUT", "/api/variants/round-1/nope/put-away", { away: true })).status).toBe(404);
      expect((await call("PUT", "/api/variants/round-1/george/put-away", { away: "yes" })).status).toBe(400);
    });
    it("refuses to put away the take in use, naming the film", async () => {
      const { call } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "george" } });
      const refused = await call("PUT", "/api/variants/round-1/george/put-away", { away: true });
      expect(refused.status).toBe(400);
      expect(refused.json).toMatchObject({ error: "invalid", message: "This one is in use on Hero. Choose another first." });
      // Once another read is in use, it can go.
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      expect((await call("PUT", "/api/variants/round-1/george/put-away", { away: true })).status).toBe(200);
    });
    it("a new take says when it arrived and the cut it was made for", async () => {
      const { call } = await two();
      const v = (await call("POST", "/api/variants", { stage: "music", name: "Pulse", file: "audio/p.wav", video: "Hero" })).json.variant;
      expect(v.addedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect(v.madeFor).toEqual({ hero: "v1" });
    });
    it("the dashboard, the agent, the readout and put-away agree when the take in use has left the film", async () => {
      // One film; two reads added with no film named, round 1 brought back as the one in use.
      const { call, root } = await setup();
      await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/a.mp4` });
      await call("POST", "/api/variants", { stage: "voice", name: "Read one", file: "audio/one.wav", round: "Round 1" });
      await call("POST", "/api/variants", { stage: "voice", name: "Read two", file: "audio/two.wav", round: "Round 2" });
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "read-two" } });
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "read-one" } });
      // A second film arrives: §31.4 puts both reads on Hero, the first film (before §31 they were left on no film, and
      // so on none). Read one is then moved to Teaser, so it leaves Hero.
      await call("POST", "/api/versions", { video: "Teaser", file: `${root}/renders/b.mp4` });
      await call("PUT", "/api/variants/round-1/read-one/films", { videos: ["Teaser"] });
      const picks = (await call("GET", "/api/picks?video=hero")).json;
      expect(picks.use.voice).toMatchObject({ lane: "round-2", variant: "read-two" });
      expect((await call("GET", "/api/state")).json.picks.videos.hero.use.voice).toMatchObject({ lane: "round-2", variant: "read-two" });
      // Read one is not in use on Hero any more, so it can be put away; read two cannot.
      expect((await call("PUT", "/api/variants/round-1/read-one/put-away", { away: true })).status).toBe(200);
      expect((await call("PUT", "/api/variants/round-2/read-two/put-away", { away: true })).status).toBe(400);
    });
    it("a pick made the old way, in an older round, is the one in use (an older Rushes on the same project)", async () => {
      const { call, store } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      // 0.8.1 writes `lanes` only and leaves `use` as it found it.
      await store.update("picks", (p) => { p.videos.hero.lanes["round-1"] = "george"; });
      expect((await call("GET", "/api/picks?video=hero")).json.use.voice).toMatchObject({ lane: "round-1", variant: "george" });
    });
    it("bringing an earlier take back is written to the Change Log, naming what is in use", async () => {
      const { call } = await two();
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "george" } });
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-2": "george-slow" } });
      const text = async () => JSON.stringify((await call("GET", "/api/log")).json);
      expect(await text()).toMatch(/Picks[^"]*: voice “George slow”/);
      expect(await text()).not.toMatch(/voice “George”, voice “George slow”/);
      // The same pick again in round 1: `lanes` does not change, what is in use does.
      await call("PUT", "/api/picks", { video: "hero", lanes: { "round-1": "george" } });
      expect(await text()).toMatch(/Picks[^"]*: voice “George”(?!,? voice)/);
    });
    it("a lane the project does not know is still merged plainly, as before", async () => {
      const { call } = await two();
      const put = await call("PUT", "/api/picks", { video: "hero", lanes: { "not-a-lane": "x" } });
      expect(put.json.lanes["not-a-lane"]).toBe("x");
      expect(put.json.use).toEqual({});
    });
  });

  it("picks and levels belong to one film: a second film starts empty and never inherits", async () => {
    const { call, store } = await setup();
    const f2a = await call("PUT", "/api/picks", { video: "f2a", lanes: { music: "bed-f2a", sfx: "sfx-f2a" }, levels: { music: -6 } });
    expect(f2a.json.lanes).toEqual({ music: "bed-f2a", sfx: "sfx-f2a" });
    expect(f2a.json.levels).toEqual({ music: -6 });
    // F3A hears nothing until it picks, whatever F2A has.
    const empty = await call("GET", "/api/picks?video=f3a");
    expect(empty.json.lanes).toEqual({});
    expect(empty.json.levels).toEqual({});
    const f3a = await call("PUT", "/api/picks", { video: "f3a", lanes: { music: "bed-f3a" }, levels: { sfx: -3 } });
    expect(f3a.json.lanes).toEqual({ music: "bed-f3a" });
    // Each film still has its own.
    expect((await call("GET", "/api/picks?video=f2a")).json.lanes).toEqual({ music: "bed-f2a", sfx: "sfx-f2a" });
    expect((await call("GET", "/api/picks?video=f2a")).json.levels).toEqual({ music: -6 });
    // A clear touches only its film, and the project-wide set is never written.
    await call("PUT", "/api/picks", { video: "f3a", lanes: { music: null } });
    expect((await call("GET", "/api/picks?video=f2a")).json.lanes.music).toBe("bed-f2a");
    const saved = await store.read("picks");
    expect(saved.lanes).toEqual({});
    expect(saved.videos.f3a.lanes).toEqual({});
  });

  it("a variant names the film it is for, and an unknown film is refused", async () => {
    const { call, root, store } = await setup();
    await call("POST", "/api/versions", { video: "f2a Ten colours", file: `${root}/renders/f2a.mp4` });
    await call("POST", "/api/versions", { video: "f3a One phone", file: `${root}/renders/f3a.mp4` });
    const a = await call("POST", "/api/variants", { stage: "sfx", name: "Haptic taps", file: "audio/sfx/f3a.wav", video: "f3a One phone" });
    expect(a.status).toBe(201);
    expect(a.json.variant.videos).toEqual(["f3a-one-phone"]);
    const b = await call("POST", "/api/variants", { stage: "sfx", name: "Shared", file: "audio/sfx/shared.wav", video: ["f2a Ten colours", "f3a-one-phone"] });
    expect(b.json.variant.videos).toEqual(["f2a-ten-colours", "f3a-one-phone"]);
    const bad = await call("POST", "/api/variants", { stage: "sfx", name: "Lost", file: "audio/sfx/lost.wav", video: "f9z" });
    expect(bad.status).toBe(404);
    const saved = await store.read("project");
    expect(saved.lanes[0].variants.map((v) => v.id)).toEqual(["haptic-taps", "shared"]);
  });

  it("puts a variant on films, drops the pick of a film it leaves, and logs it", async () => {
    const { call, root, store } = await setup();
    await call("POST", "/api/versions", { video: "Hero 60s", file: `${root}/renders/a.mp4` });
    await call("POST", "/api/versions", { video: "Teaser 15s", file: `${root}/renders/b.mp4` });
    await call("POST", "/api/variants", { stage: "music", name: "Deep house", file: "audio/music/n.wav", video: "Hero 60s" });
    await call("PUT", "/api/picks", { video: "hero-60s", lanes: { music: "deep-house" } });
    const both = await call("PUT", "/api/variants/music/deep-house/films", { videos: ["Hero 60s", "Teaser 15s"] });
    expect(both.status).toBe(200);
    expect(both.json.variant.videos).toEqual(["hero-60s", "teaser-15s"]);
    expect((await store.read("picks")).videos["hero-60s"].lanes.music).toBe("deep-house");
    await call("PUT", "/api/variants/music/deep-house/films", { videos: ["teaser-15s"] });
    expect((await store.read("picks")).videos["hero-60s"].lanes.music).toBeUndefined();
    // §27.6: and it is no longer that film's bed in use.
    expect((await call("GET", "/api/picks?video=hero-60s")).json.use.music).toBeUndefined();
    expect((await store.read("picks")).videos["hero-60s"].use?.music).toBeUndefined();
    const log = (await call("GET", "/api/log")).json;
    expect(JSON.stringify(log)).toMatch(/Deep house.{0,4} on Teaser 15s/);
    expect((await call("PUT", "/api/variants/music/nope/films", { videos: [] })).status).toBe(404);
    expect((await call("PUT", "/api/variants/music/deep-house/films", { videos: ["f9z"] })).status).toBe(404);
  });

  it("a variant's description is stored as meta.description, merged with meta, and wins over meta's own", async () => {
    const { call } = await setup();
    const a = await call("POST", "/api/variants", { stage: "voice", name: "Gerald", file: "audio/g.wav", round: "Round 1", description: "Warmer, slower intro" });
    expect(a.status).toBe(201);
    expect(a.json.variant.meta).toEqual({ description: "Warmer, slower intro" });
    const b = await call("POST", "/api/variants", { stage: "music", name: "Bed", file: "audio/b.wav", meta: { bpm: 120, description: "old" }, description: "New" });
    expect(b.json.variant.meta).toEqual({ bpm: 120, description: "New" });
    const c = await call("POST", "/api/variants", { stage: "music", name: "Bed 2", file: "audio/b2.wav", meta: { description: "Kept" } });
    expect(c.json.variant.meta).toEqual({ description: "Kept" });
    expect((await call("POST", "/api/variants", { stage: "music", name: "Bed 3", file: "audio/b3.wav", description: "x".repeat(201) })).status).toBe(400);
  });

  it("a round name is capped at 64 characters, so its lane id always fits", async () => {
    const { call } = await setup();
    const ok = await call("POST", "/api/variants", { stage: "voice", name: "Gerald", file: "audio/g.wav", round: "R".repeat(64) });
    expect(ok.status).toBe(201);
    const long = await call("POST", "/api/variants", { stage: "voice", name: "Jane", file: "audio/j.wav", round: "R".repeat(65) });
    expect(long.status).toBe(400);
    expect(JSON.stringify(long.json)).toContain("round");
    // A name that grows when slugged (ligatures) still gets a lane id that fits.
    const lig = await call("POST", "/api/variants", { stage: "voice", name: "Louise", file: "audio/l.wav", round: "\uFB03".repeat(64) });
    expect(lig.status).toBe(201);
    expect(lig.json.lane.id.length).toBeLessThanOrEqual(64);
    const lane = await call("POST", "/api/variants", { stage: "music", name: "Bed", file: "audio/b.wav", lane: "m".repeat(90) });
    expect(lane.status).toBe(201);
    expect(lane.json.lane.id.length).toBeLessThanOrEqual(64);
  });

  it("picks: null clears a lane or section pick, and leaves the rest", async () => {
    const { call, store } = await setup();
    await call("PUT", "/api/picks", { lanes: { music: "deep-house", sfx: "pass-a", voice: "warm" }, sections: { s1: "t1", s2: "t3" } });
    const cleared = await call("PUT", "/api/picks", { lanes: { music: null, voice: null }, sections: { s2: null } });
    expect(cleared.status).toBe(200);
    expect(cleared.json.lanes).toEqual({ sfx: "pass-a" });
    expect(cleared.json.sections).toEqual({ s1: "t1" });
    // Cleared keys are gone from disk, not saved as null: picks.json stays a map of strings.
    const saved = await store.read("picks");
    expect(saved.lanes).toEqual({ sfx: "pass-a" });
    expect(Object.keys(saved.sections)).toEqual(["s1"]);
    // Clearing what isn't picked is a no-op, and a set and a clear can share one request.
    const mixed = await call("PUT", "/api/picks", { lanes: { music: null, sfx: "pass-b" }, sections: { s9: null } });
    expect(mixed.json.lanes).toEqual({ sfx: "pass-b" });
    expect(mixed.json.sections).toEqual({ s1: "t1" });
    // Anything other than a string or null is still refused.
    expect((await call("PUT", "/api/picks", { lanes: { music: 3 } })).status).toBe(400);
    expect((await call("PUT", "/api/picks", { sections: { s1: false } })).status).toBe(400);
  });

  it("picks: levels (§19.6) are set, range/step-checked, and null resets to 0", async () => {
    const { call, store } = await setup();
    const set = await call("PUT", "/api/picks", { levels: { music: -14 } });
    expect(set.status).toBe(200);
    expect(set.json.levels).toEqual({ music: -14 });
    // Out of range, and off the 0.5 dB step, are both refused -- nothing is saved either time.
    expect((await call("PUT", "/api/picks", { levels: { music: -30 } })).status).toBe(400);
    expect((await call("PUT", "/api/picks", { levels: { music: -13.3 } })).status).toBe(400);
    expect((await call("PUT", "/api/picks", { levels: { voice: 12.5 } })).status).toBe(400);
    const unchanged = await store.read("picks");
    expect(unchanged.levels).toEqual({ music: -14 });
    // Other lanes, and a set and a clear sharing one request.
    const more = await call("PUT", "/api/picks", { levels: { voice: 12, sfx: null, music: -24 } });
    expect(more.json.levels).toEqual({ voice: 12, music: -24 });
    // null resets to 0, which means the key is gone from disk -- same rule as lanes/sections.
    const cleared = await call("PUT", "/api/picks", { levels: { music: null } });
    expect(cleared.json.levels).toEqual({ voice: 12 });
    const saved = await store.read("picks");
    expect(Object.keys(saved.levels)).toEqual(["voice"]);
  });

  it("batches: send the tab's open notes once, then 409 when nothing is left", async () => {
    const { call } = await setup();
    const n = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" })).json.note;
    const b = await call("POST", "/api/batches", { stage: "picture" });
    expect(b.status).toBe(201);
    expect(b.json.batch).toMatchObject({ id: "b_1", noteIds: [n.id] });
    expect((await call("POST", "/api/batches", { stage: "picture" })).status).toBe(409);
    const latest = await call("GET", "/api/batches/latest");
    expect(latest.json.batch.id).toBe("b_1");
    expect(latest.json.notes[0].batch).toBe("b_1");
    expect((await call("GET", "/api/batches/b_9")).status).toBe(404);
  });

  it("every note it hands out carries its state, an agent can list by state, and the file never stores one", async () => {
    const { call, store } = await setup();
    const a = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" })).json.note;
    expect(a.state).toBe("todo");
    await call("POST", "/api/batches", {});
    const b = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 2, text: "y" })).json.note;
    expect((await call("GET", "/api/batches/latest")).json.notes.map((n: { state: string }) => n.state)).toEqual(["sent"]);
    const ids = async (q: string) => (await call("GET", `/api/notes?${q}`)).json.notes.map((n: { id: string }) => n.id);
    expect(await ids("state=sent")).toEqual([a.id]);
    expect(await ids("state=todo")).toEqual([b.id]);
    expect(await ids("status=todo")).toEqual([a.id, b.id]);
    expect((await call("GET", "/api/notes?state=lost")).status).toBe(400);
    // The agent marks it done, then the user reopens it: it leaves its batch and is to do again.
    expect((await call("POST", "/api/replies", { replies: [{ id: a.id, status: "done" }] })).json.notes[0]).toMatchObject({ state: "done", batch: "b_1" });
    expect((await call("PATCH", `/api/notes/${a.id}`, { status: "todo" })).json.note).toMatchObject({ state: "todo", batch: null });
    expect((await store.read("notes")).notes.some((n) => "state" in n)).toBe(false);
  });

  it("Send to agent with no stage sends every tab's open notes in one batch, and logs it once", async () => {
    const { call } = await setup();
    const a = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" })).json.note;
    const b = (await call("POST", "/api/notes", { stage: "sfx", scope: "whole", text: "y" })).json.note;
    const sent = await call("POST", "/api/batches", {});
    expect(sent.status).toBe(201);
    expect(sent.json.batch).toMatchObject({ stage: null, noteIds: [a.id, b.id] });
    const empty = await call("POST", "/api/batches", {});
    expect(empty.status).toBe(409);
    expect(empty.json).toMatchObject({ error: "empty_batch", message: "Nothing open to send" });
    const log = await call("GET", "/api/log?area=notes");
    expect(log.json.entries[0].text).toBe("2 notes sent from several tabs");
  });

  it("a note sent, marked done and reopened goes in the next batch", async () => {
    const { call } = await setup();
    const n = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" })).json.note;
    expect((await call("POST", "/api/batches", { stage: "picture" })).json.batch.noteIds).toEqual([n.id]);
    await call("POST", "/api/replies", { replies: [{ id: n.id, reply: "Fixed", status: "done" }] });
    await call("PATCH", `/api/notes/${n.id}`, { status: "todo" });
    const again = await call("POST", "/api/batches", { stage: "picture" });
    expect(again.status).toBe(201);
    expect(again.json.batch).toMatchObject({ id: "b_2", noteIds: [n.id] });
  });

  it("two batch requests at once get different ids and split the notes", async () => {
    const { call } = await setup();
    await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" });
    await call("POST", "/api/notes", { stage: "music", scope: "whole", text: "y" });
    const [a, b] = await Promise.all([call("POST", "/api/batches", { stage: "picture" }), call("POST", "/api/batches", { stage: "music" })]);
    expect(new Set([a.json.batch.id, b.json.batch.id]).size).toBe(2);
  });

  describe("a send that fails part way", () => {
    // A send writes two files (batches.json and notes.json). Whichever write fails, a note must
    // never name a batch that doesn't exist: the tab would say "1 to do", Send would answer 409
    // "nothing to send", and the next batch would reuse the id and list one note while two name it.
    async function sendFailingOn(key: "batches" | "notes") {
      const { call, store } = await setup();
      const n = (await call("POST", "/api/notes", { stage: "picture", scope: "point", t: 1, text: "x" })).json.note;
      const real = store.update.bind(store);
      let failing = true;
      Object.assign(store, { update: (k: string, fn: never, rev?: number) => (failing && k === key ? Promise.reject(new Error("disk full")) : real(k as "notes", fn, rev)) });
      const failed = await call("POST", "/api/batches", { stage: "picture" });
      failing = false;
      const everyNoteNamesARealBatch = async () => {
        const [notes, batches] = await Promise.all([store.read("notes"), store.read("batches")]);
        return notes.notes.every((x) => x.batch === null || batches.batches.some((b) => b.id === x.batch));
      };
      return { call, store, n, failed, everyNoteNamesARealBatch };
    }

    it("fails to record the batch: the notes are still unsent, and the retry sends them", async () => {
      const { call, store, n, failed, everyNoteNamesARealBatch } = await sendFailingOn("batches");
      expect(failed.status).toBe(500);
      expect(await everyNoteNamesARealBatch()).toBe(true);
      expect((await store.read("notes")).notes[0].batch).toBeNull();
      const retry = await call("POST", "/api/batches", { stage: "picture" });
      expect(retry.status).toBe(201);
      expect(retry.json.batch).toMatchObject({ id: "b_1", noteIds: [n.id] });
      expect((await call("GET", "/api/batches/b_1")).json.notes.map((x: { id: string }) => x.id)).toEqual([n.id]);
    });

    it("fails to mark the notes: the retry sends them again in a new batch, and the note names that one", async () => {
      const { call, store, n, failed, everyNoteNamesARealBatch } = await sendFailingOn("notes");
      expect(failed.status).toBe(500);
      expect(await everyNoteNamesARealBatch()).toBe(true);
      const retry = await call("POST", "/api/batches", { stage: "picture" });
      expect(retry.status).toBe(201);
      expect(retry.json.batch.noteIds).toEqual([n.id]);
      expect((await store.read("notes")).notes[0].batch).toBe(retry.json.batch.id);
      expect(await everyNoteNamesARealBatch()).toBe(true);
    });
  });

  it("shots: sorts and renumbers", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const r = await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "B", start: 5 }, { name: "A", start: 1.7, tag: "ESTABLISH" }] });
    expect(r.status).toBe(200);
    expect(r.json.version.shots).toEqual([
      { n: 1, name: "A", start: 1.7, tag: "ESTABLISH" },
      { n: 2, name: "B", start: 5, tag: "" },
    ]);
  });

  it("shots: the video in the path can be its display name as well as its id", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero 60s", file: `${root}/renders/hero.mp4` });
    const r = await call("PUT", "/api/videos/Hero%2060s/shots", { shots: [{ name: "A", start: 0 }] });
    expect(r.status).toBe(200);
    expect(r.json.version.shots).toEqual([{ n: 1, name: "A", start: 0, tag: "" }]);
  });

  it("shots: a 201st shot gives 400", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const shots = Array.from({ length: 201 }, (_, i) => ({ name: `S${i}`, start: i }));
    expect((await call("PUT", "/api/videos/hero/shots", { shots })).status).toBe(400);
  });

  it("shots: an 81-character name gives 400", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const r = await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "x".repeat(81), start: 0 }] });
    expect(r.status).toBe(400);
  });

  it("shots: a duplicate start gives 400", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const r = await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "A", start: 1.7 }, { name: "B", start: 1.7 }] });
    expect(r.status).toBe(400);
  });

  it("lock: locks a video at a version, and locking an unknown version gives 404", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const locked = await call("PUT", "/api/videos/hero/lock", { version: "v1" });
    expect(locked.status).toBe(200);
    expect(locked.json.video.lockedVersion).toBe("v1");
    expect((await call("PUT", "/api/videos/hero/lock", { version: "v9" })).status).toBe(404);
  });

  it("adding a cut to a locked video gives 201 with a warning", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    await call("PUT", "/api/videos/hero/lock", { version: "v1" });
    const r = await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero2.mp4` });
    expect(r.status).toBe(201);
    expect(r.json.version.id).toBe("v2");
    expect(r.json.warning).toBe("Picture is locked at v1");
  });

  it("a picture note is stamped with the shot it falls in, ignoring anything the client sent for shot", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    await call("PUT", "/api/videos/hero/shots", { shots: [{ name: "Title", start: 0 }, { name: "Window rises in", start: 1.7 }] });
    const onShot = await call("POST", "/api/notes", {
      stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.7, text: "x",
      shot: { n: 9, name: "sneaked in" },
    });
    expect(onShot.json.note.shot).toEqual({ n: 2, name: "Window rises in" });
  });

  it("a script note gets shot: null", async () => {
    const { call } = await setup();
    const r = await call("POST", "/api/notes", { stage: "script", scope: "whole", text: "x" });
    expect(r.json.note.shot).toBeNull();
  });

  it("a picture note on a version with no shots gets shot: null", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    const r = await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.7, text: "x" });
    expect(r.json.note.shot).toBeNull();
  });

  it("concurrent requests against a fresh app with no project id cause exactly one write, and agree on the id", async () => {
    const { store } = await tmpProject();
    const app = createApp(store);
    const before = await store.read("project");
    expect(before.id).toBeUndefined();
    const responses = await Promise.all(Array.from({ length: 8 }, () => app.request("/api/health")));
    const ids = await Promise.all(responses.map(async (r) => ((await r.json()) as { id: string }).id));
    expect(new Set(ids).size).toBe(1);
    expect(ProjectIdSchema.safeParse(ids[0]).success).toBe(true);
    const after = await store.read("project");
    expect(after.rev).toBe(before.rev + 1);
    expect(after.id).toBe(ids[0]);
  });
});

describe("GET /api/assets", () => {
  it("lists registered media and filters by kind", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: `${root}/renders/hero.mp4` });
    await call("POST", "/api/variants", { stage: "music", name: "Deep house", file: "audio/a.wav" });
    const all = await call("GET", "/api/assets");
    expect(all.status).toBe(200);
    expect(all.json.assets.map((a: any) => a.kind).sort()).toEqual(["cut", "music"]);
    const cuts = await call("GET", "/api/assets?kind=cut");
    expect(cuts.json.assets).toHaveLength(1);
    expect(cuts.json.assets[0]).toMatchObject({ kind: "cut", video: "hero", version: "v1" });
  });

  it("reports a cut whose file is gone from disk as missing", async () => {
    const { call } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/gone.mp4" });
    const r = await call("GET", "/api/assets");
    expect(r.json.assets[0]).toMatchObject({ missing: true, size: null, modified: null });
  });
});

describe("POST /api/reveal", () => {
  async function withRevealer() {
    const revealed: string[] = [];
    const fake = async (abs: string) => { revealed.push(abs); };
    const { store, root } = await tmpProject("reveal");
    const app = createApp(store, { reveal: fake });
    const call = async (method: string, path: string, json?: unknown) => {
      const res = await app.request(path, {
        method,
        headers: json === undefined ? {} : { "content-type": "application/json" },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(join(root, "renders", "hero.mp4"), "x");
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    return { call, root, revealed };
  }

  it("calls the revealer with the asset's absolute path for a listed asset", async () => {
    const { call, root, revealed } = await withRevealer();
    const r = await call("POST", "/api/reveal", { path: "renders/hero.mp4" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect(revealed).toEqual([join(root, "renders", "hero.mp4")]);
  });

  it("404s on traversal, an absolute path, an unregistered path and a path that only looks safe, never calling the revealer", async () => {
    const { call, revealed } = await withRevealer();
    const bad = ["../../etc/passwd", "/etc/passwd", "renders/not-registered.mp4", "screenshots/../.rushes/notes.json"];
    for (const path of bad) {
      expect((await call("POST", "/api/reveal", { path })).status).toBe(404);
    }
    expect(revealed).toEqual([]);
  });

  it("404s for a registered file that's missing from disk, without calling the revealer", async () => {
    const { call, revealed } = await withRevealer();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/missing-take.mp4" });
    const r = await call("POST", "/api/reveal", { path: "renders/missing-take.mp4" });
    expect(r.status).toBe(404);
    expect(revealed).toEqual([]);
  });

  it("{ project: true } reveals the project root, with no listed-path check", async () => {
    const { call, root, revealed } = await withRevealer();
    const r = await call("POST", "/api/reveal", { project: true });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect(revealed).toEqual([root]);
  });
});

describe("POST /api/open", () => {
  async function withOpener() {
    const opened: string[] = [];
    const fake = async (abs: string) => { opened.push(abs); };
    const { store, root, call: baseCall } = await setup({ open: fake });
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(join(root, "renders", "hero.mp4"), "x");
    await writeFile(join(root, "brief.md"), "# brief");
    await baseCall("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    await baseCall("POST", "/api/files", { kind: "edit", file: "evil.command", name: "evil" });
    return { call: baseCall, root, store, opened };
  }

  it("calls the opener with a listed .md's absolute path", async () => {
    const { call, root, opened } = await withOpener();
    const r = await call("POST", "/api/open", { path: "brief.md" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect(opened).toEqual([join(root, "brief.md")]);
  });

  it("returns 415 unsafe_type for a registered but unsafe extension, and never calls the opener (no stat needed: evil.command doesn't exist on disk)", async () => {
    const { call, opened } = await withOpener();
    const r = await call("POST", "/api/open", { path: "evil.command" });
    expect(r.status).toBe(415);
    expect(r.json).toMatchObject({ error: "unsafe_type" });
    expect(opened).toEqual([]);
  });

  it("returns 404 for an unlisted .md, never calling the opener", async () => {
    const { call, opened } = await withOpener();
    const r = await call("POST", "/api/open", { path: "unlisted.md" });
    expect(r.status).toBe(404);
    expect(opened).toEqual([]);
  });

  it("returns 404 for a listed, safe path that's missing from disk", async () => {
    const { call, opened } = await withOpener();
    const added = await call("POST", "/api/files", { kind: "doc", file: "gone.md" });
    const r = await call("POST", "/api/open", { path: added.json.file });
    expect(r.status).toBe(404);
    expect(opened).toEqual([]);
  });

  it("refuses a registered .svg with 415, never calling the opener", async () => {
    const { call, root, opened } = await withOpener();
    await writeFile(join(root, "icon.svg"), "<svg></svg>");
    await call("POST", "/api/files", { kind: "image", file: "icon.svg" });
    const r = await call("POST", "/api/open", { path: "icon.svg" });
    expect(r.status).toBe(415);
    expect(r.json).toMatchObject({ error: "unsafe_type" });
    expect(opened).toEqual([]);
  });

  it("refuses a registered file that's a symlink to a directory, never calling the opener", async () => {
    const { call, root, opened } = await withOpener();
    await mkdir(join(root, "bundle.app"), { recursive: true });
    await symlink(join(root, "bundle.app"), join(root, "brief2.md"));
    await call("POST", "/api/files", { kind: "doc", file: "brief2.md" });
    const r = await call("POST", "/api/open", { path: "brief2.md" });
    expect(r.status).toBe(415);
    expect(r.json).toMatchObject({ error: "unsafe_type" });
    expect(opened).toEqual([]);
  });

  it("refuses a registered file that's a symlink to a regular, safe file -- no links at all", async () => {
    const { call, root, opened } = await withOpener();
    await writeFile(join(root, "real.md"), "# real");
    await symlink(join(root, "real.md"), join(root, "linked.md"));
    await call("POST", "/api/files", { kind: "doc", file: "linked.md" });
    const r = await call("POST", "/api/open", { path: "linked.md" });
    expect(r.status).toBe(415);
    expect(r.json).toMatchObject({ error: "unsafe_type" });
    expect(opened).toEqual([]);
  });

  it("refuses a registered real directory whose name merely ends in .md", async () => {
    const { call, root, opened } = await withOpener();
    await mkdir(join(root, "x.md"), { recursive: true });
    await call("POST", "/api/files", { kind: "doc", file: "x.md" });
    const r = await call("POST", "/api/open", { path: "x.md" });
    expect(r.status).toBe(415);
    expect(r.json).toMatchObject({ error: "unsafe_type" });
    expect(opened).toEqual([]);
  });

  it("refuses a registered, safe-extension file with any execute bit set (M6)", async () => {
    const { call, root, opened } = await withOpener();
    await writeFile(join(root, "runnable.md"), "# not actually safe");
    await chmod(join(root, "runnable.md"), 0o755);
    await call("POST", "/api/files", { kind: "doc", file: "runnable.md" });
    const r = await call("POST", "/api/open", { path: "runnable.md" });
    if (process.platform === "win32") {
      // No execute bit to check on Windows -- the mode check is skipped there.
      expect(r.status).toBe(200);
      expect(opened).toEqual([join(root, "runnable.md")]);
    } else {
      expect(r.status).toBe(415);
      expect(r.json).toMatchObject({ error: "unsafe_type" });
      expect(opened).toEqual([]);
    }
  });

  it("still opens a registered, safe-extension file with no execute bit set", async () => {
    const { call, root, opened } = await withOpener();
    await writeFile(join(root, "readable.md"), "# fine");
    await chmod(join(root, "readable.md"), 0o644);
    await call("POST", "/api/files", { kind: "doc", file: "readable.md" });
    const r = await call("POST", "/api/open", { path: "readable.md" });
    expect(r.status).toBe(200);
    expect(opened).toEqual([join(root, "readable.md")]);
  });
});

describe("GET /media?download=1", () => {
  async function withFile(name: string) {
    const { call, root, store } = await setup();
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(join(root, "renders", name), "x");
    await call("POST", "/api/versions", { video: "Hero", file: `renders/${name}` });
    return { call, store };
  }

  it("adds Content-Disposition with an ASCII fallback and a UTF-8 percent-encoded name", async () => {
    const { call } = await withFile("clip with spaces.mp4");
    const r = await call("GET", "/media?path=renders%2Fclip%20with%20spaces.mp4&download=1");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe(
      `attachment; filename="clip with spaces.mp4"; filename*=UTF-8''${encodeURIComponent("clip with spaces.mp4")}`,
    );
  });

  // Windows refuses < > " \ in file names, which this test needs on disk.
  it.skipIf(process.platform === "win32")("replaces non-ASCII characters, quotes and backslashes in the ASCII fallback with _", async () => {
    // café "clip"\.mp4 -- é, both quotes and the backslash each become _ in the fallback only.
    const name = 'café "clip"\\.mp4';
    const { call } = await withFile(name);
    const r = await call("GET", `/media?path=${encodeURIComponent(`renders/${name}`)}&download=1`);
    expect(r.status).toBe(200);
    const disposition = r.headers.get("content-disposition")!;
    expect(disposition).toContain('filename="caf_ _clip__.mp4"');
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`);
  });

  it("doesn't add Content-Disposition without download=1", async () => {
    const { call } = await withFile("clip.mp4");
    const r = await call("GET", "/media?path=renders%2Fclip.mp4");
    expect(r.headers.get("content-disposition")).toBeNull();
  });

  it("a file name containing a newline still gets a clean header instead of a 500 (Headers.set would otherwise throw)", async () => {
    const name = "evil\nfile.mp4";
    let s: Awaited<ReturnType<typeof withFile>>;
    try {
      s = await withFile(name);
    } catch {
      // Some filesystems refuse a newline in a file name: fall back to checking contentDisposition
      // itself, which is exercised directly in test/server/files.test.ts.
      return;
    }
    const r = await s.call("GET", `/media?path=${encodeURIComponent(`renders/${name}`)}&download=1`);
    expect(r.status).toBe(200);
    const disposition = r.headers.get("content-disposition")!;
    expect(disposition).not.toContain("\n");
    expect(disposition).toContain('filename="evil_file.mp4"');
  });
});

describe("POST /api/files", () => {
  it("registers a file and it appears in /api/assets under its kind", async () => {
    const { call } = await setup();
    const r = await call("POST", "/api/files", { kind: "doc", file: "brief.md", name: "Creative brief", note: "v2" });
    expect(r.status).toBe(201);
    // The manifest entry itself still keeps the display name the caller gave it.
    expect(r.json).toMatchObject({ kind: "doc", file: "brief.md", name: "Creative brief", note: "v2", video: null });
    // But the asset served to the dashboard keeps `name` as the file's own basename -- Save-as,
    // Open and the extension checks all read it -- and carries the display name in `label` (I2).
    const assets = await call("GET", "/api/assets?kind=doc");
    expect(assets.json.assets).toMatchObject([{ path: "brief.md", name: "brief.md", label: "Creative brief", note: "v2" }]);
  });

  it("resolves video by name and rejects an unknown one", async () => {
    const { call } = await setup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    const ok = await call("POST", "/api/files", { kind: "delivery", file: "exports/hero.mov", video: "Hero" });
    expect(ok.json.video).toBe("hero");
    const bad = await call("POST", "/api/files", { kind: "delivery", file: "exports/x.mov", video: "nope" });
    expect(bad.status).toBe(404);
  });
});

describe("POST /api/exports/notes", () => {
  it("writes exports/<slug>-notes-<date>.md and the file then appears under kind export", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/notes", { stage: "mix", scope: "whole", text: "Loudness check" });
    const r = await call("POST", "/api/exports/notes", {});
    expect(r.status).toBe(201);
    expect(r.json.path).toMatch(/^exports\/spring-launch-notes-\d{4}-\d{2}-\d{2}\.md$/);
    const written = await readFile(join(root, r.json.path), "utf8");
    expect(written).toContain("# spring-launch — notes");
    expect(written).toContain("Loudness check");
    const assets = await call("GET", "/api/assets?kind=export");
    expect(assets.json.assets.map((a: { path: string }) => a.path)).toContain(r.json.path);
  });

  it("exporting again the same day overwrites the file rather than leaving two", async () => {
    const { call, root } = await setup();
    await call("POST", "/api/exports/notes", {});
    const second = await call("POST", "/api/exports/notes", {});
    const { readdir } = await import("node:fs/promises");
    const names = (await readdir(join(root, "exports"))).filter((n) => n.endsWith(".md"));
    // §22.7 (R17): the change log written beside the notes is replaced the same way.
    expect(names.sort()).toEqual([basename(second.json.path), basename(second.json.changeLog)].sort());
  });

  it("two concurrent exports in the same process don't race each other's temp file (M1)", async () => {
    const { call, root } = await setup();
    // Same pid for both, since they're the same test process -- only a random temp name tells
    // them apart. Both must still succeed and leave one valid file.
    const [a, b] = await Promise.all([call("POST", "/api/exports/notes", {}), call("POST", "/api/exports/notes", {})]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const written = await readFile(join(root, a.json.path), "utf8");
    expect(written).toContain("notes");
  });
});

describe("POST /api/mix/loudness (§17.6)", () => {
  const EBUR128 = "  Integrated loudness:\n    I:         -20.0 LUFS\n\n  True peak:\n    Peak:      -6.0 dBFS\n";

  async function withVariant(run: LoudnessRunner, opts: Partial<AppOptions> = {}) {
    const { call, root } = await setup({ loudnessRunner: run, ...opts });
    await mkdir(join(root, "audio"), { recursive: true });
    await writeFile(join(root, "audio", "a.wav"), "not real audio");
    await call("POST", "/api/variants", { stage: "music", name: "Deep house", file: "audio/a.wav" });
    // Only picked variants are measured, as only they play on Mix (I2).
    await call("PUT", "/api/picks", { lanes: { music: "deep-house" } });
    return { call };
  }

  it("measures nothing on a lane with nothing picked, as Mix plays nothing there (I2)", async () => {
    const calls: string[][] = [];
    const run: LoudnessRunner = async (args) => {
      calls.push(args);
      return args[0] === "-version" ? { code: 0, stderr: "" } : { code: 0, stderr: EBUR128 };
    };
    const { call } = await withVariant(run);
    await call("PUT", "/api/picks", { lanes: { music: null } });
    const r = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(r.json).toEqual({ available: true, integrated: null, truePeak: null, musicUnderVo: null, silent: false });
    expect(calls.filter((a) => a[0] !== "-version")).toEqual([]);
  });

  it("returns the measured loudness, available: true", async () => {
    const run: LoudnessRunner = async (args) => (args[0] === "-version" ? { code: 0, stderr: "" } : { code: 0, stderr: EBUR128 });
    const { call } = await withVariant(run);
    const r = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ available: true, integrated: -20, truePeak: -6, musicUnderVo: null, silent: false });
  });

  it("applies the lane's saved level before measuring (§19.6)", async () => {
    const calls: string[][] = [];
    const run: LoudnessRunner = async (args) => {
      calls.push(args);
      return args[0] === "-version" ? { code: 0, stderr: "" } : { code: 0, stderr: EBUR128 };
    };
    const { call } = await withVariant(run);
    await call("PUT", "/api/picks", { levels: { music: -14 } });
    await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    const filter = calls.find((a) => a[0] !== "-version")!;
    expect(filter.join(" ")).toContain("volume=-14dB");
  });

  it("caches: the runner isn't called again for a second, identical request", async () => {
    let calls = 0;
    const run: LoudnessRunner = async (args) => {
      calls++;
      return args[0] === "-version" ? { code: 0, stderr: "" } : { code: 0, stderr: EBUR128 };
    };
    const { call } = await withVariant(run);
    await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    const callsAfterFirst = calls;
    const second = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(second.json).toEqual({ available: true, integrated: -20, truePeak: -6, musicUnderVo: null, silent: false });
    expect(calls).toBe(callsAfterFirst);
  });

  it("returns { available: false } when ffmpeg is missing", async () => {
    const run: LoudnessRunner = async () => ({ code: 1, stderr: "ffmpeg: command not found" });
    const { call } = await withVariant(run);
    const r = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ available: false });
  });

  it("returns silence as null + silent: true, not a bare -Infinity (I1)", async () => {
    const silentSummary = "  Integrated loudness:\n    I:         -inf LUFS\n\n  True peak:\n    Peak:       -inf dBFS\n";
    const run: LoudnessRunner = async (args) => (args[0] === "-version" ? { code: 0, stderr: "" } : { code: 0, stderr: silentSummary });
    const { call } = await withVariant(run);
    const r = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ available: true, integrated: null, truePeak: null, musicUnderVo: null, silent: true });
  });

  it("returns 504 and aborts the runner's signal when a run hangs past the timeout (C1)", async () => {
    let aborted = false;
    const run: LoudnessRunner = (args, signal) => {
      if (args[0] === "-version") return Promise.resolve({ code: 0, stderr: "" });
      return new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          setTimeout(() => resolve({ code: 137, stderr: "" }), 0);
        });
      });
    };
    const { call } = await withVariant(run, { loudnessTimeoutMs: 50 });
    const r = await call("POST", "/api/mix/loudness", { lanes: ["music"] });
    expect(r.status).toBe(504);
    expect(r.json).toMatchObject({ error: "loudness_timeout" });
    expect(aborted).toBe(true);
  });
});

// ---- §19.5 proxies: routes, state, settings and the frame endpoint ----

const hasBin = (bin: string) => {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const HAS_FFMPEG = hasBin("ffmpeg") && hasBin("ffprobe");

const PRORES_4K: Probe = { duration: 2, fps: 25, codec: "prores", width: 3840, height: 2160, pixFmt: "yuv422p10le" };
const H264_1080: Probe = { duration: 2, fps: 25, codec: "h264", width: 1920, height: 1080, pixFmt: "yuv420p" };

/**
 * A stand-in ffmpeg that writes its output and then waits for `hold` (or a kill). An encode's last
 * argument is the .mp4 it writes; a frame extraction's is `pipe:1`, so it answers with a PNG on
 * stdout instead, and never writes a file of that name into the working directory.
 */
function holdingRunner(hold: Promise<void> = Promise.resolve(), started?: () => void): FfmpegRunner {
  return async (args, o = {}) => {
    if (args[0] === "-version") return { code: 0, stderr: "" };
    const out = args[args.length - 1];
    if (!out.endsWith(".mp4")) {
      o.onStdout?.(Buffer.from(PNG_1PX, "base64"));
      return { code: 0, stderr: "" };
    }
    await writeFile(out, "proxy bytes");
    started?.();
    o.onStdout?.(Buffer.from("out_time_us=1000000\n"));
    const killed = await Promise.race([
      hold.then(() => false),
      new Promise<boolean>((res) => o.signal?.addEventListener("abort", () => res(true))),
    ]);
    return { code: killed ? 255 : 0, stderr: "" };
  };
}

async function proxySetup(opts: { hold?: Promise<void>; started?: () => void; available?: boolean; probe?: (abs: string) => Promise<Probe> } = {}) {
  const { root, store } = await tmpProject("spring-launch");
  const jobs = new ProxyJobs(store, {
    run: holdingRunner(opts.hold, opts.started),
    probe: opts.probe ?? (async (abs) => (/_proxy(-\w+)?\.mp4$/.test(abs) ? H264_1080 : PRORES_4K)),
    available: async () => opts.available ?? true,
  });
  const ctx = await setupWith(store, { proxyJobs: jobs });
  await mkdir(join(root, "renders"), { recursive: true });
  await writeFile(join(root, "renders", "hero.mov"), "original");
  return { ...ctx, root, store, jobs };
}

async function setupWith(store: Store, opts: AppOptions) {
  const app = createApp(store, opts);
  const call = async (method: string, path: string, json?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: json === undefined ? undefined : { "content-type": "application/json" },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, json: parsed, headers: res.headers };
  };
  return { app, call };
}

describe("proxies (§19.5)", () => {
  it("POST …/proxy starts one job per cut: 202, then 200 joining it (Review Focus 2)", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ hold: hold.promise });
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    const first = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(first.status).toBe(202);
    expect(first.json.job).toMatchObject({ video: "hero", version: "v1", state: "running", pct: 0, id: expect.any(String) });
    const second = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(second.status).toBe(200);
    expect(second.json.job.id).toBe(first.json.job.id);
    hold.open();
    expect((await jobs.wait(first.json.job.id)).state).toBe("done");
  });

  it("the finished proxy is recorded on the version and served by /media", async () => {
    const { call, jobs, store } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    const { json } = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    await jobs.wait(json.job.id);
    const v = (await store.read("project")).videos[0].versions[0];
    expect(v.proxies["1080l"]).toMatchObject({ file: "proxies/hero_v1_proxy-1080l.mp4", width: 1920, height: 1080, bytes: "proxy bytes".length, createdAt: expect.any(String) });
    const media = await call("GET", "/media?path=proxies%2Fhero_v1_proxy-1080l.mp4");
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("video/mp4");
  });

  it("404s for an unknown film or cut", async () => {
    const { call } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect((await call("POST", "/api/videos/nope/versions/v1/proxy", {})).status).toBe(404);
    expect((await call("POST", "/api/videos/hero/versions/v9/proxy", {})).status).toBe(404);
    expect((await call("GET", "/api/videos/hero/versions/v9/frame?t=0")).status).toBe(404);
  });

  it("DELETE /api/proxy-jobs/:job cancels it; an unknown job is 404", async () => {
    const started = gateOpen();
    const { call, root, jobs } = await proxySetup({ hold: new Promise(() => undefined), started: started.open });
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    const { json } = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    // Until the fake ffmpeg has written its partial file; if the job ends first, this says why.
    await encodeStarted(started.promise, jobs.wait(json.job.id));
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"))).toBe(true);
    const r = await call("DELETE", `/api/proxy-jobs/${json.job.id}`, {});
    expect(r.status).toBe(200);
    expect(r.json.job).toMatchObject({ id: json.job.id, state: "cancelled" });
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.partial.mp4"))).toBe(false);
    expect((await call("DELETE", `/api/proxy-jobs/${json.job.id}`, {})).status).toBe(404);
  });

  it("DELETE …/proxy removes the file and the record, never the original", async () => {
    const { call, jobs, store, root } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    const { json } = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    await jobs.wait(json.job.id);
    const r = await call("DELETE", "/api/videos/hero/versions/v1/proxy", {});
    expect(r.status).toBe(200);
    expect(r.json.version).toMatchObject({ id: "v1", proxies: {} });
    expect((await store.read("project")).videos[0].versions[0].proxies).toEqual({});
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(false);
    expect(existsSync(join(root, "renders", "hero.mov"))).toBe(true);
    expect((await call("DELETE", "/api/videos/hero/versions/v1/proxy", {})).status).toBe(404);
  });

  it("PUT /api/project/settings saves alwaysProxy and proxyPresets (autoProxy and proxyPreset are old names); anything else is 400", async () => {
    const { call, store } = await proxySetup();
    expect((await store.read("project")).alwaysProxy).toBe(false);
    expect((await store.read("project")).proxyPresets).toEqual(["1080l"]);
    const r = await call("PUT", "/api/project/settings", { alwaysProxy: true });
    expect(r).toMatchObject({ status: 200, json: { alwaysProxy: true, proxyPresets: ["1080l"] } });
    expect((await store.read("project")).alwaysProxy).toBe(true);
    expect((await call("PUT", "/api/project/settings", { autoProxy: false })).json).toMatchObject({ alwaysProxy: false });
    expect((await call("PUT", "/api/project/settings", { proxyPreset: "720h" })).json).toMatchObject({ proxyPresets: ["720h"] });
    expect((await call("PUT", "/api/project/settings", { proxyPresets: ["720l", "1080h", "720l"] })).json).toMatchObject({ proxyPresets: ["1080h", "720l"] });
    expect((await call("PUT", "/api/project/settings", { proxyPresets: ["4k"] })).status).toBe(400);
    expect((await call("PUT", "/api/project/settings", { autoProxy: "yes" })).status).toBe(400);
    expect((await call("PUT", "/api/project/settings", { proxyPreset: "4k" })).status).toBe(400);
    expect((await call("PUT", "/api/project/settings", {})).status).toBe(400);
    expect((await call("PUT", "/api/project/settings", { alwaysProxy: true, fps: 12 })).status).toBe(400);
  });

  it("adding a cut that needs one says so; with alwaysProxy on, its job starts at once", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ hold: hold.promise });
    const off = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(off.status).toBe(201);
    expect(off.json).toMatchObject({ proxySuggested: true, proxyReason: "It's a 4K ProRes file, which browsers struggle with" });
    expect(off.json.proxyJobs).toBeUndefined();
    expect(jobs.list()).toEqual([]);

    await call("PUT", "/api/project/settings", { alwaysProxy: true });
    // Turning it on queued the latest cut (v1); the new v2 replaces it as the latest but v1's job goes on.
    const on = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(on.json).toMatchObject({ proxySuggested: true, proxyJobs: [{ video: "hero", version: "v2", preset: "1080l" }] });
    expect(jobs.list()).toEqual(expect.arrayContaining([expect.objectContaining({ video: "hero", version: "v2" })]));
    hold.open();
    await jobs.wait(on.json.proxyJobs[0].id);
  });

  it("§36.5: a cut that plays fine gets no suggestion, but with alwaysProxy on it still gets a proxy", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ probe: async () => H264_1080, hold: hold.promise });
    const off = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(off.json.proxySuggested).toBeUndefined();
    expect(off.json.proxyJobs).toBeUndefined();
    await call("PUT", "/api/project/settings", { alwaysProxy: true });
    const r = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(r.json.proxySuggested).toBeUndefined();
    expect(r.json.proxyReason).toBeUndefined();
    expect(r.json.proxyJobs).toEqual([expect.objectContaining({ video: "hero", version: "v2", preset: "1080l" })]);
    hold.open();
    await jobs.wait(r.json.proxyJobs[0].id);
  });

  it("GET /api/state carries proxyNeed per version, probed once per file revision", async () => {
    let probes = 0;
    const { call, root } = await proxySetup({
      probe: async (abs) => {
        probes++;
        return abs.endsWith("hero.mov") ? PRORES_4K : H264_1080;
      },
    });
    await writeFile(join(root, "renders", "small.mp4"), "small");
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    await call("POST", "/api/versions", { video: "Hero", file: "renders/small.mp4" });
    await call("POST", "/api/versions", { video: "Hero", file: "renders/gone.mp4" });
    const before = probes;
    const s1 = await call("GET", "/api/state");
    const s2 = await call("GET", "/api/state");
    expect(probes).toBe(before);
    for (const s of [s1, s2]) {
      expect(s.json.project.videos[0].versions.map((v: any) => v.proxyNeed)).toEqual(["It's a 4K ProRes file, which browsers struggle with", null, null]);
      expect(s.json.proxies).toEqual({ ffmpeg: true, jobs: [], encoder: "libx264" });
    }
    // A new render at the same path is a new revision: probed again, once.
    await writeFile(join(root, "renders", "small.mp4"), "a bigger re-render of the small cut");
    await call("GET", "/api/state");
    await call("GET", "/api/state");
    expect(probes).toBe(before + 1);
  });

  it("without ffmpeg: proxyNeed is null, nothing is suggested, and the routes say no_ffmpeg (501)", async () => {
    const { call } = await proxySetup({ available: false });
    const add = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(add.status).toBe(201);
    expect(add.json.proxySuggested).toBeUndefined();
    const state = await call("GET", "/api/state");
    expect(state.json.project.videos[0].versions[0].proxyNeed).toBeNull();
    expect(state.json.proxies).toEqual({ ffmpeg: false, jobs: [], encoder: null });
    const post = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(post.status).toBe(501);
    expect(post.json).toMatchObject({ error: "no_ffmpeg", message: expect.stringContaining("ffmpeg") });
    const frame = await call("GET", "/api/videos/hero/versions/v1/frame?t=0");
    expect(frame.status).toBe(501);
    expect(frame.json.error).toBe("no_ffmpeg");
  });

  it("the frame endpoint rejects a bad t", async () => {
    const { call } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect((await call("GET", "/api/videos/hero/versions/v1/frame")).status).toBe(400);
    expect((await call("GET", "/api/videos/hero/versions/v1/frame?t=-1")).status).toBe(400);
    expect((await call("GET", "/api/videos/hero/versions/v1/frame?t=abc")).status).toBe(400);
  });

  it("the frame endpoint says when the original is missing", async () => {
    const { call } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/gone.mov" });
    const r = await call("GET", "/api/videos/hero/versions/v1/frame?t=0");
    expect(r.status).toBe(404);
    expect(r.json).toMatchObject({ error: "missing_file", message: "The original file is missing" });
  });

  it("broadcasts progress to every tab as an SSE proxy event", async () => {
    const { root } = await tmpProject();
    await mkdir(join(root, "renders"), { recursive: true });
    await writeFile(join(root, "renders", "hero.mov"), "original");
    const proxy = { run: holdingRunner(), probe: async (abs: string) => (/_proxy(-\w+)?\.mp4$/.test(abs) ? H264_1080 : PRORES_4K), available: async () => true };
    const s = await startServer(root, { port: 0, proxy });
    try {
      const a = await sse(s.url);
      const b = await sse(s.url);
      await a.until("hello");
      await b.until("hello");
      await fetch(`${s.url}/api/versions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ video: "Hero", file: "renders/hero.mov" }) });
      const r = await (await fetch(`${s.url}/api/videos/hero/versions/v1/proxy`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
      for (const tab of [a, b]) {
        const text = await tab.until('"state":"done"');
        expect(text).toContain("event: proxy");
        expect(text).toContain(JSON.stringify({ job: r.job.id, video: "hero", version: "v1", preset: "1080l", pct: 50, state: "running" }));
        expect(text).toContain(JSON.stringify({ job: r.job.id, video: "hero", version: "v1", preset: "1080l", pct: 100, state: "done" }));
        tab.stop();
      }
    } finally {
      await s.close();
    }
  });
});

describe.skipIf(!HAS_FFMPEG)("the frame endpoint, with real ffmpeg", () => {
  /** Width and height from a PNG's IHDR chunk. */
  const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
  /** Frame `n` of `file`, decoded to raw RGB by a select filter: the reference the endpoint must match. */
  const rgbOfFrame = (file: string, n: number) =>
    execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 << 20 });
  const rgbOfPng = (png: Buffer) => execFileSync("ffmpeg", ["-v", "error", "-f", "png_pipe", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png, maxBuffer: 64 << 20 });

  it("returns the original's exact frame as a PNG at the original's size, which saves as a grab", async () => {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"));
    const orig = join(root, "renders", "hero.mov");
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30000/1001:duration=2", "-c:v", "prores_ks", "-profile:v", "1", orig]);
    const { call, app } = await setupWith(store, {});
    const add = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(add.json.version.fps).toBeCloseTo(29.97, 2);

    // t = 0.45 s at 29.97 fps is frame round(13.49) = 13.
    const res = await app.request("/api/videos/hero/versions/v1/frame?t=0.45");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-rushes-frame")).toBe("13");
    const png = Buffer.from(await res.arrayBuffer());
    expect(pngSize(png)).toEqual({ width: 1280, height: 720 });
    expect(rgbOfPng(png).equals(rgbOfFrame(orig, 13))).toBe(true);

    // Past the end lands on the last frame.
    const last = await app.request("/api/videos/hero/versions/v1/frame?t=99");
    expect(last.status).toBe(200);
    const lastFrame = Number(last.headers.get("x-rushes-frame"));
    expect(lastFrame).toBe(59);
    expect(rgbOfPng(Buffer.from(await last.arrayBuffer())).equals(rgbOfFrame(orig, 59))).toBe(true);

    // Picture posts it as the grab.
    const grab = await call("POST", "/api/grabs", { video: "hero", version: "v1", frame: 13, png: png.toString("base64") });
    expect(grab.status).toBe(201);
    expect(grab.json.grab).toMatch(/^screenshots\/hero_v1_00m00\.43s_f13\.png$/);
    expect(pngSize(await readFile(join(root, grab.json.grab)))).toEqual({ width: 1280, height: 720 });
  });
});

describe.skipIf(!HAS_FFMPEG)("§42.2 a Picture note's marked frame, with real ffmpeg", () => {
  const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
  /** The RGB of one pixel of a PNG. */
  const pixel = (png: Buffer, x: number, y: number) => {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-f", "png_pipe", "-i", "-", "-vf", `crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: png });
    return [raw[0], raw[1], raw[2]];
  };
  const until = async (what: string, ok: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timed out waiting for ${what}`);
  };

  it("saves the note's frame with its box outlined, hands the agent its full path, and leaves the note's own grab alone", async () => {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"));
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=640x360:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "renders", "hero.mp4")]);
    const { call } = await setupWith(store, {});
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    const note = (await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, frame: 30, text: "Change this text", box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } })).json.note;
    await until("the marked frame", async () => (await store.read("notes")).notes.find((n) => n.id === note.id)?.markedFrame != null);
    const saved = (await store.read("notes")).notes.find((n) => n.id === note.id)!;
    expect(saved.markedFrame).toBe(`.rushes/frames/${note.id}.png`);
    const png = await readFile(join(root, saved.markedFrame!));
    expect(pngSize(png)).toEqual({ width: 640, height: 360 });
    // The box's left edge (x = 160) is orange; the middle of the box and outside it stay black.
    const [r, g, b] = pixel(png, 160, 180);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(100);
    expect(b).toBeLessThan(110);
    expect(pixel(png, 320, 180)).toEqual([0, 0, 0]);
    expect(pixel(png, 40, 40)).toEqual([0, 0, 0]);

    // The agent's batch carries the full path; the desk's prompt tells it to look.
    const sent = await call("POST", "/api/batches", {});
    const batch = (await call("GET", `/api/batches/${sent.json.batch.id}`)).json;
    expect(batch.notes[0].markedFrame).toBe(join(root, ".rushes", "frames", `${note.id}.png`));
    expect(batch.batch.prompt).toContain("markedFrame");

    // A note with the user's own grab gets none.
    const own = (await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 0.5, frame: 15, text: "Mine", grab: "screenshots/hero_v1_00m00.50s_f15.png" })).json.note;
    await new Promise((r) => setTimeout(r, 400));
    expect((await store.read("notes")).notes.find((n) => n.id === own.id)!.markedFrame).toBeUndefined();
  });

  // Red, 4 Dec 2026: Draw and Point. The agent gets the frame with the drawing or the pin on it, as it does a box.
  it("saves a drawing's strokes and a pin on their notes' frames, and carries the drawing to the agent", async () => {
    const { root, store } = await tmpProject();
    await mkdir(join(root, "renders"));
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=640x360:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "renders", "hero.mp4")]);
    const { call } = await setupWith(store, {});
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    const drawing = { strokes: [[[0.1, 0.5], [0.9, 0.5]]] };
    const drawn = (await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, frame: 30, text: "Follow this line", drawing })).json.note;
    expect(drawn.drawing).toEqual(drawing);
    const pinned = (await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, frame: 30, text: "This spot", pin: { x: 0.25, y: 0.25 } })).json.note;
    const saved = async (id: string) => (await store.read("notes")).notes.find((n) => n.id === id)!;
    await until("both marked frames", async () => (await saved(drawn.id)).markedFrame != null && (await saved(pinned.id)).markedFrame != null);
    // The stroke runs across the middle: orange on it, black off it.
    const line = await readFile(join(root, (await saved(drawn.id)).markedFrame!));
    const [r, g, b] = pixel(line, 320, 180);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(100);
    expect(b).toBeLessThan(110);
    expect(pixel(line, 320, 60)).toEqual([0, 0, 0]);
    // The pin's dot is at a quarter across and down.
    const [pr] = pixel(await readFile(join(root, (await saved(pinned.id)).markedFrame!)), 160, 90);
    expect(pr).toBeGreaterThan(200);
    // A note has one mark: a drawing and a box together are refused.
    expect((await call("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Both", drawing, box: { x: 0, y: 0, w: 0.5, h: 0.5 } })).status).toBe(400);
    const sent = await call("POST", "/api/batches", {});
    const batch = (await call("GET", `/api/batches/${sent.json.batch.id}`)).json;
    expect(batch.notes.find((n: { id: string }) => n.id === drawn.id).drawing).toEqual(drawing);
  });
});

describe("proxies, fix round 1", () => {
  it("GET /api/state never waits on a probe: null at once, then a change when the probe finds a need (ruling B)", async () => {
    let land!: (p: Probe) => void;
    const pending = new Promise<Probe>((r) => (land = r));
    let probes = 0;
    const { call, store, jobs } = await proxySetup({
      probe: (abs) => {
        probes++;
        return abs.endsWith("hero.mov") ? pending : Promise.resolve(H264_1080);
      },
    });
    // Registered by hand, so nothing has probed it yet.
    await store.update("project", (p) => {
      addVersion(p, { video: "Hero", file: "renders/hero.mov", duration: 2, fps: 25 });
    });
    const changes: unknown[] = [];
    store.on("change", (e) => changes.push(e));
    const timeout = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 1000));
    const state = await Promise.race([call("GET", "/api/state"), timeout]);
    expect(state).not.toBe("timeout");
    expect((state as any).json.project.videos[0].versions[0].proxyNeed).toBeNull();
    expect(probes).toBe(1);
    // A second read while it's still probing doesn't start another probe.
    await call("GET", "/api/state");
    expect(probes).toBe(1);
    expect(changes).toEqual([]);

    land(PRORES_4K);
    await jobs.probesIdle();
    expect(changes).toEqual([{ file: "project", rev: (await store.read("project")).rev }]);
    const after = await call("GET", "/api/state");
    expect(after.json.project.videos[0].versions[0].proxyNeed).toBe("It's a 4K ProRes file, which browsers struggle with");
    expect(probes).toBe(1);
  });

  it("a cut whose job failed can be tried again: 202 with a new job id", async () => {
    const { call, jobs } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/gone.mov" });
    const first = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(first.status).toBe(202);
    expect(await jobs.wait(first.json.job.id)).toMatchObject({ state: "failed", reason: "The original file is missing" });
    const again = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(again.status).toBe(202);
    expect(again.json.job.id).not.toBe(first.json.job.id);
    await jobs.wait(again.json.job.id);
  });

  it("/media serves a proxy record only at a proxies/…_proxy.mp4 name", async () => {
    const { call, store, root } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    await mkdir(join(root, "notes"), { recursive: true });
    await writeFile(join(root, "notes", "private.txt"), "not for the browser");
    await store.update("project", (p) => {
      p.videos[0].versions[0].proxies["1080l"] = { file: "notes/private.txt", width: 2, height: 2, bytes: 1, createdAt: "2026-10-04T00:00:00Z" };
    });
    expect((await call("GET", "/media?path=notes%2Fprivate.txt")).status).toBe(404);
  });

  it("/media never follows a symlink planted at a proxy's name", async () => {
    const { call, store, root } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    await mkdir(join(root, "proxies"), { recursive: true });
    await writeFile(join(root, "elsewhere.mp4"), "someone else's file");
    await symlink(join(root, "elsewhere.mp4"), join(root, "proxies", "hero_v1_proxy-1080l.mp4"));
    await store.update("project", (p) => {
      p.videos[0].versions[0].proxies["1080l"] = { file: "proxies/hero_v1_proxy-1080l.mp4", width: 2, height: 2, bytes: 1, createdAt: "2026-10-04T00:00:00Z" };
    });
    expect((await call("GET", "/media?path=proxies%2Fhero_v1_proxy-1080l.mp4")).status).toBe(404);
  });

  it("DELETE …/proxy never deletes a file outside proxies/, even when the record was hand-edited to point there", async () => {
    const { call, store, root } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    await store.update("project", (p) => {
      p.videos[0].versions[0].proxies["1080l"] = { file: "renders/hero.mov", width: 2, height: 2, bytes: 1, createdAt: "2026-10-04T00:00:00Z" };
    });
    const r = await call("DELETE", "/api/videos/hero/versions/v1/proxy", {});
    expect(r.status).toBe(200);
    expect(r.json.version.proxies).toEqual({});
    expect(existsSync(join(root, "renders", "hero.mov"))).toBe(true);
  });

  it("the stand-in ffmpeg answers a frame extraction on stdout and writes no pipe:1 file", async () => {
    const { call, app } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    const res = await app.request("/api/videos/hero/versions/v1/frame?t=0");
    expect(res.status).toBe(200);
    const png = Buffer.from(await res.arrayBuffer());
    expect(png.equals(Buffer.from(PNG_1PX, "base64"))).toBe(true);
    expect(existsSync(join(process.cwd(), "pipe:1"))).toBe(false);
  });

  it("the frame endpoint's t must be a time from 0 to 24 h", async () => {
    const { call } = await proxySetup();
    await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    for (const t of ["", "NaN", "Infinity", "1e9", "86400.5", "-0.1", "abc"]) {
      const r = await call("GET", `/api/videos/hero/versions/v1/frame?t=${encodeURIComponent(t)}`);
      expect([t, r.status]).toEqual([t, 400]);
    }
  });
});

function gateOpen() {
  let open!: () => void;
  const promise = new Promise<void>((res) => (open = res));
  return { promise, open };
}

// Last in the file: nothing above may leave a stray `pipe:1` (a frame extraction's stdout target)
// in the working directory.
describe("after the server tests", () => {
  it("there's no pipe:1 file in the working directory", () => {
    expect(existsSync(join(process.cwd(), "pipe:1"))).toBe(false);
  });
});

/** Waits for every job in `list` that is still queued or running (one already over has left the list). */
async function waitAll(jobs: ProxyJobs, list: { id: string }[]) {
  await Promise.all(list.map((j) => {
    try {
      return jobs.wait(j.id);
    } catch {
      return undefined;
    }
  }));
}

describe("§36 proxies you can choose and switch on", () => {
  /** Adds `n` cuts of Hero (v1..vn) and, when `films`, a second film "Promo" with one cut. */
  async function cuts(call: (m: string, p: string, j?: unknown) => Promise<any>, n: number, films = false) {
    for (let i = 0; i < n; i++) await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    if (films) await call("POST", "/api/versions", { video: "Promo", file: "renders/hero.mov" });
  }

  it("a cut holds one proxy per quality: making another leaves the first, and no body makes every ticked one it lacks (§37.4)", async () => {
    const { call, jobs, store, root } = await proxySetup();
    await cuts(call, 1);
    const a = await call("POST", "/api/videos/hero/versions/v1/proxy", { preset: "720h" });
    expect(a.json.job).toMatchObject({ preset: "720h" });
    expect(a.json.jobs).toHaveLength(1);
    await jobs.wait(a.json.job.id);
    // No body: every ticked quality the cut lacks (here 1080p Low, the default).
    const b = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(b.json.jobs.map((j: { preset: string }) => j.preset)).toEqual(["1080l"]);
    await waitAll(jobs, b.json.jobs);
    const proxies = (await store.read("project")).videos[0].versions[0].proxies;
    expect(proxies["720h"]).toMatchObject({ file: "proxies/hero_v1_proxy-720h.mp4", preset: "720h" });
    expect(proxies["1080l"]).toMatchObject({ file: "proxies/hero_v1_proxy-1080l.mp4", preset: "1080l" });
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-720h.mp4"))).toBe(true);
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
    expect(existsSync(join(root, "renders", "hero.mov"))).toBe(true);
    // Nothing left to make: said, not silently ignored.
    const none = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(none.status).toBe(409);
    expect(none.json.error).toBe("nothing_to_make");
    expect((await call("POST", "/api/videos/hero/versions/v1/proxy", { preset: "4k" })).status).toBe(400);
  });

  it("with two qualities ticked, Make for one cut makes both, best first (§37.4)", async () => {
    const hold = gateOpen();
    const { call, jobs, store } = await proxySetup({ hold: hold.promise });
    await cuts(call, 1);
    expect((await call("PUT", "/api/project/settings", { proxyPresets: ["720l", "1080l"] })).json.proxyPresets).toEqual(["1080l", "720l"]);
    const r = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(r.status).toBe(202);
    expect(r.json.jobs.map((j: { preset: string }) => j.preset)).toEqual(["1080l", "720l"]);
    // Asking again joins both.
    const again = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    expect(again.status).toBe(200);
    expect(again.json.jobs.map((j: { id: string }) => j.id)).toEqual(r.json.jobs.map((j: { id: string }) => j.id));
    hold.open();
    await waitAll(jobs, r.json.jobs);
    expect(Object.keys((await store.read("project")).videos[0].versions[0].proxies).sort()).toEqual(["1080l", "720l"]);
  });

  it("deleting with ?preset= removes that quality only; without it, every proxy of the cut (§37.4)", async () => {
    const { call, jobs, store, root } = await proxySetup();
    await cuts(call, 1);
    await call("PUT", "/api/project/settings", { proxyPresets: ["1080l", "720l"] });
    await waitAll(jobs, (await call("POST", "/api/videos/hero/versions/v1/proxy", {})).json.jobs);
    const one = await call("DELETE", "/api/videos/hero/versions/v1/proxy?preset=720l", {});
    expect(one.status).toBe(200);
    expect(Object.keys((await store.read("project")).videos[0].versions[0].proxies)).toEqual(["1080l"]);
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-720l.mp4"))).toBe(false);
    expect((await call("DELETE", "/api/videos/hero/versions/v1/proxy?preset=720l", {})).status).toBe(404);
    expect((await call("DELETE", "/api/videos/hero/versions/v1/proxy?preset=8k", {})).status).toBe(400);
    expect((await call("DELETE", "/api/videos/hero/versions/v1/proxy", {})).status).toBe(200);
    expect((await store.read("project")).videos[0].versions[0].proxies).toEqual({});
    expect(existsSync(join(root, "renders", "hero.mov"))).toBe(true);
  });

  it("an older §19.5 proxy (no preset) moves under legacy: still served from /media, kept beside new ones, deletable (§37.3)", async () => {
    const { call, jobs, store, root } = await proxySetup();
    await cuts(call, 1);
    await mkdir(join(root, "proxies"), { recursive: true });
    await writeFile(join(root, "proxies", "hero_v1_proxy.mp4"), "old proxy");
    // Written the way §36 stored it: one `proxy` on the version.
    const file = join(root, ".rushes", "project.json");
    const raw = JSON.parse(await readFile(file, "utf8"));
    delete raw.videos[0].versions[0].proxies;
    raw.videos[0].versions[0].proxy = { file: "proxies/hero_v1_proxy.mp4", width: 1920, height: 1080, bytes: 9, createdAt: "2026-11-01T00:00:00.000Z" };
    await writeFile(file, JSON.stringify(raw));
    expect((await store.read("project")).videos[0].versions[0].proxies.legacy?.file).toBe("proxies/hero_v1_proxy.mp4");
    expect((await call("GET", "/media?path=proxies%2Fhero_v1_proxy.mp4")).status).toBe(200);
    const r = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    await waitAll(jobs, r.json.jobs);
    const proxies = (await store.read("project")).videos[0].versions[0].proxies;
    expect(proxies["1080l"]?.file).toBe("proxies/hero_v1_proxy-1080l.mp4");
    expect(proxies.legacy?.file).toBe("proxies/hero_v1_proxy.mp4");
    expect((await call("DELETE", "/api/videos/hero/versions/v1/proxy?preset=legacy", {})).status).toBe(200);
    expect(existsSync(join(root, "proxies", "hero_v1_proxy.mp4"))).toBe(false);
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
  });

  it("§36's proxyPreset and per-version proxy migrate to proxyPresets and proxies, and the old keys go on the next write (§37.3)", async () => {
    const { root, store } = await tmpProject("old36");
    const file = join(root, ".rushes", "project.json");
    const { proxyPresets: _p, ...raw } = JSON.parse(await readFile(file, "utf8"));
    raw.videos = [{ id: "hero", name: "Hero", lockedVersion: null, versions: [
      { id: "v1", file: "renders/hero.mov", duration: 2, fps: 25, addedAt: "2026-11-26T10:00:00.000Z", note: "", label: "", shots: [], width: null, height: null, formats: [],
        proxy: { file: "proxies/hero_v1_proxy-720l.mp4", width: 1280, height: 720, bytes: 5, createdAt: "2026-11-26T10:01:00.000Z", preset: "720l" } },
    ] }];
    await writeFile(file, JSON.stringify({ ...raw, proxyPreset: "720l" }));
    const p = await store.read("project");
    expect(p.proxyPresets).toEqual(["720l"]);
    expect(p.videos[0].versions[0].proxies).toEqual({ "720l": expect.objectContaining({ file: "proxies/hero_v1_proxy-720l.mp4", preset: "720l" }) });
    await store.update("project", (x) => {
      x.name = "old36b";
    });
    const written = JSON.parse(await readFile(file, "utf8"));
    expect(written.proxyPreset).toBeUndefined();
    expect(written.proxyPresets).toEqual(["720l"]);
    expect(written.videos[0].versions[0].proxy).toBeUndefined();
    expect(written.videos[0].versions[0].proxies["720l"].file).toBe("proxies/hero_v1_proxy-720l.mp4");
  });

  it("an empty list of qualities is refused, and §36's one proxyPreset is taken as a one-item list (§37.4)", async () => {
    const { call, store } = await proxySetup();
    const empty = await call("PUT", "/api/project/settings", { proxyPresets: [] });
    expect(empty.status).toBe(400);
    expect(empty.json.error).toBe("no_quality");
    expect((await store.read("project")).proxyPresets).toEqual(["1080l"]);
    expect((await call("PUT", "/api/project/settings", { proxyPreset: "720h" })).json.proxyPresets).toEqual(["720h"]);
  });

  it("an old project's autoProxy: true becomes alwaysProxy on, and the old key goes on the next write", async () => {
    const { root, store } = await tmpProject("old");
    const file = join(root, ".rushes", "project.json");
    // A project.json from before §36: autoProxy, and neither alwaysProxy nor proxyPreset.
    const { alwaysProxy: _a, proxyPresets: _p, ...raw } = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...raw, autoProxy: true }));
    const p = await store.read("project");
    expect(p.alwaysProxy).toBe(true);
    expect(p.proxyPresets).toEqual(["1080l"]);
    expect("autoProxy" in p).toBe(false);
    await store.update("project", (x) => {
      x.name = "old2";
    });
    const written = JSON.parse(await readFile(file, "utf8"));
    expect(written.autoProxy).toBeUndefined();
    expect(written.alwaysProxy).toBe(true);
    // autoProxy: false (or none) leaves the switch off.
    await writeFile(file, JSON.stringify({ ...written, alwaysProxy: undefined, autoProxy: false }));
    expect((await store.read("project")).alwaysProxy).toBe(false);
  });

  it("turning the switch on queues the latest version of each film in play, not older ones or shelved films", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ hold: hold.promise });
    await cuts(call, 3, true);
    await call("POST", "/api/versions", { video: "Shelved one", file: "renders/hero.mov" });
    expect((await call("PUT", "/api/videos/shelved-one/shelve", { shelved: true })).status).toBe(200);
    const r = await call("PUT", "/api/project/settings", { alwaysProxy: true });
    const cutsQueued = r.json.jobs.map((j: { video: string; version: string }) => `${j.video}/${j.version}`).sort();
    expect(cutsQueued).toEqual(["hero/v3", "promo/v1"]);
    // Asking again changes nothing: they are already queued at this preset.
    expect((await call("PUT", "/api/project/settings", { alwaysProxy: true })).json.jobs).toEqual([]);
    hold.open();
    await waitAll(jobs, r.json.jobs);
  });

  it("unticking deletes nothing; ticking a quality with the switch on queues it for each film's latest cut (§37.4)", async () => {
    const { call, jobs, store, root } = await proxySetup();
    await cuts(call, 2);
    for (const v of ["v1", "v2"]) await waitAll(jobs, (await call("POST", `/api/videos/hero/versions/${v}/proxy`, {})).json.jobs);
    // Off: changing the qualities queues nothing, and the 1080p Low proxies stay.
    expect((await call("PUT", "/api/project/settings", { proxyPresets: ["720l"] })).json.jobs).toEqual([]);
    expect(existsSync(join(root, "proxies", "hero_v1_proxy-1080l.mp4"))).toBe(true);
    expect(existsSync(join(root, "proxies", "hero_v2_proxy-1080l.mp4"))).toBe(true);
    // On: only v2 (the latest) gets 720p Low; v1 keeps what it has.
    const on = await call("PUT", "/api/project/settings", { alwaysProxy: true });
    expect(on.json.jobs.map((j: { version: string; preset: string }) => [j.version, j.preset])).toEqual([["v2", "720l"]]);
    await waitAll(jobs, on.json.jobs);
    // Ticking 1080p High as well queues just that one.
    const ticked = await call("PUT", "/api/project/settings", { proxyPresets: ["720l", "1080h"] });
    expect(ticked.json.jobs.map((j: { version: string; preset: string }) => [j.version, j.preset])).toEqual([["v2", "1080h"]]);
    await waitAll(jobs, ticked.json.jobs);
    const [v1, v2] = (await store.read("project")).videos[0].versions;
    expect(Object.keys(v1.proxies)).toEqual(["1080l"]);
    expect(Object.keys(v2.proxies).sort()).toEqual(["1080h", "1080l", "720l"]);
  });

  it("Always make proxies with two qualities makes both for a new cut, and both for each latest cut when switched on (§37.4)", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ hold: hold.promise });
    await cuts(call, 1, true);
    await call("PUT", "/api/project/settings", { proxyPresets: ["720l", "1080l"] });
    const on = await call("PUT", "/api/project/settings", { alwaysProxy: true });
    expect(on.json.jobs.map((j: { video: string; preset: string }) => `${j.video}/${j.preset}`).sort()).toEqual(["hero/1080l", "hero/720l", "promo/1080l", "promo/720l"]);
    const added = await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" });
    expect(added.json.proxyJobs.map((j: { version: string; preset: string }) => `${j.version}/${j.preset}`)).toEqual(["v2/1080l", "v2/720l"]);
    hold.open();
    await waitAll(jobs, [...on.json.jobs, ...added.json.proxyJobs]);
  });

  it("Make proxies for all films queues every ticked quality each film's latest cut lacks", async () => {
    const hold = gateOpen();
    const { call, jobs } = await proxySetup({ hold: hold.promise });
    await cuts(call, 2, true);
    await call("PUT", "/api/project/settings", { proxyPresets: ["1080l", "720l"] });
    const r = await call("POST", "/api/proxies", {});
    expect(r.status).toBe(202);
    expect(r.json.jobs.map((j: { video: string; version: string; preset: string }) => `${j.video}/${j.version}/${j.preset}`).sort()).toEqual([
      "hero/v2/1080l", "hero/v2/720l", "promo/v1/1080l", "promo/v1/720l",
    ]);
    hold.open();
    await waitAll(jobs, r.json.jobs);
    expect((await call("POST", "/api/proxies", {})).json.jobs).toEqual([]);
  });

  it("Delete all proxies cancels every job and removes every proxy file and record, never an original", async () => {
    const hold = gateOpen();
    const { call, jobs, store, root } = await proxySetup({ hold: hold.promise });
    await cuts(call, 2);
    const first = await call("POST", "/api/videos/hero/versions/v1/proxy", {});
    hold.open();
    await waitAll(jobs, first.json.jobs);
    await mkdir(join(root, "proxies"), { recursive: true });
    await writeFile(join(root, "proxies", "hero_v2_proxy.mp4"), "old");
    await store.update("project", (p) => {
      p.videos[0].versions[1].proxies.legacy = { file: "proxies/hero_v2_proxy.mp4", width: 2, height: 2, bytes: 3, createdAt: "x" };
    });
    const r = await call("DELETE", "/api/proxies", {});
    expect(r.json).toEqual({ deleted: 2 });
    expect((await store.read("project")).videos[0].versions.map((v) => v.proxies)).toEqual([{}, {}]);
    expect(await readdir(join(root, "proxies"))).toEqual([]);
    expect(existsSync(join(root, "renders", "hero.mov"))).toBe(true);
    expect(jobs.list()).toEqual([]);
    // Nothing left: still fine, and project.json isn't rewritten.
    const rev = (await store.read("project")).rev;
    expect((await call("DELETE", "/api/proxies", {})).json).toEqual({ deleted: 0 });
    expect((await store.read("project")).rev).toBe(rev);
  });

  it("without ffmpeg, Make proxies now says no_ffmpeg and the switch queues nothing", async () => {
    const { call } = await proxySetup({ available: false });
    await cuts(call, 1);
    expect((await call("POST", "/api/proxies", {})).status).toBe(501);
    const r = await call("PUT", "/api/project/settings", { alwaysProxy: true });
    expect(r.json).toMatchObject({ alwaysProxy: true, jobs: [] });
    expect((await call("POST", "/api/versions", { video: "Hero", file: "renders/hero.mov" })).json.proxyJobs).toBeUndefined();
  });
});
