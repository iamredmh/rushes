// §34: the adapters are fetched once, ahead of time, into the cache folder: never at Send time, never with npx.
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ADAPTERS, cacheDir, connectorDir, connectorEntry, connectorStatus, ensureConnector, prepareConnectors, resetConnectors, sweepStale, type NpmRunner,
} from "../../../src/server/agent/connectors.js";

let base: string;
beforeEach(async () => {
  resetConnectors();
  base = await mkdtemp(join(tmpdir(), "rushes-connectors-"));
});
afterEach(async () => rm(base, { recursive: true, force: true }));

/** A fake npm that installs the package the way npm would: node_modules/<pkg>/package.json with a bin. */
function fakeNpm(o: { fail?: string; delayMs?: number } = {}): NpmRunner & { calls: { args: string[]; cwd: string }[] } {
  const calls: { args: string[]; cwd: string }[] = [];
  const npm = (async (args: string[], cwd: string) => {
    calls.push({ args, cwd });
    if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
    if (o.fail) return { code: 1, out: `npm error code ENOTFOUND\nnpm error ${o.fail}\n` };
    const prefix = args[args.indexOf("--prefix") + 1];
    const spec = args.at(-1)!;
    const pkg = spec.slice(0, spec.lastIndexOf("@"));
    const dir = join(prefix, "node_modules", ...pkg.split("/"));
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: pkg, bin: { x: "dist/index.js" } }));
    await writeFile(join(dir, "dist", "index.js"), "");
    return { code: 0, out: "" };
  }) as NpmRunner & { calls: { args: string[]; cwd: string }[] };
  npm.calls = calls;
  return npm;
}

describe("cacheDir", () => {
  it("XDG_CACHE_HOME first, then each OS's own cache folder", () => {
    expect(cacheDir({ XDG_CACHE_HOME: "/x" }, "darwin", "/Users/r")).toBe(join("/x", "rushes"));
    expect(cacheDir({}, "darwin", "/Users/r")).toBe(join("/Users/r", "Library", "Caches", "rushes"));
    expect(cacheDir({}, "linux", "/home/r")).toBe(join("/home/r", ".cache", "rushes"));
    expect(cacheDir({ LOCALAPPDATA: "C:/L" }, "win32", "C:/U")).toBe(join("C:/L", "rushes", "Cache"));
    expect(cacheDir({ XDG_CACHE_HOME: "relative" }, "linux", "/home/r")).toBe(join("/home/r", ".cache", "rushes"));
  });
});

describe("ensureConnector", () => {
  it("installs the pinned adapter without its bundled agent, from the cache folder, and returns its start file", async () => {
    const npm = fakeNpm();
    const entry = await ensureConnector("claude", { base, npm });
    expect(entry).toBe(join(connectorDir("claude", base), "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"));
    const { args, cwd } = npm.calls[0];
    expect(args).toContain("--omit=optional");
    expect(args).toContain("--ignore-scripts");
    expect(args.at(-1)).toBe(`${ADAPTERS.claude.pkg}@${ADAPTERS.claude.version}`);
    // Never npx, and never run from a project: a project's .npmrc can't redirect it.
    expect(args).not.toContain("-y");
    expect(cwd.startsWith(join(base, "connectors"))).toBe(true);
    expect(connectorStatus("claude", base)).toEqual({ state: "ready" });
  });

  it("downloads once: a second call while the first runs waits for it, and later calls don't run npm", async () => {
    const npm = fakeNpm({ delayMs: 50 });
    const a = ensureConnector("codex", { base, npm });
    expect(connectorStatus("codex", base)).toEqual({ state: "fetching" });
    const b = ensureConnector("codex", { base, npm });
    expect(await a).toBe(await b);
    await ensureConnector("codex", { base, npm });
    expect(npm.calls).toHaveLength(1);
  });

  it("a failure says why in plain words, leaves nothing half-done, and the next call tries again", async () => {
    await expect(ensureConnector("claude", { base, npm: fakeNpm({ fail: "getaddrinfo ENOTFOUND registry.npmjs.org" }) })).rejects.toThrow(
      /Couldn't download the Claude Code connector: .*ENOTFOUND/,
    );
    expect(connectorStatus("claude", base).state).toBe("failed");
    expect(connectorEntry("claude", base)).toBeNull();
    expect(await ensureConnector("claude", { base, npm: fakeNpm() })).toContain("claude-agent-acp");
  });

  it("a folder without its ready mark is never used", async () => {
    const dir = join(connectorDir("claude", base), "node_modules", "@agentclientprotocol", "claude-agent-acp");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ bin: "dist/index.js" }));
    expect(connectorEntry("claude", base)).toBeNull();
    expect(connectorStatus("claude", base)).toEqual({ state: "missing" });
  });
});

