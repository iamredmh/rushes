# Rushes §43.7–§43.11: renders for everyone. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stranger who installs Rushes on a fresh Mac, Windows or Linux computer can render a film with one command, `rushes render`, and see it in the Rendering chip, in one Activity line and as a new cut, with Rushes fetching its own ffmpeg, ffprobe and headless browser when the computer has none.

**Architecture:** A new `src/tools/` folder owns what Rushes fetches into its cache folder: the fetch-lock machinery moved out of the connectors (`cache.ts`), one resolver for ffmpeg and ffprobe (`ffmpeg.ts`), the browser (`browser.ts`) and the setup/desk/doctor glue (`prepare.ts`). Every place Rushes runs ffmpeg or ffprobe asks the resolver for the path. `rushes render` (`src/cli/render.ts`) starts a render record through the existing `/api/renders` routes, runs either Rushes' own HTML renderer (`src/render/page.ts`, a port of Video Production's `render.mjs`) or the user's command with progress read from its output (`src/core/renderProgress.ts`), and registers the cut with the render id. The render board writes one Activity line per render, updated in place.

**Tech Stack:** TypeScript (Node ≥ 22.12, ESM), Hono, zod, Preact, Vitest, Playwright Test (Chromium and WebKit), `playwright-core` 1.63.0 (new runtime dependency), ffmpeg/ffprobe from the `eugeneware/ffmpeg-static` GitHub release `b6.1.1`.

**Spec:** `docs/specs/2026-12-02-rushes-render-status.md`, the "Addendum, 2 Dec 2026: renders for everyone" (§43.7 to §43.11 and its non-goals). Everything above the addendum is built on this branch. Read the addendum before each task; this plan argues from it.

## Why the task split differs from the suggested one

The suggested Task 1 (resolver, every call site, setup, desk start and doctor) is two reviewable pieces: the resolver and its fetch can be right while the call-site wiring is wrong (a cache that remembers "no ffmpeg" forever, an e2e desk that downloads during the suite). So it is Tasks 1 and 2 here, and the browser (Task 3) plugs into the `prepare.ts` that Task 2 creates rather than editing setup, the desk start and doctor a second time from scratch. The rest follows the suggested order, so there are nine tasks.

## Facts checked for this plan (2 Dec 2026)

- `npm view`: `ffmpeg-static@5.3.0` and `@derhuerst/ffprobe-static@5.3.0` ship no binaries; each has an `install` script that downloads one tool from the `eugeneware/ffmpeg-static` GitHub release (`binary-release-tag: b6.1.1`) with no checksum. `@ffmpeg-installer/*` (ffmpeg 4.1, below 5.1) and `ffprobe-static@3.1.0` (2022) fail the bar. **No npm package meets the bar on its own, so Rushes downloads the release's `.gz` assets itself, pinned by SHA-256** (the digests GitHub's release API gives, in Task 1), and never runs a package's install script.
- Release `b6.1.1` has `ffmpeg-` and `ffprobe-` assets for `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64` and `win32-x64` (Windows binaries carry no `.exe` in the asset name). Builds, from the release's `download-binaries/index.sh` and READMEs: Windows = gyan.dev 6.1.1 essentials (README lists libx264); Linux x64/arm64 = johnvansickle 7.0.2 static (README lists libx264); macOS x64 = evermeet.cx 6.1.1; macOS arm64 = osxexperts.net `ffmpeg6arm`. **Not verified: libx264 in either macOS build, and the exact macOS arm64 version** (their READMEs don't say). Task 1 checks arm64 on the Mac mini; the resolver judges every fetched copy by the same bar as a copy on the search path, so a build without libx264 is never used silently.
- `playwright-core@1.63.0`: no dependencies, `engines.node >=20`; the same version `@playwright/test` resolves to here. Its `install --only-shell chromium` fetches Chrome Headless Shell 153.0.8010.12 (download sizes from the CDN: mac-arm64 99 MB, mac-x64 104 MB, linux64 120 MB, linux-arm64 120 MB, win64 120 MB). Its downloads honour `HTTPS_PROXY`/`NO_PROXY`. Its stable `chrome`/`msedge` channel paths are Playwright's own (`/Applications/Google Chrome.app/…`, `/opt/google/chrome/chrome`, `…\Microsoft\Edge\Application\msedge.exe`).
- Node: `--use-env-proxy` (fetch through `HTTP(S)_PROXY`/`NO_PROXY`) arrived in **22.21.0**; `process.allowedNodeEnvironmentFlags.has("--use-env-proxy")` tells. Rushes' floor is 22.12, so older 22.x can't download through a proxy from Node.
- Docker is **not running** on the Mac mini; `colima` and the `docker` CLI are installed from Homebrew. Task 9 starts colima. The Mac mini has Google Chrome installed (so the Mac check uses it; the Linux container exercises the browser fetch), and Node comes from fnm, not Homebrew. There is no Rosetta, so the macOS x64 ffmpeg can't be run here.

## Global Constraints

- Red's rule: everything works for a stranger on a fresh Mac, Windows or Linux computer exactly as for Red. No dependency on Video Production's tools (`render.mjs`), on Red's machines, or on HyperFrames, Remotion or any other video tool. Node is the one prerequisite, and it is never fetched.
- Cache folder: `cacheDir()` (`$XDG_CACHE_HOME/rushes`, else `~/Library/Caches/rushes`, `%LOCALAPPDATA%\rushes\Cache`, `~/.cache/rushes`). Tools live under `cacheDir()/tools/`. No admin password, ever.
- A good ffmpeg/ffprobe on the search path always wins. Good = it runs, version ≥ 5.1 (an unparseable git-build version counts as current), and for ffmpeg, `-encoders` lists `libx264` (an encoder list that can't be read is not held against it). "The search path" is the process's `PATH`, not the wider list Send to AI searches (`searchPath()` adds `/opt/homebrew/bin` and others).
- One fetch per tool folder at a time, across processes: a lock folder, a `*.tmp-<pid>-<time>` build folder swept when its process is gone, a `.rushes-ready` marker written last, `FETCH_MS` (15 min) to give up. The desk's background fetch never runs under the test runner (`NODE_ENV=test`) unless `RUSHES_FETCH_TOOLS=1`, and never when `RUSHES_FETCH_TOOLS=0` (the e2e desks set it); tests that fetch call `ensureFfmpeg`/`ensureBrowser` with fakes.
- Copy, exact: `rushes setup` lines `ffmpeg: on the search path`, `ffmpeg: Rushes' own copy, ready`, `ffmpeg: fetched Rushes' own copy`, `ffmpeg: couldn't fetch Rushes' own copy: <why>` (same for `ffprobe`); `browser: Google Chrome`, `browser: Microsoft Edge`, `browser: Rushes' own headless Chromium, ready`, `browser: fetched a headless Chromium`, `browser: couldn't fetch a headless Chromium: <why>`. `rushes render`'s one-time line: `Getting the renderer ready, one time, about N MB`.
- `rushes render`: progress = frames done / total × 0.95, then 0.95 while ffmpeg stitches; stitch = H.264 `libx264 -crf 16 -preset medium`, `yuv420p`, BT.709 primaries/trc/colorspace, `+faststart`, Lanczos down-scale at `--scale 2`. A failure ends the record with `state: "failed"`; Ctrl-C or a kill ends it with `The render was stopped`. Exit codes: 0 done, 2 usage, 1 failure, 130 SIGINT, 143 SIGTERM, and in command mode the command's own code.
- Activity: one line per render, `kind: "render"`, `area: "picture"`, `by: "agent"`, `ref` = the render id, `video` = the film's id once known, keeping the start time as its `at`. Texts: `Rendering Hero v3: title up`; `Rendered Hero v3: title up · 10:00 to 10:05 (5 min)`; `Render failed: Hero v3 · 10:00 to 10:03 · <error>`; `Render went quiet: Hero v3 · no word since 10:04`. Times use `clock()` from `src/core/logText.ts` (the row's own format). Progress is never written to the log.
- `src/core` files new in this plan import nothing from Node (the web app bundles `src/core`; `test/helpers/imports.ts`'s `modulesPulledIn` checks it). `src/core/media.ts` is already Node-only and never bundled; it may import `src/tools/ffmpeg.ts`.
- Tests: `npx vitest run` (unit), `npm run test:e2e` (builds, then Chromium and WebKit), `npm run typecheck`. No test starts a server on ports 4580–4599 (use `port: 0`), downloads anything, or launches a fetched browser; fetches are injected fakes.
- Commits: `git -c user.email=17407420+iamredmh@users.noreply.github.com commit`, message ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push. Version stays 0.24.0 (unreleased).

## Review Focus

1. **A fetch interrupted halfway** (Ctrl-C during `rushes setup`, the laptop sleeps, the network drops, a second desk starts at the same moment): no half-written ffmpeg or browser is ever used; the next start sweeps the build folder and fetches again; a file whose SHA-256 doesn't match is thrown away with plain words. Tests in Task 1 (download that dies halfway, wrong digest, two callers at once) and Task 3 (installer that exits non-zero leaves no READY).
2. **An ffmpeg on the search path that isn't good enough** (Fedora's `ffmpeg-free` without libx264, Ubuntu 22.04's 4.4, a broken Homebrew link that won't run): Rushes uses its own copy for that tool, a good ffprobe beside it is still used, and doctor says why the search path's one was passed over. Tests in Task 1 (`judge`, `resolveTool`) and Task 2 (doctor lines).
3. **A corporate proxy or a network that blocks GitHub**: the download runs in a child Node started with `--use-env-proxy` when a proxy variable is set and Node supports it, `NODE_EXTRA_CA_CERTS` passes through, and a failure says what to do (Node 22.21+, or install ffmpeg 5.1+ yourself) instead of hanging; the browser install inherits the same environment. Test in Task 1 (`downloadCommand`, `downloadError`).
4. **A page that never becomes ready or can't be drawn at a time** (no `rushesSeek` and no HyperFrames player, a `--ready` selector that never appears, a page that throws on load, a URL that 404s): `rushes render` ends within 60 s with plain words, the record is failed, the exit code is 1 and the temporary frames are gone. Tests in Task 5.
5. **Windows paths with spaces** (`C:\Users\Jane Doe\AppData\Local\rushes\Cache`, a project in `My Films`, `-- "C:\Program Files\nodejs\node.exe" render.js "out file.mp4"`): every program is started with an argument array, never a joined string; the page URL and the default output survive spaces. Tests in Task 1 (`ownPath` on win32 with spaces), Task 5 (`pageUrl`) and Task 6 (command mode passes `"a b"` through as one argument; `defaultOut` in a folder with a space).

