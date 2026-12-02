// §43.2, §43.3: the render board, its routes, and a cut ending its render.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { RenderBoard } from "../../src/server/renders.js";

const boards: RenderBoard[] = [];

async function setup() {
  const { store } = await tmpProject("lumen");
  await store.update("project", (p) => {
    p.videos.push({ id: "f1", name: "Film one", versions: [{ id: "v1", file: "renders/v1.mp4", duration: 2, fps: 30, addedAt: "2026-12-01T10:00:00.000Z", note: "", label: "", shots: [], proxies: {}, width: 1280, height: 720, formats: [] }], lockedVersion: null } as any);
  });
  const board = new RenderBoard(store);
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
