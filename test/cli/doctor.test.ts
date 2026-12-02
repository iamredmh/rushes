import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tmpProject } from "../helpers/tmp.js";
import { runDoctor, realDoctorEnv, type DoctorEnv } from "../../src/cli/doctor.js";
import { main, type Io } from "../../src/cli/main.js";
import { startServer } from "../../src/server/start.js";
import { lockPath } from "../../src/server/lock.js";
import { RUSHES_DIR } from "../../src/core/store.js";
import { createMcpServer } from "../../src/mcp/tools.js";
import { stdioContext } from "../../src/mcp/stdio.js";
import type { BrowserInfo } from "../../src/tools/browser.js";
import type { ToolInfo, ToolName } from "../../src/tools/ffmpeg.js";

const dirs: string[] = [];
afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

async function tmpHome() {
  const home = await mkdtemp(join(tmpdir(), "rushes doctor home "));
  dirs.push(home);
  return home;
}

/** A bare HTTP server that answers /api/health with `body`, for serverCheck's fetch to talk to. */
async function fakeHealthServer(body: Record<string, unknown>): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const tool = (t: ToolName, rest: Partial<ToolInfo>): ToolInfo => ({ tool: t, source: null, path: null, version: null, pathProblem: null, own: { state: "missing" }, ...rest });
const path = (t: ToolName, version: string) => tool(t, { source: "path", path: `/usr/bin/${t}`, version });
const own = (t: ToolName, version: string, pathProblem: ToolInfo["pathProblem"]) =>
  tool(t, { source: "rushes", path: `/cache/rushes/tools/${t}`, version, pathProblem, own: { state: "ready" } });
const missing = (t: ToolName, state: ToolInfo["own"]) => tool(t, { own: state });

/** A DoctorEnv with nothing installed: no agent harnesses, no ffmpeg, a fresh home, in `cwd`. Overridden per test. */
function fakeEnv(cwd: string, home: string, overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  return {
    nodeVersion: "v22.12.0",
    platform: "darwin",
    home,
    appData: join(home, "AppData", "Roaming"),
    cwd,
    which: async () => false,
    exec: async () => ({ code: 1, out: "" }),
    statfs: async () => null,
    tools: async () => [missing("ffmpeg", { state: "missing" }), missing("ffprobe", { state: "missing" })],
    ...overrides,
  };
}

function find(checks: Awaited<ReturnType<typeof runDoctor>>, id: string) {
  return checks.find((c) => c.id === id);
}