---

### Task 1: The tool cache and the ffmpeg/ffprobe resolver

**Files:**
- Create: `src/tools/cache.ts`, `src/tools/ffmpeg.ts`
- Modify: `src/server/agent/connectors.ts` (use `cache.ts`; keep every export it has today, `cacheDir` and `FETCH_MS` re-exported)
- Test: `test/tools/cache.test.ts`, `test/tools/ffmpeg.test.ts`; `test/server/agent/connectors.test.ts` must pass unchanged

**Interfaces:**
- Produces (`src/tools/cache.ts`), moved from `connectors.ts` and generalised over a folder:
  ```ts
  export function cacheDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string): string;
  export const FETCH_MS = 15 * 60_000;
  export const READY = ".rushes-ready";
  export function isReady(dir: string): boolean;                       // dir/READY exists
  export function buildFolder(dir: string): string;                    // `${dir}.tmp-${pid}-${Date.now()}`, removed on process exit
  export function finishBuild(tmp: string): void;                      // stop tracking it
  export async function sweepBuilds(root: string, now?: number): Promise<string[]>; // *.tmp-<pid>-<time> in root, process gone or older than FETCH_MS + 5 min
  export async function withFetchLock<T>(dir: string, ready: () => T | null, work: () => Promise<T>): Promise<T>; // `${dir}.lock`, as takeLock does today
  export function trackChild(child: ChildProcess): void;               // killed (SIGKILL, whole tree) on process exit
  export async function removeTree(path: string): Promise<void>;
  ```
- Produces (`src/tools/ffmpeg.ts`):
  ```ts
  export type ToolName = "ffmpeg" | "ffprobe";
  export const FFMPEG_RELEASE = "b6.1.1";
  export const FFMPEG_ASSETS: Record<"darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64" | "win32-x64", Record<ToolName, { sha256: string; bytes: number }>>;
  export function assetKey(platform: NodeJS.Platform, arch: string): keyof typeof FFMPEG_ASSETS | null; // win32-arm64 → "win32-x64" (Windows 11 runs x64); anything else unlisted → null
  export function assetUrl(tool: ToolName, key: keyof typeof FFMPEG_ASSETS): string; // https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/<tool>-<key>.gz
  export function ownDir(base?: string): string;                        // join(base, "tools", "ffmpeg-b6.1.1")
  export function ownPath(tool: ToolName, base?: string, platform?: NodeJS.Platform): string; // ownDir/<tool>[.exe]
  export interface Verdict { ok: boolean; version: string | null; why: "didn't run" | "older than 5.1" | "built without libx264" | null }
  export function judge(tool: ToolName, run: { code: number | null; out: string }, encoders: string | null): Verdict;
  export type OwnState = "ready" | "fetching" | "missing" | "failed" | "unsupported";
  export interface ToolInfo { tool: ToolName; source: "path" | "rushes" | null; path: string | null; version: string | null; pathProblem: Verdict["why"]; own: { state: OwnState; error?: string } }
  export type Downloader = (url: string, dest: string, signal: AbortSignal) => Promise<void>;
  export interface ToolsEnv {
    env: NodeJS.ProcessEnv; platform: NodeJS.Platform; arch: string; base: string;
    find(tool: ToolName): string | null;                                   // default: the search path lookup below
    run(file: string, args: string[]): Promise<{ code: number | null; out: string }>; // default: spawn with a 10 s limit, stdout+stderr
    download: Downloader;                                                   // default: defaultDownload
    assets: typeof FFMPEG_ASSETS;                                           // default: FFMPEG_ASSETS (tests give digests of their fake files)
  }
  export function resolveTool(tool: ToolName): Promise<ToolInfo>;      // the search path's verdict is worked out once per process; the own copy is looked for on every call until found
  export async function toolPath(tool: ToolName): Promise<string | null>; // what every call site uses
  export function ensureFfmpeg(o?: { onStart?: (mb: number) => void }): Promise<ToolInfo[]>; // fetches the pair when either tool isn't good on the search path; rejects with plain words
  export function needsFfmpegFetch(): Promise<{ needed: boolean; mb: number }>;
  export function downloadCommand(url: string, dest: string, env: NodeJS.ProcessEnv, flags: ReadonlySet<string>): { file: string; args: string[] };
  export function downloadError(stderr: string, env: NodeJS.ProcessEnv, flags: ReadonlySet<string>, nodeVersion: string): string;
  export const defaultDownload: Downloader;
  export function resetTools(env?: Partial<ToolsEnv>): void;            // tests: forget memos, fetches in flight and failures; optionally replace parts of the env
  ```
  `FFMPEG_ASSETS`, exactly (GitHub release API `digest` and `size` of each `.gz`, checked 2 Dec 2026):
  ```
  darwin-arm64  ffmpeg  8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa 19246198
                ffprobe d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be 19207077
  darwin-x64    ffmpeg  929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106 25296431
                ffprobe d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186 25239438
  linux-arm64   ffmpeg  754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0 25568691
                ffprobe 2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8 25493573
  linux-x64     ffmpeg  bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa 29354986
                ffprobe 25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067 29276839
  win32-x64     ffmpeg  8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77 29581307
                ffprobe f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d 29521644
  ```
  The search path lookup is `findOnPath(tool, { path: <the PATH variable of env.env> })` (`src/server/agent/spawn.ts`), not `searchPath()`.
  The fetch (under `withFetchLock(ownDir)`, after `sweepBuilds(join(base, "tools"))`): for each tool, `download(assetUrl, <tmp>/<tool>.gz)`, SHA-256 of the `.gz` must equal the pin, gunzip to `<tmp>/<tool>[.exe]`, `chmod 0o755`, delete the `.gz`; run both through `judge` (with `-encoders` for ffmpeg); write READY with `FFMPEG_RELEASE`; rename `tmp` → `ownDir`. A copy that fails `judge` is not kept: "Rushes' own ffmpeg for <key> <why>". `mb` = the two `bytes` summed, in MB of 1,000,000 bytes, rounded up (darwin-arm64: 39).
  `defaultDownload` runs `downloadCommand(...)` with `spawnProgram`, killed at `FETCH_MS`, tracked with `trackChild`; non-zero exit rejects with `downloadError(...)`. `downloadCommand` is `process.execPath` with `--use-env-proxy` first when any of `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy` is set and `flags` has it, then `--input-type=module -e <DOWNLOAD_SCRIPT> <url> <dest>`; `DOWNLOAD_SCRIPT` is a constant of a few lines: `fetch(url, { redirect: "follow" })`, non-2xx prints `HTTP <status>` and exits 1, else `pipeline(Readable.fromWeb(body), createWriteStream(dest))`. Inline, so it runs the same from `dist` and under `tsx`.
  `downloadError` words, first match wins: `ENOTFOUND`/`EAI_AGAIN` → "Couldn't reach github.com: check the internet connection"; `HTTP <n>` → "GitHub answered <n>"; `ECONNREFUSED`/`ECONNRESET`/`ETIMEDOUT`/`proxy` → "The connection to github.com failed"; else the last stderr line (200 chars). When a proxy variable is set and `flags` lacks `--use-env-proxy`, append " (this Node can't use HTTPS_PROXY: Node 22.21 or newer can)". Always end with ". Or install ffmpeg 5.1 or newer yourself." The thrown message is `Couldn't download ffmpeg: <words>`.

- [ ] **Step 1: Write the failing tests**

