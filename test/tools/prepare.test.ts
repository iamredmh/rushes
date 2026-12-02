// §43.8: what `rushes setup` prints about ffmpeg and ffprobe, and when the desk fetches them in the background. No test
// downloads: the fetch is an injected fake, and the resolver's search path and runs are fakes too.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserInfo } from "../../src/tools/browser.js";
import { resetTools, type ToolInfo } from "../../src/tools/ffmpeg.js";
import { prepareTools, readyFfmpeg, setupTools } from "../../src/tools/prepare.js";

afterEach(() => resetTools());

const good = async (file: string, args: string[]) => ({ code: 0, out: args.includes("-encoders") ? " V....D libx264  H.264" : `${file} version 7.1 Copyright` });
const info = (tool: "ffmpeg" | "ffprobe", source: ToolInfo["source"]): ToolInfo => ({ tool, source, path: `/x/${tool}`, version: "6.1", pathProblem: null, own: { state: "ready" } });
const fakeEnsure = (what: "fetched" | "fails") =>
  vi.fn(async () => {
    if (what === "fails") throw new Error("Couldn't download ffmpeg: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.");
    return [info("ffmpeg", "rushes"), info("ffprobe", "rushes")];
  });

const chrome: BrowserInfo = { source: "chrome", name: "Google Chrome", path: "/c", own: { state: "missing" } };
const ownShell: BrowserInfo = { source: "rushes", name: "Rushes' own headless Chromium", path: "/o", own: { state: "ready" } };
/** A fake ensureBrowser: `what` is what it finds; "fetched" announces a fetch before it lands. */
const fakeBrowser = (what: "chrome" | "ready" | "fetched" | "fails") =>
  vi.fn(async (o?: { onStart?: (mb: number) => void }) => {
    if (what === "fails") throw new Error("Couldn't download a headless Chromium: getaddrinfo ENOTFOUND");
    if (what === "fetched") o?.onStart?.(120);
    return what === "chrome" ? chrome : ownShell;
  });

describe("setupTools: the browser line", () => {
  const ready = () => resetTools({ find: (t) => `/usr/bin/${t}`, run: good, base: "/nowhere/rushes-test" });
  it("comes after ffprobe's, and names Chrome when it is installed", async () => {
    ready();
    const lines = await setupTools({ browser: fakeBrowser("chrome") });
    expect(lines.map((l) => l.text)).toEqual(["ffmpeg: on the search path", "ffprobe: on the search path", "browser: Google Chrome"]);
    expect(lines.at(-1)).toMatchObject({ tool: "browser", ok: true });
  });
  it("Rushes' own copy already there: ready; fetched now: says so and announces the download once", async () => {
    ready();
    const said: string[] = [];
    expect((await setupTools({ browser: fakeBrowser("ready"), say: (l) => said.push(l) })).at(-1)!.text).toBe("browser: Rushes' own headless Chromium, ready");
    expect(said).toEqual([]);
    expect((await setupTools({ browser: fakeBrowser("fetched"), say: (l) => said.push(l) })).at(-1)!.text).toBe("browser: fetched a headless Chromium");
    expect(said).toEqual(["Getting a headless Chromium ready, one time, about 120 MB"]);
  });
  it("a failed fetch says why and is not ok, and does not touch the ffmpeg lines", async () => {
    ready();
    const lines = await setupTools({ browser: fakeBrowser("fails") });
    expect(lines.at(-1)).toEqual({ tool: "browser", ok: false, text: "browser: couldn't fetch a headless Chromium: Couldn't download a headless Chromium: getaddrinfo ENOTFOUND" });
    expect(lines.slice(0, 2).every((l) => l.ok)).toBe(true);
  });
  it("a failed ffmpeg fetch does not stop the browser's", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    const browser = fakeBrowser("fetched");
    const lines = await setupTools({ ffmpeg: fakeEnsure("fails"), browser });
    expect(browser).toHaveBeenCalledOnce();
    expect(lines.at(-1)!.text).toBe("browser: fetched a headless Chromium");
  });
});