describe("runDoctor", () => {
  it("fails Node 18 with a fix, and passes a supported version", async () => {
    const home = await tmpHome();
    const old = await runDoctor(fakeEnv(home, home, { nodeVersion: "v18.19.0" }));
    expect(find(old, "node")).toMatchObject({ ok: false, required: true });
    expect(find(old, "node")!.detail).toContain("v18.19.0");
    expect(find(old, "node")!.fix).toBeTruthy();

    const current = await runDoctor(fakeEnv(home, home, { nodeVersion: "v22.12.0" }));
    expect(find(current, "node")).toMatchObject({ ok: true, required: true });

    // §34: Node 20 is no longer supported (Send to AI's Claude adapter needs 22).
    const lts = await runDoctor(fakeEnv(home, home, { nodeVersion: "v20.19.1" }));
    expect(find(lts, "node")).toMatchObject({ ok: false, required: true });
    expect(find(lts, "node")!.detail).toContain("22.12");

    const early22 = await runDoctor(fakeEnv(home, home, { nodeVersion: "v22.11.0" }));
    expect(find(early22, "node")).toMatchObject({ ok: false, required: true });

    const between = await runDoctor(fakeEnv(home, home, { nodeVersion: "v21.5.0" }));
    expect(find(between, "node")).toMatchObject({ ok: false, required: true });
  });

  it("no ffmpeg anywhere: not required, with setup as the fix, per platform", async () => {
    const home = await tmpHome();
    for (const [platform, fix] of [
      ["darwin", "Run rushes setup, or install ffmpeg 5.1 or newer: brew install ffmpeg"],
      ["win32", "Run rushes setup, or install ffmpeg 5.1 or newer: winget install Gyan.FFmpeg"],
      ["linux", "Run rushes setup, or install ffmpeg 5.1 or newer: sudo apt install ffmpeg"],
    ] as const) {
      const checks = await runDoctor(fakeEnv(home, home, { platform }));
      const ffmpeg = find(checks, "ffmpeg")!;
      expect(ffmpeg).toMatchObject({ ok: false, required: false, detail: "Not on the search path, and Rushes hasn't fetched its own copy yet." });
      expect(ffmpeg.fix).toContain(fix);
      expect(find(checks, "ffprobe")).toMatchObject({ ok: false, required: false });
    }
  });

  it("on the search path: says so with the version and the path", async () => {
    const home = await tmpHome();
    const env = fakeEnv(home, home, { tools: async () => [path("ffmpeg", "7.1"), path("ffprobe", "7.1")] });
    expect(find(await runDoctor(env), "ffmpeg")).toMatchObject({ ok: true, required: false, detail: "ffmpeg 7.1 on the search path (/usr/bin/ffmpeg)." });
    expect(find(await runDoctor(env), "ffprobe")).toMatchObject({ ok: true, detail: "ffprobe 7.1 on the search path (/usr/bin/ffprobe)." });
  });

  it("the browser line: Chrome, Edge, Rushes' own, fetching, none and failed", async () => {
    const home = await tmpHome();
    const line = async (b: Partial<BrowserInfo>) =>
      find(await runDoctor(fakeEnv(home, home, { browser: () => ({ source: null, name: null, path: null, own: { state: "missing" }, ...b }) })), "browser")!;
    expect(await line({ source: "chrome", name: "Google Chrome", path: "/c" })).toMatchObject({ ok: true, required: false, detail: "Google Chrome (installed)." });
    expect((await line({ source: "msedge", name: "Microsoft Edge", path: "/e" })).detail).toBe("Microsoft Edge (installed).");
    expect((await line({ source: "rushes", path: "/cache/shell", own: { state: "ready" } })).detail).toBe("Rushes' own headless Chromium (/cache/shell).");
    expect(await line({ own: { state: "fetching" } })).toMatchObject({ ok: false, required: false, detail: "Rushes is fetching a headless Chromium." });
    expect(await line({})).toMatchObject({ ok: false, detail: "None yet: Rushes fetches a headless Chromium when a desk starts or on the first HTML render.", fix: "Run rushes setup, or install Google Chrome." });
    expect((await line({ own: { state: "failed", error: "getaddrinfo ENOTFOUND" } })).detail).toBe("Rushes couldn't fetch a headless Chromium: getaddrinfo ENOTFOUND.");
    expect((await line({ own: { state: "failed", error: "GitHub answered 503." } })).detail).toBe("Rushes couldn't fetch a headless Chromium: GitHub answered 503.");
  });

  it("on Linux, Rushes' own browser missing system libraries: doctor says so with the one command, which needs an admin", async () => {
    const home = await tmpHome();
    const shell = "/cache/rushes/tools/browsers/chromium_headless_shell-1/chrome-linux/headless_shell";
    const ldd = [
      "\tlinux-vdso.so.1 (0x00007ffc)",
      "\tlibnss3.so => not found",
      "\tlibatk-1.0.so.0 => not found",
      "\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x00007f)",
    ].join("\n");
    const asked: string[][] = [];
    const line = async (platform: NodeJS.Platform, out: string, source: BrowserInfo["source"] = "rushes") =>
      find(await runDoctor(fakeEnv(home, home, {
        platform,
        exec: async (cmd, args) => { asked.push([cmd, ...args]); return cmd === "ldd" ? { code: 0, out } : { code: 1, out: "" }; },
        browser: () => ({ source, name: null, path: shell, own: { state: "ready" } }),
      })), "browser")!;
    expect(await line("linux", ldd)).toMatchObject({
      ok: false,
      required: false,
      detail: `Rushes' own headless Chromium (${shell}), but this Linux is missing libraries it needs: libnss3.so, libatk-1.0.so.0.`,
      fix: "Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell",
    });
    expect(asked).toContainEqual(["ldd", shell]);
    expect(await line("linux", ldd.replace(/not found/g, "/usr/lib/x.so"))).toMatchObject({ ok: true, detail: `Rushes' own headless Chromium (${shell}).` });
    asked.length = 0;
    expect((await line("darwin", ldd)).ok).toBe(true); // only Linux is asked
    expect(asked.filter((a) => a[0] === "ldd")).toEqual([]);
  });

  it("an ffmpeg passed over on the search path: doctor names Rushes' own copy and why", async () => {
    const home = await tmpHome();
    const why = async (problem: ToolInfo["pathProblem"]) =>
      find(await runDoctor(fakeEnv(home, home, { tools: async () => [own("ffmpeg", "6.1", problem), path("ffprobe", "6.1")] })), "ffmpeg")!;
    expect(await why("built without libx264")).toMatchObject({ ok: true, detail: expect.stringMatching(/^Rushes' own copy, ffmpeg 6\.1 \(.+\)\. The ffmpeg on the search path was built without libx264\.$/) });
    expect((await why("older than 5.1")).detail).toMatch(/The ffmpeg on the search path is older than 5\.1\.$/);
    expect((await why("didn't run")).detail).toMatch(/The ffmpeg on the search path didn't run\.$/);
    expect((await why(null)).detail).toMatch(/^Rushes' own copy, ffmpeg 6\.1 \(.+\)\.$/);
  });

  it("a copy on the search path passed over with no own copy yet: doctor says why, never 'Not on the search path'", async () => {
    const home = await tmpHome();
    const line = async (pathProblem: ToolInfo["pathProblem"], own: ToolInfo["own"], platform: NodeJS.Platform = "linux") =>
      find(await runDoctor(fakeEnv(home, home, { platform, tools: async () => [tool("ffmpeg", { pathProblem, own }), path("ffprobe", "4.4")] })), "ffmpeg")!;
    expect(await line("older than 5.1", { state: "missing" })).toMatchObject({
      ok: false, required: false, detail: "The ffmpeg on the search path is older than 5.1. Rushes hasn't fetched its own copy yet.",
      fix: "Run rushes setup, or install ffmpeg 5.1 or newer: sudo apt install ffmpeg, or your distribution's package manager",
    });
    expect((await line("built without libx264", { state: "failed", error: "GitHub answered 503." })).detail)
      .toBe("The ffmpeg on the search path was built without libx264. Rushes couldn't fetch its own copy: GitHub answered 503.");
    expect((await line("didn't run", { state: "fetching" })).detail).toBe("The ffmpeg on the search path didn't run. Rushes is fetching its own copy.");
    expect((await line("older than 5.1", { state: "unsupported" })).detail).toBe(`The ffmpeg on the search path is older than 5.1. Rushes has no copy of its own for linux ${process.arch}.`);
    for (const state of ["missing", "failed", "fetching", "unsupported"] as const) {
      expect((await line("older than 5.1", { state, error: "x" })).detail).not.toContain("Not on the search path");
    }
  });

  it("a fetch in progress, a failed one and an unsupported computer each read plainly", async () => {
    const home = await tmpHome();
    const line = async (state: ToolInfo["own"]) =>
      find(await runDoctor(fakeEnv(home, home, { tools: async () => [missing("ffmpeg", state), missing("ffprobe", state)] })), "ffmpeg")!;
    expect(await line({ state: "fetching" })).toMatchObject({ ok: false, required: false, detail: "Rushes is fetching its own copy." });
    const failed = await line({ state: "failed", error: "GitHub answered 503" });
    expect(failed).toMatchObject({ ok: false, detail: "Rushes couldn't fetch its own copy: GitHub answered 503." });
    const ends = await line({ state: "failed", error: "GitHub answered 503. Or install ffmpeg 5.1 or newer yourself." });
    expect(ends.detail).toBe("Rushes couldn't fetch its own copy: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.");
    expect(failed.fix).toBe("Run rushes setup, or install ffmpeg 5.1 or newer: brew install ffmpeg");
    const unsupported = await line({ state: "unsupported" });
    expect(unsupported.detail).toBe(`Rushes has no copy of its own for darwin ${process.arch}.`);
    expect(unsupported.fix).toBe("Install ffmpeg 5.1 or newer: brew install ffmpeg");
  });

  it("asks claude with a time limit, and says it couldn't check when claude doesn't answer (Minor 9)", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    const seen: { cmd: string; timeout?: number }[] = [];
    const checks = await runDoctor(
      fakeEnv(home, home, {
        which: async (cmd) => cmd === "claude",
        exec: async (cmd, _args, _cwd, opts) => {
          seen.push({ cmd, timeout: opts?.timeout });
          return cmd === "claude" ? { code: 124, out: "", timedOut: true } : { code: 1, out: "" };
        },
      }),
    );
    expect(seen.find((c) => c.cmd === "claude")?.timeout).toBe(10_000);
    const claude = find(checks, "agent:claude-code")!;
    expect(claude).toMatchObject({ ok: false, required: false });
    expect(claude.detail).toBe("couldn't check: claude mcp get rushes didn't answer within 10 s.");
    // Not knowing isn't the same as "nobody has Rushes".
    expect(find(checks, "agents")).toBeUndefined();
  });

  it("reports no agent harness found when nothing is installed", async () => {
    const home = await tmpHome();
    const checks = await runDoctor(fakeEnv(home, home));
    expect(find(checks, "agents")).toMatchObject({ ok: true, required: false });
    expect(checks.some((c) => c.id.startsWith("agent:"))).toBe(false);
  });

  it("reports an installed harness as registered or not, without changing its config", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".cursor"), { recursive: true });
    const configPath = join(home, ".cursor", "mcp.json");

    const unregistered = await runDoctor(fakeEnv(home, home));
    const before = find(unregistered, "agent:cursor")!;
    expect(before).toMatchObject({ ok: false, required: false, label: "Cursor" });
    expect(before.fix).toContain("rushes setup");
    await expect(rm(configPath)).rejects.toThrow(); // doctor never created it

    await writeFile(configPath, JSON.stringify({ mcpServers: { rushes: { command: "npx", args: ["-y", "rushes", "mcp"] } } }), "utf8");
    const beforeText = await readFile(configPath, "utf8");
    const registered = await runDoctor(fakeEnv(home, home));
    expect(find(registered, "agent:cursor")).toMatchObject({ ok: true, required: false, detail: "the Rushes MCP server is registered." });
    // doctor is read-only: the config is untouched.
    expect(await readFile(configPath, "utf8")).toBe(beforeText);
  });

  it("reports a legacy GitHub-source registration as registered too, with a detail pointing at setup (§19.7)", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".cursor"), { recursive: true });
    await writeFile(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { rushes: { command: "npx", args: ["-y", "github:iamredmh/rushes", "mcp"] } } }), "utf8");
    const checks = await runDoctor(fakeEnv(home, home));
    expect(find(checks, "agent:cursor")).toMatchObject({ ok: true, required: false, detail: "registered with the older GitHub launch. Run rushes setup to switch to npm." });
  });

  it("reports an entry the user adjusted (a full npx path and an env) as registered, since setup leaves it alone", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".cursor"), { recursive: true });
    await writeFile(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { rushes: { command: "/opt/node/bin/npx", args: ["-y", "rushes", "mcp"], env: { PATH: "/opt/node/bin" } } } }), "utf8");
    const checks = await runDoctor(fakeEnv(home, home));
    expect(find(checks, "agent:cursor")).toMatchObject({ ok: true, required: false, detail: "the Rushes MCP server is registered." });
  });

  it("reports a Codex entry written inline as registered, not as an invalid file: setup can't edit it, but it is there", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".codex"), { recursive: true });
    const configPath = join(home, ".codex", "config.toml");
    await writeFile(configPath, '[mcp_servers]\nrushes = { command = "npx", args = ["-y", "rushes", "mcp"] }\n', "utf8");
    const checks = await runDoctor(fakeEnv(home, home));
    expect(find(checks, "agent:codex")).toMatchObject({ ok: true, required: false });
    expect(find(checks, "agent:codex")!.detail).toContain("setup doesn't edit");
  });

  it("reports a legacy Claude Code registration (via `claude mcp get`'s own output) as registered too", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    const env = fakeEnv(home, home, {
      which: async (cmd) => cmd === "claude",
      exec: async () => ({ code: 0, out: 'rushes: npx -y github:iamredmh/rushes mcp  (stdio)\n' }),
    });
    const checks = await runDoctor(env);
    expect(find(checks, "agent:claude-code")).toMatchObject({ ok: true, required: false, detail: "registered with the older GitHub launch. Run rushes setup to switch to npm." });
  });

  it("reports a Claude Code registration already on the npm source as plainly registered", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    const env = fakeEnv(home, home, {
      which: async (cmd) => cmd === "claude",
      exec: async () => ({ code: 0, out: "rushes: npx -y rushes mcp  (stdio)\n" }),
    });
    const checks = await runDoctor(env);
    expect(find(checks, "agent:claude-code")).toMatchObject({ ok: true, required: false, detail: "the Rushes MCP server is registered." });
  });

  it("controller ruling: adds 'No agent has Rushes yet' when harnesses are installed but none is registered", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".cursor"), { recursive: true });
    await mkdir(join(home, ".gemini"), { recursive: true });
    const checks = await runDoctor(fakeEnv(home, home));
    expect(checks.filter((c) => c.id.startsWith("agent:")).every((c) => !c.ok)).toBe(true);
    expect(find(checks, "agents")).toMatchObject({ ok: false, required: false, detail: "No agent has Rushes yet.", fix: "Run rushes setup" });
  });

  it("doesn't add 'No agent has Rushes yet' once at least one harness is registered", async () => {
    const home = await tmpHome();
    await mkdir(join(home, ".cursor"), { recursive: true });
    await writeFile(join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { rushes: { command: "npx", args: ["-y", "github:iamredmh/rushes", "mcp"] } } }), "utf8");
    await mkdir(join(home, ".gemini"), { recursive: true });
    const checks = await runDoctor(fakeEnv(home, home));
    expect(find(checks, "agent:cursor")).toMatchObject({ ok: true });
    expect(find(checks, "agents")).toBeUndefined();
  });

  it("a corrupt notes.json fails that file check by name, other files still pass", async () => {
    const { root, store } = await tmpProject();
    await writeFile(store.path("notes"), "{ not json", "utf8");
    const home = await tmpHome();
    const checks = await runDoctor(fakeEnv(root, home));
    const notes = find(checks, "file:notes")!;
    expect(notes.ok).toBe(false);
    expect(notes.required).toBe(true);
    expect(notes.detail).toContain("notes.json");
    expect(find(checks, "file:project")).toMatchObject({ ok: true, required: true });
    expect(find(checks, "project")).toBeUndefined();
  });

  it("a corrupt found.json says to delete found.json only, not the whole .rushes folder", async () => {
    const { root, store } = await tmpProject();
    await writeFile(store.path("found"), "{ not json", "utf8");
    const checks = await runDoctor(fakeEnv(root, await tmpHome()));
    const found = find(checks, "file:found")!;
    expect(found.ok).toBe(false);
    expect(found.fix).toContain("Delete .rushes/found.json");
    expect(found.fix).toMatch(/recreates it/);
    expect(found.fix).not.toMatch(/delete the \.rushes folder/i);
    // The other files still point at the usual advice.
    await writeFile(store.path("notes"), "{ not json", "utf8");
    expect(find(await runDoctor(fakeEnv(root, await tmpHome())), "file:notes")!.fix).toMatch(/delete the \.rushes folder/);
  });

  it("outside a project, the project checks collapse into one line and nothing else project-shaped runs", async () => {
    const empty = await mkdtemp(join(tmpdir(), "rushes doctor empty "));
    dirs.push(empty);
    const home = await tmpHome();
    const checks = await runDoctor(fakeEnv(empty, home));
    expect(find(checks, "project")).toEqual({ id: "project", label: "Rushes project", ok: true, required: false, detail: "No Rushes project in this folder." });
    expect(checks.some((c) => c.id.startsWith("file:"))).toBe(false);
    expect(find(checks, "server")).toBeUndefined();
    expect(find(checks, "disk")).toBeUndefined();
    // The environment checks above it still ran.
    expect(find(checks, "node")).toBeTruthy();
  });

  it("reports no server running when there's no lock, and alive with its project id when there is", async () => {
    const { root } = await tmpProject();
    const home = await tmpHome();
    const idle = await runDoctor(fakeEnv(root, home));
    expect(find(idle, "server")).toMatchObject({ ok: true, detail: "No server is running for this folder." });

    const s = await startServer(root, { port: 0 });
    const running = await runDoctor(fakeEnv(root, home));
    const server = find(running, "server")!;
    expect(server.ok).toBe(true);
    expect(server.detail).toMatch(/^running on port \d+, project [a-z2-9]{8}\.$/);
    await s.close();
  });

  it("reports a stale lock as not running, without crashing", async () => {
    const { root } = await tmpProject();
    const home = await tmpHome();
    await writeFile(lockPath(root), JSON.stringify({ port: 59999, pid: 999999999 }), "utf8");
    const checks = await runDoctor(fakeEnv(root, home));
    expect(find(checks, "server")).toMatchObject({ ok: true });
    expect(find(checks, "server")!.detail).toContain("not running");
  });

  it("fails the server check when server.json points at another project's live server, without trusting it", async () => {
    const { root } = await tmpProject();
    const home = await tmpHome();
    // A real Rushes server, but answering for a different project's root entirely -- the kind of
    // stale server.json a moved or reused project folder can leave behind.
    const fake = await fakeHealthServer({ ok: true, app: "rushes", root: "/somewhere/else/entirely", id: "zzzzzzzz" });
    await writeFile(lockPath(root), JSON.stringify({ port: fake.port, pid: process.pid }), "utf8");
    const checks = await runDoctor(fakeEnv(root, home));
    expect(find(checks, "server")).toMatchObject({
      ok: false,
      required: false,
      detail: `server.json points at another project's server (port ${fake.port}).`,
      fix: "Run rushes stop here, then rushes open",
    });
    await fake.close();
  });

  it("reports disk space only when proxies/ exists, using the injected statfs", async () => {
    const { root } = await tmpProject();
    const home = await tmpHome();
    expect(find(await runDoctor(fakeEnv(root, home)), "disk")).toBeUndefined();

    await mkdir(join(root, "proxies"), { recursive: true });
    const roomy = await runDoctor(fakeEnv(root, home, { statfs: async () => ({ free: 5_000_000_000 }) }));
    expect(find(roomy, "disk")).toMatchObject({ ok: true, detail: "5.0 GB free where proxies are stored." });

    const tight = await runDoctor(fakeEnv(root, home, { statfs: async () => ({ free: 100_000_000 }) }));
    expect(find(tight, "disk")).toMatchObject({ ok: false, required: false });
    expect(find(tight, "disk")!.fix).toBeTruthy();
  });

  it("a corrupt log.json isn't required and says how to start the log again; log.json.bad is reported, not failed (R7)", async () => {
    const { root, store } = await tmpProject();
    await writeFile(store.path("log"), "{ nope", "utf8");
    await writeFile(`${store.path("log")}.bad`, "{ older", "utf8");
    const checks = await runDoctor(fakeEnv(root, await tmpHome()));
    expect(find(checks, "file:log")).toMatchObject({ ok: false, required: false });
    expect(find(checks, "file:log")!.fix).toContain("Delete .rushes/log.json");
    expect(find(checks, "file:log-bad")).toMatchObject({ ok: false, required: false, label: "log.json.bad" });
    expect(find(checks, "file:log-bad")!.detail).toMatch(/set it aside/);
  });

  it("a project with no log.json yet passes, and a running server's failed Change Log writes are reported, not failed (ruling e)", async () => {
    const { root } = await tmpProject();
    const home = await tmpHome();
    const quiet = await runDoctor(fakeEnv(root, home));
    expect(find(quiet, "file:log")).toMatchObject({ ok: true });
    expect(find(quiet, "file:log-bad")).toBeUndefined();
    expect(find(quiet, "log:writes")).toBeUndefined();
    const fake = await fakeHealthServer({ ok: true, app: "rushes", root, id: "zzzzzzzz", logFailures: 3 });
    await writeFile(lockPath(root), JSON.stringify({ port: fake.port, pid: process.pid }), "utf8");
    const checks = await runDoctor(fakeEnv(root, home));
    expect(find(checks, "server")).toMatchObject({ ok: true });
    expect(find(checks, "log:writes")).toMatchObject({ ok: false, required: false, label: "Change Log" });
    expect(find(checks, "log:writes")!.detail).toMatch(/3 changes weren't written to the Change Log/);
    await fake.close();
  });

  it("realDoctorEnv reads the real Node version and platform", () => {
    const env = realDoctorEnv(process.cwd());
    expect(env.nodeVersion).toBe(process.version);
    expect(env.platform).toBe(process.platform);
    expect(env.cwd).toBe(process.cwd());
  });
});

