import { afterEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { main, type Io } from "../../src/cli/main.js";
import { createServer } from "node:http";
import { defaultPrepare, defaultOut, lastErrorLine, parseRenderArgs, readyLine, runRender, stoppedExit, type RenderDeps } from "../../src/cli/render.js";
import { ensureServer } from "../../src/mcp/ensure.js";
import { ApiError, RushesClient } from "../../src/mcp/client.js";
import { startServer, type Running } from "../../src/server/start.js";

const running: Running[] = [];
const pids: number[] = [];
const pidOf = (out: string[]): number | null => {
  const l = out.find((x) => /^\d+$/.test(x));
  if (!l) return null;
  if (!pids.includes(Number(l))) pids.push(Number(l));
  return Number(l);
};
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
afterEach(async () => {
  for (const pid of pids.splice(0)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  while (running.length) await running.pop()!.close();
});

async function desk() {
  const { root } = await tmpProject();
  const s = await startServer(root, { port: 0 });
  running.push(s);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: root,
    ensure: { spawnServer: () => { throw new Error("tests start the server themselves"); }, timeoutMs: 300 },
  };
  const get = async (path: string) => (await fetch(s.url + path)).json() as Promise<any>;
  const mp4 = join(root, "cut.mp4");
  await writeFile(mp4, "not really a video");
  // A render writes a new file: the command makes `out`, which isn't there before it runs.
  const outFile = join(root, "out.mp4");
  await writeFile(join(root, "scene.html"), "<!doctype html><title>scene</title>"); // the page the page-mode tests name
  const base = ["--film", "Hero", "--label", "title up", "--out", outFile];
  return { root, s, io, out, err, get, mp4, outFile, base };
}

/** Prefixed to a command's script: it writes the cut to --out (relative to the project, its cwd). */
const W = "require('fs').writeFileSync('out.mp4', 'not really a video'); ";

/** A report address on this computer that keeps every body it gets. */
const hook = async (o: { silent?: boolean } = {}) => {
  const bodies: Record<string, unknown>[] = [];
  const times: number[] = [];
  const server = createServer((req, res) => {
    let t = "";
    req.on("data", (c) => (t += c));
    req.on("end", () => { bodies.push(JSON.parse(t)); times.push(Date.now()); if (!o.silent) res.end("{}"); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/x`;
  const client = async () => ({ post: async (path: string) => (path === "/api/renders" ? { id: "r1", expected: "v1", reportUrl: url, header: {} } : { video: { name: "Hero" }, version: { id: "v1" } }) }) as never;
  return { bodies, times, client, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
};

const wait = async (f: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await f()); i++) await new Promise((r) => setTimeout(r, 50));
};

describe("rushes render: arguments", () => {
  it("usage: film, label, and exactly one of --page or a command", () => {
    expect(parseRenderArgs(["--film", "Hero", "--label", "x"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html", "--duration", "2", "--", "node"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--label", "x", "--", "node"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x".repeat(49), "--", "node"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html", "--duration", "2", "--scale", "3"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html", "--duration", "2", "--size", "big"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html", "--duration", "2", "--fps", "0"], "/p")).toHaveProperty("usage");
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--", "node", "r.js", "--fps", "60"], "/p")).toMatchObject({ command: ["node", "r.js", "--fps", "60"], fps: 30 });
    expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html", "--duration", "2", "--size", "1280x720", "--scale", "2", "--workers", "3"], "/p")).toMatchObject({ size: [1280, 720], scale: 2, workers: 3, duration: 2 });
  });

  it("the default output is renders/<film slug>-<expected>.mp4, never over a file that's there", () => {
    expect(defaultOut("/p/My Films", "Hero 60s", "v13", () => false)).toBe(join("/p/My Films", "renders", "hero-60s-v13.mp4"));
    expect(defaultOut("/p", "Hero", "v13", (p) => p.endsWith("hero-v13.mp4"))).toBe(join("/p", "renders", "hero-v13-2.mp4"));
    expect(defaultOut("/p", "Hero", "v13", (p) => p.endsWith("hero-v13.mp4") || p.endsWith("hero-v13-2.mp4"))).toBe(join("/p", "renders", "hero-v13-3.mp4"));
  });

  it("the one-time line, and the last error line", () => {
    expect(readyLine(39, 100)).toBe("Getting the renderer ready, one time, about 139 MB");
    expect(readyLine(0, 0)).toBeNull();
    expect(lastErrorLine("a\n\x1b[31mboom\x1b[0m\n\n", "out")).toBe("boom");
    expect(lastErrorLine("", "x\nlast out")).toBe("last out");
    expect(lastErrorLine(" \n", "")).toBeNull();
    expect(lastErrorLine("y".repeat(300), "")).toHaveLength(200);
  });

  it("usage problems exit 2 with one line and the usage", async () => {
    const d = await desk();
    expect(await runRender(["--film", "Hero"], d.io)).toBe(2);
    expect(d.err[0]).toContain("--label");
    expect(d.err.at(-1)).toContain("rushes render --film NAME --label TEXT (--page FILE --duration S | -- COMMAND ...)");
  });
});

describe("rushes render: command mode", () => {
  it("output passes through, progress reaches the desk, the cut lands with the render id", async () => {
    const d = await desk();
    const code = await runRender([...d.base, "--", process.execPath, "-e",
      W + "console.log('25%'); setTimeout(() => { console.error('3/4'); }, 2100); setTimeout(() => {}, 2300)"], d.io);
    expect(code).toBe(0);
    expect(d.out.join("\n")).toContain("25%");
    expect(d.err.join("\n")).toContain("3/4");
    expect(d.err[0]).toMatch(/^Rendering Hero v1 \(render \S+\)$/);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "done");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "done", version: "v1", progress: 0.75 });
    expect(d.out.at(-1)).toBe("Added Hero v1");
  });

  it("the raw writer gets the command's output as chunks", async () => {
    const d = await desk();
    const chunks: string[] = [];
    d.io.raw = { out: (c) => chunks.push(c), err: () => undefined };
    await runRender([...d.base, "--", process.execPath, "-e", W + "process.stdout.write('half a line')"], d.io);
    expect(chunks.join("")).toBe("half a line\n"); // a fresh line before ours
  });

  it("an argument with a space arrives as one argument", async () => {
    const d = await desk();
    await runRender([...d.base, "--", process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "a b"], d.io);
    expect(d.out).toContain('["a b"]');
  });

  it("a command that fails ends the record with its last error line and exits with its code", async () => {
    const d = await desk();
    expect(await runRender([...d.base, "--", process.execPath, "-e", "console.error('Error: out of memory'); process.exit(3)"], d.io)).toBe(3);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "Error: out of memory" });
    expect(d.err).toContain("Error: out of memory");
  });

  it("a command that fails without a word says its code", async () => {
    const d = await desk();
    expect(await runRender([...d.base, "--", process.execPath, "-e", "process.exit(4)"], d.io)).toBe(4);
    expect(d.err).toContain("The command exited with 4");
  });

  it("a command that can't start ends the record failed", async () => {
    const d = await desk();
    expect(await runRender([...d.base, "--", join(d.root, "no-such-program")], d.io)).toBe(1);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0].state).toBe("failed");
    expect(d.err.join("\n")).toContain("Couldn't start");
  });

  it("an --out that is already there is refused before anything runs, and the file is untouched", async () => {
    const d = await desk();
    const ran = join(d.root, "ran.txt");
    const code = await runRender(["--film", "Hero", "--label", "x", "--out", d.mp4, "--", process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(ran)}, 'x')`], d.io);
    expect(code).toBe(2);
    expect(d.err).toEqual([`${d.mp4} is already there. Rushes adds cuts where they are, so writing over it would change an earlier cut. Give a new --out.`]);
    expect(await readFile(d.mp4, "utf8")).toBe("not really a video");
    expect(existsSync(ran)).toBe(false);
    expect((await d.get("/api/renders")).renders).toEqual([]);
  });

  it("success with --out but no file there fails", async () => {
    const d = await desk();
    const missing = join(d.root, "never.mp4");
    expect(await runRender(["--film", "Hero", "--label", "x", "--out", missing, "--", process.execPath, "-e", "0"], d.io)).toBe(1);
    expect(d.err).toContain(`The command finished but ${missing} isn't there`);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed" });
  });

  it("success without --out leaves the record running and says how to register the cut", async () => {
    const d = await desk();
    const code = await runRender(["--film", "Hero", "--label", "x", "--", process.execPath, "-e", "0"], d.io);
    expect(code).toBe(0);
    const line = d.out.at(-1)!;
    const id = /^Render (\S+) is done: register the cut with rushes add version <file> --video "Hero" --render \1$/.exec(line)?.[1];
    expect(id).toBeTruthy();
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "running" });
    // add version --render ends it
    expect(await main(["add", "version", d.mp4, "--video", "Hero", "--render", id!], d.io)).toBe(0);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "done");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "done", version: "v1" });
  });

  it("a cut the desk refuses ends the record failed, names the file and exits 1", async () => {
    const d = await desk();
    const real = await ensureServer(d.root, d.io.ensure);
    const client = async () => ({
      post: async (path: string, body: unknown) => {
        if (path === "/api/versions") throw new ApiError(400, { message: "That file isn't a video Rushes can read" });
        return real.post(path, body);
      },
    }) as never;
    const code = await runRender([...d.base, "--", process.execPath, "-e", W], d.io, { client });
    expect(code).toBe(1);
    expect(d.err).toContain("That file isn't a video Rushes can read");
    expect(d.err.at(-1)).toBe(`The render is at ${d.outFile}`);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "That file isn't a video Rushes can read" });
    expect(d.out.some((l) => l.startsWith("Added"))).toBe(false);
  });

  /** The desk the render started with goes away mid-render; the next client() finds a new one on the same project. */
  const restarting = async (d: Awaited<ReturnType<typeof desk>>) => {
    const urls: string[] = [];
    let second: Running | undefined;
    const client = async () => {
      if (urls.length > 0 && !second) {
        await d.s.close();
        running.splice(running.indexOf(d.s), 1);
        second = await startServer(d.root, { port: 0 });
        running.push(second);
      }
      const url = second ? second.url : d.s.url;
      urls.push(url);
      return new RushesClient(url);
    };
    const get = async (path: string) => (await fetch(second!.url + path)).json() as Promise<any>;
    return { client, urls, get, first: d.s.url, second: () => second! };
  };

  it("the cut lands on the desk that is up at the end, though the one it started with went away", async () => {
    const d = await desk();
    const r = await restarting(d);
    const code = await runRender([...d.base, "--", process.execPath, "-e", W + "console.log('50%')"], d.io, { client: r.client });
    expect(code).toBe(0);
    expect(d.out.at(-1)).toBe("Added Hero v1");
    expect(r.urls.length).toBeGreaterThanOrEqual(2); // asked again before landing
    expect(r.urls[0]).toBe(r.first);
    expect(r.urls.at(-1)).toBe(r.second().url);
    expect(r.second().url).not.toBe(r.first);
    const state = await r.get("/api/state");
    expect(JSON.stringify(state.project.videos)).toContain("out.mp4"); // the landed cut, on the new desk
    await wait(async () => (await r.get("/api/renders")).renders[0]?.state === "done");
    expect((await r.get("/api/renders")).renders[0]).toMatchObject({ state: "done", version: "v1" });
  });

  it("the failed report goes to the desk that is up at the end, too", async () => {
    const d = await desk();
    const r = await restarting(d);
    expect(await runRender([...d.base, "--", process.execPath, "-e", "console.error('Error: out of memory'); process.exit(3)"], d.io, { client: r.client })).toBe(3);
    expect(r.urls.length).toBeGreaterThanOrEqual(2);
    await wait(async () => (await r.get("/api/renders")).renders[0]?.state === "failed");
    expect((await r.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "Error: out of memory" });
  });

  const fakeClient = (reportUrl: string) => async () =>
    ({ post: async (path: string) => (path === "/api/renders" ? { id: "r1", expected: "v1", reportUrl, header: { "x-rushes-project": "p" } } : { video: { name: "Hero" }, version: { id: "v1" } }) }) as never;

  it("a desk that can't be reached for reports never fails the render", async () => {
    const d = await desk();
    const code = await runRender([...d.base, "--", process.execPath, "-e", W + "console.log('50%')"], d.io, { client: fakeClient("http://127.0.0.1:1/x") });
    expect(code).toBe(0);
    expect(d.out.at(-1)).toBe("Added Hero v1");
    expect(d.err.filter((l) => /refused/.test(l))).toEqual([]);
  });

  it("a 4xx on a report is warned about once, and the render goes on", async () => {
    const d = await desk();
    const code = await runRender([...d.base, "--", process.execPath, "-e",
      W + "console.log('10%'); setTimeout(() => console.log('20%'), 2100); setTimeout(() => console.log('30%'), 2200); setTimeout(() => {}, 4300); setTimeout(() => console.log('40%'), 4200)"], d.io, { client: fakeClient(`${d.s.url}/api/renders/nope`) });
    expect(code).toBe(0);
    expect(d.err.filter((l) => /refused a progress report \(4\d\d\)/.test(l))).toHaveLength(1);
  });
});

