// The fix check over HTTP: the agent's reply makes a note to check; Keep and Send back are the user's.
import { describe, expect, it } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";

async function setup() {
  const { store } = await tmpProject("lumen");
  const server = createApp(store, {});
  const call = async (method: string, path: string, json?: unknown) => {
    const res = await server.request(path, { method, headers: json === undefined ? {} : { "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  /** A note the agent has (filed in a batch by hand: no Send), then resolved with a fixVersion over the agent's route. */
  const fixed = async () => {
    const { json } = await call("POST", "/api/notes", { stage: "script", scope: "whole", text: "Tighten the opening" });
    const id = json.note.id as string;
    await store.update("notes", (f) => {
      f.notes.find((n) => n.id === id)!.batch = "b_test";
    });
    const r = await call("POST", "/api/replies", { replies: [{ id, reply: "Cut the first line.", status: "done", fixVersion: "v2" }] });
    expect(r.status).toBe(200);
    return id;
  };
  const stored = async (id: string) => (await store.read("notes")).notes.find((n) => n.id === id)!;
  return { call, fixed, stored };
}

describe("the fix check over HTTP", () => {
  it("rushes_reply with status done and a fixVersion leaves the note to check, and the notes list says so", async () => {
    const { call, fixed } = await setup();
    const id = await fixed();
    const n = (await call("GET", "/api/notes")).json.notes.find((x: { id: string }) => x.id === id);
    expect(n).toMatchObject({ state: "done", fixVersion: "v2", checked: false });
  });

  it("Keep marks it checked; a second Keep is refused", async () => {
    const { call, fixed, stored } = await setup();
    const id = await fixed();
    const kept = await call("POST", `/api/notes/${id}/keep`, {});
    expect(kept.status).toBe(200);
    expect(kept.json.note).toMatchObject({ state: "done", checked: true });
    expect((await stored(id)).checked).toBe(true);
    const again = await call("POST", `/api/notes/${id}/keep`, {});
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("nothing_to_check");
  });

  it("Send back reopens it to to do, out of its batch, with the user's line as the last reply", async () => {
    const { call, fixed, stored } = await setup();
    const id = await fixed();
    const back = await call("POST", `/api/notes/${id}/send-back`, { reply: "Still two lines" });
    expect(back.status).toBe(200);
    expect(back.json.note).toMatchObject({ state: "todo", batch: null, checked: null });
    const n = await stored(id);
    expect(n.replies.map((r) => [r.by, r.text, r.back ?? false])).toEqual([["agent", "Cut the first line.", false], ["user", "Still two lines", true]]);
  });

  it("Send back writes a Change Log line that opens the note's tab; two in a row make one line", async () => {
    const { call, fixed } = await setup();
    const a = await fixed();
    await call("POST", `/api/notes/${a}/send-back`, { reply: "Still two lines" });
    let lines = (await call("GET", "/api/log")).json.entries.filter((e: { kind: string }) => e.kind === "sent-back");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ area: "notes", text: "Sent back: Tighten the opening", tab: "script", by: "user" });
    const b = await fixed();
    await call("POST", `/api/notes/${b}/send-back`, {});
    lines = (await call("GET", "/api/log")).json.entries.filter((e: { kind: string }) => e.kind === "sent-back");
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("2 fixes sent back");
  });

  it("a to-do note can't be sent back, and a missing note is a 404", async () => {
    const { call } = await setup();
    const { json } = await call("POST", "/api/notes", { stage: "script", scope: "whole", text: "Open" });
    expect((await call("POST", `/api/notes/${json.note.id}/send-back`, { reply: "x" })).status).toBe(409);
    expect((await call("POST", "/api/notes/n_missing/keep", {})).status).toBe(404);
  });
});
