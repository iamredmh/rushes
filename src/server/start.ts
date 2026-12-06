import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { z } from "zod";
import { AGENTS } from "../core/schema.js";
import { Store, type ChangeEvent } from "../core/store.js";
import { prepareTools } from "../tools/prepare.js";
import { ensureProjectIdOnce } from "../core/project.js";
import { createApp, type AppOptions } from "./app.js";
import { RenderBoard } from "./renders.js";
import { removeLock, writeLock } from "./lock.js";
import { recordDesk, touchDesk } from "./desks.js";
import { linkDeskStarted } from "./link.js";
import { watchStore } from "./watch.js";
import { briefRecords, storyboardRecords } from "./plans.js";
import { moveToFirstFilmOnce } from "./films.js";
import { settleOldQuestions } from "./oneWay.js";
import { adoptAgentDefaultsOnce } from "./agent/setupOnce.js";
import type { Revealer } from "./reveal.js";
import { ProxyJobs, removePartials, type ProxyJobsOptions } from "./proxy.js";
import { PeakJobs, removeOrphanPeaks, removePeakTemps, type PeakJobsOptions } from "./peaks.js";
import { FoundScanner, ffprobeDuration, foundAnnouncer, type FoundProbe } from "./found.js";
import type { ScanLimits } from "../core/found.js";
import type { VideoProber } from "../core/media.js";
import { AgentRunner, type RunnerOptions } from "./agent/runner.js";
import { connectorStatus, prepareConnectors } from "./agent/connectors.js";
import { detectAgents } from "./agent/detect.js";
import type { Notifier } from "./agent/notify.js";
import type { AgentInfo } from "./agent/detect.js";
import { rushesMcp } from "./agent/adapters.js";
import { RUSHES_SERVER } from "./agent/ownTools.js";
import type { McpServerSpec } from "./agent/acp.js";

export const DEFAULT_PORT = 4580;

/*
 * Browser tests only: RUSHES_TEST_AGENT starts the fake agent (test/helpers/fake-acp.mjs) in place of a real adapter,
 * so no test ever reaches a model. Read only when NODE_ENV is "test" or RUSHES_E2E is "1"; anywhere else it is
 * ignored and the server detects and starts the user's own agents. Options passed to startServer (`agent`) win over it.
 *
 *   RUSHES_TEST_AGENT='{ "command": "node", "args": ["test/helpers/fake-acp.mjs"], "env": { "FAKE_ACP_SCENARIO": "…" },
 *                        "agents": [{ "id": "claude", "installed": true, "signedIn": true }] }'
 *
 * `command`, `args` and `env` start the adapter for either agent, in the project folder. `agents` (optional) stands in
 * for detection: an agent it leaves out is not installed. `agentsFile` (optional) is a JSON file holding the same list,
 * read at every detection, so a test can sign an agent in or out while the server runs; it wins over `agents`. Without it, Claude Code and Codex are both installed and
 * signed in. The fake's scenario must offer the mode each agent asks Rushes in (ASK_MODE), or the start fails:
 * "default" for Claude Code, "read-only" for Codex, as `"modes": ["default", "read-only"]` in the scenario or
 * FAKE_ACP_MODES=default,read-only in `env`.
 */
const TestAgentShape = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  agents: z.array(z.object({ id: z.enum(AGENTS), installed: z.boolean(), signedIn: z.boolean() })).optional(),
  agentsFile: z.string().optional(),
});
const TestAgentsShape = TestAgentShape.shape.agents.unwrap();

const TEST_AGENT_INFO: Record<AgentInfo["id"], Pick<AgentInfo, "name" | "signIn"> & { bin: string }> = {
  claude: { name: "Claude Code", signIn: "claude auth login", bin: "claude" },
  codex: { name: "Codex", signIn: "codex login", bin: "codex" },
};

/** The Rushes MCP server for the fake agent: the built CLI when there is one, as a real run has, else the source under tsx. */
function testMcp(root: string): McpServerSpec {
  // src/server/ and dist/server/ are both two folders below the package root.
  const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (existsSync(join(pkg, "dist", "cli", "index.js"))) return rushesMcp(root);
  return { name: RUSHES_SERVER, command: join(pkg, "node_modules", ".bin", "tsx"), args: [join(pkg, "src", "cli", "index.ts"), "mcp", root, "--pinned"], env: [] };
}

