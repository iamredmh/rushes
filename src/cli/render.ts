// §43.7: `rushes render`. Renders an HTML page with Rushes' own renderer, or runs any render command, shows the
// progress on the desk and adds the finished cut as a new version.
import { parseArgs } from "node:util";
import type { BrowserInfo } from "../tools/browser.js";
import { existsSync, rmSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { Io } from "./main.js";
import type { RushesClient } from "../mcp/client.js";
import { ApiError } from "../mcp/client.js";
import { ensureServer } from "../mcp/ensure.js";
import { LABEL_MAX, oneLineOf } from "../core/labels.js";
import { slugify } from "../core/slug.js";
import { progressReader } from "../core/renderProgress.js";
import { isUrl, outTaken, renderPage } from "../render/page.js";
import { BROWSER_MB, browserInfo, ensureBrowser, launchBrowser } from "../tools/browser.js";
import { ensureFfmpeg, needsFfmpegFetch, toolPath } from "../tools/ffmpeg.js";
import { findOnPath, killTree, spawnProgram } from "../server/agent/spawn.js";

export interface RenderArgs {
  film: string;
  label: string;
  dir: string;
  out?: string;
  duration?: number;
  page?: string;
  fps: number;
  size: [number, number];
  scale: 1 | 2;
  workers: number | "auto";
  ready?: string;
  command?: string[];
}

const USAGE = "rushes render --film NAME --label TEXT (--page FILE --duration S | -- COMMAND ...)";
const STOPPED = "The render was stopped";
const REPORT_MS = 2000;
/** How long a second signal waits for the failed report before it ends the process. */
const LAST_WORD_MS = 1000;
const ERROR_MAX = 200; // UTF-16 code units, as the desk counts
const GRACE_MS = 5000;
/** How often a page render tells the desk it's alive while Rushes' own ffmpeg stitches and progress holds at 0.95. */
const HEARTBEAT_MS = 60_000;

const OPTIONS = {
  film: { type: "string" },
  label: { type: "string" },
  page: { type: "string" },
  duration: { type: "string" },
  fps: { type: "string" },
  size: { type: "string" },
  scale: { type: "string" },
  workers: { type: "string" },
  ready: { type: "string" },
  out: { type: "string" },
  dir: { type: "string" },
} as const;

export function parseRenderArgs(argv: string[], cwd: string): RenderArgs | { usage: string } {
  const split = argv.indexOf("--");
  const own = split >= 0 ? argv.slice(0, split) : argv;
  const command = split >= 0 ? argv.slice(split + 1) : undefined;
  let v;
  try {
    v = parseArgs({ args: own, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    return { usage: (e as Error).message };
  }
  const o = v.values;
  if (v.positionals.length) return { usage: `Unexpected "${v.positionals[0]}": put the command after --` };
  if (!o.film?.trim()) return { usage: "--film is needed" };
  if (o.label === undefined || !oneLineOf(o.label).trim()) return { usage: "--label is needed" };
  if (Array.from(oneLineOf(o.label)).length > LABEL_MAX) return { usage: `label is ${LABEL_MAX} characters at most: put the detail in note` };
  if (command !== undefined && command.length === 0) return { usage: "-- needs a command after it" };
  if ((o.page !== undefined) === (command !== undefined)) return { usage: "give exactly one of --page FILE or -- COMMAND ..." };

  let duration: number | undefined;
  if (o.duration !== undefined) {
    duration = Number(o.duration);
    if (!(duration > 0) || !Number.isFinite(duration)) return { usage: "--duration is a number of seconds above 0" };
  } else if (o.page !== undefined) return { usage: "--page needs --duration SECONDS" };

  const fps = o.fps === undefined ? 30 : Number(o.fps);
  if (!(fps > 0) || !Number.isFinite(fps)) return { usage: "--fps is a number above 0" };
  const m = /^(\d+)x(\d+)$/.exec(o.size ?? "1920x1080");
  if (!m || Number(m[1]) <= 0 || Number(m[2]) <= 0) return { usage: "--size is <width>x<height>, for example 1920x1080" };
  const scale = o.scale === undefined ? 1 : Number(o.scale);
  if (scale !== 1 && scale !== 2) return { usage: "--scale is 1 or 2" };
  let workers: number | "auto" = "auto";
  if (o.workers !== undefined && o.workers !== "auto") {
    workers = Number(o.workers);
    if (!Number.isInteger(workers) || workers < 1) return { usage: "--workers is auto or a whole number above 0" };
  }
  return {
    film: o.film,
    label: o.label,
    dir: resolve(cwd, o.dir ?? "."),
    ...(o.out !== undefined ? { out: resolve(cwd, o.out) } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(o.page !== undefined ? { page: o.page } : {}),
    fps,
    size: [Number(m[1]), Number(m[2])],
    scale,
    workers,
    ...(o.ready !== undefined ? { ready: o.ready } : {}),
    ...(command !== undefined ? { command } : {}),
  };
}

/** `<root>/renders/<film slug>-<expected>.mp4`, then -2, -3 ... while one is there. */
export function defaultOut(root: string, film: string, expected: string, exists: (p: string) => boolean): string {
  const base = `${slugify(film)}-${expected}`;
  let out = join(root, "renders", `${base}.mp4`);
  for (let n = 2; exists(out); n++) out = join(root, "renders", `${base}-${n}.mp4`);
  return out;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * What a stopped command-mode render exits with: the command's own code where it has one, else 128 + the signal. On
 * Windows a stop is taskkill /F, which leaves every command exiting 1, so the signal's code is used there instead.
 */
export function stoppedExit(code: number | null, s: NodeJS.Signals, platform: NodeJS.Platform = process.platform): number {
  const bySignal = 128 + (osConstants.signals[s] ?? 0);
  return platform === "win32" ? bySignal : (code ?? bySignal);
}

/** The last non-empty line of the command's output, stderr first, for the record's error. */
export function lastErrorLine(stderr: string, stdout: string): string | null {
  for (const text of [stderr, stdout]) {
    const line = text.replace(ANSI, "").split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).at(-1);
    if (line) return line.slice(0, ERROR_MAX);
  }
  return null;
}

export function readyLine(ffmpegMb: number, browserMb: number): string | null {
  const mb = ffmpegMb + browserMb;
  return mb > 0 ? `Getting the renderer ready, one time, about ${mb} MB` : null;
}

export interface RenderDeps {
  client(): Promise<RushesClient>;
  signals: Pick<NodeJS.Process, "on" | "off">;
  renderPage: typeof renderPage;
  prepare(needs: { browser: boolean }, say: (l: string) => void): Promise<{ ffmpeg: string }>;
  /** A second signal ends the process at once. */
  exit: (code: number) => never;
  /** HEARTBEAT_MS unless a test gives less. */
  heartbeatMs: number;
}

export interface PrepareTools {
  needsFfmpegFetch: typeof needsFfmpegFetch;
  ensureFfmpeg: typeof ensureFfmpeg;
  ensureBrowser: typeof ensureBrowser;
  browserInfo: () => Pick<BrowserInfo, "source">;
  toolPath: typeof toolPath;
  platform: NodeJS.Platform;
}

/**
 * A foreground `rushes render` asks for its tools as plainly as `rushes setup` does, so nothing here consults
 * fetchAllowed. Everything is fetched before the record starts: the one-time line first, then ffmpeg, then the browser.
 */
export async function defaultPrepare(needs: { browser: boolean }, say: (l: string) => void, t: Partial<PrepareTools> = {}): Promise<{ ffmpeg: string }> {
  const tools: PrepareTools = { needsFfmpegFetch, ensureFfmpeg, ensureBrowser, browserInfo: () => browserInfo(), toolPath, platform: process.platform, ...t };
  const ff = await tools.needsFfmpegFetch();
  const ffMb = ff.needed ? ff.mb : 0;
  const platform = tools.platform === "win32" ? "win32" : tools.platform === "darwin" ? "darwin" : "linux";
  const brMb = needs.browser && tools.browserInfo().source === null ? BROWSER_MB[platform] : 0;
  const line = readyLine(ffMb, brMb);
  if (line) say(line);
  await tools.ensureFfmpeg();
  const ffmpeg = await tools.toolPath("ffmpeg");
  if (!ffmpeg) throw new Error("Rushes has no ffmpeg to render with: install ffmpeg 5.1 or newer yourself");
  if (needs.browser) await tools.ensureBrowser();
  return { ffmpeg };
}

const tail = (s: string, add: string): string => (s + add).slice(-8192);
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function runRender(argv: string[], io: Io, deps: Partial<RenderDeps> = {}): Promise<number> {
  const split = argv.indexOf("--");
  if ((split >= 0 ? argv.slice(0, split) : argv).some((x) => x === "--help" || x === "-h")) {
    io.out(`Usage: ${USAGE}`);
    return 0;
  }
  const parsed = parseRenderArgs(argv, io.cwd);
  if ("usage" in parsed) {
    io.err(parsed.usage);
    io.err(`Usage: ${USAGE}`);
    return 2;
  }
  const a = parsed;
  // Cuts are added where they are: writing over a file that's there could change an earlier cut. Before any work.
  if (a.out !== undefined && existsSync(a.out)) {
    io.err(outTaken(a.out));
    return 2;
  }
  // A page path is taken from the shell's folder, as a command's arguments are; one that isn't there is said now, not
  // after the record has started.
  if (a.page !== undefined && !isUrl(a.page) && !existsSync(resolve(io.cwd, a.page))) {
    io.err(`${a.page} isn't there (looked for ${resolve(io.cwd, a.page)})`);
    return 2;
  }
  const d: RenderDeps = {
    client: () => ensureServer(a.dir, io.ensure),
    signals: process,
    renderPage,
    prepare: defaultPrepare,
    exit: (code) => process.exit(code),
    heartbeatMs: HEARTBEAT_MS,
    ...deps,
  };

  // Signals: while preparing there is no record, so a signal ends us at once. After that the first stops the work
  // (and SIGKILLs the command's tree after a grace period), a second kills it outright, removes the page render's frames
  // at once, sends the failed report (1 s at most) and ends us. SIGHUP (the terminal closed) is taken as SIGTERM.
  const abort = new AbortController();
  let scratch: string[] = [];
  let lastWord: (() => Promise<void>) | null = null;
  let leaving = false;
  let stopSignal: NodeJS.Signals | null = null;
  let preparing = a.page !== undefined;
  let child: ChildProcess | undefined;
  let grace: NodeJS.Timeout | undefined;
  const clearGrace = (): void => {
    if (grace) clearTimeout(grace);
    grace = undefined;
  };
  const signalCode = (s: NodeJS.Signals): number => 128 + (osConstants.signals[s] ?? 0);
  const onSignal = (s: NodeJS.Signals): void => {
    if (preparing) {
      stopSignal = s;
      abort.abort();
      return void d.exit(signalCode(s));
    }
    if (stopSignal) {
      if (leaving) return;
      leaving = true;
      clearGrace();
      if (child) killTree(child, "SIGKILL");
      for (const p of scratch) {
        try { rmSync(p, { recursive: true, force: true }); } catch { /* gone, or busy: tmpdir is swept by the system */ }
      }
      const code = signalCode(s);
      let cap: NodeJS.Timeout | undefined;
      const capped = new Promise<void>((r) => (cap = setTimeout(r, LAST_WORD_MS)));
      void Promise.race([(lastWord?.() ?? Promise.resolve()).catch(() => undefined), capped]).then(() => {
        clearTimeout(cap);
        d.exit(code);
      });
      return;
    }
    stopSignal = s;
    abort.abort();
    if (child) {
      const c = child;
      killTree(c, s === "SIGHUP" ? "SIGTERM" : s);
      grace = setTimeout(() => killTree(c, "SIGKILL"), GRACE_MS);
      c.once("close", clearGrace);
    }
  };
  const onInt = (): void => onSignal("SIGINT");
  const onTerm = (): void => onSignal("SIGTERM");
  const onHup = (): void => onSignal("SIGHUP");
  d.signals.on("SIGINT", onInt);
  d.signals.on("SIGTERM", onTerm);
  d.signals.on("SIGHUP", onHup);
  const hooks: RunHooks = {
    stopped: () => stopSignal,
    setChild: (c) => (child = c),
    signalCode,
    donePreparing: () => (preparing = false),
    setScratch: (paths) => (scratch = paths),
    setLastWord: (f) => (lastWord = f),
  };
  try {
    return await run(a, io, d, abort, hooks);
  } finally {
    clearGrace();
    d.signals.off("SIGINT", onInt);
    d.signals.off("SIGTERM", onTerm);
    d.signals.off("SIGHUP", onHup);
  }
}

interface RunHooks {
  stopped(): NodeJS.Signals | null;
  setChild(c: ChildProcess): void;
  signalCode(s: NodeJS.Signals): number;
  donePreparing(): void;
  /** What a page render has on disk now, for a second signal to remove at once. */
  setScratch(paths: string[]): void;
  /** The failed report a second signal sends before it ends the process. */
  setLastWord(f: () => Promise<void>): void;
}

async function run(a: RenderArgs, io: Io, d: RenderDeps, abort: AbortController, h: RunHooks): Promise<number> {
  const { stopped, setChild, signalCode, donePreparing } = h;
  let ffmpeg = "";
  if (a.page !== undefined) {
    try {
      ffmpeg = (await d.prepare({ browser: true }, io.err)).ffmpeg;
    } catch (e) {
      const s = stopped();
      if (s) return signalCode(s);
      io.err(message(e));
      return 1;
    } finally {
      donePreparing();
    }
    const s = stopped();
    if (s) return signalCode(s);
  }

  let client: RushesClient;
  let id: string;
  let expected: string;
  let reportUrl: string;
  let header: Record<string, string>;
  try {
    client = await d.client();
    const r = await client.post("/api/renders", { film: a.film, label: a.label });
    ({ id, expected, reportUrl, header } = r);
  } catch (e) {
    io.err(message(e));
    return 1;
  }
  io.err(`Rendering ${a.film} ${expected} (render ${id})`);

  // Reports: at most one every 2 s, only when progress moved (a held-back value goes out when the window ends);
  // a failed one never fails the render.
  let latest: number | null = null;
  let sent: number | null = null;
  let lastAt = 0;
  let warned = false;
  let trailing: NodeJS.Timeout | undefined;
  const inFlight = new Set<Promise<void>>();
  const send = (body: unknown): Promise<void> => {
    const p = (async () => {
      try {
        const res = await fetch(reportUrl, {
          method: "POST",
          headers: { ...header, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        await res.body?.cancel().catch(() => undefined);
        if (res.status >= 400 && res.status < 500 && !warned) {
          warned = true;
          io.err(`The desk refused a progress report (${res.status}): the render goes on`);
        }
      } catch {
        /* the desk may be busy or gone: the render goes on */
      }
    })().finally(() => inFlight.delete(p));
    inFlight.add(p);
    return p;
  };
  h.setLastWord(() => send({ state: "failed", error: STOPPED }));
  const clearTrailing = (): void => {
    if (trailing) clearTimeout(trailing);
    trailing = undefined;
  };
  const sendLatest = (): void => {
    clearTrailing();
    if (latest === null || latest === sent) return;
    sent = latest;
    lastAt = Date.now();
    void send({ progress: latest });
  };
  const progress = (p: number): void => {
    latest = p;
    if (p === sent) return;
    const wait = lastAt + REPORT_MS - Date.now();
    if (wait <= 0) sendLatest();
    else if (!trailing) trailing = setTimeout(sendLatest, wait);
  };
  // Page mode: while Rushes' own ffmpeg stitches, progress holds at 0.95 for as long as the stitch takes. A bare report
  // every heartbeatMs tells the desk the render is alive, so it never reads as "went quiet". Command mode has none.
  let beat: NodeJS.Timeout | undefined;
  const stopBeat = (): void => {
    if (beat) clearInterval(beat);
    beat = undefined;
  };
  const pageProgress = (p: number): void => {
    progress(p);
    if (p >= 0.95 && !beat) beat = setInterval(() => void send({}), d.heartbeatMs);
  };
  const flush = async (): Promise<void> => {
    stopBeat();
    clearTrailing();
    await Promise.all([...inFlight]);
    if (latest !== null && latest !== sent) {
      sent = latest;
      await send({ progress: latest });
    }
  };
  // The end of a long render goes to the desk that is up then: the one it started with may have idled out, been
  // restarted on another port, or crashed. client() finds it (or starts it) again; the record is in renders.json.
  const fail = async (why: string): Promise<void> => {
    stopBeat();
    clearTrailing();
    await Promise.all([...inFlight]);
    const body = { state: "failed", error: why.slice(0, ERROR_MAX) };
    try {
      await (await d.client()).post(`/api/renders/${encodeURIComponent(id)}`, body, header);
    } catch {
      await send(body); // the desk it started with, as a last try
    }
  };
  // A command's output may end mid-line: the next line of ours starts on a fresh one.
  let lastOutChar = "";
  const ownLine = (): void => {
    if (io.raw && lastOutChar && lastOutChar !== "\n") io.raw.out("\n");
    lastOutChar = "";
  };

  // Registers the cut; a refusal ends the record failed.
  const land = async (file: string): Promise<number> => {
    await flush();
    try {
      client = await d.client();
      // A page render says what the cut was made from: the page (desk views round 3, shown as Made from).
      const source = a.page !== undefined && !isUrl(a.page) ? { source: { file: resolve(io.cwd, a.page) } } : {};
      const r = await client.post("/api/versions", { video: a.film, file, label: a.label, render: id, ...source });
      ownLine();
      io.out(`Added ${r.video?.name ?? a.film} ${r.version.id}`);
      if (r.warning) io.err(`Warning: ${r.warning}`);
      return 0;
    } catch (e) {
      const why = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      await fail(why);
      io.err(why);
      io.err(`The render is at ${file}`);
      return 1;
    }
  };

  try {
    if (a.page !== undefined) {
      const out = a.out ?? defaultOut(a.dir, a.film, expected, existsSync);
      try {
        const r = await d.renderPage(
          { page: a.page, cwd: io.cwd, duration: a.duration!, fps: a.fps, width: a.size[0], height: a.size[1], scale: a.scale, workers: a.workers, ready: a.ready, out },
          { launch: () => launchBrowser(), ffmpeg, onProgress: pageProgress, log: (l) => io.err(l), signal: abort.signal, onScratch: h.setScratch },
        );
        stopBeat();
        return await land(r.out);
      } catch (e) {
        stopBeat();
        const s = stopped();
        const why = s ? STOPPED : message(e);
        await fail(why);
        io.err(why);
        return s ? signalCode(s) : 1;
      } finally {
        stopBeat();
      }
    }

    // Command mode.
    const cmd = a.command!;
    const s0 = stopped();
    if (s0) {
      await fail(STOPPED);
      io.err(STOPPED);
      return signalCode(s0);
    }
    let errText = "";
    let outText = "";
    const readers = { out: progressReader({ duration: a.duration ?? null }), err: progressReader({ duration: a.duration ?? null }) };
    // The command's own output goes straight on; without a raw writer it goes a line at a time.
    const pending = { out: "", err: "" };
    const pass = (which: "out" | "err", chunk: string): void => {
      if (io.raw) {
        if (which === "out" && chunk) lastOutChar = chunk.slice(-1);
        return io.raw[which](chunk);
      }
      const parts = (pending[which] + chunk).split(/\r?\n/);
      pending[which] = parts.pop() ?? "";
      for (const l of parts) io[which](l);
    };
    const code = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((res) => {
      let c: ChildProcess;
      try {
        c = spawnProgram(findOnPath(cmd[0]!) ?? cmd[0]!, cmd.slice(1), {
          cwd: io.cwd,
          stdio: ["inherit", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
        });
      } catch (e) {
        return res({ code: null, signal: null, error: e as Error });
      }
      setChild(c);
      c.stdout?.setEncoding("utf8");
      c.stderr?.setEncoding("utf8");
      const onData = (which: "out" | "err") => (text: string) => {
        if (which === "out") outText = tail(outText, text);
        else errText = tail(errText, text);
        pass(which, text);
        const p = readers[which].push(text);
        if (p !== null) progress(p);
      };
      c.stdout?.on("data", onData("out"));
      c.stderr?.on("data", onData("err"));
      c.on("error", (error) => res({ code: null, signal: null, error }));
      c.on("close", (code, signal) => res({ code, signal }));
    });
    for (const w of ["out", "err"] as const) if (pending[w]) io[w](pending[w]);

    const s = stopped();
    if (s) {
      await fail(STOPPED);
      io.err(STOPPED);
      return stoppedExit(code.code, s);
    }
    if (code.error) {
      const why = `Couldn't start ${cmd[0]}: ${code.error.message}`;
      await fail(why);
      io.err(why);
      return 1;
    }
    if (code.code !== 0) {
      const why = lastErrorLine(errText, outText) ?? (code.code === null ? `The command was stopped by ${code.signal}` : `The command exited with ${code.code}`);
      await fail(why);
      io.err(why);
      return code.code ?? 1;
    }
    if (a.out === undefined) {
      await flush();
      ownLine();
      io.out(`Render ${id} is done: register the cut with rushes add version <file> --video "${a.film}" --render ${id}`);
      return 0;
    }
    if (!existsSync(a.out)) {
      const why = `The command finished but ${a.out} isn't there`;
      await fail(why);
      io.err(why);
      return 1;
    }
    return await land(a.out);
  } catch (e) {
    const why = message(e);
    await fail(why).catch(() => undefined);
    io.err(why);
    return 1;
  }
}
