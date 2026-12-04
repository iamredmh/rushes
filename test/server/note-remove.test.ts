// Red, 4 Dec 2026 ("Add a little cross that removes it"): the user removes a note over HTTP and Undo puts it back exactly.
// The desk sends x-rushes-project; the agent (MCP, the CLI, curl: no header) can do neither.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";

async function setup() {
  const { root, store } = await tmpProject("lumen");
  const app = createApp(store, {});
  const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
  const send = async (who: "user" | "agent", method: string, path: string, json?: unknown) => {
    const headers: Record<string, string> = json === undefined ? {} : { "content-type": "application/json" };
    if (who === "user") headers["x-rushes-project"] = id;
    const res = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  const user = (method: string, path: string, json?: unknown) => send("user", method, path, json);
  const agent = (method: string, path: string, json?: unknown) => send("agent", method, path, json);
  const note = async (text: string) => (await user("POST", "/api/notes", { stage: "script", scope: "whole", text })).json.note.id as string;
  const listed = async () => (await agent("GET", "/api/notes")).json.notes.map((n: { text: string }) => n.text);
  const lines = async () => (await agent("GET", "/api/log")).json.entries.filter((e: { kind: string }) => e.kind.startsWith("note-")).map((e: { text: string }) => e.text);
  return { root, store, user, agent, note, listed, lines };
}

const until = async (what: string, ok: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe("removing a note over HTTP", () => {
  it("removes it from the list, the desk's state and the agent's tools; Activity says so", async () => {
    const { user, agent, note, listed, lines } = await setup();
    await note("Keep this one");
    const id = await note("Tighten the opening");
    const r = await user("DELETE", `/api/notes/${id}`, {});
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ removed: id });
    expect(await listed()).toEqual(["Keep this one"]);
    const state = (await user("GET", "/api/state")).json;
    expect(state.notes.notes.map((n: { id: string }) => n.id)).not.toContain(id);
    expect(state.notes.removed).toBeUndefined();
    expect(await lines()).toEqual(["Note removed: Tighten the opening"]);
    // Again: it's gone.
    expect((await user("DELETE", `/api/notes/${id}`, {})).status).toBe(404);
    void agent;
  });

  it("restore puts it back exactly: same id, same fields, same place", async () => {
    const { store, user, note, listed, lines } = await setup();
    await note("First");
    const id = await note("Second");
    await note("Third");
    await user("PATCH", `/api/notes/${id}`, { status: "done" });
    const before = (await store.read("notes")).notes.find((n) => n.id === id)!;
    await user("DELETE", `/api/notes/${id}`, {});
    const r = await user("POST", `/api/notes/${id}/restore`, {});
    expect(r.status).toBe(200);
    expect(r.json.note).toMatchObject({ id, text: "Second", status: "done", state: "done" });
    expect((await store.read("notes")).notes.find((n) => n.id === id)).toEqual(before);
    expect(await listed()).toEqual(["First", "Second", "Third"]);
    expect((await store.read("notes")).removed).toBeUndefined();
    expect(await lines()).toEqual(["Note removed: Second", "Note put back: Second"].reverse());
    // Twice: there's nothing left to put back.
    expect((await user("POST", `/api/notes/${id}/restore`, {})).status).toBe(409);
  });

  it("a missing id is 404 for both", async () => {
    const { user } = await setup();
    const del = await user("DELETE", "/api/notes/n_nope", {});
    expect(del.status).toBe(404);
    expect(del.json.error).toBe("not_found");
    expect((await user("POST", "/api/notes/n_nope/restore", {})).status).toBe(404);
  });

  it("is the user's alone: the agent can't remove or put back a note", async () => {
    const { user, agent, note, listed } = await setup();
    const id = await note("Mine");
    const r = await agent("DELETE", `/api/notes/${id}`, {});
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("user_only");
    expect(await listed()).toEqual(["Mine"]);
    await user("DELETE", `/api/notes/${id}`, {});
    expect((await agent("POST", `/api/notes/${id}/restore`, {})).status).toBe(403);
  });

  it("a note the agent has in an open batch: the batch skips it, and a reply to it is skipped while the others land", async () => {
    const { user, agent, note } = await setup();
    const a = await note("Cut the logo");
    const b = await note("Warmer grade");
    const sent = await user("POST", "/api/batches", {});
    expect(sent.status).toBe(201);
    const batchId = sent.json.batch.id as string;
    await user("DELETE", `/api/notes/${a}`, {});
    const batch = (await agent("GET", `/api/batches/${batchId}`)).json;
    expect(batch.notes.map((n: { id: string }) => n.id)).toEqual([b]);
    const r = await agent("POST", "/api/replies", { replies: [{ id: a, reply: "Done.", status: "done" }, { id: b, reply: "Warmer now.", status: "done" }] });
    expect(r.status).toBe(200);
    expect(r.json.notes.map((n: { id: string }) => n.id)).toEqual([b]);
    expect(r.json.removed).toEqual([a]);
    // A note that never was is still refused.
    expect((await agent("POST", "/api/replies", { replies: [{ id: "n_nope", reply: "?" }] })).status).toBe(404);
    // Put back, it is in its batch again, as it was.
    await user("POST", `/api/notes/${a}/restore`, {});
    expect((await agent("GET", `/api/batches/${batchId}`)).json.notes.map((n: { id: string }) => n.id).sort()).toEqual([a, b].sort());
  });

  it("removes the note's marked frame, and draws it again when the note comes back", async () => {
    const { root, store, user } = await setup();
    await mkdir(join(root, "renders"));
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "renders", "hero.mp4")]);
    await user("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
    const n = (await user("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, frame: 30, text: "Move this", pin: { x: 0.5, y: 0.5 } })).json.note;
    const frameOf = async () => (await store.read("notes")).notes.find((x) => x.id === n.id)?.markedFrame;
    await until("the marked frame", async () => (await frameOf()) != null);
    const file = join(root, (await frameOf())!);
    expect(existsSync(file)).toBe(true);
    await user("DELETE", `/api/notes/${n.id}`, {});
    expect(existsSync(file)).toBe(false);
    const back = await user("POST", `/api/notes/${n.id}/restore`, {});
    expect(back.json.note.pin).toEqual({ x: 0.5, y: 0.5 });
    await until("the frame drawn again", async () => (await frameOf()) === `.rushes/frames/${n.id}.png` && existsSync(file));
  });
});