function io(cwd: string, doctorEnv?: DoctorEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const x: Io = { out: (l) => out.push(l), err: (l) => err.push(l), cwd, doctorEnv };
  return { x, out, err };
}

describe("rushes doctor (CLI)", () => {
  it("prints a checkmark line per check, and 'Fix:' only on a failing one", async () => {
    const home = await tmpHome();
    const { root } = await tmpProject();
    const env = fakeEnv(root, home, { nodeVersion: "v18.0.0" });
    const a = io(root, env);
    const code = await main(["doctor"], a.x);
    expect(code).toBe(1); // Node is required and fails.
    const nodeLine = a.out.find((l) => l.includes("Node.js"))!;
    expect(nodeLine.startsWith("✗ Node.js — ")).toBe(true);
    expect(nodeLine).toContain("Fix: ");
    const ffmpegLine = a.out.find((l) => l.includes("ffmpeg —"))!;
    expect(ffmpegLine.startsWith("✗")).toBe(true); // not required, but still shown as a cross
  });

  it("--json prints an array that parses back to the same checks, and exits 0 when nothing required fails", async () => {
    const home = await tmpHome();
    const { root } = await tmpProject();
    const env = fakeEnv(root, home, { tools: async () => [path("ffmpeg", "6.0"), path("ffprobe", "6.0")] });
    const a = io(root, env);
    const code = await main(["doctor", "--json"], a.x);
    expect(code).toBe(0);
    expect(a.out).toHaveLength(1);
    const parsed = JSON.parse(a.out[0]);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.find((c: any) => c.id === "node")).toMatchObject({ ok: true });
  });

  it("accepts a directory argument, like status", async () => {
    const home = await tmpHome();
    const { root } = await tmpProject();
    const a = io("/does/not/matter", fakeEnv(root, home));
    const code = await main(["doctor", root, "--json"], a.x);
    expect(code).toBe(0);
    const parsed = JSON.parse(a.out[0]);
    expect(parsed.find((c: any) => c.id === "file:project")).toMatchObject({ ok: true });
  });

  it("falls back to the real environment when no doctorEnv is injected", async () => {
    const empty = await mkdtemp(join(tmpdir(), "rushes doctor cli empty "));
    dirs.push(empty);
    const a = io(empty);
    const code = await main(["doctor", "--json"], a.x);
    const parsed = JSON.parse(a.out[0]);
    expect(parsed.find((c: any) => c.id === "project").detail).toBe("No Rushes project in this folder.");
    expect(code === 0 || code === 1).toBe(true);
  });
});

