// §41 house rules for agents: rushes_get_rules, rushes_suggest_rule, the rules in rushes_get_batch, and `rushes rules`.
// The agent reads and offers; nothing it does turns a rule on.
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject } from "../helpers/tmp.js";
import { startServer } from "../../src/server/start.js";
import { createMcpServer } from "../../src/mcp/tools.js";
import { RushesClient } from "../../src/mcp/client.js";
import { main, type Io } from "../../src/cli/main.js";

async function rig() {
  const { root } = await tmpProject("lumen");
  const s = await startServer(root, { port: 0 });
  const server = createMcpServer({ client: async () => new RushesClient(s.url), openBrowser: () => undefined, doctor: async () => [] });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { isError: !!r.isError, text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  const id = ((await (await fetch(`${s.url}/api/health`)).json()) as { id: string }).id;
  /** As the desk: the user's own request. */
  const desk = async (method: string, path: string, json: unknown) =>
    (await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", "x-rushes-project": id }, body: JSON.stringify(json) })).json() as Promise<any>;
  const note = async (text: string) => (await desk("POST", "/api/notes", { stage: "script", scope: "whole", text })).note.id as string;
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), cwd: root, openBrowser: () => undefined, ensure: { spawnServer: () => { throw new Error("no spawn"); }, timeoutMs: 300 } };
    const code = await main(args, io);
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const close = async () => { await client.close(); await s.close(); };
  return { call, desk, note, cli, close, client };
}

describe("house rules for agents (§41)", () => {
  it("rushes_suggest_rule offers; rushes_get_rules shows it waiting; only the desk keeps it; then batches carry it", async () => {
    const t = await rig();
    const a = await t.note("Effects too loud");
    const b = await t.note("Effects over the music again");
    const one = await t.call("rushes_suggest_rule", { text: "Sound effects sit 3 dB under the music.", from: [a] });
    expect(one.isError).toBe(true);
    const offer = await t.call("rushes_suggest_rule", { text: "Sound effects sit 3 dB under the music.", from: [a, b] });
    expect(offer.isError).toBe(false);
    expect(offer.json.rule).toMatchObject({ status: "offered", by: "agent" });
    expect((await t.call("rushes_get_rules")).json.rules).toMatchObject([{ status: "offered" }]);
    await t.desk("POST", `/api/rules/${offer.json.rule.id}/keep`, {});
    await t.desk("POST", "/api/batches", {});
    const batch = await t.call("rushes_get_batch");
    expect(batch.json.rules).toEqual(["Sound effects sit 3 dB under the music."]);
    expect(batch.json.batch.prompt).toMatch(/^House rules for this project.*\n1\. Sound effects sit 3 dB under the music\./);
    await t.close();
  });

  it("the tools say what a rule is, that the user decides, and get_batch names the rules", async () => {
    const t = await rig();
    const { tools } = await t.client.listTools();
    const desc = (n: string) => tools.find((x) => x.name === n)!.description!;
    expect(desc("rushes_get_rules")).toMatch(/follow every rule that is on/);
    expect(desc("rushes_suggest_rule")).toMatch(/changes nothing until they keep it/);
    expect(desc("rushes_suggest_rule")).toMatch(/can't turn a rule on yourself/);
    expect(desc("rushes_get_batch")).toMatch(/`rules` are the project's house rules/);
    expect((await t.call("rushes_suggest_rule", { text: "x", from: ["n_1", "n_2"] })).text).toMatch(/no note/);
    await t.close();
  });

  it("rushes rules lists them; rushes rules suggest offers one", async () => {
    const t = await rig();
    expect((await t.cli(["rules"])).out).toBe("No house rules yet.");
    const a = await t.note("one");
    const b = await t.note("two");
    const offered = await t.cli(["rules", "suggest", "Fades", "at", "least", "a", "second.", "--from", `${a},${b}`]);
    expect(offered.code).toBe(0);
    expect(offered.out).toMatch(/^Offered house rule r_\w+: Fades at least a second\.\nIt shows in the user's notes panel/);
    expect((await t.cli(["rules"])).out).toMatch(/^r_\w+  offered Fades at least a second\.  \(from 2 notes\)$/);
    expect((await t.cli(["rules", "suggest", "Only one", "--from", a])).code).toBe(2);
    expect(JSON.parse((await t.cli(["rules", "--json"])).out)).toHaveLength(1);
    await t.close();
  });
});