describe("rushes render: prepare, help, throttle", () => {
  const calls: string[] = [];
  const tools = (o: { ffNeeded?: boolean; browser?: boolean; ffPath?: string | null; failFf?: string; failBr?: string } = {}) => ({
    needsFfmpegFetch: async () => ({ needed: o.ffNeeded ?? true, mb: 39 }),
    ensureFfmpeg: async () => { calls.push("ffmpeg"); if (o.failFf) throw new Error(o.failFf); return []; },
    ensureBrowser: async () => { calls.push("browser"); if (o.failBr) throw new Error(o.failBr); return {} as never; },
    browserInfo: () => ({ source: o.browser === false ? ("chrome" as const) : null }),
    toolPath: async () => (o.ffPath === undefined ? "/c/ffmpeg" : o.ffPath),
    platform: "darwin" as const,
  });

  it("prepare: the one-time line comes first, then ffmpeg, then the browser, even under NODE_ENV=test", async () => {
    calls.length = 0;
    const say = (l: string) => calls.push(`say:${l}`);
    expect(await defaultPrepare({ browser: true }, say, tools())).toEqual({ ffmpeg: "/c/ffmpeg" });
    expect(calls).toEqual(["say:Getting the renderer ready, one time, about 139 MB", "ffmpeg", "browser"]);
  });
  it("prepare: no line when nothing is needed", async () => {
    calls.length = 0;
    await defaultPrepare({ browser: true }, (l) => calls.push(l), tools({ ffNeeded: false, browser: false }));
    expect(calls).toEqual(["ffmpeg", "browser"]);
  });
  it("prepare: a fetch failure's message passes through as is, and no ffmpeg path has its own words", async () => {
    await expect(defaultPrepare({ browser: true }, () => undefined, tools({ failFf: "Couldn't download ffmpeg: offline" }))).rejects.toThrow("Couldn't download ffmpeg: offline");
    await expect(defaultPrepare({ browser: true }, () => undefined, tools({ failBr: "Couldn't download a headless Chromium: offline" }))).rejects.toThrow("Couldn't download a headless Chromium: offline");
    await expect(defaultPrepare({ browser: true }, () => undefined, tools({ ffPath: null }))).rejects.toThrow("Rushes has no ffmpeg to render with: install ffmpeg 5.1 or newer yourself");
  });

  it("--help prints the usage line and exits 0", async () => {
    const d = await desk();
    expect(await runRender(["--help"], d.io)).toBe(0);
    expect(d.out).toEqual(["Usage: rushes render --film NAME --label TEXT (--page FILE --duration S | -- COMMAND ...)"]);
    expect(await runRender(["-h"], d.io)).toBe(0);
  });

  it("the 2 s window: values inside it make one report, then the held one goes out when it ends", async () => {
    const d = await desk();
    const bodies: { progress?: number }[] = [];
    const hook = createServer((req, res) => {
      let t = "";
      req.on("data", (c) => (t += c));
      req.on("end", () => { bodies.push(JSON.parse(t)); res.end("{}"); });
    });
    await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
    const port = (hook.address() as { port: number }).port;
    const client = async () => ({ post: async (path: string) => (path === "/api/renders" ? { id: "r1", expected: "v1", reportUrl: `http://127.0.0.1:${port}/x`, header: {} } : { video: { name: "Hero" }, version: { id: "v1" } }) }) as never;
    await runRender([...d.base, "--", process.execPath, "-e",
      W + "console.log('10%'); setTimeout(() => console.log('20%'), 100); setTimeout(() => console.log('30%'), 200); setTimeout(() => {}, 2800)"], d.io, { client });
    hook.close();
    expect(bodies.map((b) => b.progress)).toEqual([0.1, 0.3]);
  }, 15000);
});

