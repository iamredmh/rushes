// §43.7: `rushes render`. Renders an HTML page with Rushes' own renderer, or runs any render command, shows the
// progress on the desk and adds the finished cut as a new version.
import { parseArgs } from "node:util";
import { existsSync } from "node:fs";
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
import { renderPage } from "../render/page.js";
import { BROWSER_MB, browserInfo, ensureBrowser, launchBrowser } from "../tools/browser.js";
import { ensureFfmpeg, needsFfmpegFetch, toolPath } from "../tools/ffmpeg.js";
import { fetchAllowed } from "../tools/prepare.js";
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
const ERROR_MAX = 200;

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

/** The last non-empty line of the command's output, stderr first, for the record's error. */
export function lastErrorLine(stderr: string, stdout: string): string | null {
  for (const text of [stderr, stdout]) {
    const line = text.replace(ANSI, "").split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).at(-1);
    if (line) return Array.from(line).slice(0, ERROR_MAX).join("");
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
}

async function defaultPrepare(needs: { browser: boolean }, say: (l: string) => void): Promise<{ ffmpeg: string }> {
  const allowed = fetchAllowed();
  const ff = allowed ? await needsFfmpegFetch() : { needed: false, mb: 0 };
  const ffMb = ff.needed ? ff.mb : 0;
  const platform = process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
  const brMb = allowed && needs.browser && browserInfo().source === null ? BROWSER_MB[platform] : 0;
  const line = readyLine(ffMb, brMb);
  if (line) say(line);
  if (allowed) await ensureFfmpeg();
  const ffmpeg = await toolPath("ffmpeg");
  if (!ffmpeg) throw new Error("Rushes has no ffmpeg to render with: install ffmpeg 5.1 or newer yourself");
  if (allowed && needs.browser) await ensureBrowser();
  return { ffmpeg };
}

const tail = (s: string, add: string): string => (s + add).slice(-8192);
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function runRender(argv: string[], io: Io, deps: Partial<RenderDeps> = {}): Promise<number> {
  const parsed = parseRenderArgs(argv, io.cwd);
  if ("usage" in parsed) {
    io.err(parsed.usage);
    io.err(`Usage: ${USAGE}`);
    return 2;
  }
  const a = parsed;
  const d: RenderDeps = {
    client: () => ensureServer(a.dir, io.ensure),
    signals: process,
    renderPage,
    prepare: defaultPrepare,
    exit: (code) => process.exit(code),
    ...deps,
  };

  // Signals: the first stops the work, a second ends us at once.
  const abort = new AbortController();
  let stopSignal: NodeJS.Signals | null = null;
  let child: ChildProcess | undefined;
  const signalCode = (s: NodeJS.Signals): number => 128 + (osConstants.signals[s] ?? 0);
  const onSignal = (s: NodeJS.Signals): void => {
    if (stopSignal) return void d.exit(signalCode(s));
    stopSignal = s;
    abort.abort();
    if (child) killTree(child, s);
  };
  const onInt = (): void => onSignal("SIGINT");
  const onTerm = (): void => onSignal("SIGTERM");
  d.signals.on("SIGINT", onInt);
  d.signals.on("SIGTERM", onTerm);
  try {
    return await run(a, io, d, abort, () => stopSignal, (c) => (child = c), signalCode);
  } finally {
    d.signals.off("SIGINT", onInt);
    d.signals.off("SIGTERM", onTerm);
  }
}

async function run(
  a: RenderArgs,
  io: Io,
  d: RenderDeps,
  abort: AbortController,
  stopped: () => NodeJS.Signals | null,
  setChild: (c: ChildProcess) => void,
  signalCode: (s: NodeJS.Signals) => number,
): Promise<number> {
  let ffmpeg = "";
  if (a.page !== undefined) {
    try {
      ffmpeg = (await d.prepare({ browser: true }, io.err)).ffmpeg;
    } catch (e) {
      io.err(message(e));
      return 1;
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

  // Reports: at most one every 2 s, only when progress moved; a failed one never fails the render.
  let latest: number | null = null;
  let sent: number | null = null;
  let lastAt = 0;
  let warned = false;
  const inFlight = new Set<Promise<void>>();
  const send = (body: unknown): Promise<void> => {
    const p = (async () => {
      try {
        const res = await fetch(reportUrl, { method: "POST", headers: { ...header, "content-type": "application/json" }, body: JSON.stringify(body) });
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
  const progress = (p: number): void => {
    latest = p;
    const now = Date.now();
    if (p !== sent && now - lastAt >= REPORT_MS) {
      sent = p;
      lastAt = now;
      void send({ progress: p });
    }
  };
  const flush = async (): Promise<void> => {
    await Promise.all([...inFlight]);
    if (latest !== null && latest !== sent) {
      sent = latest;
      await send({ progress: latest });
    }
  };
  const fail = async (why: string): Promise<void> => {
    await Promise.all([...inFlight]);
    await send({ state: "failed", error: Array.from(why).slice(0, ERROR_MAX).join("") });
  };

  // Registers the cut; a refusal ends the record failed.
  const land = async (file: string): Promise<number> => {
    await flush();
    try {
      const r = await client.post("/api/versions", { video: a.film, file, label: a.label, render: id });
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
          { launch: () => launchBrowser(), ffmpeg, onProgress: progress, log: (l) => io.err(l), signal: abort.signal },
        );
        return await land(r.out);
      } catch (e) {
        const s = stopped();
        const why = s ? STOPPED : message(e);
        await fail(why);
        io.err(why);
        return s ? signalCode(s) : 1;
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
    const reader = progressReader({ duration: a.duration ?? null });
    // The command's own output goes straight on; without a raw writer it goes a line at a time.
    const pending = { out: "", err: "" };
    const pass = (which: "out" | "err", chunk: string): void => {
      if (io.raw) return io.raw[which](chunk);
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
      const onData = (which: "out" | "err") => (b: Buffer) => {
        const text = b.toString("utf8");
        if (which === "out") outText = tail(outText, text);
        else errText = tail(errText, text);
        pass(which, text);
        const p = reader.push(text);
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
      return code.code ?? signalCode(s);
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
