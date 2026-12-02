// §43.8: what `rushes setup` prints about ffmpeg and ffprobe, and when the desk fetches them in the background. No test
// downloads: the fetch is an injected fake, and the resolver's search path and runs are fakes too.
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("setupTools", () => {
  it("says where each tool comes from: fetched when nothing was there before", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    expect((await setupTools({ ffmpeg: fakeEnsure("fetched") })).map((l) => l.text)).toEqual(["ffmpeg: fetched Rushes' own copy", "ffprobe: fetched Rushes' own copy"]);
  });

  it("a tool already good on the search path says so, and the other can still be fetched", async () => {
    resetTools({ find: (t) => (t === "ffprobe" ? "/usr/bin/ffprobe" : null), run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools({ ffmpeg: fakeEnsure("fetched") });
    expect(lines.map((l) => l.text)).toEqual(["ffmpeg: fetched Rushes' own copy", "ffprobe: on the search path"]);
    expect(lines.every((l) => l.ok)).toBe(true);
  });

  it("a failed fetch says why, per tool, and is not ok", async () => {
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools({ ffmpeg: fakeEnsure("fails") });
    expect(lines.map((l) => l.text)).toEqual([
      "ffmpeg: couldn't fetch Rushes' own copy: Couldn't download ffmpeg: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.",
      "ffprobe: couldn't fetch Rushes' own copy: Couldn't download ffmpeg: GitHub answered 503. Or install ffmpeg 5.1 or newer yourself.",
    ]);
    expect(lines.every((l) => !l.ok)).toBe(true);
  });

  it("prints one 'Getting ffmpeg ready' line only when a fetch starts", async () => {
    const said: string[] = [];
    const fetchingEnsure = vi.fn(async (o?: { onStart?: (mb: number) => void }) => { o?.onStart?.(41); return [info("ffmpeg", "rushes"), info("ffprobe", "rushes")]; });
    resetTools({ find: () => null, run: good, base: "/nowhere/rushes-test" });
    await setupTools({ ffmpeg: fetchingEnsure, say: (l) => said.push(l) });
    expect(said).toEqual(["Getting ffmpeg ready, one time, about 41 MB"]);
    said.length = 0;
    await setupTools({ ffmpeg: vi.fn(async () => [info("ffmpeg", "path"), info("ffprobe", "path")]), say: (l) => said.push(l) });
    expect(said).toEqual([]);
  });

  it("both on the search path: nothing is fetched and both say so", async () => {
    resetTools({ find: (t) => `/usr/bin/${t}`, run: good, base: "/nowhere/rushes-test" });
    const lines = await setupTools();
    expect(lines.map((l) => l.text)).toEqual(["ffmpeg: on the search path", "ffprobe: on the search path"]);
  });
});

describe("prepareTools", () => {
  it("the desk fetches in the background only outside the test runner, and only when asked not to stay off", async () => {
    const ffmpeg = vi.fn(async () => []);
    await prepareTools({ env: { NODE_ENV: "test" }, ffmpeg });
    await prepareTools({ env: { RUSHES_FETCH_TOOLS: "0" }, ffmpeg });
    await prepareTools({ env: { NODE_ENV: "test", RUSHES_FETCH_TOOLS: "0" }, ffmpeg });
    expect(ffmpeg).not.toHaveBeenCalled();
    await prepareTools({ env: { NODE_ENV: "test", RUSHES_FETCH_TOOLS: "1" }, ffmpeg });
    expect(ffmpeg).toHaveBeenCalledOnce();
    await prepareTools({ env: {}, ffmpeg });
    expect(ffmpeg).toHaveBeenCalledTimes(2);
  });

  it("calls onFetched only when this call actually fetched", async () => {
    const onFetched = vi.fn();
    await prepareTools({ env: {}, onFetched, ffmpeg: vi.fn(async () => []) });
    expect(onFetched).not.toHaveBeenCalled();
    await prepareTools({ env: {}, onFetched, ffmpeg: vi.fn(async (o?: { onStart?: (mb: number) => void }) => { o?.onStart?.(30); return []; }) });
    expect(onFetched).toHaveBeenCalledOnce();
  });

  it("a failed background fetch is logged, never thrown", async () => {
    const log = vi.fn();
    const onFetched = vi.fn();
    await expect(prepareTools({ env: {}, log, onFetched, ffmpeg: vi.fn(async () => { throw new Error("the network dropped"); }) })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("Rushes: Couldn't download ffmpeg: the network dropped");
    expect(onFetched).not.toHaveBeenCalled();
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
