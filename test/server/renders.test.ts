// §43.2, §43.3: the render board, its routes, and a cut ending its render.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { RenderBoard } from "../../src/server/renders.js";
import { logBookFor } from "../../src/server/logbook.js";
import { renderEvent } from "../../src/core/logEvents.js";

const boards: RenderBoard[] = [];

async function setup(opts: ConstructorParameters<typeof RenderBoard>[1] = {}) {
  const { store } = await tmpProject("lumen");
  await store.update("project", (p) => {
    p.videos.push({ id: "f1", name: "Film one", versions: [{ id: "v1", file: "renders/v1.mp4", duration: 2, fps: 30, addedAt: "2026-12-01T10:00:00.000Z", note: "", label: "", shots: [], proxies: {}, width: 1280, height: 720, formats: [] }], lockedVersion: null } as any);
  });
  const board = new RenderBoard(store, opts);
  boards.push(board);
  const app = createApp(store, { renders: board });
  const projectId = (await (await app.request("/api/health")).json()).id as string;
  const call = async (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(`http://127.0.0.1:4321${path}`, { method, headers: { ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: json === undefined ? undefined : JSON.stringify(json) });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: res.status, json: parsed };
  };
  const post = (path: string, json: unknown, headers: Record<string, string> = {}) => call("POST", path, json, headers);
  return { store, board, app, call, post, projectId };
}

afterEach(() => {
  while (boards.length) boards.pop()!.close();
  vi.useRealTimers();
});