```ts
// test/tools/ffmpeg.test.ts (each test: resetTools({ base: tmp, platform, arch, env, run: fakeRun, download: fakeDownload }))
test("judge: 5.1 and newer with libx264 is good; older, without libx264, or not running is not", () => {
  expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 7.1 Copyright" }, " V....D libx264  H.264")).toEqual({ ok: true, version: "7.1", why: null });
  expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 4.4.2-0ubuntu0.22.04.1" }, " V....D libx264")).toMatchObject({ ok: false, why: "older than 5.1" });
  expect(judge("ffmpeg", { code: 0, out: "ffmpeg version 6.1" }, " V....D libopenh264")).toMatchObject({ ok: false, why: "built without libx264" });
  expect(judge("ffmpeg", { code: 0, out: "ffmpeg version N-112345-gabc" }, null)).toMatchObject({ ok: true, version: null });
  expect(judge("ffprobe", { code: 0, out: "ffprobe version 6.1.1" }, null)).toEqual({ ok: true, version: "6.1", why: null });
  expect(judge("ffprobe", { code: null, out: "spawn ENOENT" }, null)).toMatchObject({ ok: false, why: "didn't run" });
});
test("a good copy on the search path wins and nothing is fetched", async () => { /* PATH has ffmpeg 7.1 + libx264 and ffprobe 7.1 → source "path"; download never called */ });
test("an ffmpeg without libx264 on the search path: Rushes' own ffmpeg is used, the good ffprobe beside it still is", async () => {
  // find: both on PATH; run: PATH ffmpeg 6.1 without libx264, PATH ffprobe 6.1, own copies 6.1.1 with libx264; download: the fake gzip
  await ensureFfmpeg();
  expect(await resolveTool("ffmpeg")).toMatchObject({ source: "rushes", pathProblem: "built without libx264", own: { state: "ready" } });
  expect(await resolveTool("ffprobe")).toMatchObject({ source: "path" });
});
test("a download whose SHA-256 doesn't match is thrown away, and nothing is kept", async () => {
  await expect(ensureFfmpeg()).rejects.toThrow("didn't match");
  expect(existsSync(ownDir(tmp))).toBe(false);
  expect(readdirSync(join(tmp, "tools")).filter((n) => n.includes(".tmp-"))).toEqual([]);
});
test("a download that dies halfway leaves no ready copy, and the next call fetches again", async () => { /* first fake writes half then rejects; second call succeeds; download called 4 times in all */ });
test("two callers at once fetch once", async () => { /* Promise.all([ensureFfmpeg(), ensureFfmpeg()]) → download called twice (one per tool) */ });
test("no copy of its own for an unlisted platform: unsupported, never fetched", async () => {
  resetTools({ platform: "freebsd", arch: "x64" /* … */ });
  expect((await resolveTool("ffmpeg")).own.state).toBe("unsupported");
  expect(assetKey("win32", "arm64")).toBe("win32-x64");
});
test("ownPath keeps a Windows cache folder with spaces whole, and adds .exe", () => {
  expect(ownPath("ffmpeg", "C:\\Users\\Jane Doe\\AppData\\Local\\rushes\\Cache", "win32")).toBe("C:\\Users\\Jane Doe\\AppData\\Local\\rushes\\Cache\\tools\\ffmpeg-b6.1.1\\ffmpeg.exe");
});
test("the download goes through the proxy when one is set and Node can", () => {
  const flags = new Set(["--use-env-proxy"]);
  expect(downloadCommand("https://x/y.gz", "/t/y.gz", { HTTPS_PROXY: "http://proxy:8080" }, flags).args.slice(0, 2)).toEqual(["--use-env-proxy", "--input-type=module"]);
  expect(downloadCommand("https://x/y.gz", "/t/y.gz", {}, flags).args[0]).toBe("--input-type=module");
  expect(downloadError("TypeError: fetch failed ECONNREFUSED", { HTTPS_PROXY: "http://p:1" }, new Set(), "v22.12.0"))
    .toBe("The connection to github.com failed (this Node can't use HTTPS_PROXY: Node 22.21 or newer can). Or install ffmpeg 5.1 or newer yourself.");
});
```
`test/tools/cache.test.ts`: `sweepBuilds` keeps a live process's build folder and removes a dead one's; `withFetchLock` takes over a lock whose owner pid is gone; a second caller gets the first's result through `ready()`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/tools`
Expected: FAIL, `Cannot find module '../../src/tools/ffmpeg.js'`.

- [ ] **Step 3: Implement `src/tools/cache.ts`, `src/tools/ffmpeg.ts`, and move `connectors.ts` onto `cache.ts`**

