import { describe, expect, it } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";

// §39: Rushes Cloud posts a guest's note with `guest`; the desk keeps it and hands it back on every read.
async function setup() {
  const { store } = await tmpProject("guest-notes");
  const app = createApp(store);
  const post = (body: unknown) => app.request("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { store, app, post };
}

describe("POST /api/notes with a guest (§39)", () => {
  it("stores the guest and returns it, on the note and in the list", async () => {
    const { app, post, store } = await setup();
    const res = await post({ stage: "mix", scope: "whole", text: "Louder at the end", guest: { name: "Sam", via: "share" } });
    expect(res.status).toBe(201);
    const { note } = await res.json();
    expect(note.guest).toEqual({ name: "Sam", via: "share" });
    expect(note.text).toBe("Louder at the end");
    expect((await store.read("notes")).notes[0].guest).toEqual({ name: "Sam", via: "share" });
    const list = await (await app.request("/api/notes")).json();
    expect(list.notes[0].guest).toEqual({ name: "Sam", via: "share" });
  });

  it("leaves guest null when none is sent", async () => {
    const { post } = await setup();
    expect((await (await post({ stage: "mix", scope: "whole", text: "Mine" })).json()).note.guest).toBeNull();
  });

  it("refuses a malformed guest and writes nothing", async () => {
    const { post, store } = await setup();
    for (const guest of [{ name: "", via: "share" }, { name: "Sam", via: "anything" }, "Sam", { name: "x".repeat(41), via: "share" }]) {
      expect((await post({ stage: "mix", scope: "whole", text: "x", guest })).status).toBe(400);
    }
    expect((await store.read("notes")).notes).toHaveLength(0);
  });

  it("keeps the guest when the user edits the note's text", async () => {
    const { app, post } = await setup();
    const { note } = await (await post({ stage: "mix", scope: "whole", text: "Lodder", guest: { name: "Sam", via: "share" } })).json();
    const res = await app.request(`/api/notes/${note.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Louder" }) });
    expect(res.status).toBe(200);
    const after = (await (await app.request("/api/notes")).json()).notes[0];
    expect(after).toMatchObject({ text: "Louder", guest: { name: "Sam", via: "share" } });
  });
});
