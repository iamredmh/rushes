import { readFileSync } from "node:fs";
import { sectionsOf } from "../../../src/core/script.js";
import type { ScriptFile } from "../../../src/core/schema.js";
/** §31.3: a one-film project's script.json is its film's script. */
const sectionsScript = (f: ScriptFile) => ({ wordsPerSecond: 2.6, sections: sectionsOf(f) });
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeModesEnv } from "../../helpers/fakeModes.js";
import { tmpProject } from "../../helpers/tmp.js";
import { AcpConnection, type AdapterSpec, type McpServerSpec } from "../../../src/server/agent/acp.js";
import { AGENT_START_MS, AgentRunner, type AgentStatus, type RunnerOptions } from "../../../src/server/agent/runner.js";
import { chatgptRefusalWords } from "../../../src/server/agent/adapters.js";
import type { AgentInfo } from "../../../src/server/agent/detect.js";
import { AGENT_LINES } from "../../../src/core/agentActivity.js";
import { createBatch } from "../../../src/core/batches.js";
import { addNote, applyReply } from "../../../src/core/notes.js";
import { noteState, recallNote } from "../../../src/core/noteState.js";
import { RushesError } from "../../../src/core/errors.js";
import { agentRulesFor } from "../../../src/server/agent/rules.js";
import type { AgentSettings, Batch } from "../../../src/core/schema.js";
import type { Store } from "../../../src/core/store.js";
import { readJsonl } from "../../helpers/jsonl.js";

const FAKE = resolve(__dirname, "../../helpers/fake-acp.mjs");

const runners: AgentRunner[] = [];
let started: AcpConnection[] = [];

beforeEach(() => {
  started = [];
  const real = AcpConnection.start.bind(AcpConnection);
  vi.spyOn(AcpConnection, "start").mockImplementation((spec: AdapterSpec) => {
    const c = real(spec);
    started.push(c);
    return c;
  });
});

afterEach(async () => {
  for (const r of runners.splice(0)) await r.close();
  // close() leaves no child behind.
  for (const c of started) expect(c.hasExited).toBe(true);
  vi.restoreAllMocks();
});

const claude = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "claude", name: "Claude Code", installed: true, signedIn: true, path: "/usr/local/bin/claude", signIn: "claude auth login", ...over,
});
const codex: AgentInfo = { id: "codex", name: "Codex", installed: false, signedIn: false, path: null, signIn: "codex login" };
const MCP = (root: string): McpServerSpec => ({ name: "rushes", command: process.execPath, args: ["-e", "", root], env: [] });

interface Rig {
  root: string;
  store: Store;
  runner: AgentRunner;
  log: () => any[];
  scenario: (s: object) => Promise<void>;
  /** Notes on the Picture tab, filed in a new batch exactly as Send files them. */
  batch: (...texts: string[]) => Promise<Batch>;
  waitFor: <T>(what: string, check: () => T | Promise<T>) => Promise<NonNullable<T>>;
  phase: (p: AgentStatus["phase"]) => Promise<void>;
  settings: (over: Partial<AgentSettings>) => Promise<void>;
}

