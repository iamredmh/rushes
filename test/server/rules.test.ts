// §41 house rules over HTTP: the user (the desk, which sends x-rushes-project) makes and keeps rules; the agent (MCP, the
// CLI, curl: no header) can only offer one. The rules that are on lead every batch.
import { describe, expect, it } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { OFFER_LINE } from "../../src/core/rules.js";

async function setup() {
  const { store } = await tmpProject("lumen");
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
  const lines = async () => (await agent("GET", "/api/log")).json.entries.filter((e: { kind: string }) => e.kind === "rule").map((e: { text: string; by: string }) => [e.text, e.by]);
  return { store, user, agent, note, lines };
}

describe("house rules over HTTP", () => {
  it("the user adds a rule, on at once; the desk state carries it and Activity says so", async () => {
    const { user, lines } = await setup();
    const r = await user("POST", "/api/rules", { text: "Never end on a chord." });
    expect(r.status).toBe(201);
    expect(r.json.rule).toMatchObject({ text: "Never end on a chord.", status: "on", by: "user" });
    expect((await user("GET", "/api/state")).json.rules).toMatchObject([{ text: "Never end on a chord.", status: "on" }]);
    expect(await lines()).toEqual([["House rule added: Never end on a chord.", "user"]]);
  });

  it("the agent can only offer: adding, keeping, declining, changing and removing are refused without the desk", async () => {
    const { user, agent, note, store } = await setup();
    const a = await note("The effects are too loud");
    const b = await note("Effects louder than the music again");
    expect((await agent("POST", "/api/rules", { text: "Mine" })).status).toBe(403);
    const offer = await agent("POST", "/api/rules/offer", { text: "Sound effects sit 3 dB under the music.", from: [a, b] });
    expect(offer.status).toBe(201);
    const id = offer.json.rule.id;
    expect(offer.json.rule).toMatchObject({ status: "offered", by: "agent", from: [a, b] });
    for (const [m, p, body] of [["POST", `/api/rules/${id}/keep`, {}], ["POST", `/api/rules/${id}/decline`, {}], ["PATCH", `/api/rules/${id}`, { on: true }], ["DELETE", `/api/rules/${id}`, {}]] as const) {
      const r = await agent(m, p, body);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(r.json.error).toBe("user_only");
    }
    expect((await store.read("rules")).rules[0].status).toBe("offered");
    expect((await user("POST", `/api/rules/${id}/keep`, {})).json.rule).toMatchObject({ status: "on" });
  });

  it("a removed note drops out of its rule's count, on the rules list and in the desk state", async () => {
    const { user, agent, note } = await setup();
    const a = await note("Too loud");
    const b = await note("Louder than the music again");
    await agent("POST", "/api/rules/offer", { text: "Quieter effects.", from: [a, b] });
    expect((await user("DELETE", `/api/notes/${a}`, {})).status).toBe(200);
    expect((await user("GET", "/api/rules")).json.rules[0].from).toEqual([b]);
    expect((await user("GET", "/api/state")).json.rules[0].from).toEqual([b]);
  });

  it("an offer names two real notes", async () => {
    const { agent, note } = await setup();
    const a = await note("Too loud");
    expect((await agent("POST", "/api/rules/offer", { text: "Quieter effects.", from: [a] })).status).toBe(400);
    expect((await agent("POST", "/api/rules/offer", { text: "Quieter effects.", from: [a, "n_nope"] })).status).toBe(400);
  });

  it("keep in the user's words, decline, switch off and on, edit and remove, each with its Activity line", async () => {
    const { user, agent, note, lines } = await setup();
    const from = [await note("one"), await note("two")];
    const kept = (await agent("POST", "/api/rules/offer", { text: "Slower fades.", from })).json.rule.id;
    const no = (await agent("POST", "/api/rules/offer", { text: "Bigger logo.", from })).json.rule.id;
    expect((await user("POST", `/api/rules/${kept}/keep`, { text: "Fades at least half a second." })).json.rule.text).toBe("Fades at least half a second.");
    expect((await user("POST", `/api/rules/${no}/decline`, {})).status).toBe(200);
    await user("PATCH", `/api/rules/${kept}`, { on: false });
    await user("PATCH", `/api/rules/${kept}`, { on: true });
    await user("PATCH", `/api/rules/${kept}`, { text: "Fades at least a second." });
    expect((await user("DELETE", `/api/rules/${kept}`, {})).status).toBe(200);
    expect((await user("GET", "/api/rules")).json.rules).toEqual([]);
    expect((await lines()).reverse()).toEqual([
      ["House rule offered: Slower fades.", "agent"],
      ["House rule offered: Bigger logo.", "agent"],
      ["House rule kept: Fades at least half a second.", "user"],
      ["House rule declined: Bigger logo.", "user"],
      ["House rule off: Fades at least half a second.", "user"],
      ["House rule on: Fades at least half a second.", "user"],
      ["House rule edited: Fades at least a second.", "user"],
      ["House rule removed: Fades at least a second.", "user"],
    ]);
  });

  it("the rules that are on lead every batch, the offer line ends it, and rushes_get_batch's route lists them", async () => {
    const { user, note } = await setup();
    await user("POST", "/api/rules", { text: "Never end on a chord." });
    const off = (await user("POST", "/api/rules", { text: "Switched off." })).json.rule.id;
    await user("PATCH", `/api/rules/${off}`, { on: false });
    await note("Tighten the opening");
    const sent = await user("POST", "/api/batches", {});
    expect(sent.status).toBe(201);
    const prompt: string = sent.json.batch.prompt;
    expect(prompt.startsWith("House rules for this project. Follow them in every change, on every film:\n1. Never end on a chord.\n\n")).toBe(true);
    expect(prompt.split("\n\n")[0]).not.toContain("Switched off");
    // R11: the recent changes still end the prompt; the offer line comes just before them.
    expect(prompt.split("\n\nRecent changes (newest first):\n")[0].endsWith(OFFER_LINE)).toBe(true);
    const got = await user("GET", "/api/batches/latest");
    expect(got.json.rules).toEqual(["Never end on a chord."]);
  });

  it("with no rules a batch carries only the offer line", async () => {
    const { user, note } = await setup();
    await note("Tighten the opening");
    const prompt: string = (await user("POST", "/api/batches", {})).json.batch.prompt;
    expect(prompt).not.toContain("House rules");
    expect(prompt.split("\n\nRecent changes (newest first):\n")[0].endsWith(OFFER_LINE)).toBe(true);
    expect((await user("GET", "/api/batches/latest")).json.rules).toEqual([]);
  });
});