/** The runner options RUSHES_TEST_AGENT asks for, or undefined when it is unset or not allowed here. */
export function testAgentOptions(env: NodeJS.ProcessEnv = process.env): RunnerOptions | undefined {
  const raw = env.RUSHES_TEST_AGENT;
  if (!raw || !(env.NODE_ENV === "test" || env.RUSHES_E2E === "1")) return undefined;
  let hook: z.infer<typeof TestAgentShape>;
  try {
    hook = TestAgentShape.parse(JSON.parse(raw));
  } catch (e) {
    throw new Error(`RUSHES_TEST_AGENT is not valid: ${e instanceof Error ? e.message : String(e)}`);
  }
  // As detectAgents answers: every agent, in its order, and only an installed one can be signed in.
  const answer = (list: z.infer<typeof TestAgentsShape> | undefined): AgentInfo[] => AGENTS.map((id) => {
    const given = list ? list.find((a) => a.id === id) : { installed: true, signedIn: true };
    const installed = given?.installed ?? false;
    const { name, signIn, bin } = TEST_AGENT_INFO[id];
    return { id, name, installed, signedIn: installed && (given?.signedIn ?? false), path: installed ? `/usr/local/bin/${bin}` : null, signIn };
  });
  const agents = answer(hook.agents);
  const file = hook.agentsFile;
  return {
    detect: async () => (file ? answer(TestAgentsShape.parse(JSON.parse(readFileSync(file, "utf8")))) : structuredClone(agents)),
    spec: (_agent, root) => ({ command: hook.command, args: [...hook.args], env: { ...hook.env }, cwd: root }),
    mcp: testMcp,
  };
}

export interface Running {
  url: string;
  port: number;
  /** This project's id (8 characters), stable across restarts. */
  id: string;
  /** `${url}/p/${id}/`: the one address every open tab and printed link should use. */
  dashboardUrl: string;
  store: Store;
  /** §20's scanner. Its first scan was started (not awaited) by startServer. */
  found: FoundScanner;
  close(): Promise<void>;
  /** Resolves once the server has closed, for any reason (close(), shutdown request or idle). */
  closed: Promise<void>;
}