describe("prepareConnectors", () => {
  it("fetches for each installed agent only, and never under the test runner unless asked", async () => {
    const got: string[] = [];
    const ensure = async (a: "claude" | "codex") => void got.push(a) as unknown as string;
    const detect = async () => [{ id: "claude" as const, installed: true }, { id: "codex" as const, installed: false }];
    await prepareConnectors(detect, { env: { NODE_ENV: "test" }, base, ensure });
    expect(got).toEqual([]);
    await prepareConnectors(detect, { env: { NODE_ENV: "test", RUSHES_FETCH_CONNECTORS: "1" }, base, ensure });
    expect(got).toEqual(["claude"]);
  });

  it("a failed fetch is logged, never thrown", async () => {
    const lines: string[] = [];
    await prepareConnectors(async () => [{ id: "codex" as const, installed: true }], {
      env: {}, base, ensure: async () => { throw new Error("Couldn't download the Codex connector: offline"); }, log: (l) => lines.push(l),
    });
    expect(lines[0]).toContain("offline");
  });
});

/** A pid that belongs to no running process: one that was started and has ended. */
async function deadPid(): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  return spawnSync(process.execPath, ["-e", ""]).pid!;
}
const names = async () => (await readdir(join(base, "connectors"))).sort();

describe("§42.5 abandoned installs", () => {
  it("processes starting together install once: the others wait for the one fetching and use its result", async () => {
    const npm = fakeNpm({ delayMs: 80 });
    // Each call stands for another process: none of them knows what the others are doing (no shared in-flight fetch).
    const runs: Promise<string>[] = [];
    for (let i = 0; i < 6; i++) {
      resetConnectors();
      runs.push(ensureConnector("claude", { base, npm }));
    }
    const entries = await Promise.all(runs);
    expect(new Set(entries).size).toBe(1);
    expect(npm.calls).toHaveLength(1);
    // Nothing left in the cache but the finished adapter.
    expect(await names()).toEqual([`claude-${ADAPTERS.claude.version}`]);
  });

  it("a fetch that fails leaves no install folder and no lock", async () => {
    await expect(ensureConnector("claude", { base, npm: fakeNpm({ fail: "offline" }) })).rejects.toThrow(/Couldn't download/);
    expect(await names()).toEqual([]);
  });

  it("a lock left by a process that died is taken over, and the install goes ahead", async () => {
    const dir = connectorDir("claude", base);
    await mkdir(`${dir}.lock`, { recursive: true });
    await writeFile(join(`${dir}.lock`, "owner"), `${await deadPid()} ${Date.now()}\n`);
    const npm = fakeNpm();
    await ensureConnector("claude", { base, npm });
    expect(npm.calls).toHaveLength(1);
    expect(await names()).toEqual([`claude-${ADAPTERS.claude.version}`]);
  });

  it("sweepStale removes the install folders of processes that are gone, and of fetches older than any fetch can run, and keeps a live one", async () => {
    const root = join(base, "connectors");
    const dir = connectorDir("claude", base);
    const gone = `${dir}.tmp-${await deadPid()}-${Date.now()}`;
    const ancient = `${dir}.tmp-${process.pid}-${Date.now() - 3 * 60 * 60_000}`;
    const live = `${dir}.tmp-${process.pid}-${Date.now()}`;
    for (const d of [gone, ancient, live, `${dir}.something-else`]) {
      await mkdir(join(d, "node_modules"), { recursive: true });
      await writeFile(join(d, "node_modules", "x"), "x".repeat(100));
    }
    const removed = await sweepStale(base);
    expect(removed.sort()).toEqual([gone, ancient].map((p) => p.slice(root.length + 1)).sort());
    expect(await names()).toEqual([live, `${dir}.something-else`].map((p) => p.slice(root.length + 1)).sort());
  });

  it("an install sweeps what an earlier killed process left, and prepareConnectors does too when nothing needs fetching", async () => {
    const dir = connectorDir("claude", base);
    const left = `${dir}.tmp-${await deadPid()}-${Date.now()}`;
    await mkdir(join(left, "node_modules"), { recursive: true });
    await ensureConnector("claude", { base, npm: fakeNpm() });
    expect(await names()).toEqual([`claude-${ADAPTERS.claude.version}`]);
    // Again, with the adapter already there: the start-up sweep alone.
    await mkdir(join(`${dir}.tmp-${await deadPid()}-${Date.now()}`, "node_modules"), { recursive: true });
    await prepareConnectors(async () => [{ id: "claude" as const, installed: true }], { env: {}, base });
    expect(await names()).toEqual([`claude-${ADAPTERS.claude.version}`]);
  });

  it("sweepStale on a cache with no connectors folder is quiet", async () => {
    expect(await sweepStale(join(base, "nowhere"))).toEqual([]);
  });
});