async function rig(scenario: object, opts: { agents?: AgentInfo[]; settings?: Partial<AgentSettings>; runner?: RunnerOptions; consent?: boolean } = {}): Promise<Rig> {
  const { root, store } = await tmpProject();
  const scenarioPath = join(store.dir, "scenario.json");
  const logPath = join(store.dir, "fake-log.jsonl");
  const writeScenario = (s: object) => writeFile(scenarioPath, JSON.stringify(s));
  await writeScenario(scenario);
  const settings = async (over: Partial<AgentSettings>) => {
    await store.update("agent", (f) => Object.assign(f, over));
  };
  await settings({ on: true, agent: "claude", ...opts.settings });
  // I1: the user set Send to AI up (their own rules file says so), unless a test is about a project that only claims it.
  if (opts.consent !== false) {
    const chosen = (await store.read("agent")).agent;
    await agentRulesFor(store).update((f) => void Object.assign(f, { setUp: true, agent: chosen }));
  }
  const runner = new AgentRunner(store, {
    detect: async () => opts.agents ?? [claude(), codex],
    spec: (a, r) => ({ command: process.execPath, args: [FAKE], env: { FAKE_ACP_SCENARIO: scenarioPath, FAKE_ACP_LOG: logPath, ...fakeModesEnv(a) }, cwd: r }),
    mcp: MCP,
    ...opts.runner,
  });
  runners.push(runner);
  const log = () => {
    let text = "";
    try { text = readFileSync(logPath, "utf8"); } catch { /* not written yet */ }
    return readJsonl(text);
  };
  const batch = async (...texts: string[]) => {
    const [project, script, batches] = await Promise.all([store.read("project"), store.read("script"), store.read("batches")]);
    let made!: Batch;
    await store.update("notes", (notes) => {
      for (const text of texts) addNote(notes, { stage: "picture", scope: "whole", text });
      made = createBatch({ project, script: sectionsScript(script), notes, batches }, "picture");
    });
    await store.update("batches", (f) => {
      f.batches = batches.batches;
    });
    return made;
  };
  const waitFor = async <T,>(what: string, check: () => T | Promise<T>): Promise<NonNullable<T>> => {
    const deadline = Date.now() + 5000;
    for (;;) {
      const v = await check();
      if (v) return v as NonNullable<T>;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const phase = async (p: AgentStatus["phase"]) => {
    await waitFor(`phase ${p} (now ${runner.status().phase})`, () => runner.status().phase === p);
  };
  // The runner reads agent.json as it starts; wait for that, so a test hears only what it causes.
  // The switch reads on only for the agent the user chose (consent fix).
  const wantOn = (opts.settings?.on ?? true) && opts.consent !== false && (await store.read("agent")).agent !== null;
  const wantAgent = (await store.read("agent")).agent;
  await waitFor("the runner to read agent.json", () => runner.status().on === wantOn && runner.status().agent === wantAgent);
  return { root, store, runner, log, scenario: writeScenario, batch, waitFor, phase, settings };
}

const prompts = (log: any[]) => log.filter((m) => m.method === "session/prompt");
const notesOf = async (store: Store, ids: readonly string[]) => (await store.read("notes")).notes.filter((n) => ids.includes(n.id));
const changeLog = async (store: Store) => (await store.read("log")).entries.map((e) => e.text);

describe("AgentRunner", () => {
  it("send while off hands nothing over and says why", async () => {
    const r = await rig({ turns: [] }, { settings: { on: false } });
    const b = await r.batch("Move the title");
    expect(await r.runner.send(b)).toEqual({ handedTo: null, why: "Send to AI is off" });
    await r.settings({ on: true, agent: null });
    expect(await r.runner.send(b)).toEqual({ handedTo: null, why: "No agent chosen" });
    expect(started).toHaveLength(0);
    expect(r.runner.busy()).toBe(false);
    expect(r.runner.status().batches).toEqual([]);
    // The notes stay with the batch: the desk copies the prompt instead.
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["sent"]);
  });

  it("a project's agent.json saying Send to AI is on hands nothing over until the user's own file says it was set up (I1)", async () => {
    const r = await rig({ turns: [[{ stop: "end_turn" }]] }, { settings: { on: true, agent: "claude" }, consent: false });
    expect(r.runner.status()).toMatchObject({ on: false, agent: "claude", asked: false });
    const b = await r.batch("Move the title");
    expect(await r.runner.send(b)).toEqual({ handedTo: null, why: "Send to AI is not set up" });
    expect(started).toHaveLength(0);
    expect(r.log()).toEqual([]);
    expect(r.runner.busy()).toBe(false);
    // The sheet answered with no agent chosen (Copy a prompt) is not consent either.
    await agentRulesFor(r.store).update((f) => void (f.setUp = true));
    expect(await r.runner.send(await r.batch("Still"))).toEqual({ handedTo: null, why: "Send to AI is not set up" });
    expect(started).toHaveLength(0);
    // The user's own file names the agent: the next Send goes.
    await agentRulesFor(r.store).update((f) => void (f.agent = "claude"));
    expect(await r.runner.send(await r.batch("Again"))).toEqual({ handedTo: "claude" });
    expect(r.runner.status().asked).toBe(true);
    await r.phase("finished");
  });

  it("send while the agent is not signed in says so and starts nothing", async () => {
    const r = await rig({ turns: [] }, { agents: [claude({ signedIn: false }), codex] });
    const b = await r.batch("Move the title");
    expect(await r.runner.send(b)).toEqual({ handedTo: null, why: "Claude Code is not signed in" });
    await r.settings({ agent: "codex" });
    await agentRulesFor(r.store).update((f) => void (f.agent = "codex"));
    expect(await r.runner.send(b)).toEqual({ handedTo: null, why: "Codex is not installed" });
    expect(started).toHaveLength(0);
    expect(r.runner.status().phase).not.toBe("starting");
  });

  it("first send starts a session in the project folder with the rushes MCP server and stores the session", async () => {
    const r = await rig({ turns: [[{ stop: "end_turn" }]] });
    const b = await r.batch("Move the title");
    expect(await r.runner.send(b)).toEqual({ handedTo: "claude" });
    await r.phase("finished");
    const log = r.log();
    expect(log.map((m) => m.method).filter(Boolean)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
    const created = log.find((m) => m.method === "session/new");
    expect(created.params.cwd).toBe(r.root);
    expect(created.params.mcpServers[0].name).toBe("rushes");
    const text: string = prompts(log)[0].params.prompt[0].text;
    expect(text).toBe(b.prompt + "\n\n" + AGENT_LINES);
    expect(text.endsWith(AGENT_LINES)).toBe(true);
    const settings = await r.store.read("agent");
    expect(settings.session).toMatchObject({ id: "fake-session-1", agent: "claude" });
    expect(r.runner.status().session).toBe("fake-session-1");
    // The stored prompt is the batch's own; the extra lines go only to the agent.
    expect((await r.store.read("batches")).batches[0].prompt).toBe(b.prompt);
  });

  it("a later send loads the kept session when the agent supports it", async () => {
    const r = await rig({ loadSession: true, turns: [] }, { runner: { idleMs: 30 } });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    await r.waitFor("the first adapter to exit", () => started[0]?.hasExited);
    await r.runner.send(await r.batch("Two"));
    await r.waitFor("the second prompt", () => prompts(r.log()).length === 2);
    expect(started).toHaveLength(2);
    const log = r.log();
    expect(log.filter((m) => m.loaded).map((m) => m.loaded)).toEqual(["fake-session-1"]);
    expect(log.filter((m) => m.method === "session/new")).toHaveLength(1);
    expect(prompts(log)[1].params.sessionId).toBe("fake-session-1");
  });

  it("a later send starts a new session when the agent cannot load sessions", async () => {
    const r = await rig({ loadSession: false, turns: [] }, { runner: { idleMs: 30 } });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const first = (await r.store.read("agent")).session!;
    await r.waitFor("the first adapter to exit", () => started[0]?.hasExited);
    await r.runner.send(await r.batch("Two"));
    await r.waitFor("the second prompt", () => prompts(r.log()).length === 2);
    const log = r.log();
    expect(log.some((m) => m.loaded)).toBe(false);
    expect(log.filter((m) => m.method === "session/new")).toHaveLength(2);
    const second = (await r.store.read("agent")).session!;
    expect(second.agent).toBe("claude");
    expect(second.startedAt >= first.startedAt).toBe(true);
  });

  it("a kept session that cannot be loaded falls back to a new conversation", async () => {
    const r = await rig(
      { loadSession: true, loadFails: "Session not found", turns: [] },
      { settings: { session: { id: "pruned-1", agent: "claude", startedAt: "2026-11-01T00:00:00.000Z" } } },
    );
    const b = await r.batch("One");
    expect(await r.runner.send(b)).toEqual({ handedTo: "claude" });
    await r.phase("finished");
    const log = r.log();
    expect(log.filter((m) => m.loaded).map((m) => m.loaded)).toEqual(["pruned-1"]);
    expect(log.filter((m) => m.method === "session/new")).toHaveLength(1);
    expect(prompts(log).map((m) => m.params.sessionId)).toEqual(["fake-session-1"]);
    expect((await r.store.read("agent")).session).toMatchObject({ id: "fake-session-1", agent: "claude" });
    expect(r.runner.status().lines.map((l) => l.text)).toContain("Started a new conversation (the last one could not be loaded)");
    expect(r.runner.status().error).toBeNull();
    expect(started).toHaveLength(1);
  });

  it("a kept session of another agent is not loaded", async () => {
    const r = await rig({ loadSession: true, turns: [] }, { settings: { session: { id: "codex-session", agent: "codex", startedAt: "2026-11-01T00:00:00.000Z" } } });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    expect(r.log().some((m) => m.loaded)).toBe(false);
    expect((await r.store.read("agent")).session).toMatchObject({ id: "fake-session-1", agent: "claude" });
  });

  it("a second send queues and runs after the first", async () => {
    const r = await rig({ turns: [[{ sleep: 200 }]] });
    const b1 = await r.batch("One");
    const b2 = await r.batch("Two");
    // When the runner moves past b_1, the fake must have seen only one prompt so far.
    const promptsWhenB1Ended: number[] = [];
    r.store.on("agent", (s: AgentStatus) => {
      if (s.batches.length === 1 && s.batches[0] === "b_2") promptsWhenB1Ended.push(prompts(r.log()).length);
    });
    const [one, two] = await Promise.all([r.runner.send(b1), r.runner.send(b2)]);
    expect(one).toEqual({ handedTo: "claude" });
    expect(two).toEqual({ handedTo: "claude" });
    expect(r.runner.status().batches).toEqual(["b_1", "b_2"]);
    expect(r.runner.busy()).toBe(true);
    await r.phase("finished");
    expect(started).toHaveLength(1);
    expect(promptsWhenB1Ended[0]).toBe(1);
    const sent = prompts(r.log()).map((m) => m.params.prompt[0].text);
    expect(sent).toEqual([b1.prompt + "\n\n" + AGENT_LINES, b2.prompt + "\n\n" + AGENT_LINES]);
    expect(r.runner.status().batches).toEqual([]);
    expect(r.runner.busy()).toBe(false);
  });

  it("updates become activity lines with the project root removed", async () => {
    const r = await rig({ turns: [] });
    await r.scenario({
      turns: [[
        { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: `Opened ${r.root}/compositions/engine-sizes.html`, kind: "read" } },
        { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Looking" } } },
        { update: { sessionUpdate: "plan", entries: [{ content: "a" }, { content: "b" }, { content: "c" }] } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } },
      ]],
    });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const texts = r.runner.status().lines.map((l) => l.text);
    expect(texts).toContain("Opened compositions/engine-sizes.html");
    expect(texts).toContain("Planned 3 steps");
    // A read says its title once it completes (round 3), after the plan that came between.
    expect(texts.indexOf("Planned 3 steps")).toBeLessThan(texts.indexOf("Opened compositions/engine-sizes.html"));
    expect(texts.some((t) => t.includes("Looking"))).toBe(false);
    expect(texts.some((t) => t.includes(r.root))).toBe(false);
    for (const l of r.runner.status().lines) expect(Number.isNaN(Date.parse(l.at))).toBe(false);
  });

  it("lines keep the last 200", async () => {
    const r = await rig({ turns: [] });
    const steps = Array.from({ length: 230 }, (_, i) => ({ update: { sessionUpdate: "tool_call", toolCallId: `t${i}`, title: `Step ${i}` } }));
    await r.scenario({ turns: [steps] });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const lines = r.runner.status().lines;
    expect(lines).toHaveLength(200);
    expect(lines.at(-1)!.text).not.toBe("Step 0");
    expect(lines.some((l) => l.text === "Step 229")).toBe(true);
    expect(lines.some((l) => l.text === "Step 0")).toBe(false);
  });

  it("workingOn marks the current note, and is refused for a note that is not sent", async () => {
    const r = await rig({ turns: [[{ sleep: 60000 }]] });
    const b = await r.batch("One");
    await r.store.update("notes", (f) => void addNote(f, { stage: "picture", scope: "whole", text: "Not sent" }));
    const unsent = (await r.store.read("notes")).notes.find((n) => n.text === "Not sent")!;
    await r.runner.send(b);
    await r.phase("working");
    await r.runner.workingOn(b.noteIds[0], "Moving the title up");
    const s = r.runner.status();
    expect(s.current).toEqual({ note: b.noteIds[0], doing: "Moving the title up" });
    expect(s.lines.at(-1)).toMatchObject({ text: "Moving the title up", note: b.noteIds[0] });
    const refused = await r.runner.workingOn(unsent.id, "Something").then(() => null, (e) => e);
    expect(refused).toBeInstanceOf(RushesError);
    expect(refused).toMatchObject({ status: 409, code: "note_not_sent" });
    expect(r.runner.status().current.note).toBe(b.noteIds[0]);
  });

  it("workingOn outside a turn changes nothing, and still refuses a note that is not sent (M2)", async () => {
    const r = await rig({ turns: [] });
    const b = await r.batch("One");
    await r.store.update("notes", (f) => void applyReply(f, { id: b.noteIds[0], reply: "Up or down?" }));
    await r.store.update("notes", (f) => void addNote(f, { stage: "picture", scope: "whole", text: "Not sent" }));
    const unsent = (await r.store.read("notes")).notes.find((n) => n.text === "Not sent")!;
    const heard: AgentStatus[] = [];
    r.store.on("agent", (s: AgentStatus) => heard.push(s));
    // Before any run, and after one has finished.
    await r.runner.workingOn(b.noteIds[0], "Moving the title up");
    expect(r.runner.status().current).toEqual({ note: null, doing: null });
    expect(heard).toEqual([]);
    await r.runner.send(b);
    await r.phase("finished");
    // §35: the run gave the replied note back to to do, so it is no longer the agent's to work on.
    await expect(r.runner.workingOn(b.noteIds[0], "Moving the title up")).rejects.toMatchObject({ status: 409, code: "note_not_sent" });
    expect(r.runner.status().lines.some((l) => l.text === "Moving the title up")).toBe(false);
    await expect(r.runner.workingOn(unsent.id, "Something")).rejects.toMatchObject({ status: 409, code: "note_not_sent" });
  });

  it("when a turn ends, a note the agent replied on goes back to to do and one it never answered stays sent, its batch marked unfinished (M3, §35, §35.7)", async () => {
    const r = await rig({ turns: [[
      { sleep: 300 },
      { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Render" } },
      { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "**Not done yet**, and neither note is " } } },
      { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replied to.\n\nThe render hit the 10-minute limit." } } },
    ], [{ stop: "refusal" }]] });
    const b1 = await r.batch("Done one", "Replied one", "Untouched one");
    await r.runner.send(b1);
    await r.phase("working");
    await r.store.update("notes", (f) => {
      applyReply(f, { id: b1.noteIds[0], reply: "Done.", status: "done" });
      applyReply(f, { id: b1.noteIds[1], reply: "Couldn't find the logo file." });
    });
    await r.phase("finished");
    const after = await notesOf(r.store, b1.noteIds);
    expect(after.map((n) => [noteState(n), n.batch])).toEqual([["done", "b_1"], ["todo", null], ["sent", "b_1"]]);
    // The reply stays on the note it was given back with.
    expect(after[1].replies.map((x) => x.text)).toEqual(["Couldn't find the logo file."]);
    // The batch says why its last note wasn't answered: the first line of what the agent last said.
    const marked = (await r.store.read("batches")).batches.find((b) => b.id === "b_1")!;
    expect(marked.unfinished).toMatchObject({ said: "Not done yet, and neither note is replied to." });
    const texts = r.runner.status().lines.map((l) => l.text);
    expect(texts).toContain("Claude Code finished 2 of 3 notes");
    expect(texts).toContain("1 note the agent replied on is back in to do");
    expect(texts).toContain("1 note was not answered and stays sent");
    expect(await r.waitFor("the Change Log line", async () => (await changeLog(r.store)).find((t) => t.includes("of 3 notes")))).toBe("Claude Code finished 2 of 3 notes");

    // Any stop reason: a refusal that answers nothing leaves b_2's notes sent, and says it ended without answering them.
    const b2 = await r.batch("Two", "Three");
    // b_1's replied note goes again; its untouched one is still sent in b_1, so Send doesn't take it twice.
    expect(b2.noteIds).toHaveLength(3);
    expect(b2.noteIds).not.toContain(b1.noteIds[2]);
    await r.runner.send(b2);
    await r.phase("finished");
    expect((await notesOf(r.store, b2.noteIds)).map(noteState)).toEqual(["sent", "sent", "sent"]);
    // It said nothing this turn: the status line will say the run ended first.
    expect((await r.store.read("batches")).batches.find((b) => b.id === "b_2")!.unfinished).toMatchObject({ said: null });
    expect(r.runner.status().lines.map((l) => l.text)).toContain("Claude Code ended without answering 3 notes (refusal)");
  });

  it("a turn that answers nothing never says it finished, and its notes stay sent (§35.7)", async () => {
    const r = await rig({ turns: [[]] });
    const b = await r.batch("One", "Two");
    await r.runner.send(b);
    await r.phase("finished");
    const texts = r.runner.status().lines.map((l) => l.text);
    expect(texts).toContain("Claude Code ended without answering 2 notes");
    expect(texts.some((t) => t.includes("finished"))).toBe(false);
    expect(texts).toContain("2 notes were not answered and stay sent");
    expect((await notesOf(r.store, b.noteIds)).map((n) => [noteState(n), n.batch])).toEqual([["sent", "b_1"], ["sent", "b_1"]]);
    expect(await r.waitFor("the Change Log line", async () => (await changeLog(r.store)).find((t) => t.includes("without answering")))).toBe("Claude Code ended without answering 2 notes");
  });

  it("Send again hands an unfinished batch over once nothing runs on its film, and says so while one does (§35.7)", async () => {
    const r = await rig({ turns: [[], [{ sleep: 60000 }], []] });
    const b1 = await r.batch("Unanswered");
    await r.runner.send(b1);
    await r.phase("finished");
    const unfinished = (await r.store.read("batches")).batches.find((b) => b.id === "b_1")!;
    expect(unfinished.unfinished).toBeTruthy();

    // A new note on the same film is on its way: Send again on b_1 says so and starts nothing.
    const b2 = await r.batch("New one");
    expect(b2.noteIds).toHaveLength(1);
    await r.runner.send(b2);
    await r.phase("working");
    // The setup sheet's hand-over (I3) never takes an unfinished batch: only Send again does.
    expect(await r.runner.resend(unfinished)).toBeNull();
    expect(await r.runner.resend(unfinished, { unfinished: true })).toEqual({ handedTo: null, why: "Claude Code is still working on this film", busy: true });
    expect(r.runner.status().batches).toEqual(["b_2"]);
    // The mark stays, so Send again is still offered, and the refusal isn't taken as a hand-over refused (I3).
    const kept = (await r.store.read("batches")).batches.find((b) => b.id === "b_1")!;
    expect(kept.unfinished).toBeTruthy();
    expect(kept.undelivered ?? null).toBeNull();

    // Once that run is over, Send again hands it over and takes the mark off.
    await r.runner.stop();
    expect(await r.runner.resend(unfinished, { unfinished: true })).toEqual({ handedTo: "claude" });
    expect((await r.store.read("batches")).batches.find((b) => b.id === "b_1")!.unfinished ?? null).toBeNull();
    await r.phase("finished");
    expect(prompts(r.log()).map((m) => m.params.prompt[0].text).filter((t: string) => t.includes("b_1"))).toHaveLength(2);
  });

  it("a run on another film doesn't hold up Send again (§35.7)", async () => {
    const r = await rig({ turns: [[], [{ sleep: 60000 }]] });
    const b1 = await r.batch("On hero");
    await r.store.update("notes", (f) => { for (const n of f.notes) n.video = "hero"; });
    await r.runner.send(b1);
    await r.phase("finished");
    const b2 = await r.batch("On teaser");
    await r.store.update("notes", (f) => { for (const n of f.notes) if (n.text === "On teaser") n.video = "teaser"; });
    await r.runner.send(b2);
    await r.phase("working");
    const unfinished = (await r.store.read("batches")).batches.find((b) => b.id === "b_1")!;
    expect(await r.runner.resend(unfinished, { unfinished: true })).toEqual({ handedTo: "claude" });
    expect(r.runner.status().batches).toEqual(["b_2", "b_1"]);
  });

  it("a turn that ends with every note done says nothing about notes coming back (M3)", async () => {
    const r = await rig({ turns: [] });
    const b = await r.batch("One");
    await r.store.update("notes", (f) => void applyReply(f, { id: b.noteIds[0], reply: "Done.", status: "done" }));
    await r.runner.send(b);
    await r.phase("finished");
    expect(r.runner.status().lines.some((l) => l.text.includes("not picked up"))).toBe(false);
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["done"]);
  });

  it("a Codex turn that ends in an error (a service error) fails the run with the adapter's words (Task 10, 1)", async () => {
    const message = "The model is overloaded. Try again later.";
    const codexOn: AgentInfo = { ...codex, installed: true, signedIn: true, path: "/usr/local/bin/codex" };
    const r = await rig({ turns: [[{ fail: message }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
    const b = await r.batch("One", "Two");
    await r.store.update("notes", (f) => void applyReply(f, { id: b.noteIds[1], reply: "Couldn't open the file." }));
    expect(await r.runner.send(b)).toEqual({ handedTo: "codex" });
    await r.phase("failed");
    const s = r.runner.status();
    expect(s.error).toBe(message);
    const texts = s.lines.map((l) => l.text);
    expect(texts).toContain(`Codex couldn't finish: ${message}`);
    expect(texts.some((t) => t.includes("finished"))).toBe(false);
    // Both are back in to do, the one the agent replied on too (§35).
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo", "todo"]);
    expect(texts).toContain("2 notes were not picked up and are back in to do");
    expect(await r.waitFor("the Change Log line", async () => (await changeLog(r.store)).find((t) => t.includes("couldn't finish")))).toBe(`Codex couldn't finish: ${message}`);
    // Codex is told Rushes takes its typed failures (the AIR sessionFailure capability), which is how it says so.
    const init = r.log().find((m) => m.method === "initialize");
    expect(init.params.clientCapabilities._meta).toEqual({ jetbrains: { air: { version: 1, capabilities: ["sessionFailure"] } } });
    expect(r.runner.busy()).toBe(false);
  });

  describe("Codex refusing a model for a ChatGPT sign-in", () => {
    const codexOn: AgentInfo = { ...codex, installed: true, signedIn: true, path: "/usr/local/bin/codex" };
    const refusal = (m: string) =>
      `{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The '${m}' model is not supported when using Codex with a ChatGPT account."}}`;
    const models = { current: "gpt-6.3-astra", available: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol"] };
    const modelOf = (log: any[]) => log.filter((m) => "promptModel" in m).map((m) => m.promptModel);

    it("moves the session to a model it can use and sends the same notes again, once", async () => {
      const r = await rig({ models, turns: [[{ fail: refusal("gpt-6.3-astra") }], [{ stop: "end_turn" }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
      const b = await r.batch("One");
      await r.runner.send(b);
      await r.phase("finished");
      const set = r.log().filter((m) => m.method === "session/set_config_option");
      expect(set.map((m) => m.params)).toEqual([{ sessionId: "fake-session-1", configId: "model", value: "gpt-6.1-sol" }]);
      const sent = prompts(r.log());
      expect(sent).toHaveLength(2);
      expect(sent[1].params.prompt).toEqual(sent[0].params.prompt);
      expect(modelOf(r.log())).toEqual(["gpt-6.3-astra", "gpt-6.1-sol"]);
      const texts = r.runner.status().lines.map((l) => l.text);
      expect(texts).toContain("Codex can't use gpt-6.3-astra with a ChatGPT sign-in, so it's on gpt-6.1-sol now and has the notes again");
      expect(texts.some((t) => t.includes("couldn't finish"))).toBe(false);
      expect(r.runner.status().error).toBeNull();
    });

    it("keeps the moved model for the next Send in the same session: no second refusal", async () => {
      const r = await rig({ models, turns: [[{ fail: refusal("gpt-6.3-astra") }], [{ stop: "end_turn" }], [{ stop: "end_turn" }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
      await r.runner.send(await r.batch("One"));
      await r.phase("finished");
      await r.runner.send(await r.batch("Two"));
      await r.waitFor("the second Send's prompt", () => prompts(r.log()).length === 3);
      await r.phase("finished");
      expect(modelOf(r.log())).toEqual(["gpt-6.3-astra", "gpt-6.1-sol", "gpt-6.1-sol"]);
      expect(r.log().filter((m) => m.method === "session/set_config_option")).toHaveLength(1);
    });

    it("fails in plain words when the session offers no model to move to", async () => {
      const r = await rig({ models: { current: "gpt-6.3-astra", available: ["gpt-6.3-astra", "gpt-6.2-sol"] }, turns: [[{ fail: refusal("gpt-6.3-astra") }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
      await r.runner.send(await r.batch("One"));
      await r.phase("failed");
      const words = chatgptRefusalWords("gpt-6.3-astra");
      expect(r.runner.status().error).toBe(words);
      expect(r.runner.status().lines.map((l) => l.text)).toContain(`Codex couldn't finish: ${words}`);
      expect(words).toBe(`gpt-6.3-astra isn't available to Codex with a ChatGPT sign-in. Set one that is for this project: model = "gpt-6.1-sol" in .codex/config.toml`);
      expect(prompts(r.log())).toHaveLength(1);
      expect(r.log().some((m) => m.method === "session/set_config_option")).toBe(false);
    });

    it("fails in plain words, without a third try, when the model it moved to is refused too", async () => {
      const r = await rig({ models, turns: [[{ fail: refusal("gpt-6.3-astra") }], [{ fail: refusal("gpt-6.1-sol") }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
      const b = await r.batch("One");
      await r.runner.send(b);
      await r.phase("failed");
      expect(r.runner.status().error).toBe(chatgptRefusalWords("gpt-6.1-sol"));
      expect(prompts(r.log())).toHaveLength(2);
      expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo"]);
    });

    it("fails in plain words when the move itself is refused", async () => {
      const r = await rig({ models, setModelFails: "No.", turns: [[{ fail: refusal("gpt-6.3-astra") }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
      await r.runner.send(await r.batch("One"));
      await r.phase("failed");
      expect(r.runner.status().error).toBe(chatgptRefusalWords("gpt-6.3-astra"));
      expect(prompts(r.log())).toHaveLength(1);
    });

    it("leaves Claude Code's failures alone, whatever their words", async () => {
      const r = await rig({ models, turns: [[{ fail: refusal("gpt-6.3-astra") }]] });
      await r.runner.send(await r.batch("One"));
      await r.phase("finished");
      expect(r.log().some((m) => m.method === "session/set_config_option")).toBe(false);
      expect(prompts(r.log())).toHaveLength(1);
    });
  });

  it("a job queued while a failed turn is being settled runs next, as after any turn (Task 10 round 2, 3)", async () => {
    const codexOn: AgentInfo = { ...codex, installed: true, signedIn: true, path: "/usr/local/bin/codex" };
    const r = await rig({ turns: [[{ fail: "The model is busy." }], [{ stop: "end_turn" }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
    const b1 = await r.batch("One");
    // Hold the failure's read of the notes, so a Send lands while it is being settled.
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    const read = r.store.read.bind(r.store);
    let holding = true;
    vi.spyOn(r.store, "read").mockImplementation((async (file: string) => {
      if (file === "notes" && holding) {
        holding = false;
        await held;
      }
      return read(file as never);
    }) as typeof r.store.read);
    await r.runner.send(b1);
    const texts = () => r.runner.status().lines.map((l) => l.text);
    await r.waitFor("the failure's line", () => texts().includes("Codex couldn't finish: The model is busy."));
    const b2 = await r.batch("Two");
    expect(await r.runner.send(b2)).toEqual({ handedTo: "codex" });
    release();
    await r.waitFor("the queued batch's prompt", () => prompts(r.log()).length === 2);
    await r.phase("finished");
    expect(r.runner.busy()).toBe(false);
  });

  it("a failure's words are kept to about 200 characters, on one line (Task 10 round 2, 4)", async () => {
    const codexOn: AgentInfo = { ...codex, installed: true, signedIn: true, path: "/usr/local/bin/codex" };
    const long = "The service said no.\n" + "detail ".repeat(100);
    const r = await rig({ turns: [[{ fail: long }]] }, { agents: [claude(), codexOn], settings: { agent: "codex" } });
    await r.runner.send(await r.batch("One"));
    await r.phase("failed");
    const error = r.runner.status().error!;
    expect(error.length).toBeLessThanOrEqual(200);
    expect(error.startsWith("The service said no. detail")).toBe(true);
    expect(error.endsWith("…")).toBe(true);
    expect(r.runner.status().lines.map((l) => l.text)).toContain(`Codex couldn't finish: ${error}`);
  });

  it("Claude Code is not told about AIR: its initialize is as before, and its ended turn finishes as before", async () => {
    const r = await rig({ turns: [[{ stop: "end_turn" }]] });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const init = r.log().find((m) => m.method === "initialize");
    expect(init.params.clientCapabilities).toEqual({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  });

  it("a turn always ends finished, even when a reply ends in a question mark: Rushes doesn't parse prose (§35)", async () => {
    const r = await rig({ turns: [] });
    const b = await r.batch("Move the title");
    await r.store.update("notes", (f) => void applyReply(f, { id: b.noteIds[0], reply: "Up or down?" }));
    await r.runner.send(b);
    await r.phase("finished");
    expect(r.runner.busy()).toBe(false);
    const [n] = await notesOf(r.store, b.noteIds);
    expect(noteState(n)).toBe("todo");
    expect(n.replies.map((x) => x.text)).toEqual(["Up or down?"]);
  });

  it("stop cancels the turn and gives the unfinished notes back", async () => {
    const r = await rig({ turns: [[{ sleep: 60000 }]] });
    const b1 = await r.batch("One", "Two");
    const b2 = await r.batch("Three");
    await r.store.update("notes", (f) => void applyReply(f, { id: b1.noteIds[1], reply: "Done.", status: "done" }));
    await Promise.all([r.runner.send(b1), r.runner.send(b2)]);
    await r.phase("working");
    await r.runner.stop();
    expect(r.log().some((m) => m.method === "session/cancel")).toBe(true);
    const s = r.runner.status();
    expect(s.phase).toBe("idle");
    expect(s.batches).toEqual([]);
    expect(r.runner.busy()).toBe(false);
    expect(started[0].hasExited).toBe(true);
    const [one, two, three] = await notesOf(r.store, [...b1.noteIds, ...b2.noteIds]);
    expect([one.status, one.batch]).toEqual(["todo", null]);
    expect([two.status, two.batch]).toEqual(["done", "b_1"]);
    expect([three.status, three.batch]).toEqual(["todo", null]);
    expect(await changeLog(r.store)).toContain("Stopped Claude Code");
    // The session is kept for the next send.
    expect((await r.store.read("agent")).session?.id).toBe("fake-session-1");
  });

  it("stop is never a failure, even when the adapter exits on cancel", async () => {
    const r = await rig({ exitOnCancel: true, turns: [[{ sleep: 60000 }]] });
    const heard: AgentStatus[] = [];
    r.store.on("agent", (s: AgentStatus) => heard.push(s));
    const b = await r.batch("One");
    await r.runner.send(b);
    await r.phase("working");
    await r.runner.stop();
    expect(r.runner.status()).toMatchObject({ phase: "idle", error: null });
    // close waits for every write a stray failure would have started.
    await r.runner.close();
    const phases = heard.map((s) => s.phase).filter((p, i, all) => p !== all[i - 1]);
    expect(phases).toEqual(["starting", "working", "idle"]);
    const texts = await changeLog(r.store);
    expect(texts).toContain("Stopped Claude Code");
    expect(texts.some((t) => t.includes("stopped unexpectedly"))).toBe(false);
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo"]);
  });

  it("a plain refusal is not flagged as stopped", async () => {
    const r = await rig({ turns: [] }, { settings: { on: false } });
    expect(await r.runner.send(await r.batch("One"))).not.toHaveProperty("stopped");
  });

  it("stop with nothing running changes nothing", async () => {
    const r = await rig({ turns: [] });
    const heard: AgentStatus[] = [];
    r.store.on("agent", (s: AgentStatus) => heard.push(s));
    await r.runner.stop();
    expect(heard).toEqual([]);
    expect(await changeLog(r.store)).not.toContain("Stopped Claude Code");
  });

  it("stop while the adapter is starting kills it and gives the notes back", async () => {
    // An adapter that never answers initialize, so the run stays in starting until Stop.
    const r = await rig({ turns: [] }, { runner: { spec: (_a, root) => ({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: {}, cwd: root }) } });
    const b = await r.batch("One");
    const sending = r.runner.send(b);
    await r.phase("starting");
    await r.runner.stop();
    // Flagged, so the desk doesn't copy the prompt after the user pressed Stop.
    expect(await sending).toEqual({ handedTo: null, why: "Stopped before the agent started", stopped: true });
    expect(r.runner.status().phase).toBe("idle");
    expect(started.every((c) => c.hasExited)).toBe(true);
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo"]);
  });

  it("adapter exit mid-turn fails the run and recalls its notes", async () => {
    const r = await rig({ loadSession: true, turns: [[{ stderr: "warming up\nboom: out of memory\n" }, { crash: 3 }]] });
    const b = await r.batch("One");
    await r.runner.send(b);
    await r.phase("failed");
    expect(r.runner.status().error).toBe("Claude Code stopped unexpectedly: boom: out of memory");
    await r.waitFor("the notes to come back", async () => (await notesOf(r.store, b.noteIds)).every((n) => noteState(n) === "todo"));
    await r.waitFor("the Change Log line", async () => (await changeLog(r.store)).some((t) => t.startsWith("Claude Code stopped unexpectedly")));
    expect(r.runner.busy()).toBe(false);
    // The next send starts a fresh adapter and loads the kept session.
    await r.scenario({ loadSession: true, turns: [] });
    expect(await r.runner.send(await r.batch("Two"))).toEqual({ handedTo: "claude" });
    await r.phase("finished");
    expect(started).toHaveLength(2);
    expect(r.log().filter((m) => m.loaded).map((m) => m.loaded)).toEqual(["fake-session-1"]);
    expect(r.runner.status().error).toBeNull();
  });

  it("adapter exit mid-turn recalls the queued batches too", async () => {
    const r = await rig({ turns: [[{ sleep: 150 }, { crash: 4 }]] });
    const b1 = await r.batch("One");
    const b2 = await r.batch("Two", "Three");
    await Promise.all([r.runner.send(b1), r.runner.send(b2)]);
    expect(r.runner.status().batches).toEqual(["b_1", "b_2"]);
    await r.phase("failed");
    expect(r.runner.status().batches).toEqual([]);
    const ids = [...b1.noteIds, ...b2.noteIds];
    await r.waitFor("every note to come back", async () => (await notesOf(r.store, ids)).every((n) => noteState(n) === "todo" && n.batch === null));
    expect(prompts(r.log())).toHaveLength(1);
  });

  it("adapter exit with no stderr says only that it stopped", async () => {
    const r = await rig({ turns: [[{ crash: 1 }]] });
    await r.runner.send(await r.batch("One"));
    await r.phase("failed");
    expect(r.runner.status().error).toBe("Claude Code stopped unexpectedly");
  });

  it("an adapter that fails to start fails the send, which says why, and recalls its notes", async () => {
    const r = await rig({ exitOnStart: 7, turns: [] });
    const b = await r.batch("One");
    const b2 = await r.batch("Two");
    // A second Send joins the start in flight, and is refused with it.
    const [result, second] = await Promise.all([r.runner.send(b), r.runner.send(b2)]);
    expect(result.handedTo).toBeNull();
    const why = (result as { why: string }).why;
    expect(why).toMatch(/Claude Code/);
    // R12: a refusal after a start began carries recalled, so the desk doesn't copy the prompt.
    expect(result).toEqual({ handedTo: null, why, recalled: true });
    expect(second).toEqual({ handedTo: null, why, recalled: true });
    expect((await notesOf(r.store, b2.noteIds)).map(noteState)).toEqual(["todo"]);
    const s = r.runner.status();
    expect(s.phase).toBe("failed");
    expect(s.error).toBe(why);
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo"]);
    expect(r.runner.busy()).toBe(false);
  });

  it("an adapter that never finishes starting fails after startMs, is killed, and gives its notes back", async () => {
    const r = await rig({ hangOnInitialize: true, turns: [] }, { runner: { startMs: 300 } });
    const b = await r.batch("One");
    const t0 = Date.now();
    const result = await r.runner.send(b);
    expect(Date.now() - t0).toBeLessThan(3000);
    // R12: the notes were recalled, so the desk doesn't copy the prompt.
    expect(result).toEqual({ handedTo: null, why: "Claude Code did not start within 0.3 seconds", recalled: true });
    const s = r.runner.status();
    expect(s.phase).toBe("failed");
    expect(s.error).toBe("Claude Code did not start within 0.3 seconds");
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo"]);
    expect(r.runner.busy()).toBe(false);
    await r.waitFor("the adapter to exit", () => started[0].hasExited);
    // The next Send starts a fresh adapter.
    await r.scenario({ turns: [] });
    expect(await r.runner.send(await r.batch("Two"))).toEqual({ handedTo: "claude" });
  });

  it("the start timeout defaults to two minutes and says so", async () => {
    expect(AGENT_START_MS).toBe(120_000);
    const r = await rig({ hangOnInitialize: true, turns: [] }, { runner: { startMs: 120_000 } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sending = r.runner.send(await r.batch("One"));
      // Only setTimeout is faked: setImmediate still turns, so poll with it.
      for (let i = 0; i < 1000 && r.runner.status().phase !== "starting"; i++) await new Promise((ok) => setImmediate(ok));
      expect(r.runner.status().phase).toBe("starting");
      await vi.advanceTimersByTimeAsync(119_000);
      expect(r.runner.status().phase).toBe("starting");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await sending).toEqual({ handedTo: null, why: "Claude Code did not start within 2 minutes", recalled: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the adapter exits after idleMs with nothing to do, keeping the session", async () => {
    const r = await rig({ turns: [] }, { runner: { idleMs: 50 } });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    await r.waitFor("the adapter to exit", () => started[0].hasExited);
    expect((await r.store.read("agent")).session?.id).toBe("fake-session-1");
    expect(r.runner.status().phase).toBe("finished");
    expect(r.runner.status().session).toBe("fake-session-1");
  });

  it("the adapter stays up between turns while idleMs has not passed", async () => {
    const r = await rig({ turns: [] });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    await r.runner.send(await r.batch("Two"));
    await r.waitFor("the second prompt", () => prompts(r.log()).length === 2);
    await r.phase("finished");
    expect(started).toHaveLength(1);
    expect(r.log().filter((m) => m.method === "initialize")).toHaveLength(1);
  });

  it("every status change is announced on the store", async () => {
    const r = await rig({ turns: [[{ update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Ran the render" } }]] });
    const heard: AgentStatus[] = [];
    r.store.on("agent", (s: AgentStatus) => heard.push(s));
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const phases = heard.map((s) => s.phase).filter((p, i, all) => p !== all[i - 1]);
    expect(phases).toEqual(["starting", "working", "finished"]);
    expect(heard.some((s) => s.lines.some((l) => l.text === "Ran the render"))).toBe(true);
    expect(heard.at(-1)).toEqual(r.runner.status());
    expect(heard[0]).toMatchObject({ on: true, agent: "claude", batches: ["b_1"], asks: [], error: null });
  });

  it("the Change Log gets the milestones, not the activity", async () => {
    const r = await rig({ turns: [[{ update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Ran the render" } }]] });
    await r.runner.send(await r.batch("One"));
    await r.phase("finished");
    const texts = await r.waitFor("the ended line", async () => {
      const t = await changeLog(r.store);
      return t.some((x) => x.includes("without answering")) ? t : null;
    });
    expect(texts).toContain("Claude Code started on 1 note");
    expect(texts.some((t) => t.includes("Ran the render"))).toBe(false);
  });

  it("§30: a batch with notes on two films writes its Change Log lines once per film, each with its own count", async () => {
    const r = await rig({ turns: [[{ sleep: 200 }]] });
    // Two notes on Hero and one on Teaser, then the batch that holds all three.
    const b = await r.batch("One", "Two", "Three");
    await r.store.update("notes", (f) => {
      for (const n of f.notes) n.video = n.text === "Three" ? "teaser" : "hero";
    });
    await r.runner.send(b);
    await r.phase("working");
    // The agent answers One and Three; Two it never gets to (§35.7: only answered notes count as finished).
    await r.store.update("notes", (f) => {
      applyReply(f, { id: b.noteIds[0], reply: "Done.", status: "done" });
      applyReply(f, { id: b.noteIds[2], reply: "Done.", status: "done" });
    });
    await r.phase("finished");
    const lines = await r.waitFor("both films' finished lines", async () => {
      const e = (await r.store.read("log")).entries.filter((x) => x.by === "rushes" && /finished/.test(x.text));
      return e.length === 2 ? e : null;
    });
    expect(lines.map((e) => [e.video, e.text]).sort()).toEqual([
      ["hero", "Claude Code finished 1 of 2 notes"],
      ["teaser", "Claude Code finished 1 note"],
    ]);
    const started = (await r.store.read("log")).entries.filter((x) => /started on/.test(x.text)).map((e) => [e.video, e.text]).sort();
    expect(started).toEqual([
      ["hero", "Claude Code started on 2 notes"],
      ["teaser", "Claude Code started on 1 note"],
    ]);
    // The live strip still tells the run as one: 3 notes.
    expect(r.runner.status().lines.map((l) => l.text)).toContain("Claude Code finished 2 of 3 notes");
  });

  it("Activity names a batch's turn by how many notes it holds, never by the batch's id (M7)", async () => {
    const r = await rig({ turns: [[], []] });
    const texts = () => r.runner.status().lines.map((l) => l.text);
    await r.runner.send(await r.batch("One"));
    await r.waitFor("the first turn to end", () => texts().includes("Claude Code ended without answering 1 note"));
    expect(texts()).toContain("Claude Code started on 1 note");
    await r.phase("finished");
    // §35.7: the first note, left unanswered, stays sent: the next batch holds only the two new ones.
    const b2 = await r.batch("Two", "Three");
    expect(b2.noteIds).toHaveLength(2);
    await r.runner.send(b2);
    await r.waitFor("the second turn to end", () => texts().includes("Claude Code ended without answering 2 notes"));
    expect(texts()).toContain("Claude Code started on 2 notes");
    expect(texts().some((t) => /\bb_\d/.test(t))).toBe(false);
  });

  it("close during a turn ends the adapter and puts the in-flight and queued batches' notes back in to do (I3)", async () => {
    const r = await rig({ turns: [[{ sleep: 60000 }]] });
    const b = await r.batch("One", "Two");
    await r.runner.send(b);
    await r.phase("working");
    const queued = await r.batch("Three");
    await r.runner.send(queued);
    // A note the agent already finished stays done.
    await r.store.update("notes", (f) => void applyReply(f, { id: b.noteIds[1], reply: "Done.", status: "done" }));
    await r.runner.close();
    expect(started[0].hasExited).toBe(true);
    expect((await notesOf(r.store, b.noteIds)).map(noteState)).toEqual(["todo", "done"]);
    expect((await notesOf(r.store, queued.noteIds)).map(noteState)).toEqual(["todo"]);
    expect(await r.runner.send(await r.batch("Four"))).toMatchObject({ handedTo: null });
  });

  it("status reads the switch and the agent from agent.json", async () => {
    const r = await rig({ turns: [] });
    await r.waitFor("the settings to load", () => r.runner.status().on);
    expect(r.runner.status()).toMatchObject({ on: true, agent: "claude", phase: "idle" });
    await r.settings({ on: false });
    await r.waitFor("the switch to go off", () => r.runner.status().phase === "off");
    expect(r.runner.status().on).toBe(false);
  });
});
