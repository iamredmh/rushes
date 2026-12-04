// Desk views round 3 (Red, 4 Dec 2026): a cut's `source`, what the agent says it was made from (shown as Made from).
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";

describe("POST /api/versions source", () => {
  it("keeps the source file (a project path when inside the project) and the commit, and nothing on a cut without", async () => {
    const { store, root } = await tmpProject("source");
    const app = createApp(store);
    const post = (json: unknown) =>
      app.request("/api/versions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    const a = await post({ video: "Hero", file: "renders/hero.mp4", source: { file: join(root, "pages", "titles.html"), commit: " 4f2a9c1 " } });
    expect(a.status).toBe(201);
    expect((await a.json()).version.source).toEqual({ file: "pages/titles.html", commit: "4f2a9c1" });
    const b = await post({ video: "Hero", file: "renders/hero.mp4", source: { commit: "abc1234" } });
    expect((await b.json()).version.source).toEqual({ commit: "abc1234" });
    const c = await post({ video: "Hero", file: "renders/hero.mp4" });
    expect((await c.json()).version.source).toBeUndefined();
    const state = await (await app.request("/api/state")).json();
    expect(state.project.videos[0].versions.map((v: { source?: unknown }) => v.source ?? null)).toEqual([
      { file: "pages/titles.html", commit: "4f2a9c1" },
      { commit: "abc1234" },
      null,
    ]);
  });

  it("refuses a source with control characters or a commit over 64 characters", async () => {
    const { store } = await tmpProject("source");
    const app = createApp(store);
    const post = (json: unknown) =>
      app.request("/api/versions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    expect((await post({ video: "Hero", file: "renders/hero.mp4", source: { file: "a\u001b[31m.html" } })).status).toBe(400);
    expect((await post({ video: "Hero", file: "renders/hero.mp4", source: { commit: "x".repeat(65) } })).status).toBe(400);
  });
});