describe("rushes_doctor (MCP) launched at / or the home folder", () => {
  async function callDoctor(defaultRoot: string) {
    const server = createMcpServer(stdioContext(defaultRoot, { spawnServer: () => { throw new Error("doctor must never spawn a server"); }, timeoutMs: 300 }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "rushes_doctor", arguments: {} })) as { content: { text: string }[]; isError?: boolean };
    await client.close();
    return r;
  }

  // Controller ruling: unlike every other tool (see "project root for stdio" in test/mcp/tools.test.ts,
  // which asserts "/" and the home folder are refused there), rushes_doctor must not error out just
  // because the harness launched it somewhere that isn't a project -- it still runs the environment
  // checks, and its own project checks read "No Rushes project in this folder" there.
  it("doesn't refuse '/', and reports the environment checks plus 'no project here'", async () => {
    const r = await callDoctor("/");
    expect(r.isError).toBeFalsy();
    const checks = JSON.parse(r.content[0].text);
    expect(checks.find((c: any) => c.id === "node")).toBeTruthy();
    expect(checks.find((c: any) => c.id === "project")).toMatchObject({ ok: true, required: false, detail: "No Rushes project in this folder." });
  });

  it("doesn't refuse the home folder either", async () => {
    const r = await callDoctor(homedir());
    expect(r.isError).toBeFalsy();
    const checks = JSON.parse(r.content[0].text);
    expect(checks.find((c: any) => c.id === "node")).toBeTruthy();
    expect(checks.find((c: any) => c.id === "project")).toMatchObject({ ok: true, required: false, detail: "No Rushes project in this folder." });
  });
});