describe("§43.2 render board", () => {
  it("starting a render returns its id, forecast and where to report", async () => {
    const { post, projectId } = await setup();
    const r = await post("/api/renders", { film: "f1", label: "title up" });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ expected: "v2", reportUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:4321\/api\/renders\/[\w-]+$/), header: { "x-rushes-project": projectId } });
  });

  it("a report needs the project header, an unknown id is 404, nonsense progress is 400", async () => {
    const { post, app, projectId } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    const h = { "x-rushes-project": projectId };
    const noHeader = await post(`/api/renders/${json.id}`, { progress: 0.5 });
    expect(noHeader.status).toBe(400);
    expect(noHeader.json.message).toBe("This report needs the x-rushes-project header");
    expect((await post("/api/renders/r_nope00", { progress: 0.5 }, h)).status).toBe(404);
    expect((await post(`/api/renders/${json.id}`, { progress: "NaN" }, h)).status).toBe(400);
    // Raw bodies: JSON.stringify would turn Infinity into null, which z.number() refuses anyway.
    const raw = (text: string) => app.request(`http://127.0.0.1:4321/api/renders/${json.id}`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: text });
    expect((await raw('{"progress":1e999}')).status).toBe(400);
    expect((await raw('{"etaSec":1e999}')).status).toBe(400);
    expect((await post(`/api/renders/${json.id}`, { etaSec: -1 }, h)).status).toBe(400);
    expect((await post(`/api/renders/${json.id}`, { state: "done" }, h)).status).toBe(400);
    expect((await post(`/api/renders/${json.id}`, { error: "x".repeat(201) }, h)).status).toBe(400);
    const ok = await post(`/api/renders/${json.id}`, { progress: 0.5 }, h);
    expect(ok.status).toBe(200);
    expect(ok.json.render).toMatchObject({ progress: 0.5, state: "running" });
  });

  it("a wrong project header is refused by the middleware", async () => {
    const { post } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    expect((await post(`/api/renders/${json.id}`, { progress: 0.5 }, { "x-rushes-project": "zzzzzz" })).status).toBe(409);
  });

  it("registering a cut with the render id ends that render as done with the cut's version", async () => {
    const { post, call } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    const cut = await post("/api/versions", { video: "f1", file: "renders/v2.mp4", render: json.id });
    expect(cut.status).toBe(201);
    const list = (await call("GET", "/api/renders")).json.renders;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: json.id, state: "done", version: "v2", filmId: "f1" });
  });

  it("a late report after the cut landed answers 200 and changes nothing", async () => {
    const { post, projectId } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    await post("/api/versions", { video: "f1", file: "renders/v2.mp4", render: json.id });
    const late = await post(`/api/renders/${json.id}`, { progress: 0.9 }, { "x-rushes-project": projectId });
    expect(late.status).toBe(200);
    expect(late.json.render).toMatchObject({ state: "done", version: "v2", progress: null });
  });

  it("a label over 48 characters is refused", async () => {
    const { post } = await setup();
    expect((await post("/api/renders", { film: "f1", label: "x".repeat(49) })).status).toBe(400);
  });

  it("progress reaches the event stream at most twice a second, the last value always", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { store, post, projectId } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    const events: any[] = [];
    store.on("renders", (e) => events.push(e));
    for (let i = 1; i <= 10; i++) {
      await post(`/api/renders/${json.id}`, { progress: i / 10 }, { "x-rushes-project": projectId });
      vi.advanceTimersByTime(10);
    }
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(600);
    expect(events).toHaveLength(2);
    expect(events[1].renders[0].progress).toBe(1);
  });

  it("records survive a restart: a new board on the same store lists them and takes reports", async () => {
    const { store, post, projectId } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    boards.pop()!.close();
    const board2 = new RenderBoard(store);
    boards.push(board2);
    const app2 = createApp(store, { renders: board2 });
    const res = await app2.request(`/api/renders/${json.id}`, { method: "POST", headers: { "content-type": "application/json", "x-rushes-project": projectId }, body: JSON.stringify({ progress: 0.3 }) });
    expect(res.status).toBe(200);
    expect(board2.list().map((r) => r.id)).toEqual([json.id]);
  });

  it("an unreadable renders.json starts empty with a warning", async () => {
    const { store } = await setup();
    const { writeFile } = await import("node:fs/promises");
    await writeFile(`${store.dir}/renders.json`, "{not json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const b = new RenderBoard(store);
    boards.push(b);
    expect(await b.report("r_x", {})).toBeNull();
    expect(b.list()).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("the list waits for renders.json to load: a restart's first GET has the saved records", async () => {
    const { store, post } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "x" });
    boards.pop()!.close();
    const board2 = new RenderBoard(store);
    boards.push(board2);
    const app2 = createApp(store, { renders: board2 });
    const res = await app2.request("/api/renders");
    expect(((await res.json()) as any).renders.map((r: { id: string }) => r.id)).toEqual([json.id]);
  });

  it("a start whose save fails still answers 201, and the next tick writes it", async () => {
    const { store, board, post, projectId } = await setup();
    const { mkdir, rm, readFile } = await import("node:fs/promises");
    const path = `${store.dir}/renders.json`;
    await rm(path, { force: true });
    await mkdir(`${path}/blocker`, { recursive: true }); // a directory where the file goes: every save fails
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const started = await post("/api/renders", { film: "f1", label: "x" });
    expect(started.status).toBe(201);
    expect(board.list().map((r) => r.id)).toEqual([started.json.id]);
    // A failing report's save is answered the same way.
    const failed = await post(`/api/renders/${started.json.id}`, { state: "failed", error: "boom" }, { "x-rushes-project": projectId });
    expect(failed.status).toBe(200);
    expect(failed.json.render).toMatchObject({ state: "failed" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    await rm(path, { recursive: true });
    await (board as any).tick();
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(saved.renders).toMatchObject([{ id: started.json.id, state: "failed" }]);
  });

  it("a board failure never fails the cut", async () => {
    const { board, post } = await setup();
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(board, "landed").mockRejectedValue(new Error("disk full"));
    expect((await post("/api/versions", { video: "f1", file: "renders/v2.mp4" })).status).toBe(201);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("§43.9 renders in Activity", () => {
  const renderLines = async (call: Awaited<ReturnType<typeof setup>>["call"]) =>
    ((await call("GET", "/api/log?limit=100")).json.entries as { kind: string; text: string; ref: string | null; at: string; video: string | null; version: string | null; by: string }[]).filter((e) => e.kind === "render");
  const allTexts = async (call: Awaited<ReturnType<typeof setup>>["call"]) => ((await call("GET", "/api/log?limit=100")).json.entries as { text: string }[]).map((e) => e.text);

  it("a render writes one line as it starts, by the agent, on its film", async () => {
    const { post, call } = await setup();
    const { json } = await post("/api/renders", { film: "Film one", label: "title up" });
    const lines = await renderLines(call);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ text: "Rendering Film one v2: title up", ref: json.id, video: "f1", version: null, by: "agent" });
  });

  it("a tracked render's cut writes no separate cut line; an untracked cut still does", async () => {
    const { post, call, board } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "title up" });
    const started = (await renderLines(call))[0];
    const cut = await post("/api/versions", { video: "f1", file: "renders/v2.mp4", render: json.id });
    expect(cut.status).toBe(201);
    const lines = await renderLines(call);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ at: started.at, video: "f1", version: "v2", ref: json.id });
    expect(lines[0].text).toMatch(/^Rendered Film one v2: title up · \d\d:\d\d to \d\d:\d\d \(under a minute\)$/);
    expect((await allTexts(call)).filter((t) => t.includes("v2 added"))).toEqual([]);
    // No render running: the cut writes its own line, as it always has.
    await post("/api/versions", { video: "f1", file: "renders/v3.mp4", note: "v3: shorter end" });
    expect(await allTexts(call)).toContain("v3 added: shorter end");
    expect(await renderLines(call)).toHaveLength(1);
    // landed answers the record it ended, or null.
    expect(await board.landed({ id: "f1", name: "Film one" }, "v4")).toBeNull();
  });

  it("a failed report writes the failed words on the same line", async () => {
    const { post, call, projectId } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "bad one" });
    await post(`/api/renders/${json.id}`, { state: "failed", error: "ffmpeg exited 1" }, { "x-rushes-project": projectId });
    const lines = await renderLines(call);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toMatch(/^Render failed: Film one v2 · \d\d:\d\d to \d\d:\d\d · ffmpeg exited 1$/);
  });

  it("a render goes quiet after 10 minutes without word, and back to Rendering when it reports", async () => {
    let t = new Date("2026-12-02T10:00:00").getTime();
    const { store, post, call, board, projectId } = await setup({ now: () => t, sweepEveryMs: 3_600_000 });
    const { json } = await post("/api/renders", { film: "f1", label: "title up" });
    t += 60_000;
    await post(`/api/renders/${json.id}`, { progress: 0.4 }, { "x-rushes-project": projectId });
    t += 11 * 60_000;
    await (board as any).tick();
    let lines = await renderLines(call);
    expect(lines.map((l) => l.text)).toEqual(["Render went quiet: Film one v2 · no word since 10:01"]);
    // A second tick while still quiet writes nothing new.
    const rev = (await store.read("log")).rev;
    await (board as any).tick();
    expect((await store.read("log")).rev).toBe(rev);
    await post(`/api/renders/${json.id}`, { progress: 0.5 }, { "x-rushes-project": projectId });
    lines = await renderLines(call);
    expect(lines.map((l) => l.text)).toEqual(["Rendering Film one v2: title up"]);
    // And quiet again, the same line.
    t += 11 * 60_000;
    await (board as any).tick();
    lines = await renderLines(call);
    expect(lines.map((l) => l.text)).toEqual(["Render went quiet: Film one v2 · no word since 10:12"]);
  });

  it("a render that never reported is never called quiet", async () => {
    let t = new Date("2026-12-02T10:00:00").getTime();
    const { post, call, board } = await setup({ now: () => t, sweepEveryMs: 3_600_000 });
    await post("/api/renders", { film: "f1", label: "title up" });
    t += 3 * 3_600_000;
    await (board as any).tick();
    expect((await renderLines(call)).map((l) => l.text)).toEqual(["Rendering Film one v2: title up"]);
  });

  it("a render the sweep gives up on is failed on its line", async () => {
    let t = new Date("2026-12-02T10:00:00").getTime();
    const { post, call, board, projectId } = await setup({ now: () => t, sweepEveryMs: 3_600_000 });
    const { json } = await post("/api/renders", { film: "f1", label: "title up" });
    await post(`/api/renders/${json.id}`, { progress: 0.4 }, { "x-rushes-project": projectId });
    t += 2 * 3_600_000 + 60_000;
    await (board as any).tick();
    expect((await renderLines(call)).map((l) => l.text)).toEqual(["Render failed: Film one v2 · 10:00 to 12:01 · No word from the render for 2 hours"]);
  });

  it("a film's name comes from project.json; a new film's from the name the render was given", async () => {
    const { store, post, call } = await setup();
    const { json } = await post("/api/renders", { film: "f1", label: "title up" });
    await store.update("project", (p) => {
      p.videos[0].name = "Renamed";
    });
    await post("/api/versions", { video: "f1", file: "renders/v2.mp4", render: json.id });
    await post("/api/renders", { film: "Teaser", label: "first" });
    expect((await renderLines(call)).map((l) => l.text.split(":")[0])).toEqual(["Rendering Teaser v1", "Rendered Renamed v2"]);
  });

  it("a log that can't be written never fails a render or a cut", async () => {
    const log = { renderLine: vi.fn().mockRejectedValue(new Error("disk full")) };
    const { post } = await setup({ log });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const started = await post("/api/renders", { film: "f1", label: "x" });
    expect(started.status).toBe(201);
    expect((await post("/api/versions", { video: "f1", file: "renders/v2.mp4", render: started.json.id })).status).toBe(201);
    expect(log.renderLine).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });

  it("LogBook.renderLine counts and logs a write that fails, and never throws", async () => {
    const { store } = await tmpProject("lumen");
    const book = logBookFor(store);
    await book.ready();
    vi.spyOn(store, "update").mockRejectedValue(new Error("disk full"));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = { id: "r_1", film: "hero", filmId: null, label: "x", expected: "v1", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), progress: null, etaSec: null, firstProgress: null, reported: false, state: "running" as const, endedAt: null, error: null, version: null };
    expect(await book.renderLine(renderEvent(r, "Hero", "running"), new Date(r.startedAt))).toBeNull();
    expect(book.failures).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    err.mockRestore();
  });
});

