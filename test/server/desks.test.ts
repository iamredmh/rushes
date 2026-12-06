// §45.1: the desks on this computer. The register is the user's own file; whether a desk runs is judged from its lock and
// a health check, never from the file. Starting, stopping and forgetting are the user's.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESK_FORGET_DAYS, desksPath, forgetDesk, listDesks, recordDesk, touchDesk } from "../../src/server/desks.js";
import { createApp } from "../../src/server/app.js";
import { tmpProject } from "../helpers/tmp.js";

let env: NodeJS.ProcessEnv;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rushes-desks-"));
  env = { XDG_CONFIG_HOME: dir };
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const desk = (id: string, root: string, port = 4580) => ({ id, name: `Project ${id}`, root, films: 2, port });

describe("the desks register", () => {
  it("records a started desk first, in the user's own file, 0600", async () => {
    await recordDesk(desk("aaaa1111", "/p/a"), env, new Date("2026-12-01T10:00:00Z"));
    await recordDesk(desk("bbbb2222", "/p/b"), env, new Date("2026-12-02T10:00:00Z"));
    const file = JSON.parse(await readFile(desksPath(env), "utf8"));
    expect(file.desks.map((d: { id: string }) => d.id)).toEqual(["bbbb2222", "aaaa1111"]);
    if (process.platform !== "win32") expect((await stat(desksPath(env))).mode & 0o777).toBe(0o600);
  });

  it("starting the same project again keeps one entry for it", async () => {
    await recordDesk(desk("aaaa1111", "/p/a"), env);
    await recordDesk({ ...desk("aaaa1111", "/p/a"), name: "Renamed", films: 3 }, env);
    const all = await listDesks({ env, exists: () => true, running: async () => null });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ name: "Renamed", films: 3 });
  });

  it("running comes from the check, not the file; running desks first, then the most recently changed", async () => {
    await recordDesk(desk("aaaa1111", "/p/a"), env, new Date("2026-12-01T10:00:00Z"));
    await recordDesk(desk("bbbb2222", "/p/b"), env, new Date("2026-12-02T10:00:00Z"));
    await touchDesk("/p/a", { films: 5 }, env, new Date("2026-12-03T10:00:00Z"));
    const all = await listDesks({ env, exists: () => true, running: async (root) => (root === "/p/b" ? 4581 : null) });
    expect(all.map((d) => [d.id, d.running, d.port])).toEqual([["bbbb2222", true, 4581], ["aaaa1111", false, 4580]]);
    expect(all[1].films).toBe(5);
  });

  it("a folder that has gone shows as missing, and drops off once unseen for the forget period", async () => {
    const old = new Date(Date.now() - (DESK_FORGET_DAYS + 1) * 86_400_000);
    await recordDesk(desk("aaaa1111", "/gone/old"), env, old);
    await recordDesk(desk("bbbb2222", "/gone/new"), env);
    const all = await listDesks({ env, exists: () => false, running: async () => 4580 });
    expect(all.map((d) => [d.id, d.missing, d.running])).toEqual([["bbbb2222", true, false]]);
    expect(JSON.parse(await readFile(desksPath(env), "utf8")).desks).toHaveLength(1);
  });

  it("forgets a desk by id", async () => {
    await recordDesk(desk("aaaa1111", "/p/a"), env);
    expect(await forgetDesk("aaaa1111", env)).toBe(true);
    expect(await forgetDesk("aaaa1111", env)).toBe(false);
    expect(await listDesks({ env, exists: () => true, running: async () => null })).toEqual([]);
  });

  it("an unreadable file is an empty list, and the next record writes a good one", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, "rushes"), { recursive: true });
    await writeFile(desksPath(env), "{not json");
    expect(await listDesks({ env })).toEqual([]);
    await recordDesk(desk("aaaa1111", "/p/a"), env);
    expect(await listDesks({ env, exists: () => true, running: async () => null })).toHaveLength(1);
  });
});

describe("desks over HTTP", () => {
  it("lists the desks with this one named; only the user starts, stops or forgets", async () => {
    const { store, root } = await tmpProject("lumen");
    const started: string[] = [];
    const app = createApp(store, { startDesk: async (r) => (started.push(r), "http://127.0.0.1:4590") });
    const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
    await recordDesk({ id: "zzzz9999", name: "Other", root, films: 1, port: 4590 });
    const send = (who: "user" | "agent", path: string) =>
      app.request(path, { method: "POST", headers: { "content-type": "application/json", ...(who === "user" ? { "x-rushes-project": id } : {}) }, body: "{}" });
    const list = (await (await app.request("/api/desks")).json()) as { here: string; desks: { id: string }[] };
    expect(list.here).toBe(id);
    expect(list.desks.map((d) => d.id)).toContain("zzzz9999");
    expect((await send("agent", "/api/desks/zzzz9999/start")).status).toBe(403);
    const ok = await send("user", "/api/desks/zzzz9999/start");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ id: "zzzz9999", url: "http://127.0.0.1:4590" });
    expect(started).toEqual([root]);
    expect((await send("user", "/api/desks/nope/start")).status).toBe(404);
    expect((await send("user", `/api/desks/${id}/forget`)).status).toBe(409);
    expect((await send("user", "/api/desks/zzzz9999/forget")).status).toBe(200);
  });
});