`connectors.ts` keeps `sweepStale(base, now)` as `sweepBuilds(join(base, "connectors"), now)`, and `ensureConnector`/`connectorStatus`/`resetConnectors` behave as today. Tests fake `find`, `run`, `download` and `assets` (the fake download writes a gzip of a few known bytes, and `assets` carries that file's SHA-256), so no test runs a real binary and the suite runs the same on Windows.

- [ ] **Step 4: Run the tests, and the connectors suite**

Run: `npx vitest run test/tools test/server/agent/connectors.test.ts`
Expected: PASS.

- [ ] **Step 5: Check the real macOS arm64 copy once, by hand (controller, on the Mac mini)**

Run, from the worktree (Homebrew's ffmpeg kept off PATH so the fetch happens; the cache is a throwaway folder in the scratchpad):
```bash
C="$SCRATCH/ffmpeg-check" && mkdir -p "$C" && TSX="$PWD/node_modules/.bin/tsx"
PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" XDG_CACHE_HOME="$C" "$TSX" -e 'import("./src/tools/ffmpeg.ts").then(async (m) => console.log(JSON.stringify(await m.ensureFfmpeg(), null, 1)))'
"$C/rushes/tools/ffmpeg-b6.1.1/ffmpeg" -hide_banner -encoders | grep libx264; "$C/rushes/tools/ffmpeg-b6.1.1/ffmpeg" -version | head -1
```
Expected: both tools `source: "rushes"`, `own.state: "ready"`; the grep prints a libx264 line. Write the version it reports into the comment above `FFMPEG_ASSETS` ("checked on the Mac mini, 2 Dec 2026: darwin-arm64 is ffmpeg X.Y with libx264"). If it lacks libx264 or won't run (an unsigned arm64 binary is killed), stop and tell the controller: macOS arm64 then needs another pinned source, which is Red's call.

- [ ] **Step 6: Commit**

```bash
git add src/tools test/tools src/server/agent/connectors.ts
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(tools): one resolver for ffmpeg and ffprobe, and Rushes' own pinned copy (§43.8)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Every ffmpeg and ffprobe call through the resolver; setup, desk start and doctor

**Files:**
- Create: `src/tools/prepare.ts`
- Modify: `src/server/proxy.ts` (`makeFfmpegRunner` spawn, `available()` and `ffmpegInfo()` memos), `src/server/peaks.ts` (`available()` memo at :231), `src/server/loudness.ts` (`defaultRunner` at :24), `src/core/media.ts` (`hasFfprobe`, both `run("ffprobe", …)`), `src/cli/demo.ts` (`makeRunner`), `src/cli/main.ts` (`setup`, `demo`, `balance`), `src/server/start.ts` (beside `prepareConnectors` at :266), `src/cli/doctor.ts` (`ffmpegCheck`, `ffprobeCheck`, `DoctorEnv`), `e2e/fixture.ts` (`start` env at :161)
- Test: `test/tools/prepare.test.ts`, `test/cli/doctor.test.ts`, `test/server/proxy.test.ts`, `test/core/media.test.ts`

**Interfaces:**
- Consumes: Task 1's `resolveTool`, `toolPath`, `ensureFfmpeg`, `needsFfmpegFetch`, `resetTools`.
- Produces (`src/tools/prepare.ts`):
  ```ts
  export interface ToolLine { tool: "ffmpeg" | "ffprobe" | "browser"; text: string; ok: boolean }
  export async function setupTools(o?: { ffmpeg?: typeof ensureFfmpeg }): Promise<ToolLine[]>;  // what `rushes setup` prints, in the Global Constraints' words
  export async function prepareTools(o?: { env?: NodeJS.ProcessEnv; onFetched?: () => void; log?: (line: string) => void; ffmpeg?: typeof ensureFfmpeg }): Promise<void>; // desk start; never throws
  // src/cli/doctor.ts
  export function toolChecks(infos: ToolInfo[], platform: NodeJS.Platform): Check[];          // doctor's ffmpeg and ffprobe lines, in place of ffmpegCheck/ffprobeCheck
  ```
  `prepareTools` returns at once when `env.NODE_ENV === "test"` (unless `RUSHES_FETCH_TOOLS === "1"`) or `RUSHES_FETCH_TOOLS === "0"`; calls `onFetched` only when it actually fetched. In `start.ts`, `onFetched` emits `store.emit("change", { file: "project", rev })` with the project's current rev (as `proxy.ts:592` does), so open tabs read `proxies.ffmpeg` again.
  `DoctorEnv` gains `tools?: () => Promise<ToolInfo[]>` (real: `resolveTool` for both). Doctor's lines (`required: false` throughout):
  - search path: ok, `ffmpeg 7.1 on the search path (/usr/bin/ffmpeg).`
  - own copy: ok, `Rushes' own copy, ffmpeg 6.1 (<path>).`, plus ` The ffmpeg on the search path is older than 5.1.` (or `was built without libx264.`, `didn't run.`) when one was passed over
  - fetching: not ok, `Rushes is fetching its own copy.`
  - missing: not ok, `Not on the search path, and Rushes hasn't fetched its own copy yet.`; failed: `Rushes couldn't fetch its own copy: <error>.`; unsupported: `Rushes has no copy of its own for <platform> <arch>.` Fix for all three: `Run rushes setup, or install ffmpeg 5.1 or newer: <FFMPEG_INSTALL[platform]>` (unsupported: only the install part).
  Memos: `ProxyJobs.available()`, `ProxyJobs.ffmpegInfo()` and `PeakJobs.available()` keep an answer only once it is true/ok, so a desk that started before its own copy landed finds it afterwards. `hasFfprobe()` becomes `(await toolPath("ffprobe")) !== null`.
  CLI: `demo` and `balance` call `needsFfmpegFetch()`; when needed they print `Getting ffmpeg ready, one time, about N MB` (to stderr) and `await ensureFfmpeg()`; a failure prints its message and exits 1 (demo) or keeps balance's "isn't available" answer. `setup` (only when `!io.setupEnv && !o["dry-run"]`) prints `setupTools()` lines after the harness lines, before `fetchConnectors`.
  `e2e/fixture.ts` `start`: every desk gets `RUSHES_FETCH_TOOLS: "0"`; a `noFfmpeg` desk also gets `XDG_CACHE_HOME: join(tmpDir, "cache")`, so a copy in the real cache can't stand in.

- [ ] **Step 1: Write the failing tests**

```ts
// test/server/proxy.test.ts
test("the proxy runner starts the resolved ffmpeg, not the bare name", async () => {
  resetTools({ find: (t) => `/x/bin/${t}`, run: fakeGoodRun /* 7.1, libx264 */ });
  const seen: string[] = [];
  await makeFfmpegRunner(((cmd: string) => { seen.push(cmd); return fakeChild(0); }) as Spawner)(["-version"]);
  expect(seen).toEqual(["/x/bin/ffmpeg"]);
});
test("a desk that found no ffmpeg finds Rushes' own copy once it lands", async () => {
  /* resetTools with nothing anywhere → new ProxyJobs(store).available() is false; mark the own copy ready in the tmp base → same jobs.available() is true */
});
// test/core/media.test.ts
test("hasFfprobe follows the resolver", async () => { /* resetTools nothing → false; own copy ready → true */ });
// test/tools/prepare.test.ts
test("setup says where each tool comes from", async () => {
  expect((await setupTools({ ffmpeg: fakeEnsure("fetched") })).map((l) => l.text)).toEqual(["ffmpeg: fetched Rushes' own copy", "ffprobe: fetched Rushes' own copy"]);
});
test("the desk fetches in the background only outside the test runner, and only when asked not to stay off", async () => {
  const ffmpeg = vi.fn(async () => []);
  await prepareTools({ env: { NODE_ENV: "test" }, ffmpeg });
  await prepareTools({ env: { RUSHES_FETCH_TOOLS: "0" }, ffmpeg });
  expect(ffmpeg).not.toHaveBeenCalled();
  await prepareTools({ env: { NODE_ENV: "test", RUSHES_FETCH_TOOLS: "1" }, ffmpeg });
  expect(ffmpeg).toHaveBeenCalledOnce();
});
test("a failed background fetch is logged, never thrown", async () => { /* ffmpeg rejects → log called with "Rushes: Couldn't download ffmpeg: …" */ });
// test/cli/doctor.test.ts: rewrite "missing ffmpeg…", "below 5.1…", "5.1 and newer…", "ffprobe reports its own version…", "built without libx264…" on `tools`:
test("an ffmpeg passed over on the search path: doctor names Rushes' own copy and why", async () => {
  const c = (await runDoctor(env({ tools: async () => [own("ffmpeg", "6.1", "built without libx264"), path("ffprobe", "6.1")] }))).find((x) => x.id === "ffmpeg")!;
  expect(c).toMatchObject({ ok: true, detail: expect.stringMatching(/^Rushes' own copy, ffmpeg 6\.1 \(.+\)\. The ffmpeg on the search path was built without libx264\.$/) });
});
test("no ffmpeg anywhere: not required, with setup as the fix", async () => { /* ok false, required false, fix starts "Run rushes setup, or install ffmpeg 5.1 or newer: brew install ffmpeg" on darwin */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/tools/prepare.test.ts test/cli/doctor.test.ts test/server/proxy.test.ts test/core/media.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the call sites, `prepare.ts`, the CLI lines, the desk start and doctor**

Every spawn keeps its argument array and its current fallbacks: when `toolPath` is null the runner spawns the bare name, so a missing tool still fails the way it does today (ENOENT → "not available").

- [ ] **Step 4: Run the unit suite, the typecheck and the e2e suites that hide ffmpeg**

Run: `npm run typecheck && npx vitest run && npm run test:e2e -- e2e/formats.spec.ts e2e/found.spec.ts e2e/dashboard.spec.ts e2e/proxies.spec.ts`
Expected: PASS in both browsers; nothing appears under `~/Library/Caches/rushes/tools`.

- [ ] **Step 5: Commit**

```bash
git add src test e2e/fixture.ts
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(tools): every ffmpeg and ffprobe through one resolver; setup, desk and doctor fetch and report it (§43.8)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The browser for HTML renders

**Files:**
- Create: `src/tools/browser.ts`
- Modify: `package.json`, `package-lock.json` (`playwright-core` `1.63.0`, exact, in `dependencies`), `src/tools/prepare.ts` (`setupTools(o?: { ffmpeg?: typeof ensureFfmpeg; browser?: typeof ensureBrowser })` prints the browser line after ffprobe's; `prepareTools` takes the same `browser` option and fetches it after ffmpeg), `src/cli/doctor.ts` (`DoctorEnv.browser?: () => BrowserInfo`; `export function browserCheck(info: BrowserInfo): Check`, after ffprobe's line), `test/package.test.ts`
- Test: `test/tools/browser.test.ts`, `test/tools/prepare.test.ts`, `test/cli/doctor.test.ts`, `test/package.test.ts`

**Interfaces:**
- Consumes: `cacheDir`, `withFetchLock`, `isReady`, `buildFolder`, `sweepBuilds`, `trackChild`, `FETCH_MS` (Task 1); `ToolLine`, `setupTools`, `prepareTools` (Task 2).
- Produces:
  ```ts
  export const PLAYWRIGHT_VERSION = "1.63.0";
  export const BROWSER_MB: Record<"darwin" | "linux" | "win32", number> = { darwin: 100, linux: 120, win32: 120 };
  export function browsersDir(base?: string): string;                      // join(base, "tools", "browsers")
  export function installedBrowser(o?: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists?: (p: string) => boolean }): { channel: "chrome" | "msedge"; name: "Google Chrome" | "Microsoft Edge"; path: string } | null;
  export function ownBrowserPath(base?: string, platform?: NodeJS.Platform): string | null; // READY, then browsersDir/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell[.exe]
  export interface BrowserInfo { source: "chrome" | "msedge" | "rushes" | null; name: string | null; path: string | null; own: { state: "ready" | "fetching" | "missing" | "failed"; error?: string } }
  export function browserInfo(o?: { base?: string }): BrowserInfo;
  export type BrowserInstaller = (dir: string, signal: AbortSignal) => Promise<{ code: number | null; out: string }>;
  export const defaultInstaller: BrowserInstaller;   // process.execPath <dir of playwright-core/package.json>/cli.js install --only-shell chromium, env PLAYWRIGHT_BROWSERS_PATH=<dir>
  export function ensureBrowser(o?: { base?: string; install?: BrowserInstaller; onStart?: (mb: number) => void }): Promise<BrowserInfo>; // no fetch when Chrome or Edge is installed
  export async function launchBrowser(o?: { base?: string; launch?: (opts: { channel?: string; executablePath?: string }) => Promise<Browser> }): Promise<Browser>;
  export function launchError(message: string): string;
  ```
  `installedBrowser` checks, in order, Chrome then Edge at the stable-channel paths Playwright itself uses: darwin `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`; linux `/opt/google/chrome/chrome`, `/opt/microsoft/msedge/msedge`; win32 `<LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES(X86)>\Google\Chrome\Application\chrome.exe`, then `…\Microsoft\Edge\Application\msedge.exe`.
  `launchBrowser`: installed Chrome/Edge by `channel`, headless; when that launch throws (a managed Chrome that forbids remote debugging, say), or none is installed, `ensureBrowser()` then launch `executablePath: ownBrowserPath()`. `launchError` turns Playwright's "Host system is missing dependencies" into: `This Linux is missing libraries the browser needs. Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell`; anything else, its first line.
  The install's build folder is `browsersDir` built under `buildFolder`, READY content `playwright-core@1.63.0`, so a Rushes that moves to another Playwright fetches again. A non-zero install exits with `Couldn't download a headless Chromium: <last line of its output>`.
  Doctor `browser` check (`required: false`): `Google Chrome (installed).` / `Microsoft Edge (installed).` / `Rushes' own headless Chromium (<path>).`; not ok: `Rushes is fetching a headless Chromium.`, or `None: Rushes fetches a headless Chromium on the first HTML render.` with fix `Run rushes setup, or install Google Chrome.`, or `Rushes couldn't fetch a headless Chromium: <error>.`

- [ ] **Step 1: Write the failing tests**

```ts
test("Chrome first, then Edge, at Playwright's own paths", () => {
  expect(installedBrowser({ platform: "darwin", exists: (p) => p.includes("Microsoft Edge") })).toMatchObject({ channel: "msedge", name: "Microsoft Edge" });
  expect(installedBrowser({ platform: "linux", exists: () => false })).toBeNull();
});
test("Chrome installed: nothing is fetched", async () => { /* ensureBrowser with installed → install never called, source "chrome" */ });
test("no browser: the headless shell is fetched once into the cache, and an install that fails leaves no ready copy", async () => {
  /* fake installer exits 1 → rejects "Couldn't download a headless Chromium: …", isReady(browsersDir) false; second fake writes the folder layout → ownBrowserPath ends "chrome-headless-shell" */
});
test("an installed Chrome that won't launch falls back to Rushes' own", async () => { /* launch rejects for channel "chrome", resolves for executablePath */ });
test("a Linux without the browser's libraries says what to run", () => {
  expect(launchError("browserType.launch: Host system is missing dependencies to run browsers.\n…")).toBe("This Linux is missing libraries the browser needs. Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell");
});
// test/package.test.ts
test("playwright-core is a runtime dependency at the version @playwright/test uses", () => {
  expect(pkg.dependencies["playwright-core"]).toBe("1.63.0");
  expect(PLAYWRIGHT_VERSION).toBe(JSON.parse(readFileSync("node_modules/@playwright/test/package.json", "utf8")).version);
});
```
`test/tools/prepare.test.ts`: setup prints `browser: Google Chrome` with Chrome installed, `browser: fetched a headless Chromium` after a fake fetch. `test/cli/doctor.test.ts`: the three browser lines.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/tools test/cli/doctor.test.ts test/package.test.ts`
Expected: FAIL.

- [ ] **Step 3: Add the dependency and implement**

Run `npm install --save-exact playwright-core@1.63.0`, then implement `browser.ts` and the `prepare.ts`/doctor additions. `playwright-core` is imported only inside `launchBrowser` (`await import("playwright-core")`), so the desk and the MCP server never load it.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm run typecheck && npx vitest run test/tools test/cli test/package.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tools test package.json package-lock.json src/cli/doctor.ts
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(tools): Chrome or Edge for HTML renders, else a headless Chromium fetched once (§43.8)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Reading progress from a renderer's output (pure)

**Files:**
- Create: `src/core/renderProgress.ts`
- Test: `test/core/renderProgress.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ProgressReader { push(chunk: string): number | null; latest(): number | null }
  export function progressReader(o?: { duration?: number | null }): ProgressReader;  // push returns the new progress (0..1) when this chunk gave one, else null
  export function lineProgress(line: string, duration: number | null): { progress: number | null; duration: number | null };
  ```
  Lines split on `\r` and `\n`, a partial last line kept for the next chunk; ANSI escapes (`\x1b[…X`) stripped. Within one line, first match wins: ffmpeg's `time=HH:MM:SS.xx` over the duration (the given `--duration`, else the first `Duration: HH:MM:SS.xx` seen; `time=N/A` and negative times ignored); a percentage `0`–`100` (`68%`, `68.5 %`; the last one on the line); a count `a/b` with `0 ≤ a ≤ b`, `b > 0`, not part of a longer `x/y/z` chain. Results are clamped to 0..1 and may go down (a bar never lies).

- [ ] **Step 1: Write the failing tests**

```ts
test("a percentage, a count, and ffmpeg's time against its Duration", () => {
  const r = progressReader();
  expect(r.push("Rendering frames  68%\n")).toBe(0.68);
  expect(r.push("Rendered 120/300\r")).toBe(0.4);
  const f = progressReader();
  f.push("  Duration: 00:00:40.00, start: 0.000000, bitrate: 1 kb/s\n");
  expect(f.push("frame=  300 fps= 60 q=28.0 size=  1024kB time=00:00:10.00 bitrate= 838.9kbits/s speed=2x\r")).toBe(0.25);
});
test("a given duration wins over ffmpeg's Duration line", () => {
  const r = progressReader({ duration: 20 });
  r.push("Duration: 00:01:00.00\n");
  expect(r.push("time=00:00:05.00 ")).toBe(null); // no line end yet
  expect(r.push("\r")).toBe(0.25);
});
test("nonsense is not progress", () => {
  const r = progressReader();
  expect(r.push("CPU 250%\nfps 30000/1001\non 2/12/2026\ntime=N/A\n")).toBeNull();
  expect(r.latest()).toBeNull();
});
test("colour codes and a line split across chunks still read", () => {
  const r = progressReader();
  expect(r.push("\x1b[32m4")).toBeNull();
  expect(r.push("2%\x1b[0m\n")).toBe(0.42);
});
test("progress can go back down (a second pass starts over)", () => { /* 90% then 10% → 0.1 */ });
test("pulls nothing into the web bundle", () => {
  expect(modulesPulledIn(readFileSync("src/core/renderProgress.ts", "utf8"))).toEqual([]);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/core/renderProgress.test.ts`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `src/core/renderProgress.ts`** (no imports)

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run test/core/renderProgress.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/renderProgress.ts test/core/renderProgress.test.ts
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(render): read progress from any renderer's output (§43.7)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Rushes' own HTML renderer

**Files:**
- Create: `src/render/page.ts`, `test/fixtures/render/clock.html`, `test/fixtures/render/no-seek.html`, `test/fixtures/render/throws.html`
- Test: `test/render/page.test.ts`

**Interfaces:**
- Consumes: `launchBrowser` (Task 3), `toolPath("ffmpeg")` (Task 1), the Live seek contract (`src/server/live.ts:11-15`).
- Produces:
  ```ts
  export interface PageRenderOptions { page: string; cwd: string; duration: number; fps: number; width: number; height: number; scale: 1 | 2; workers: number | "auto"; ready?: string; out: string; readyMs?: number /* PAGE_READY_MS unless a test gives less */ }
  export interface PageRenderDeps { launch(): Promise<Browser>; ffmpeg: string; onProgress(p: number): void; log(line: string): void; signal?: AbortSignal }
  export async function renderPage(o: PageRenderOptions, deps: PageRenderDeps): Promise<{ out: string; frames: number; seconds: number }>;
  export function pageUrl(page: string, cwd: string): string;          // a URL as given; a path → pathToFileURL(resolve(cwd, page))
  export function workerCount(requested: number | "auto", cores: number, frames: number): number; // max(1, min(requested ("auto" = 4), floor(cores / 3), frames))
  export function planRuns(frames: number, workers: number): [number, number][];   // contiguous [from, to) runs, as even as they come
  export function stitchArgs(o: { fps: number; frameDir: string; scale: 1 | 2; width: number; height: number; out: string }): string[];
  export const PAGE_READY_MS = 60_000;
  ```
  What `render.mjs` does, kept: one browser, one context per worker at `viewport {width, height}` and `deviceScaleFactor: scale`, each worker renders its run; per frame `t = f / fps`: seek, wait for `document.images` to finish (loaded or errored), seek again, PNG screenshot to `<frameDir>/<f padded to 5>.png`; page errors are logged (`page error: <message>`), not fatal; progress `done / total * 0.95` every 2 s through `onProgress`, then `0.95` before the stitch; frames in `mkdtemp(join(tmpdir(), "rushes-render-"))`, removed on every way out; `mkdir -p` the folder of `out`. Changed from `render.mjs`, on purpose: the seek is Live's, `window.rushesSeek(t)` else `window.__player.seek(t)`, its promise awaited (no `__hf`, no `__timelines`, no `--seek`, `--jpg`, `--from`, `--to` or `--settle`); after `goto` (timeout `PAGE_READY_MS`) it waits for `--ready` (same timeout) or else `document.fonts.ready`, then refuses a page with neither hook: `The page has no window.rushesSeek(t) and no HyperFrames player, so Rushes can't draw it at a given time`. A `--ready` that never appears: `The page never showed <selector> (waited <readyMs in whole seconds> s)`, so 60 s in use. ffmpeg's non-zero exit: `ffmpeg stopped: <its last stderr line>`. `signal` aborting closes the browser, kills ffmpeg, removes the frames and throws `The render was stopped`.
  `stitchArgs`, exactly as `render.mjs` builds them: `-hide_banner -v error -y -framerate <fps> -start_number 0 -i <frameDir>/%05d.png`, then `-vf scale=<w>:<h>:flags=lanczos,format=yuv420p` at scale 2 or `-pix_fmt yuv420p` at 1, then `-c:v libx264 -crf 16 -preset medium -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart <out>`.

- [ ] **Step 1: Write the failing tests**

```ts
test("pageUrl: a path with spaces becomes a file URL; a URL is kept", () => {
  expect(pageUrl("film.html", "/tmp/My Films")).toBe("file:///tmp/My%20Films/film.html");
  expect(pageUrl("http://127.0.0.1:5173/film.html", "/x")).toBe("http://127.0.0.1:5173/film.html");
});
test("workers: auto is 4, at most a third of the cores, never more than the frames", () => {
  expect(workerCount("auto", 24, 1000)).toBe(4);
  expect(workerCount(8, 9, 1000)).toBe(3);
  expect(workerCount("auto", 2, 1000)).toBe(1);
  expect(workerCount(4, 24, 2)).toBe(2);
  expect(planRuns(10, 3)).toEqual([[0, 4], [4, 8], [8, 10]]);
});
test("the stitch is render.mjs's: libx264 CRF 16, BT.709, faststart, Lanczos at 2x", () => {
  expect(stitchArgs({ fps: 30, frameDir: "/f", scale: 2, width: 1920, height: 1080, out: "/o.mp4" })).toEqual([
    "-hide_banner", "-v", "error", "-y", "-framerate", "30", "-start_number", "0", "-i", "/f/%05d.png",
    "-vf", "scale=1920:1080:flags=lanczos,format=yuv420p",
    "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", "/o.mp4",
  ]);
});
// Real browser and ffmpeg: skipIf(!installedBrowser() || !ffmpegOnPath)
test("renders a page that draws any moment to an H.264 file, progress rising to 0.95", async () => {
  const seen: number[] = [];
  const r = await renderPage({ page: "test/fixtures/render/clock.html", cwd, duration: 0.5, fps: 10, width: 64, height: 36, scale: 1, workers: 2, out }, { launch, ffmpeg, onProgress: (p) => seen.push(p), log: () => {} });
  expect(r.frames).toBe(5);
  // ffprobe the file: h264, 64x36, 5 frames, color_primaries bt709
  expect(seen.at(-1)).toBe(0.95);
});
test("a page with no seek hook is refused in plain words, and no frames are left", async () => {
  await expect(renderPage({ ...opts, page: "test/fixtures/render/no-seek.html" }, deps)).rejects.toThrow("The page has no window.rushesSeek(t)");
  expect(readdirSync(tmpdir()).filter((n) => n.startsWith("rushes-render-") && newSince(n, start))).toEqual([]);
});
test("a --ready that never appears ends in plain words", async () => {
  await expect(renderPage({ ...opts, ready: "body[data-ready]", readyMs: 1000 }, deps)).rejects.toThrow("The page never showed body[data-ready] (waited 1 s)");
});
test("stopping mid-render throws 'The render was stopped' and removes the frames", async () => { /* abort after first progress */ });
```
`clock.html` defines `window.rushesSeek = (t) => { document.body.style.background = `hsl(${t * 360} 80% 50%)` }`. `throws.html` throws in its seek: the render fails with the page's message (a seek that throws is fatal, unlike a page error).

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/render/page.test.ts`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement `src/render/page.ts`**

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run test/render/page.test.ts`
Expected: PASS (the two real-browser tests run on the Mac mini; on CI they run where Chrome is installed).

- [ ] **Step 5: Commit**

```bash
git add src/render test/render test/fixtures/render
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(render): Rushes' own HTML renderer, Live's seek contract (§43.7)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `rushes render`

**Files:**
- Create: `src/cli/render.ts`
- Modify: `src/cli/main.ts` (hand everything after `render` to `runRender` before `parseArgs`, as `add`'s `--version` is pulled out; `HELP`; `add version --render <id>`)
- Test: `test/cli/render.test.ts`, `test/cli/main.test.ts` (help, `add version --render`)

**Interfaces:**
- Consumes: `ensureServer` (`src/mcp/ensure.ts`), `RushesClient`; `POST /api/renders` → `{ id, expected, reportUrl, header }`; `POST /api/renders/:id` with `header`; `POST /api/versions { video, file, label, render }`; `renderPage`, `workerCount` (Task 5); `launchBrowser`, `ensureBrowser`, `browserInfo`, `BROWSER_MB` (Task 3); `ensureFfmpeg`, `needsFfmpegFetch`, `toolPath` (Task 1); `progressReader` (Task 4); `spawnProgram`, `findOnPath`, `killTree` (`src/server/agent/spawn.ts`); `slugify` (`src/core/slug.ts`).
- Produces:
  ```ts
  export interface RenderArgs { film: string; label: string; dir: string; out?: string; duration?: number; page?: string; fps: number; size: [number, number]; scale: 1 | 2; workers: number | "auto"; ready?: string; command?: string[] }
  export function parseRenderArgs(argv: string[], cwd: string): RenderArgs | { usage: string };
  export function defaultOut(root: string, film: string, expected: string, exists: (p: string) => boolean): string; // <root>/renders/<slugify(film)>-<expected>.mp4, then -2, -3 … while one exists
  export function lastErrorLine(stderr: string, stdout: string): string | null;                                     // last non-empty line, stderr first, ANSI stripped, 200 chars
  export function readyLine(ffmpegMb: number, browserMb: number): string | null;                                    // null when both are 0
  export interface RenderDeps { client(): Promise<RushesClient>; signals: Pick<NodeJS.Process, "on" | "off">; renderPage: typeof renderPage; prepare(needs: { browser: boolean }, say: (l: string) => void): Promise<{ ffmpeg: string }> }
  export async function runRender(argv: string[], io: Io, deps?: Partial<RenderDeps>): Promise<number>;
  ```
  Parsing: split `argv` at the first `--`; the part before goes through `parseArgs` with `film`, `label`, `page`, `duration`, `fps` (30), `size` (`1920x1080`), `scale` (1), `workers` (`auto`), `ready`, `out`, `dir`; the part after is `command`. `--film` and `--label` are required; `--label` is `LABEL_MAX` characters at most (refused as `add version` refuses); exactly one of `--page` or `-- <command>`; `--page` needs `--duration` > 0; `--size` is `<w>x<h>`; `--scale` 1 or 2; `--fps` > 0. Usage problems print one line and `rushes render --film NAME --label TEXT (--page FILE --duration S | -- COMMAND ...)`, exit 2.
  Flow: (page mode) `prepare` first, which prints `readyLine(...)` (ffmpeg's `mb` when `needsFfmpegFetch` says so, plus `BROWSER_MB[platform]` when `browserInfo().source` is null) and fetches; a failure prints its message, exit 1, no record. Then `client()`, `POST /api/renders`, print `Rendering <film> <expected> (render <id>)` to stderr. Reports go to `/api/renders/<id>` with `header`, at most every 2 s and only when progress moved, and the latest unsent value once more before the cut is registered; a report that fails is ignored, a 4xx is warned about once on stderr. On success: `POST /api/versions { video: film, file: <abs out>, label, render: id }` and print `Added <film> <version id>` on stdout, exit 0. On failure: report `{ state: "failed", error }` (≤ 200 characters), print it, exit 1 (page) or the command's code. A registration that fails (the desk refuses the cut): report failed with the desk's message, print the file's path, exit 1.
  Command mode: `spawnProgram(findOnPath(command[0]) ?? command[0], command.slice(1), { cwd: io.cwd, stdio: ["inherit", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true })`; each output chunk is written straight on to this process's stdout/stderr and pushed to `progressReader({ duration })`. Exit 0 with `--out`: the file must exist (`The command finished but <out> isn't there` otherwise), then registered as above; exit 0 without `--out`: print `Render <id> is done: register the cut with rushes add version <file> --video "<film>" --render <id>` and the record stays running until the cut arrives. Non-zero exit: failed with `lastErrorLine` or `The command exited with <code>`.
  Signals (both modes): the first SIGINT/SIGTERM stops the work (page: abort; command: `killTree(child, signal)`), reports `The render was stopped`, and exits 130/143 (command mode: the command's code, or 128 + the signal's number when it has none); a second signal exits at once. Handlers are removed before `runRender` resolves.
  `add version` gains `--render <id>` (OPTIONS `render: { type: "string" }`), sent as `render` to `/api/versions`.

- [ ] **Step 1: Write the failing tests** (in-process `startServer(root, { port: 0 })`, `io.ensure` as `test/cli/main.test.ts` sets it, so `ensureServer` finds that desk and never spawns one)

```ts
test("usage: film, label, and exactly one of --page or a command", () => {
  expect(parseRenderArgs(["--film", "Hero", "--label", "x"], "/p")).toHaveProperty("usage");
  expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--page", "f.html"], "/p")).toHaveProperty("usage"); // no --duration
  expect(parseRenderArgs(["--film", "Hero", "--label", "x", "--", "node", "r.js", "--fps", "60"], "/p")).toMatchObject({ command: ["node", "r.js", "--fps", "60"], fps: 30 });
});
test("the default output is renders/<film slug>-<expected>.mp4, never over a file that's there", () => {
  expect(defaultOut("/p/My Films", "Hero 60s", "v13", () => false)).toBe(join("/p/My Films", "renders", "hero-60s-v13.mp4"));
  expect(defaultOut("/p", "Hero", "v13", (p) => p.endsWith("hero-v13.mp4"))).toBe(join("/p", "renders", "hero-v13-2.mp4"));
});
test("command mode: output passes through, progress reaches the desk, the cut lands with the render id", async () => {
  const code = await runRender(["--film", "Hero", "--label", "title up", "--out", mp4, "--", process.execPath, "-e",
    "console.log('25%'); setTimeout(() => { console.error('3/4'); }, 2100); setTimeout(() => {}, 2300)"], io);
  expect(code).toBe(0);
  expect(out.join("\n")).toContain("25%");
  expect((await get("/api/renders")).renders[0]).toMatchObject({ state: "done", version: "v2", progress: 0.75 });
  expect(out.at(-1)).toBe("Added Hero v2");
});
test("command mode: an argument with a space arrives as one argument", async () => {
  await runRender([...base, "--", process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "a b"], io);
  expect(out).toContain('["a b"]');
});
test("a command that fails ends the record with its last error line and exits with its code", async () => {
  expect(await runRender([...base, "--", process.execPath, "-e", "console.error('Error: out of memory'); process.exit(3)"], io)).toBe(3);
  expect((await get("/api/renders")).renders[0]).toMatchObject({ state: "failed", error: "Error: out of memory" });
});
test("stopped: SIGTERM ends the record as stopped and exits with the command's code", async () => {
  /* fake signals emitter; emit SIGTERM after start; child killed → record { state: "failed", error: "The render was stopped" }, code 143 */
});
test("the one-time line", () => {
  expect(readyLine(39, 100)).toBe("Getting the renderer ready, one time, about 139 MB");
  expect(readyLine(0, 0)).toBeNull();
});
test("page mode: prepares before the record starts, renders, and lands the cut", async () => {
  /* deps.prepare fake records when it ran; deps.renderPage fake writes the out file and calls onProgress(0.5) → prepare ran before POST /api/renders, record done with version v2, the default out under renders/ */
});
test("page mode: a failed render ends the record failed and exits 1", async () => { /* renderPage rejects "The page has no window.rushesSeek(t)…" */ });
// test/cli/main.test.ts
test("add version --render ends that render", async () => { /* start a render via the API, rushes add version … --render <id> → record done */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/cli/render.test.ts test/cli/main.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/cli/render.ts` and wire it in `main.ts`**

`HELP` gains:
```
  rushes render --film NAME --label TEXT --page FILE --duration S [--fps 30] [--size 1920x1080] [--scale 1|2]
                [--workers auto] [--ready SELECTOR] [--out FILE.mp4]
  rushes render --film NAME --label TEXT [--out FILE] [--duration S] -- COMMAND [ARGS...]
                                                    render (an HTML page, or any command), showing it in Rushes, and add the cut
```

- [ ] **Step 4: Run the CLI suite and the typecheck**

Run: `npm run typecheck && npx vitest run test/cli`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli test/cli
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(render): rushes render, for HTML pages and any render command (§43.7)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Renders in Activity

**Files:**
- Modify: `src/core/logText.ts` (`LOG_KINDS` gains `"render"`), `src/core/logEvents.ts`, `src/core/log.ts`, `src/server/logbook.ts`, `src/server/renders.ts`, `src/server/app.ts` (`POST /api/versions`, :1524 and :1560), `web/src/changelog.ts`, `web/src/ui/desk/ActivityList.tsx`, `web/src/ui/desk/NotesPanel.tsx`, `web/src/ui/App.tsx` (activity props at :788), `web/src/desk.css`
- Test: `test/core/log.test.ts`, `test/server/renders.test.ts`, `test/web/changelog.test.ts`, `e2e/renders.spec.ts`

**Interfaces:**
- Consumes: `RenderRecord`, `renderLook`, `STALL_MS` (`src/core/renders.ts`); `clock` (`logText.ts`); `rushes render` (Task 6) in the e2e test.
- Produces:
  ```ts
  // src/core/logEvents.ts
  export type RenderPhase = "running" | "done" | "failed" | "quiet";
  export function spanWords(ms: number): string;                       // "under a minute" | "5 min" | "1 h 20 min" | "2 h"
  export function renderEvent(r: RenderRecord, filmName: string, phase: RenderPhase): LogEvent; // kind "render", area "picture", merge "never", ref r.id, video r.filmId, version r.version
  // src/core/log.ts
  export function placeRenderLine(file: LogFile, event: LogEvent, by: LogBy, startedAt: Date): LogEntry; // the line whose kind is "render" and ref is event.ref, anywhere in the log: text, video and version replaced, at, id and place kept; else a new line at startedAt
  // src/server/logbook.ts
  async renderLine(event: LogEvent, startedAt: Date): Promise<LogEntry | null>;   // through change(); a failure is counted and logged, never thrown
  // src/server/renders.ts
  constructor(store: Store, opts?: { now?: () => number; sweepEveryMs?: number; log?: Pick<LogBook, "renderLine"> }); // log defaults to logBookFor(store), so createApp's and startServer's boards need no change
  landed(film: { id: string; name: string }, version: string, renderId?: string): Promise<RenderRecord | null>; // the record it ended
  // web/src/changelog.ts
  export function renderPct(e: Pick<LogLine, "kind" | "ref">, renders: readonly RenderRecord[]): number | null; // a running record's rounded progress, by id
  // ActivityListProps gains renders: readonly RenderRecord[]
  ```
  Texts (`version` = `r.version ?? r.expected`; `film` = the film's name from project.json when `filmId` is known, else `r.film`; times by `clock()` of `startedAt`, `endedAt`, `updatedAt`): running `Rendering ${film} ${version}: ${label}`; done `Rendered ${film} ${version}: ${label} · ${start} to ${end} (${spanWords(end - start)})`; failed `Render failed: ${film} ${version} · ${start} to ${end} · ${error}`; quiet `Render went quiet: ${film} ${version} · no word since ${clock(updatedAt)}`.
  When the board writes: `start` → running; a failed report → failed; `landed` → done; a sweep failure → failed; the sweep timer, for a running record whose `renderLook` is `stalled` and which isn't already marked quiet → quiet (kept in a `Set` of ids in memory; a restart may write the same words again, which changes nothing); a report with progress on a quiet record → running again. A render that never reported progress never goes quiet.
  `POST /api/versions`: `renders.landed(...)` moves before `log.add(cutEvent…)`; when it returns a record, the cut writes no line of its own.
  Web: `Row` shows `renderPct` as ` 68%` in a `<span class="lpct">` after the text while the render runs; `rowName` includes it.

- [ ] **Step 1: Write the failing tests**

```ts
// test/core/log.test.ts
test("a render's line is updated in place however long it runs, keeping its start time", () => {
  const f = emptyLog();
  const start = new Date("2026-12-02T10:00:00");
  placeRenderLine(f, renderEvent(rec({ id: "r_1", expected: "v3", label: "title up" }), "Hero", "running"), "agent", start);
  appendEvent(f, otherEvent, "user", new Date("2026-12-02T10:10:00"));
  const done = rec({ id: "r_1", state: "done", version: "v3", endedAt: "2026-12-02T10:20:00" /* local */ });
  placeRenderLine(f, renderEvent(done, "Hero", "done"), "agent", start);
  const lines = f.entries.filter((e) => e.kind === "render");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ at: start.toISOString(), text: "Rendered Hero v3: title up · 10:00 to 10:20 (20 min)", version: "v3", by: "agent", area: "picture" });
});
test("failed and quiet words", () => {
  expect(renderEvent(failedRec, "Hero", "failed").text).toBe("Render failed: Hero v3 · 10:00 to 10:03 · ffmpeg exited 1");
  expect(renderEvent(stalledRec, "Hero", "quiet").text).toBe("Render went quiet: Hero v3 · no word since 10:04");
  expect(spanWords(40_000)).toBe("under a minute");
  expect(spanWords(80 * 60_000)).toBe("1 h 20 min");
});
// test/server/renders.test.ts
test("a tracked render's cut writes no separate cut line; an untracked cut still does", async () => {
  /* start render, add version with render id → GET /api/log has one render line "Rendered …", no "v2 added" line; add v3 with no render running → "v3 added: …" line */
});
test("a render goes quiet after 10 minutes without word, and back to Rendering when it reports", async () => {
  /* fake now; report progress; advance 11 min; board tick → "Render went quiet: …"; report → "Rendering …"; still one line */
});
test("a render that never reported is never called quiet", async () => { /* advance 3 h, tick → text still "Rendering …" */ });
// web test
test("renderPct: a running render's percentage on its line", () => {
  expect(renderPct({ kind: "render", ref: "r_1" }, [{ ...running("r_1"), progress: 0.68 }])).toBe(68);
  expect(renderPct({ kind: "cut", ref: "r_1" }, [{ ...running("r_1"), progress: 0.68 }])).toBeNull();
});
```
`e2e/renders.spec.ts`: `test("rushes render shows in the chip and one Activity line, and lands the cut", …)`: after `rushes.addCut("v1: first pass")`, run `node dist/cli/index.js render --dir <project> --film Hero --label "title up" --out <copy of e2e/fixtures/clip.mp4> -- node -e "<prints 20%, waits 2.5 s, prints 80%, waits 2.5 s>"`; while it runs, the chip reads "Rendering", the drop-down's bar shows 80, and Activity has one row "Rendering Hero v2: title up" with " 80%"; when it ends, the chip reads "Rendered", Activity has one row starting "Rendered Hero v2: title up · " and no "v2 added" row, and the row opens v2.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/core/log.test.ts test/server/renders.test.ts test/web`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run everything**

Run: `npm run typecheck && npx vitest run && npm run test:e2e -- e2e/renders.spec.ts e2e/changelog.spec.ts`
Expected: PASS in Chromium and WebKit.

- [ ] **Step 5: Commit**

```bash
git add src web test e2e
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "feat(renders): one Activity line per render, updated in place (§43.9)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Docs and agent words

**Files:**
- Modify: `README.md` (Rendering chip paragraph at :84; FAQ ffmpeg at :177; Get started at :44; For agents at :187; doctor at :259; Develop at :525; the command list under "Use it yourself"), `AGENTS.md`, `skills/rushes/SKILL.md` (:66, :67), `src/core/agentActivity.ts` (`AGENT_LINES`), `src/mcp/tools.ts` (`rushes_render` and `rushes_add_version` descriptions)
- Test: `test/core/agentActivity.test.ts`, `test/mcp/tools.test.ts`, new `test/docs-render.test.ts`

**Interfaces:**
- Consumes: the commands and words of Tasks 2, 3 and 6.

The words, exact where the spec fixes them:
- `AGENT_LINES`' render line (replacing "Before a render, call rushes_render …"): `Render with \`rushes render\` (it shows the render in Rushes and adds the cut). For a render you can't run through it, call rushes_render first and report as before.`
- Skill and `AGENTS.md`: the same line, in the skill's "Render status" bullet; the "Review cuts are previews" bullet leads with `rushes render --page <film.html> --duration <s> --workers auto`, and names HyperFrames and Remotion settings only as "if you already use them".
- `rushes_render` description: for renders started some other way; `rushes render` is the usual way. `rushes_add_version`'s `render` argument: "`rushes render` passes it for you".
- README Rendering chip paragraph: names `rushes render` and the report address, with a short example for people with their own script (`curl -X POST <reportUrl> -H "x-rushes-project: <id>" -H "content-type: application/json" -d '{"progress":0.5}'`), "a render on another computer" instead of "another Mac", and no mention of Video Production or `render.mjs`.
- FAQ: "**Does it need ffmpeg?**" answers that Rushes uses yours when it is 5.1 or newer with libx264, and otherwise fetches its own copy into its cache folder (no admin password); `rushes doctor` says which.
- Get started: one sentence that Rushes needs Node 22.12 or newer and the agent checks it first. For agents gains step 0, from §43.8: check `node --version`; if it is missing or older than 22.12, install Node 22 LTS (macOS: Homebrew if present, else the nodejs.org installer, which asks for the user's password; Windows: `winget install OpenJS.NodeJS.LTS`; Linux: the distribution's package or nodejs.org), and tell the user when their password is needed.
- doctor line (:259) lists the browser; Develop (:525) says ffmpeg and ffprobe are fetched when missing.

- [ ] **Step 1: Write the failing tests**

```ts
// test/core/agentActivity.test.ts: the exact AGENT_LINES string, with the new render line in place of the old one
it("tells the agent to render with rushes render", () => {
  expect(AGENT_LINES).toContain("Render with `rushes render` (it shows the render in Rushes and adds the cut). For a render you can't run through it, call rushes_render first and report as before.");
  expect(AGENT_LINES).not.toContain("Before a render, call rushes_render");
});
// test/docs-render.test.ts
test("README, AGENTS.md and the skill carry rushes render, the Node step, and no Video Production tool", () => {
  for (const text of [readme, agents, skill]) {
    expect(text).toContain("rushes render");
    expect(text).not.toMatch(/render\.mjs|Video Production/);
  }
  expect(readme).toContain("node --version");
  expect(readme).toContain("winget install OpenJS.NodeJS.LTS");
  expect(readme).toContain("22.12");
  expect(readme).toMatch(/a render on another computer/);
  expect(readme).not.toMatch(/another Mac/);
  expect(readme).toMatch(/fetches its own copy/);
  expect(skill).toContain("rushes render --page");
});
// test/mcp/tools.test.ts: rushes_render's and rushes_add_version's descriptions match /rushes render/
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/core/agentActivity.test.ts test/mcp/tools.test.ts test/docs-render.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the docs and the words**

- [ ] **Step 4: Run the whole unit suite** (the other docs tests count tools and pin sections)

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add README.md AGENTS.md skills/rushes/SKILL.md src/core/agentActivity.ts src/mcp/tools.ts test
git -c user.email=17407420+iamredmh@users.noreply.github.com commit -m "docs: rushes render, what Rushes fetches, and the Node step (§43.10)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The fresh-device check (§43.11)

Run by the controller, after Tasks 1–8 are merged into the branch and `npm run typecheck && npx vitest run && npm run test:e2e` pass. Nothing here touches Red's desks on ports 4580–4599, his `~/.config`, `~/Library/Caches/rushes` or his agent configs. Every result (each command's last lines, the doctor output, the sizes fetched, screenshots) goes into the report to Red; any failure is fixed in the task that owns the code, then this task runs again.

**Files:** none in the repo. Working files in the session scratchpad (`$SCRATCH` below).

- [ ] **Step 1: Pack the release**

Run (worktree): `npm pack` → `rushes-0.24.0.tgz`. Expected: the CI "what would ship" rule holds (`npm pack --dry-run --json` lists only `dist/`, `web-dist/`, `skills/`, `.claude-plugin/`, `.mcp.json`, `README.md`, `AGENTS.md`, `LICENSE`, `package.json`).

Write `$SCRATCH/film.html`: a 640×360 page whose `window.rushesSeek = (t) => { … }` draws `t.toFixed(2)` on a canvas over a hue that moves with `t`, and nothing on a timer.

- [ ] **Step 2: A clean Linux container (Node 22, no ffmpeg, no browser)**

Docker isn't running on the Mac mini. Start it: `colima status || colima start --cpu 4 --memory 6` (no password needed), then `docker info --format '{{.ServerVersion}} {{.Architecture}}'` prints a version. The container is arm64 (linux-arm64 builds); add a second run with `--platform linux/amd64` only if `colima` was started with Rosetta (`colima start --vm-type vz --vz-rosetta`); otherwise say amd64 was not run.

```bash
docker run -d --name rushes-fresh -v "$PWD/rushes-0.24.0.tgz:/pkg/rushes.tgz:ro" -v "$SCRATCH/film.html:/pkg/film.html:ro" node:22-bookworm-slim sleep infinity
docker exec rushes-fresh sh -c 'command -v ffmpeg ffprobe chromium google-chrome || echo none'   # expect: none
docker exec -u node -w /home/node rushes-fresh sh -c 'npm install --prefix ~/r /pkg/rushes.tgz && export PATH=~/r/node_modules/.bin:$PATH &&
  rushes setup; rushes doctor; rushes demo ~/demo --no-browser && cp /pkg/film.html ~/demo/film.html &&
  rushes render --dir ~/demo --film "Lumen launch" --label "fresh device" --page film.html --duration 2 --size 640x360; echo "exit $?"'
```
Expected: setup prints `ffmpeg: fetched Rushes' own copy`, `ffprobe: fetched Rushes' own copy`, `browser: fetched a headless Chromium`; doctor shows both tools and the browser as Rushes' own; the demo is made. On `bookworm-slim` the first render is expected to stop with "This Linux is missing libraries the browser needs. Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell", exit 1, and a failed record. Record that, then run the fix as root and render again:

```bash
docker exec -u root rushes-fresh sh -c 'cd /home/node/r && npx playwright-core@1.63.0 install-deps chromium-headless-shell'
docker exec -u node -w /home/node rushes-fresh sh -c 'export PATH=~/r/node_modules/.bin:$PATH &&
  rushes stop ~/demo; (rushes serve ~/demo --port 4700 &) && sleep 2 &&
  (rushes render --dir ~/demo --film "Lumen launch" --label "fresh device" --page film.html --duration 6 --size 640x360; echo "exit $?") &
  for i in 1 2 3; do sleep 2; node -e "Promise.all([\"renders\",\"log?limit=3\"].map(p=>fetch(\"http://127.0.0.1:4700/api/\"+p).then(r=>r.json()))).then(j=>console.log(JSON.stringify(j)))"; done; wait'
```
(The container's ports are its own, so 4700 there touches nothing on the Mac.) Expected: a running record with progress, one Activity line `Rendering Lumen launch v3: fresh device`; afterwards `exit 0`, `Added Lumen launch v3`, the record `done` with `version: "v3"`, one line `Rendered Lumen launch v3: fresh device · HH:MM to HH:MM (under a minute)` and no `v3 added` line. Then `docker rm -f rushes-fresh`.

- [ ] **Step 3: A fresh home on the Mac mini (no ffmpeg, no Homebrew on PATH, empty cache)**

```bash
F="$SCRATCH/fresh"; mkdir -p "$F"/{home,config,cache,npm}
NODE_DIR="$(dirname "$(command -v node)")"   # fnm's folder: node, npm, npx only
env -i HOME="$F/home" XDG_CONFIG_HOME="$F/config" XDG_CACHE_HOME="$F/cache" npm_config_cache="$F/npm" \
  PATH="$NODE_DIR:/usr/bin:/bin:/usr/sbin:/sbin" TERM="$TERM" sh -c '
  command -v ffmpeg ffprobe || echo "no ffmpeg on PATH"
  npm install --prefix "$HOME/r" '"$PWD"'/rushes-0.24.0.tgz && export PATH="$HOME/r/node_modules/.bin:$PATH"
  rushes setup; rushes doctor; rushes demo "$HOME/demo" --no-browser && cp '"$SCRATCH"'/film.html "$HOME/demo/"
  lsof -iTCP:4720 -sTCP:LISTEN && exit 9    # the port must be free
  rushes serve "$HOME/demo" --port 4720 &
  sleep 2; rushes render --dir "$HOME/demo" --film "Lumen launch" --label "fresh device" --page film.html --duration 6 --size 640x360; echo "exit $?"
  rushes stop "$HOME/demo"'
```
Expected: `no ffmpeg on PATH`; setup prints `ffmpeg: fetched Rushes' own copy`, `ffprobe: fetched Rushes' own copy`, `browser: Google Chrome` (Chrome is installed on the Mac mini, so the browser fetch is the Linux run's to prove); doctor shows ffmpeg and ffprobe as `Rushes' own copy` under `$F/cache/rushes/tools/ffmpeg-b6.1.1/`; nothing is written under the real `~/Library/Caches/rushes/tools` or `~/.config/rushes`. During the 6-second render (start the render in the background, or lengthen `--duration`, so there is time to look), open `http://127.0.0.1:4720/#here=<token>` in the Browser pane, the token being `token` in `$F/home/demo/.rushes/server.json` (§35.5's key, as `rushes open` would add it): screenshot the Rendering chip (blue, then its drop-down with a moving bar) and the Activity panel's single "Rendering Lumen launch v3: fresh device" row with its percentage; after it lands, screenshot the green "Rendered" chip and the one "Rendered Lumen launch v3: fresh device · …" row, and open it to v3. If `setup` found an agent harness through `/opt/homebrew/bin` (the wider path Send to AI uses), its config was written under `$F/home` only: say so.

- [ ] **Step 4: Report**

To the controller: each run's setup and doctor lines, the MB fetched per tool, the render's exit code and timings, the screenshots, the Linux missing-libraries step as a stranger on a bare server would meet it, what wasn't run (amd64, Windows, macOS x64) and why. Remove `$F`, the container and `rushes-0.24.0.tgz` afterwards; leave colima as Red had it (stop it if this task started it: `colima stop`).