describe("rushes render: the exit code of a stopped command", () => {
  it("is the command's own code where it has one, else 128 + the signal", () => {
    expect(stoppedExit(0, "SIGTERM", "linux")).toBe(0);
    expect(stoppedExit(null, "SIGTERM", "darwin")).toBe(143);
    expect(stoppedExit(null, "SIGINT", "linux")).toBe(130);
  });
  it("on Windows is always 128 + the signal: taskkill /F leaves every killed command exiting 1", () => {
    expect(stoppedExit(1, "SIGTERM", "win32")).toBe(143);
    expect(stoppedExit(1, "SIGINT", "win32")).toBe(130);
    expect(stoppedExit(1, "SIGHUP", "win32")).toBe(129);
  });
});

describe("rushes render: signals", () => {
  it("SIGTERM stops the command (really gone), ends the record as stopped, and exits 143", async () => {
    const d = await desk();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const p = runRender([...d.base, "--", process.execPath, "-e", "console.log(process.pid); setTimeout(() => {}, 60000)"], d.io, { signals });
    await wait(async () => d.out.some((l) => /^\d+$/.test(l)));
    const pid = Number(d.out.find((l) => /^\d+$/.test(l)));
    expect(signals.listenerCount("SIGTERM")).toBe(1);
    signals.emit("SIGTERM");
    expect(await p).toBe(143);
    expect(() => process.kill(pid, 0)).toThrow(); // the child is gone
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "The render was stopped" });
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it("a second signal sends the failed report first, then exits", async () => {
    const d = await desk();
    const h = await hook();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const exits: { code: number; bodies: unknown[] }[] = [];
    const exit = ((c: number) => { exits.push({ code: c, bodies: [...h.bodies] }); }) as unknown as RenderDeps["exit"];
    const p = runRender([...d.base, "--", process.execPath, "-e", "console.log(process.pid); setTimeout(() => {}, 60000)"], d.io, { signals, exit, client: h.client });
    await wait(async () => d.out.some((l) => /^\d+$/.test(l)));
    signals.emit("SIGINT");
    signals.emit("SIGINT");
    await wait(async () => exits.length > 0);
    expect(exits.map((e) => e.code)).toEqual([130]);
    expect(exits[0]!.bodies).toContainEqual({ state: "failed", error: "The render was stopped" });
    await p;
    await h.close();
  });

  it("the second signal's report waits 1 s at most", async () => {
    const d = await desk();
    const h = await hook({ silent: true }); // a desk that never answers
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const exits: number[] = [];
    const exit = ((c: number) => { exits.push(c); }) as unknown as RenderDeps["exit"];
    const p = runRender([...d.base, "--", process.execPath, "-e", "console.log(process.pid); process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)"], d.io, { signals, exit, client: h.client });
    await wait(async () => d.out.some((l) => /^\d+$/.test(l)));
    await new Promise((r) => setTimeout(r, 300)); // the child has installed its handler
    signals.emit("SIGTERM");
    const at = Date.now();
    signals.emit("SIGTERM");
    await wait(async () => exits.length > 0);
    expect(exits).toEqual([143]);
    expect(Date.now() - at).toBeLessThan(3000); // capped at 1 s; the margin is for a loaded machine
    expect(h.bodies).toContainEqual({ state: "failed", error: "The render was stopped" }); // it was sent, never answered
    await h.close();
    await p;
  }, 20000);

  it("SIGHUP (the terminal closed) stops the command like SIGTERM, ends the record as stopped, and exits 129", async () => {
    const d = await desk();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const p = runRender([...d.base, "--", process.execPath, "-e", "console.log(process.pid); setTimeout(() => {}, 60000)"], d.io, { signals });
    await wait(async () => pidOf(d.out) !== null);
    const pid = pidOf(d.out)!;
    expect(signals.listenerCount("SIGHUP")).toBe(1);
    signals.emit("SIGHUP");
    expect(await p).toBe(129);
    expect(alive(pid)).toBe(false);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "The render was stopped" });
    expect(signals.listenerCount("SIGHUP")).toBe(0);
  });
});