describe("setupTools", () => {
  it("says where each tool comes from: fetched when nothing was there before", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    expect((await setupTools({ ffmpeg: fakeEnsure("fetched"), browser: fakeBrowser("chrome") })).map((l) => l.text)).toEqual(["ffmpeg: fetched Rushes' own copy", "ffprobe: fetched Rushes' own copy", "browser: Google Chrome"]);
  });

  it("a tool already good on the search path says so, and the other can still be fetched", async () => {
    resetTools({ find: (t) => (t === "ffprobe" ? "/usr/bin/ffprobe" : null), run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools({ ffmpeg: fakeEnsure("fetched"), browser: fakeBrowser("chrome") });
    expect(lines.map((l) => l.text)).toEqual(["ffmpeg: fetched Rushes' own copy", "ffprobe: on the search path", "browser: Google Chrome"]);
    expect(lines.every((l) => l.ok)).toBe(true);
  });

  it("a failed fetch says why, per tool, and is not ok", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools({ ffmpeg: fakeEnsure("fails"), browser: fakeBrowser("chrome") });
    expect(lines.map((l) => l.text)).toEqual([
      "ffmpeg: couldn't fetch Rushes' own copy: Couldn't download ffmpeg: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.",
      "ffprobe: couldn't fetch Rushes' own copy: Couldn't download ffmpeg: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.",
      "browser: Google Chrome",
    ]);
    expect(lines.slice(0, 2).every((l) => !l.ok)).toBe(true);
  });

  it("prints one 'Getting ffmpeg ready' line only when a fetch starts", async () => {
    const said: string[] = [];
    const fetchingEnsure = vi.fn(async (o?: { onStart?: (mb: number) => void }) => { o?.onStart?.(41); return [info("ffmpeg", "rushes"), info("ffprobe", "rushes")]; });
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    await setupTools({ ffmpeg: fetchingEnsure, browser: fakeBrowser("chrome"), say: (l) => said.push(l) });
    expect(said).toEqual(["Getting ffmpeg ready, one time, about 41 MB"]);
    said.length = 0;
    await setupTools({ ffmpeg: vi.fn(async () => [info("ffmpeg", "path"), info("ffprobe", "path")]), browser: fakeBrowser("chrome"), say: (l) => said.push(l) });
    expect(said).toEqual([]);
  });

  it("both on the search path: nothing is fetched and both say so", async () => {
    resetTools({ find: (t) => `/usr/bin/${t}`, run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools({ browser: fakeBrowser("chrome") });
    expect(lines.map((l) => l.text)).toEqual(["ffmpeg: on the search path", "ffprobe: on the search path", "browser: Google Chrome"]);
  });
});

describe("prepareTools", () => {
  it("the desk fetches in the background only outside the test runner, and only when asked not to stay off", async () => {
    const ffmpeg = vi.fn(async () => []);
    const browser = fakeBrowser("chrome");
    await prepareTools({ env: { NODE_ENV: "test" }, ffmpeg, browser });
    await prepareTools({ env: { RUSHES_FETCH_TOOLS: "0" }, ffmpeg, browser });
    await prepareTools({ env: { NODE_ENV: "test", RUSHES_FETCH_TOOLS: "0" }, ffmpeg, browser });
    expect(ffmpeg).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
    await prepareTools({ env: { NODE_ENV: "test", RUSHES_FETCH_TOOLS: "1" }, ffmpeg, browser });
    expect(ffmpeg).toHaveBeenCalledOnce();
    expect(browser).toHaveBeenCalledOnce();
    await prepareTools({ env: {}, ffmpeg, browser });
    expect(ffmpeg).toHaveBeenCalledTimes(2);
  });

  it("calls onFetched only when this call actually fetched", async () => {
    const onFetched = vi.fn();
    await prepareTools({ env: {}, onFetched, ffmpeg: vi.fn(async () => []), browser: fakeBrowser("chrome") });
    expect(onFetched).not.toHaveBeenCalled();
    await prepareTools({ env: {}, onFetched, ffmpeg: vi.fn(async (o?: { onStart?: (mb: number) => void }) => { o?.onStart?.(30); return []; }), browser: fakeBrowser("chrome") });
    expect(onFetched).toHaveBeenCalledOnce();
  });

  it("a failed background fetch is logged, never thrown", async () => {
    const log = vi.fn();
    const onFetched = vi.fn();
    await expect(prepareTools({ env: {}, log, onFetched, ffmpeg: vi.fn(async () => { throw new Error("the network dropped"); }), browser: fakeBrowser("chrome") })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("Rushes: Couldn't download ffmpeg: the network dropped");
    expect(onFetched).not.toHaveBeenCalled();
  });
});

describe("prepareTools: the browser", () => {
  it("is fetched after ffmpeg, a failure is logged, and an ffmpeg failure doesn't stop it", async () => {
    const log = vi.fn();
    const browser = fakeBrowser("fails");
    await expect(prepareTools({ env: {}, log, ffmpeg: fakeEnsure("fails"), browser })).resolves.toBeUndefined();
    expect(browser).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("Rushes: Couldn't download a headless Chromium: getaddrinfo ENOTFOUND");
  });
});

describe("readyFfmpeg", () => {
  it("says what it is doing when it has to fetch, and gives back the reason when that fails", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test", platform: "darwin", arch: "arm64" });
    const said: string[] = [];
    expect(await readyFfmpeg((l) => said.push(l), { env: {}, ffmpeg: fakeEnsure("fails") })).toMatch(/GitHub answered 503/);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Getting ffmpeg ready, one time, about \d+ MB$/);
  });

  it("is quiet when a good ffmpeg is on the search path, or when fetching is off", async () => {
    const ffmpeg = fakeEnsure("fetched");
    resetTools({ find: (t) => `/usr/bin/${t}`, run: good });
    expect(await readyFfmpeg(() => { throw new Error("said something"); }, { env: {}, ffmpeg })).toBeNull();
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    expect(await readyFfmpeg(() => { throw new Error("said something"); }, { env: { RUSHES_FETCH_TOOLS: "0" }, ffmpeg })).toBeNull();
    expect(ffmpeg).not.toHaveBeenCalled();
  });
});
