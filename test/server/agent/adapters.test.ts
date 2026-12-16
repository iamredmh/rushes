import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ADAPTERS, AGENT_MODE, ASK_MODE, CODEX_CHATGPT_MODELS, adapterSpec, chatgptFallback, chatgptRefusal, modeFor, rushesMcp, sessionSetup } from "../../../src/server/agent/adapters.js";
import { modelIds } from "../../../src/server/agent/acp.js";
import type { AgentInfo } from "../../../src/server/agent/detect.js";

const root = "/tmp/some project";
const claude: AgentInfo = { id: "claude", name: "Claude Code", installed: true, signedIn: true, path: "/usr/local/bin/claude", signIn: "claude auth login" };
const codex: AgentInfo = { id: "codex", name: "Codex", installed: true, signedIn: true, path: "/opt/homebrew/bin/codex", signIn: "codex login" };

describe("adapterSpec", () => {
  it("§34: runs the cached connector with this Node, from outside the project, and points it at the user's claude", () => {
    const entry = join("/cache", "rushes", "connectors", "claude-0.107.3", "node_modules", "x", "dist", "index.js");
    const spec = adapterSpec(claude, root, "project-edits", entry);
    expect(spec).toMatchObject({ command: process.execPath, args: [entry], cwd: dirname(entry), env: { CLAUDE_CODE_EXECUTABLE: "/usr/local/bin/claude" } });
    expect(spec.command).not.toBe("npx");
    expect(spec.cwd).not.toBe(root);
    expect(ADAPTERS.claude.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ADAPTERS.codex.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("gives Codex its detected binary and not the Claude variable", () => {
    const spec = adapterSpec(codex, root, "project-edits", "/c/codex-acp/dist/index.js");
    expect(spec.args).toEqual(["/c/codex-acp/dist/index.js"]);
    expect(spec.env.CODEX_PATH).toBe("/opt/homebrew/bin/codex");
    expect(spec.env.CLAUDE_CODE_EXECUTABLE).toBeUndefined();
  });
  it("starts Codex in read-only, where its approvals come to Rushes, never in its self-reviewing modes (R15)", () => {
    const env = adapterSpec(codex, root).env;
    expect(env.INITIAL_AGENT_MODE).toBe("read-only");
    expect(ASK_MODE.codex).toBe("read-only");
    expect(["agent", "agent-full-access"]).not.toContain(env.INITIAL_AGENT_MODE);
    expect(adapterSpec(claude, root).env.INITIAL_AGENT_MODE).toBeUndefined();
  });
  it("gives both adapters the extended PATH, deduplicated", () => {
    for (const agent of [claude, codex]) {
      const parts = adapterSpec(agent, root).env.PATH.split(delimiter);
      const want = process.platform === "win32" ? [dirname(process.execPath), join(homedir(), ".local", "bin")] : ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];
      for (const dir of want) expect(parts).toContain(dir);
      expect(new Set(parts.map((p) => (process.platform === "win32" ? p.toLowerCase() : p))).size).toBe(parts.length);
    }
  });
});

describe("§33: each menu row's agent mode", () => {
  it("maps Manual and Accept edits to the ask modes, Auto and Bypass to the agent's own", () => {
    expect(AGENT_MODE).toEqual({
      "ask-all": { claude: "default", codex: "read-only" },
      "project-edits": { claude: "default", codex: "read-only" },
      auto: { claude: "auto", codex: "agent" },
      bypass: { claude: "bypassPermissions", codex: "agent-full-access" },
    });
    expect(modeFor("claude", "auto")).toBe("auto");
  });
  it("starts Codex with the row's INITIAL_AGENT_MODE, read-only when no row is given", () => {
    expect(adapterSpec(codex, root).env.INITIAL_AGENT_MODE).toBe("read-only");
    expect(adapterSpec(codex, root, "ask-all").env.INITIAL_AGENT_MODE).toBe("read-only");
    expect(adapterSpec(codex, root, "auto").env.INITIAL_AGENT_MODE).toBe("agent");
    expect(adapterSpec(codex, root, "bypass").env.INITIAL_AGENT_MODE).toBe("agent-full-access");
    expect(adapterSpec(claude, root, "auto").env.INITIAL_AGENT_MODE).toBeUndefined();
  });
  it("asks Claude for the row's mode in configOptions", () => {
    const mode = (l?: Parameters<typeof sessionSetup>[1]) => (sessionSetup("claude", l).configOptions as { configId: string; value: string }[])[0];
    expect(mode()).toEqual({ configId: "mode", value: "default" });
    expect(mode("auto")).toEqual({ configId: "mode", value: "auto" });
    expect(mode("bypass")).toEqual({ configId: "mode", value: "bypassPermissions" });
    expect(sessionSetup("codex", "auto")).toEqual({});
  });
});

describe("rushesMcp", () => {
  it("runs this package's CLI with the project folder", () => {
    const spec = rushesMcp(root);
    expect(spec).toMatchObject({ name: "rushes", command: process.execPath, env: [] });
    // R17: pinned to the project, so its tools refuse any other folder.
    expect(spec.args.slice(1)).toEqual(["mcp", root, "--pinned"]);
    expect(spec.args[0].endsWith(join("dist", "cli", "index.js"))).toBe(true);
    // dist/cli/index.js sits under the package root, the folder holding package.json.
    expect(existsSync(join(dirname(dirname(dirname(spec.args[0]))), "package.json"))).toBe(true);
  });
});

describe("Codex and a ChatGPT sign-in", () => {
  it("reads the refused model from Codex's raw error, and nothing from any other failure", () => {
    const raw = `{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."}}`;
    expect(chatgptRefusal(raw)).toBe("gpt-6.3-astra");
    expect(chatgptRefusal("The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.")).toBe("gpt-6.2-sol");
    expect(chatgptRefusal("The model is overloaded.")).toBeNull();
    expect(chatgptRefusal("The 'x' model is not supported in this region.")).toBeNull();
  });

  it("moves only to an offered model, never the refused one", () => {
    expect(CODEX_CHATGPT_MODELS[0]).toBe("gpt-6.1-sol");
    expect(chatgptFallback(["gpt-6.3-astra", "gpt-6.1-sol"], "gpt-6.3-astra")).toBe("gpt-6.1-sol");
    expect(chatgptFallback(["gpt-6.3-astra"], "gpt-6.3-astra")).toBeNull();
    expect(chatgptFallback(["gpt-6.1-sol"], "gpt-6.1-sol")).toBeNull();
    expect(chatgptFallback([], "gpt-6.3-astra")).toBeNull();
  });

  it("reads a setup response's models, flat or grouped, and none when there is no model option", () => {
    const flat = { configOptions: [{ id: "mode", options: [{ value: "read-only" }] }, { id: "model", type: "select", options: [{ value: "a" }, { value: "b" }] }] };
    expect(modelIds(flat)).toEqual(["a", "b"]);
    const grouped = { configOptions: [{ id: "model", options: [{ group: "g1", name: "G1", options: [{ value: "a" }] }, { group: "g2", name: "G2", options: [{ value: "b" }] }] }] };
    expect(modelIds(grouped)).toEqual(["a", "b"]);
    expect(modelIds({})).toEqual([]);
    expect(modelIds(null)).toEqual([]);
  });
});