describe("rushes render: stubborn commands and early signals", () => {
  const stubborn = "console.log(process.pid); process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setTimeout(() => {}, 60000)";
  const emitter = () => new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;

  // Windows has no SIGTERM a program can ignore: a stop there is taskkill /F, which ends the tree at once.
  it.skipIf(process.platform === "win32")("one signal to a command that ignores SIGTERM: SIGKILL follows after the grace period", async () => {
    const d = await desk();
    const signals = emitter();
    const p = runRender([...d.base, "--", process.execPath, "-e", stubborn], d.io, { signals });
    await wait(async () => pidOf(d.out) !== null);
    const pid = pidOf(d.out)!;
    await new Promise((r) => setTimeout(r, 300)); // the child has installed its handler
    signals.emit("SIGTERM");
    await new Promise((r) => setTimeout(r, 1000));
    expect(alive(pid)).toBe(true); // still ignoring it
    expect(await p).toBe(143);
    expect(alive(pid)).toBe(false);
  }, 15000);

  it("a second signal kills the tree outright, then exits", async () => {
    const d = await desk();
    const signals = emitter();
    const exits: number[] = [];
    const exit = ((c: number) => { exits.push(c); }) as unknown as RenderDeps["exit"];
    const p = runRender([...d.base, "--", process.execPath, "-e", stubborn], d.io, { signals, exit });
    await wait(async () => pidOf(d.out) !== null);
    const pid = pidOf(d.out)!;
    await new Promise((r) => setTimeout(r, 300));
    signals.emit("SIGTERM");
    signals.emit("SIGINT");
    await wait(async () => exits.length > 0);
    expect(exits).toEqual([130]);
    await wait(async () => !alive(pid));
    expect(alive(pid)).toBe(false);
    await p;
  }, 15000);

  it("a signal while preparing exits at once, and the prepare's own failure is not printed", async () => {
    const d = await desk();
    const signals = emitter();
    const exits: number[] = [];
    const exit = ((c: number) => { exits.push(c); }) as unknown as RenderDeps["exit"];
    let release!: () => void;
    const p = runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      signals,
      exit,
      prepare: () => new Promise((_r, rej) => { release = () => rej(new Error("Couldn't download ffmpeg: interrupted")); }),
    });
    await wait(async () => release !== undefined);
    signals.emit("SIGTERM");
    expect(exits).toEqual([143]);
    release();
    expect(await p).toBe(143);
    expect(d.err).toEqual([]);
    expect((await d.get("/api/renders")).renders).toEqual([]);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });
});