export interface StartOptions {
  /** §29: balance a film again when its take in use changes (default on; RUSHES_AUTO_BALANCE=0 turns it off). */
  autoBalance?: boolean;
  port?: number;
  host?: string;
  name?: string;
  /** Folder with the built dashboard. Defaults to the package's web-dist/. */
  webDir?: string;
  /** Close after this long with no requests and no open connections. Off by default. */
  idleMs?: number;
  /** Reveals a file in the system file manager for POST /api/reveal. Defaults to osRevealer. */
  reveal?: Revealer;
  /** How §19.5's proxy jobs run ffmpeg and ffprobe. Defaults to the real ones; tests inject fakes. */
  proxy?: ProxyJobsOptions;
  /** How §19.9's waveforms run ffmpeg. Defaults to the real one; tests inject fakes. */
  peaks?: PeakJobsOptions;
  /** How §20's scanner probes durations, and its limits. Defaults to ffprobe and §20.2's limits; tests inject fakes. */
  found?: { probe?: FoundProbe; limits?: Partial<ScanLimits> };
  /** How §21's formats are read. Defaults to ffprobe; tests inject a fake. */
  formats?: { probe?: VideoProber };
  /** §28: how the agent runner detects and starts agents. Tests only: they drive the fake agent. */
  agent?: RunnerOptions;
  /** Spec §5.4: the notification shown when the agent waits on the user and no desk is open. Defaults to osNotifier; tests inject a fake. */
  notify?: Notifier;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((ok, fail) => {
    const onError = (e: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      fail(e);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      ok(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Start the Rushes server for a project folder. Tries `port` and the next ten
 * ports; pass port 0 to let the OS choose (tests do).
 */
export async function startServer(rootDir: string, opts: StartOptions = {}): Promise<Running> {
  // The real path is the root everywhere (store, lock, health), so a symlinked path finds the same server.
  await mkdir(resolve(rootDir), { recursive: true });
  const root = await realpath(resolve(rootDir));
  const store = new Store(root);
  await store.init(opts.name ?? basename(root));
  let close: () => Promise<void> = async () => undefined;
  // `appOpts` is the exact object the app's closure reads `projectId` from on every request, so
  // setting it below (once this server has won the project's lock and ensured the id) reaches
  // the already-constructed app without recreating it.
  // Built on this server's own store, so its progress events reach this server's SSE clients.
  // Every running job is cancelled when the server closes.
  const proxyJobs = new ProxyJobs(store, opts.proxy);
  // §19.9: waveforms use their own runner (a test's fake proxy encoder is no audio decoder), and
  // ffmpeg is there exactly when proxies say so.
  const peakJobs = new PeakJobs(store, { available: () => proxyJobs.available(), ...opts.peaks });
  // §20: the project's other files. Its first scan starts once this server owns the project (below).
  const found = new FoundScanner({ store, probe: opts.found?.probe ?? ffprobeDuration, announce: foundAnnouncer(store), limits: opts.found?.limits });
  // §31.3: every film's brief.md and storyboard.md.
  const briefs = briefRecords(store);
  const storyboards = storyboardRecords(store);
  // §28: one agent runner per server, on the root it serves, made before the app so every route has it.
  // Browser tests drive the fake agent through RUSHES_TEST_AGENT (ignored outside tests).
  const agentOpts = opts.agent ?? testAgentOptions();
  const runner = new AgentRunner(store, agentOpts);
  // The lock's token, once this server holds the lock: §35.5's here key (lock.ts hereKey).
  let token: string | undefined;
  const renders = new RenderBoard(store);
  const appOpts: AppOptions = {
    renders,
    here: () => token,
    briefs, storyboards, webDir: opts.webDir, onShutdown: () => void close(), reveal: opts.reveal, proxyJobs, peakJobs, found, formatProbe: opts.formats?.probe,
    agent: runner, detect: agentOpts?.detect, notify: opts.notify,
    // §34: a real server reports its connectors' fetch; the fake agent needs none.
    connectors: agentOpts ? undefined : (id) => connectorStatus(id),
    // §29: on for a real server; RUSHES_AUTO_BALANCE=0 turns it off (the browser tests, whose fixtures are test tones).
    autoBalance: opts.autoBalance ?? process.env.RUSHES_AUTO_BALANCE !== "0",
  };
  const app = createApp(store, appOpts);
  const listener = getRequestListener(app.fetch);
  let lastRequest = Date.now();
  const server = createServer((req, res) => {
    lastRequest = Date.now();
    listener(req, res);
  });
  const host = opts.host ?? "127.0.0.1";
  const first = opts.port ?? DEFAULT_PORT;

  let port = -1;
  let lastError: unknown;
  for (let p = first; p <= (first === 0 ? 0 : first + 10); p++) {
    try {
      port = await listen(server, p, host);
      break;
    } catch (e) {
      lastError = e;
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    }
  }
  if (port < 0) throw new Error(`No free port from ${first} to ${first + 10}: ${(lastError as Error)?.message}`);

  try {
    token = (await writeLock(root, port)).token;
  } catch (e) {
    // Another server owns this project, or the lock couldn't be written: don't leave a socket open.
    found.close();
    renders.close();
    await runner.close();
    server.closeAllConnections?.();
    await new Promise<void>((ok) => server.close(() => ok()));
    throw e;
  }
  // Only the server that actually won the lock ever touches project.json here, so racing
  // starts for the same root never collide writing it. ensureProjectIdOnce shares its one
  // in-flight promise with the app's own lazy ensure (keyed on this same store), so a request
  // landing before this line — however briefly a request could reach a freshly-listening
  // socket — can never cause a second write: restarts never bump the rev either way.
  const id = await ensureProjectIdOnce(store);
  // Review Focus 1: a server that stopped mid-proxy left a half-written file. Nothing recorded it
  // (a version's proxy is set only after a completed render), so it goes. Only the lock winner
  // does this, so it can never delete a file another live server is still writing.
  await removePartials(root);
  // Likewise a waveform that was being saved: its temp file is never read, and goes.
  await removePeakTemps(root);
  // And a waveform whose cut is no longer in the project.
  await removeOrphanPeaks(root, await store.read("project")).catch(() => undefined);
  appOpts.projectId = id;
  const url = `http://${host}:${port}`;
  const stopWatching = await watchStore(store);
  // §45.1: this computer's list of desks hears about this one, and (at most once a minute) when something in it changes.
  void store.read("project").then((p) => recordDesk({ id, name: p.name, root, films: p.videos.length, port })).catch(() => undefined);
  // §45.2: with Other computers on, the link helper learns how to run this Rushes (it may have moved since).
  void linkDeskStarted().catch(() => undefined);
  let lastTouch = Date.now();
  const onChange = (e: ChangeEvent) => {
    if (Date.now() - lastTouch < 60_000) return;
    lastTouch = Date.now();
    void (e.file === "project" ? store.read("project").then((p) => touchDesk(root, { name: p.name, films: p.videos.length })) : touchDesk(root)).catch(() => undefined);
  };
  store.on("change", onChange);
  // §31.4: what was on no film in a project with several becomes the first film's, once, before anything is shown.
  await moveToFirstFilmOnce(store).catch((e: unknown) => console.error(`Rushes: couldn't move what was on no film: ${(e as Error).message}`));
  // §35: notes left asking the user (the old Needs you) go back to to do, keeping their replies.
  await settleOldQuestions(store).catch((e: unknown) => console.error(`Rushes: couldn't give back the notes left asking: ${(e as Error).message}`));
  // §32: a project with no Send to AI rules of its own yet starts from the Mac-wide default, switched on for its agent.
  await adoptAgentDefaultsOnce(store);
  const stopBrief = briefs.start();
  const stopStoryboard = storyboards.start();
  // §20.1: a first look through the folder on open. Never awaited, so it never delays start-up;
  // the tabs hear a change when it lands.
  // Then §20.4's current set comes in (a no-op without a cut, or when it's already in).
  void found
    .scan()
    .then(() => found.adoptCurrentSet())
    .catch(() => undefined);
  // §34: each installed agent's connector, fetched now in the background, so the first Send doesn't wait on a download.
  if (!agentOpts) void prepareConnectors(() => detectAgents()).catch(() => undefined);
  // §43.8: Rushes' own ffmpeg and ffprobe, fetched in the background when the search path has no good pair (never under
  // the test runner). Once they land, every open tab reads the project again, so proxies and waveforms switch on.
  void prepareTools({
    onFetched: () => {
      void store.read("project").then(({ rev }) => store.emit("change", { file: "project", rev } satisfies ChangeEvent)).catch(() => undefined);
    },
  });
  let idleTimer: NodeJS.Timeout | undefined;
  let done: () => void = () => undefined;
  const closed = new Promise<void>((ok) => { done = ok; });
  let closing: Promise<void> | null = null;
  close = () => {
    closing ??= (async () => {
      clearTimeout(idleTimer);
      stopWatching();
      store.off("change", onChange);
      stopBrief();
      stopStoryboard();
      // No probe starts after this, and those in flight are stopped.
      found.close();
      renders.close();
      // A running proxy's ffmpeg must not outlive the server; its partial file is deleted too.
      // From here no new job starts either (a POST or an autoProxy cut racing the close).
      // The agent's adapter goes too (its pending asks are cancelled); the notes it had go back to to do.
      await Promise.all([proxyJobs.close(), peakJobs.close(), runner.close()]);
      server.closeAllConnections?.();
      await new Promise<void>((ok) => server.close(() => ok()));
      await removeLock(root, token);
      done();
    })();
    return closing;
  };

  if (opts.idleMs && opts.idleMs > 0) {
    const idleMs = opts.idleMs;
    const tick = () => {
      server.getConnections((_err, open) => {
        // Never while the agent is working, or waiting on the user: its run would die with the server.
        if (open === 0 && Date.now() - lastRequest >= idleMs && !runner.busy()) void close();
        else idleTimer = setTimeout(tick, Math.max(50, idleMs / 4));
      });
    };
    idleTimer = setTimeout(tick, idleMs);
    idleTimer.unref?.();
  }
  return { url, port, id, dashboardUrl: `${url}/p/${id}/`, store, found, close, closed };
}
