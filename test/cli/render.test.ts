import { afterEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { main, type Io } from "../../src/cli/main.js";
import { defaultOut, lastErrorLine, parseRenderArgs, readyLine, runRender, type RenderDeps } from "../../src/cli/render.js";
import { ensureServer } from "../../src/mcp/ensure.js";
import { ApiError } from "../../src/mcp/client.js";
import { startServer, type Running } from "../../src/server/start.js";

const running: Running[] = [];
afterEach(async () => {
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
  const base = ["--film", "Hero", "--label", "title up", "--out", mp4];
  return { root, s, io, out, err, get, mp4, base };
}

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
      "console.log('25%'); setTimeout(() => { console.error('3/4'); }, 2100); setTimeout(() => {}, 2300)"], d.io);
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
    await runRender([...d.base, "--", process.execPath, "-e", "process.stdout.write('half a line')"], d.io);
    expect(chunks.join("")).toBe("half a line");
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
    const code = await runRender([...d.base, "--", process.execPath, "-e", "0"], d.io, { client });
    expect(code).toBe(1);
    expect(d.err).toContain("That file isn't a video Rushes can read");
    expect(d.err.at(-1)).toBe(`The render is at ${d.mp4}`);
    await wait(async () => (await d.get("/api/renders")).renders[0]?.state === "failed");
    expect((await d.get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "That file isn't a video Rushes can read" });
    expect(d.out.some((l) => l.startsWith("Added"))).toBe(false);
  });

  const fakeClient = (reportUrl: string) => async () =>
    ({ post: async (path: string) => (path === "/api/renders" ? { id: "r1", expected: "v1", reportUrl, header: { "x-rushes-project": "p" } } : { video: { name: "Hero" }, version: { id: "v1" } }) }) as never;

  it("a desk that can't be reached for reports never fails the render", async () => {
    const d = await desk();
    const code = await runRender([...d.base, "--", process.execPath, "-e", "console.log('50%')"], d.io, { client: fakeClient("http://127.0.0.1:1/x") });
    expect(code).toBe(0);
    expect(d.out.at(-1)).toBe("Added Hero v1");
    expect(d.err.filter((l) => /refused/.test(l))).toEqual([]);
  });

  it("a 4xx on a report is warned about once, and the render goes on", async () => {
    const d = await desk();
    const code = await runRender([...d.base, "--", process.execPath, "-e",
      "console.log('10%'); setTimeout(() => console.log('20%'), 2100); setTimeout(() => console.log('30%'), 2200); setTimeout(() => {}, 4300); setTimeout(() => console.log('40%'), 4200)"], d.io, { client: fakeClient(`${d.s.url}/api/renders/nope`) });
    expect(code).toBe(0);
    expect(d.err.filter((l) => /refused a progress report \(4\d\d\)/.test(l))).toHaveLength(1);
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

  it("a second signal exits at once", async () => {
    const d = await desk();
    const signals = new EventEmitter() as unknown as Pick<NodeJS.Process, "on" | "off"> & EventEmitter;
    const exits: number[] = [];
    const exit = ((c: number) => { exits.push(c); }) as unknown as RenderDeps["exit"];
    const p = runRender([...d.base, "--", process.execPath, "-e", "console.log(process.pid); setTimeout(() => {}, 60000)"], d.io, { signals, exit });
    await wait(async () => d.out.some((l) => /^\d+$/.test(l)));
    signals.emit("SIGINT");
    signals.emit("SIGINT");
    expect(exits).toEqual([130]);
    await p;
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
  });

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

  it("a failed prepare prints its message, exits 1 and starts no record", async () => {
    const d = await desk();
    const code = await runRender(["--film", "Hero", "--label", "x", "--page", "scene.html", "--duration", "2"], d.io, {
      prepare: async () => { throw new Error("Couldn't download ffmpeg: offline"); },
    });
    expect(code).toBe(1);
    expect(d.err).toEqual(["Couldn't download ffmpeg: offline"]);
    expect((await d.get("/api/renders")).renders).toEqual([]);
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