describe("rushes render: page mode", () => {
  const fakes = (d: Awaited<ReturnType<typeof desk>>, log: string[], render: RenderDeps["renderPage"]): Partial<RenderDeps> => ({
    prepare: async (needs, say) => {
      log.push(`prepare browser=${needs.browser} records=${((await d.get("/api/renders")).renders as unknown[]).length}`);
      say("Getting the renderer ready, one time, about 139 MB");
      return { ffmpeg: "/fake/ffmpeg" };
    },
    renderPage: render,
  });

  it("prepares before the record starts, renders, and lands the cut under renders/", async () => {
    const d = await desk();
    const log: string[] = [];
    let used = "";
    const code = await runRender(["--film", "Hero", "--label", "page cut", "--page", "scene.html", "--duration", "2"], d.io, fakes(d, log, async (o, deps) => {
      used = o.out;
      expect(deps.ffmpeg).toBe("/fake/ffmpeg");
      deps.onProgress(0.5);
      await mkdir(join(d.root, "renders"), { recursive: true });
      await writeFile(o.out, "x");
      return { out: o.out, frames: 60, seconds: 1 };
    }));
    expect(code).toBe(0);
    expect(log).toEqual(["prepare browser=true records=0"]);
    expect(d.err[0]).toBe("Getting the renderer ready, one time, about 139 MB");
    expect(used).toBe(join(d.root, "renders", "hero-v1.mp4"));
    expect(d.out.at(-1)).toBe("Added Hero v1");
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "done");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "done", version: "v1", progress: 0.5 });
    // Desk views round 3: the cut says what it was made from, the page.
    expect((await d.get("/api/state")).project.videos[0].versions[0].source).toEqual({ file: "scene.html" });
  });

  it("while Rushes' own ffmpeg stitches, a heartbeat goes out though progress holds at 0.95, and stops with the render", async () => {
    const d = await desk();
    const h = await hook();
    let stitchAt = 0;
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      ...fakes(d, [], async (o, deps) => {
        deps.onProgress(0.5);
        await new Promise((r) => setTimeout(r, 1000)); // drawing, progress moving: no heartbeat
        stitchAt = Date.now();
        deps.onProgress(0.95);
        await new Promise((r) => setTimeout(r, 2500)); // stitching: progress holds
        await mkdir(join(d.root, "renders"), { recursive: true });
        await writeFile(o.out, "x");
        return { out: o.out, frames: 60, seconds: 1 };
      }),
      client: h.client,
      heartbeatMs: 400,
    });
    expect(code).toBe(0);
    const at = h.bodies.length;
    await new Promise((r) => setTimeout(r, 900));
    await h.close();
    expect(h.bodies.length).toBe(at); // nothing after the render ended
    const beats = h.times.filter((_t, i) => Object.keys(h.bodies[i]!).length === 0);
    expect(h.bodies.filter((b) => "progress" in b).map((b) => b.progress)).toEqual([0.5, 0.95]);
    expect(beats.length).toBeGreaterThanOrEqual(4);
    expect(beats.every((t) => t >= stitchAt)).toBe(true);
  }, 15000);

  it("command mode sends no heartbeat: only moved progress is reported", async () => {
    const d = await desk();
    const h = await hook();
    const code = await runRender([...d.base, "--", process.execPath, "-e", W + "console.log('95%'); setTimeout(() => {}, 1500)"], d.io, { client: h.client, heartbeatMs: 200 });
    expect(code).toBe(0);
    await h.close();
    expect(h.bodies).toEqual([{ progress: 0.95 }]);
  }, 15000);

  it("a failed render ends the record failed and exits 1", async () => {
    const d = await desk();
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, fakes(d, [], async () => {
      throw new Error("The page has no window.rushesSeek(t)");
    }));
    expect(code).toBe(1);
    expect(d.err).toContain("The page has no window.rushesSeek(t)");
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "The page has no window.rushesSeek(t)" });
  });

  it("an --out that is already there is refused before preparing, and the file is untouched", async () => {
    const d = await desk();
    const log: string[] = [];
    let rendered = false;
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2", "--out", "cut.mp4"], d.io, fakes(d, log, async () => {
      rendered = true;
      throw new Error("never");
    }));
    expect(code).toBe(2);
    expect(d.err).toEqual([`${d.mp4} is already there. Rushes adds cuts where they are, so writing over it would change an earlier cut. Give a new --out.`]);
    expect(log).toEqual([]);
    expect(rendered).toBe(false);
    expect(await readFile(d.mp4, "utf8")).toBe("not really a video");
    expect((await d.get("/api/renders")).renders).toEqual([]);
  });

  it("a --page file that isn't there is refused before preparing, naming the path it looked for", async () => {
    const d = await desk();
    const log: string[] = [];
    let rendered = false;
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "film.html", "--duration", "2"], d.io, fakes(d, log, async () => {
      rendered = true;
      throw new Error("never");
    }));
    expect(code).toBe(2);
    expect(d.err).toEqual([`film.html isn't there (looked for ${join(d.root, "film.html")})`]);
    expect(log).toEqual([]);
    expect(rendered).toBe(false);
    expect((await d.get("/api/renders")).renders).toEqual([]);
  });

  it("a --page URL is never looked for on disk", async () => {
    const d = await desk();
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "http://127.0.0.1:1/film.html", "--duration", "2"], d.io, fakes(d, [], async (o) => {
      expect(o.page).toBe("http://127.0.0.1:1/film.html");
      throw new Error("The page is not served");
    }));
    expect(code).toBe(1);
    expect(d.err).toContain("The page is not served");
  });

  it("a failed prepare prints its message, exits 1 and starts no record", async () => {
    const d = await desk();
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      prepare: async () => { throw new Error("Couldn't download ffmpeg: offline"); },
    });
    expect(code).toBe(1);
    expect(d.err).toEqual(["Couldn't download ffmpeg: offline"]);
    expect((await d.get("/api/renders")).renders).toEqual([]);
  });

  it("a second signal removes the frames' folder at once, sends the failed report, then exits", async () => {
    const d = await desk();
    const h = await hook();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const exits: { code: number; bodies: unknown[] }[] = [];
    const exit = ((c: number) => { exits.push({ code: c, bodies: [...h.bodies] }); }) as unknown as RenderDeps["exit"];
    const frames = await mkdtemp(join(tmpdir(), "rushes-render-"));
    await writeFile(join(frames, "00000.png"), "x");
    let release!: () => void;
    let started!: () => void;
    const up = new Promise<void>((r) => (started = r));
    const p = runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      ...fakes(d, [], (_o, deps) => new Promise((_res, rej) => {
        deps.onScratch?.([frames]);
        release = () => rej(new Error("The render was stopped")); // a browser that won't close: the first signal isn't enough
        started();
      })),
      signals, exit, client: h.client,
    });
    await up;
    signals.emit("SIGINT");
    expect(existsSync(frames)).toBe(true);
    signals.emit("SIGINT");
    expect(existsSync(frames)).toBe(false); // synchronously, before anything else
    await wait(async () => exits.length > 0);
    expect(exits.map((e) => e.code)).toEqual([130]);
    expect(exits[0]!.bodies).toContainEqual({ state: "failed", error: "The render was stopped" });
    release();
    expect(await p).toBe(130);
    expect(signals.listenerCount("SIGINT")).toBe(0);
    await h.close();
  });

  it("SIGINT aborts the page render and exits 130 with the record stopped", async () => {
    const d = await desk();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    let started!: () => void;
    const up = new Promise<void>((r) => (started = r));
    const p = runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      ...fakes(d, [], (_o, deps) => new Promise((_res, rej) => {
        deps.signal!.addEventListener("abort", () => rej(new Error("The render was stopped")));
        started();
      })),
      signals,
    });
    await up;
    signals.emit("SIGINT");
    expect(await p).toBe(130);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "The render was stopped" });
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(existsSync(join(d.root, "renders", "hero-v1.mp4"))).toBe(false);
  });
});
