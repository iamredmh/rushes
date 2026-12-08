# Rushes §43: render status, and Live without a button. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Rendering chip in the top bar shows every render the agent is making (film, version, label, 0 to 100% bar, time left), and Live comes and goes by itself with no button.

**Architecture:** Pure render-record logic lives in `src/core/renders.ts`, shared by the server and the web app (the web app already imports from `src/core`). The server keeps the records in a `RenderBoard` (memory, saved to `renders.json` beside the other files), takes reports from the new `rushes_render` tool and from render scripts over loopback HTTP, and sends the list to the desk as a `renders` event on `/api/events`. The desk adds a `RenderChip` beside `AgentChip`; Picture drops the Live toggle, follows `live.at` like a new cut, and falls back to the last render when the page can't be shown.

**Tech Stack:** TypeScript, Hono, zod, Preact, Vitest, Playwright (Chromium and WebKit). Video Production: Node ESM (`tools/html-render/render.mjs`).

**Spec:** `docs/specs/2026-12-02-rushes-render-status.md` (§43). Read it before each task; this plan argues from it.

## Global Constraints

- Records: `{ id, film, label, expected, startedAt, updatedAt, progress, etaSec, state, endedAt, error, version }` plus the fields this plan adds (`filmId`, `firstProgress`, `reported`).
- `label` is at most `LABEL_MAX` (48, `src/core/labels.ts`), refused over it the way `rushes_add_version` refuses.
- Stalled: a render that has reported progress, after 10 minutes with no update, reads "no word for N min". Failed after 2 hours with no update: "No word from the render for 2 hours".
- A render that never reported progress reads "rendering · N min", is never stalled, and fails after 6 hours: "No word from the render for 6 hours".
- ETA from progress only once progress has moved for at least 20 seconds.
- Ended records are dropped a day after they end; at most 50 records are kept.
- Reports more than twice a second are accepted but not passed on to the desk.
- Cuts only: no records for formats exported alone, sound mixes, stills or takes.
- Same machine only: the report URL is `http://127.0.0.1:<port>/api/renders/<id>`.
- Chip: blue with spinner "Rendering" / "Rendering N"; green with tick "Rendered" for 10 minutes after the last render ends; red "Render failed" until the drop-down is opened, then the 10-minute rule.
- No Stop or Cancel. Proxy jobs never appear in the chip. Bars use `role="progressbar"` with values.
- Copy, exact: "Live: the page's newest edit"; "Live preview · v13 rendering 68%"; "Live hit an error, showing the last render"; "Live can't follow the playhead on this page, showing the last render"; "Live couldn't load 3 files, showing the last render" ("1 file" when one); "Grab works on renders: v13 is rendering"; "Grab works on renders once the next cut lands".
- Commits use the no-reply email (`git -c user.email=<the repo's no-reply address>`, as every Rushes commit does), end with the Co-Authored-By line, and are never pushed without Red's say-so.

## Review Focus

1. **A late report for a render that already ended** (render.mjs's last post arrives after the cut registered): it must change nothing and answer 200, never re-open the record or 404 the script into a failure exit. Unknown ids answer 404. Test in Task 2.
2. **The desk restarts mid-render:** records come back from `renders.json`, the running render keeps reporting to the same id, and the chip shows it again. Test in Task 2.
3. **Two renders of one film, cut registered without a render id:** the oldest running one ends; the other keeps its `expected`. Test in Task 1.
4. **A Live page whose missing file is in `<head>`** (a stylesheet or font): today the bridge is added before `</body>`, after the head's loads have already failed, so it would count 0. The bridge moves to the start of `<head>`. Test in Task 6.
5. **Progress that goes backwards or is nonsense** (a re-run starting over, `NaN`, `1.7`): finite values are clamped to 0..1 and shown as they are, even when lower (a bar must never lie); the ETA baseline restarts when progress drops; non-finite values are refused with 400. Test in Task 1 and Task 2.

---

### Task 1: Render records (pure)

**Files:**
- Create: `src/core/renders.ts`
- Test: `test/core/renders.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type RenderState = "running" | "done" | "failed";
  export interface RenderRecord {
    id: string; film: string; filmId: string | null; label: string; expected: string;
    startedAt: string; updatedAt: string; progress: number | null; etaSec: number | null;
    firstProgress: { at: string; value: number } | null; reported: boolean;
    state: RenderState; endedAt: string | null; error: string | null; version: string | null;
  }
  export interface RendersFile { renders: RenderRecord[] }
  export interface RenderReport { progress?: number; etaSec?: number; state?: "running" | "failed"; error?: string }
  export const STALL_MS = 600_000, REPORTED_FAIL_MS = 7_200_000, SILENT_FAIL_MS = 21_600_000,
    KEEP_ENDED_MS = 86_400_000, RENDERS_MAX = 50, ETA_MIN_MS = 20_000, BROADCAST_MS = 500;
  export function startRender(f: RendersFile, input: { id: string; film: string; filmId: string | null; label: string; versions: readonly string[] }, now: Date): RenderRecord;
  export function reportRender(f: RendersFile, id: string, report: RenderReport, now: Date): { record: RenderRecord; changed: boolean } | null;
  export function landCut(f: RendersFile, film: { id: string; name: string }, version: string, renderId: string | undefined, now: Date): RenderRecord | null;
  export function sweep(f: RendersFile, now: Date): RenderRecord[]; // the records it failed
  export function renderLook(r: RenderRecord, now: number): { kind: "running" | "silent" | "stalled" | "done" | "failed"; minutes: number };
  export function matchesFilm(r: RenderRecord, film: { id: string; name: string }): boolean;
  ```
  `film` is what the agent gave (id or name). `matchesFilm` is true when `filmId === film.id`, or `filmId` is null and `film` equals the film's id, its name, or `slugify(name)` (`src/core/ids.ts` / wherever `slugify` lives).

- [ ] **Step 1: Write the failing tests**

```ts
const t0 = new Date("2026-12-02T10:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

test("expected is the film's next version, counting renders already running", () => {
  const f: RendersFile = { renders: [] };
  expect(startRender(f, { id: "a", film: "f1", filmId: "f1", label: "title up", versions: ["v1", "v12"] }, t0).expected).toBe("v13");
  expect(startRender(f, { id: "b", film: "f1", filmId: "f1", label: "call sound", versions: ["v1", "v12"] }, t0).expected).toBe("v14");
  expect(startRender(f, { id: "c", film: "New film", filmId: null, label: "first", versions: [] }, t0).expected).toBe("v1");
});

test("a cut with no render id ends the film's oldest running render; the other keeps its expected", () => {
  // start a (v13) then b (v14) on f1
  expect(landCut(f, { id: "f1", name: "App Store" }, "v13", undefined, at(60_000))?.id).toBe("a");
  expect(f.renders.find((r) => r.id === "a")).toMatchObject({ state: "done", version: "v13" });
  expect(f.renders.find((r) => r.id === "b")).toMatchObject({ state: "running", expected: "v14" });
});

test("a cut with a render id ends that one; a film's first cut ends the record named after it and sets filmId", () => {
  expect(landCut(f, { id: "new-film", name: "New film" }, "v1", undefined, at(1))).toMatchObject({ id: "c", filmId: "new-film", state: "done" });
});

test("a report on an ended render changes nothing", () => {
  expect(reportRender(f, "a", { progress: 0.5 }, at(2))).toMatchObject({ changed: false });
  expect(reportRender(f, "zz", { progress: 0.5 }, at(2))).toBeNull();
});

test("ETA comes from progress only after 20 s of movement, and restarts when progress drops", () => {
  reportRender(f, "b", { progress: 0.1 }, at(0));
  expect(reportRender(f, "b", { progress: 0.2 }, at(10_000))!.record.etaSec).toBeNull();
  expect(reportRender(f, "b", { progress: 0.3 }, at(20_000))!.record.etaSec).toBe(70); // 0.2 in 20 s → 0.7 left
  expect(reportRender(f, "b", { progress: 0.05 }, at(25_000))!.record).toMatchObject({ progress: 0.05, etaSec: null });
  expect(reportRender(f, "b", { progress: 1.7 }, at(26_000))!.record.progress).toBe(1);
  expect(reportRender(f, "b", { progress: 0.4, etaSec: 30 }, at(27_000))!.record.etaSec).toBe(30); // a given ETA wins
});

test("stalled after 10 min, failed after 2 h, for a render that reported progress", () => {
  expect(renderLook(rec, at(11 * 60_000).getTime())).toEqual({ kind: "stalled", minutes: 11 });
  expect(sweep(f, at(2 * 3_600_000 + 1)).map((r) => r.error)).toEqual(["No word from the render for 2 hours"]);
});

test("a render that never reported progress is never stalled, and fails after 6 h", () => {
  expect(renderLook(silent, at(3 * 3_600_000).getTime())).toEqual({ kind: "silent", minutes: 180 });
  expect(sweep(f, at(6 * 3_600_000 + 1)).map((r) => r.error)).toEqual(["No word from the render for 6 hours"]);
});

test("a failed report ends the record with its error", () => {
  expect(reportRender(f, "b", { state: "failed", error: "ffmpeg exited 1" }, at(5))!.record).toMatchObject({ state: "failed", error: "ffmpeg exited 1" });
});

test("ended records go a day after they end; at most 50 are kept, oldest ended first", () => { /* 60 records → 50 left, all running ones kept */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/core/renders.test.ts`
Expected: FAIL, `Cannot find module '../../src/core/renders.js'`.

- [ ] **Step 3: Implement `src/core/renders.ts`**

`expected` = `v${highest n in versions + 1 + running records of that film}`. `reportRender` refuses nothing itself (the route validates); it clamps `progress` to 0..1, sets `reported` once any progress arrives, sets `firstProgress` on the first value and again whenever progress drops, and works out `etaSec = round((1 - p) * elapsed / (p - p0))` once `elapsed >= ETA_MIN_MS` and `p > p0`, unless the report gives `etaSec`. `state: "failed"` ends it (`endedAt`, `error` or "The render failed"). `sweep` fails timed-out running records by `updatedAt`, then prunes. `renderLook` minutes are whole minutes since `updatedAt` (stalled) or `startedAt` (silent, running).

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run test/core/renders.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/renders.ts test/core/renders.test.ts
git commit -m "feat(renders): render records, forecast versions, stall and ETA rules (§43.2)"
```

---

### Task 2: The render board, its routes, and ending a render with its cut

**Files:**
- Create: `src/server/renders.ts`
- Modify: `src/server/app.ts` (`AppOptions`, `createApp`, `VersionBody` at :169, `POST /api/versions` at :1418, the SSE route at :2534), `src/server/index.ts` or wherever `startServer` builds `createApp` (close the board on shutdown)
- Test: `test/server/renders.test.ts`

**Interfaces:**
- Consumes: Task 1's functions and types.
- Produces:
  ```ts
  export class RenderBoard {
    constructor(store: Store, opts?: { now?: () => number; sweepEveryMs?: number }); // loads renders.json, sweeps on a timer (unref'd)
    list(): RenderRecord[];
    start(input: { film: string; label: string }): Promise<RenderRecord>;      // resolves filmId and versions from project.json
    report(id: string, r: RenderReport): Promise<RenderRecord | null>;        // null: unknown id
    landed(film: { id: string; name: string }, version: string, renderId?: string): Promise<void>;
    close(): void;
  }
  ```
  Emits `store.emit("renders", { renders: RenderRecord[] })`: at once on start, end and fail; progress at most once per `BROADCAST_MS` per record, with one trailing send so the last value always reaches the desk. Saves `join(store.dir, "renders.json")` (write to a temp name, then rename) on start, end, fail, sweep, and at most every 5 s for progress. It is not in `FILES`, so it sends no `change` event and is never watched. A missing or unreadable file starts empty with a console warning.
  Routes:
  - `GET /api/renders` → `{ renders }`.
  - `POST /api/renders` `{ film, label }` → 201 `{ id, expected, reportUrl, header: { "x-rushes-project": <project id> } }`; `reportUrl` uses `127.0.0.1` and the port the request came in on.
  - `POST /api/renders/:id` `{ progress?, etaSec?, state?: "running" | "failed", error? }` (`progress` and `etaSec` finite numbers, `error` up to 200 characters) → 200 `{ render }`, 404 for an unknown id, 400 without the `x-rushes-project` header.
  - `VersionBody` gains `render: z.string().max(40).optional()`; after `addVersion` succeeds, `POST /api/versions` calls `renders.landed({ id, name }, version.id, b.render)`. A board failure is logged, never fails the cut.
  - The SSE route relays `renders` like `agent`.

- [ ] **Step 1: Write the failing tests** (in-process `createApp(store, { renders: new RenderBoard(store, { now }) })`, as `test/server/live.test.ts` builds its app)

```ts
test("starting a render returns its id, forecast and where to report", async () => {
  const r = await post("/api/renders", { film: "f1", label: "title up" });
  expect(r.status).toBe(201);
  expect(await r.json()).toMatchObject({ expected: "v2", reportUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/api\/renders\/[\w-]+$/), header: { "x-rushes-project": projectId } });
});
test("a report needs the project header, an unknown id is 404, nonsense progress is 400", async () => { /* 400, 404, 400 for { progress: "NaN" } and Infinity */ });
test("a late report after the cut landed answers 200 and changes nothing", async () => { /* start, add version with render id, report 0.9 → 200, state stays done */ });
test("registering a cut with the render id ends that render as done with the cut's version", async () => { /* render: id → { state: "done", version: "v2" } */ });
test("a label over 48 characters is refused", async () => { /* 400 */ });
test("progress reaches the event stream at most twice a second, the last value always", async () => { /* 10 reports in 100 ms → 2 events, the second with the last progress */ });
test("records survive a restart: a new board on the same store lists them and takes reports", async () => { /* start, close, new RenderBoard(store) → list has it; report → 200 */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/server/renders.test.ts`
Expected: FAIL, module or route missing (404 on `/api/renders`).

- [ ] **Step 3: Implement `src/server/renders.ts` and wire the routes**

Ids from `newId("r")` (`src/core/ids.ts`). `start` reads `project.json`, finds the film with `chooseFilm` (an unknown film is a new film: `filmId` null, `versions` empty). The header check is on the two `/api/renders/:id`-style write routes only; the global middleware at :704 already refuses a wrong id.

- [ ] **Step 4: Run the tests, and the server suite**

Run: `npx vitest run test/server/renders.test.ts test/server/app.test.ts test/server/live.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/renders.ts src/server/app.ts test/server/renders.test.ts
git commit -m "feat(renders): the render board, /api/renders routes, cuts end their render (§43.2, §43.3)"
```

---

### Task 3: The `rushes_render` tool and what the agent is told

**Files:**
- Modify: `src/mcp/tools.ts` (new tool after `rushes_set_live` at :255; `rushes_add_version` gains `render`; both descriptions), `src/core/agentActivity.ts` (`AGENT_LINES`), `skills/rushes/SKILL.md`
- Test: `test/mcp/tools.test.ts`, `test/core/agentActivity.test.ts`

**Interfaces:**
- Consumes: Task 2's routes.
- Produces: tool `rushes_render` with `{ project, film: filmArg, label (LABEL_MAX, same refine as add_version), id?, progress?, etaSec?, state?: "running" | "failed", error? }`. Without `id`: `POST /api/renders`, returns its body. With `id`: `POST /api/renders/<id>` with the header. `rushes_add_version` input gains `render: z.string().optional().describe("The id rushes_render gave for this render: ends its row in the Rendering chip.")`.

- [ ] **Step 1: Write the failing tests**

```ts
test("rushes_render starts a render and reports on it", async () => {
  const started = await call("rushes_render", { project, film: "f1", label: "title up" });
  expect(started).toMatchObject({ id: expect.any(String), expected: "v2", reportUrl: expect.any(String) });
  expect(await call("rushes_render", { project, film: "f1", label: "title up", id: started.id, progress: 0.5 })).toMatchObject({ render: { progress: 0.5 } });
});
test("AGENT_LINES tells the agent to call rushes_render before a render", () => {
  expect(AGENT_LINES).toContain("Before a render, call rushes_render with the film and a short label. Give the render tool reportUrl if it takes one. When the render fails, report it failed. Register the cut with its render id.");
});
test("the tool descriptions name rushes_render", () => { /* rushes_set_live and rushes_add_version descriptions match /rushes_render/ */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/mcp/tools.test.ts test/core/agentActivity.test.ts`
Expected: FAIL, unknown tool `rushes_render`.

- [ ] **Step 3: Implement**

Description of `rushes_render`: what it is for (the user's Rendering chip), cuts only ("not other sizes exported alone, sound mixes, stills or takes"), same machine only ("a render on another machine can't report: don't call this for one"), the reportUrl and header for a render script, report failures, pass the id to `rushes_add_version`. The skill gains the same line as `AGENT_LINES` in its render section.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run test/mcp test/core/agentActivity.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools.ts src/core/agentActivity.ts skills/rushes/SKILL.md test/mcp/tools.test.ts test/core/agentActivity.test.ts
git commit -m "feat(renders): rushes_render tool; the agent reports its renders (§43.3)"
```

---

### Task 4: The desk hears renders

**Files:**
- Modify: `web/src/live.ts` (`RELAYED` at :16, `LiveHandlers`), `web/src/useRushes.ts` (state, handler, load on start/open/resync, return value)
- Create: `web/src/renders.ts`
- Test: `test/web/renders.test.ts`, `test/web/live.test.ts` (relay names)

**Interfaces:**
- Consumes: `RenderRecord`, `renderLook` from `src/core/renders.ts`.
- Produces:
  ```ts
  // web/src/renders.ts
  export const RENDERED_KEEP_MS = 600_000;
  export function chipLook(renders: readonly RenderRecord[], now: number, failedSeenAt: number | null):
    { tone: "busy" | "done" | "over"; text: string; count: number } | null;
  export function rowText(r: RenderRecord, now: number): { version: string; status: string; pct: number | null };
  export function rendersForFilm(renders: readonly RenderRecord[], film: { id: string; name: string }): RenderRecord | null; // newest running, by matchesFilm
  // useRushes() also returns: renders: RenderRecord[]
  ```
  `chipLook`: any running → busy, "Rendering" or "Rendering N". Else a failure not yet seen (it ended after `failedSeenAt`, or `failedSeenAt` is null) → over, "Render failed", whatever its age. Else the newest end, when within 10 minutes → done "Rendered" if it was done, over "Render failed" if it failed. Else null.
  `rowText.status`: running with progress → "about N min left" / "about 1 min left" / "under a minute left" from `etaSec`, "" when null; silent → "rendering · N min"; stalled → "no word for N min"; failed → the error; done → "✓ ready · N min ago" ("just now" under a minute). `version` is `version ?? expected`.

- [ ] **Step 1: Write the failing tests**

```ts
test("the chip is blue while anything runs, and counts", () => {
  expect(chipLook([running("a"), running("b")], now, null)).toEqual({ tone: "busy", text: "Rendering 2", count: 2 });
  expect(chipLook([running("a")], now, null)?.text).toBe("Rendering");
});
test("green for 10 minutes after the last render ends, then gone", () => {
  expect(chipLook([done("a", now - 9 * 60_000)], now, null)?.tone).toBe("done");
  expect(chipLook([done("a", now - 11 * 60_000)], now, null)).toBeNull();
});
test("red until the drop-down is opened, then the 10-minute rule", () => {
  expect(chipLook([failed("a", now - 30 * 60_000)], now, null)?.text).toBe("Render failed");
  expect(chipLook([failed("a", now - 30 * 60_000)], now, now - 1)).toBeNull();
});
test("rows say what each render is doing", () => {
  expect(rowText({ ...running("a"), progress: 0.68, etaSec: 70, expected: "v13" }, now)).toEqual({ version: "v13", status: "about 1 min left", pct: 68 });
  expect(rowText(silentFor(3), now).status).toBe("rendering · 3 min");
  expect(rowText(stalledFor(12), now).status).toBe("no word for 12 min");
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/web/renders.test.ts test/web/live.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `web/src/renders.ts`, add `"renders"` to `RELAYED` and a `renders(data)` handler that sets the list, and fetch `GET /api/renders` wherever `loadAgent()` runs (a 404 from an older server means none).

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run test/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/renders.ts web/src/live.ts web/src/useRushes.ts test/web/renders.test.ts test/web/live.test.ts
git commit -m "feat(renders): the desk hears renders over the event stream (§43.4)"
```

---

### Task 5: The Rendering chip

**Files:**
- Create: `web/src/ui/agent/RenderChip.tsx`
- Modify: `web/src/ui/App.tsx` (beside `<AgentChip` at :960), `web/src/desk.css`
- Test: `e2e/renders.spec.ts`

**Interfaces:**
- Consumes: `chipLook`, `rowText` (Task 4); `useRushes().renders`; App's `switchFilm(id)` (:391) and `pickCut(id)`.
- Produces: `RenderChip({ renders, films: { id: string; name: string }[], onOpen(film: string, version: string): void })`. Rendered in the `agent` slot as `<><RenderChip … /><AgentChip … /></>`.

Looks like `AgentChip` (`.agentchip` tones, `Icon name="spin"` while busy, a tick when done). A minute's tick re-renders it, as `AgentChip` does. Opening the drop-down records `failedSeenAt = Date.now()`, kept in `localStorage` under `rushes-renders-seen-<project id>` (every read and write in try/catch; without storage it lasts for the tab), so a reload doesn't turn an old failure red again. The drop-down uses the existing menu look (as `VersionMenu`): one row per record, newest first: film name, version, label, then a `role="progressbar"` bar with `aria-valuenow` and the percentage while running with progress, else the status text; done rows carry an Open button calling `onOpen(filmId, version)`, which App turns into `switchFilm` then `pickCut`. Escape and an outside click close it (`useDismiss`).

- [ ] **Step 1: Write the failing e2e tests** (post to `/api/renders` from the test, as other specs drive the API)

```ts
test("the chip shows Rendering with a bar, Rendered when the cut lands, and Open goes to it", async ({ page, rushes }) => {
  const { id } = await rushes.post("/api/renders", { film: "f1", label: "title up" });
  await rushes.post(`/api/renders/${id}`, { progress: 0.68 }, { "x-rushes-project": rushes.projectId });
  await expect(page.locator(".renderchip")).toContainText("Rendering");
  await page.locator(".renderchip button").click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "68");
  await rushes.addVersion("f1", { render: id });
  await expect(page.locator(".renderchip")).toContainText("Rendered");
  await page.getByRole("button", { name: "Open" }).click();
  // then assert the Cut button shows v2, the way e2e/versions.spec.ts checks the cut on screen
});
test("a failed render turns the chip red, and the drop-down shows its error", async ({ page, rushes }) => {
  /* report { state: "failed", error: "ffmpeg exited 1" } → chip "Render failed"; open → row text "ffmpeg exited 1";
     reload → still "Render failed" (ended under 10 min ago) and the seen time survived (localStorage has the key) */
});
test("two renders show Rendering 2 and no proxy job ever shows in the chip", async ({ page, rushes }) => { /* with Always make proxies on, add a cut: chip absent */ });
```

- [ ] **Step 2: Run them and see them fail**

Run: `npm run test:e2e -- e2e/renders.spec.ts`
Expected: FAIL, `.renderchip` not found.

- [ ] **Step 3: Implement the chip, its CSS and App wiring**

- [ ] **Step 4: Run the tests in both browsers**

Run: `npm run test:e2e -- e2e/renders.spec.ts e2e/agent.spec.ts`
Expected: PASS in Chromium and WebKit.

- [ ] **Step 5: Commit**

```bash
git add web/src/ui/agent/RenderChip.tsx web/src/ui/App.tsx web/src/desk.css e2e/renders.spec.ts
git commit -m "feat(renders): Rendering chip with a drop-down of renders (§43.4)"
```

---

### Task 6: The bridge mutes the page and counts what failed to load

**Files:**
- Modify: `src/server/live.ts`
- Test: `test/server/live.test.ts`, `e2e/fixtures/` (a Live page with a missing image and a missing stylesheet)

**Interfaces:**
- Produces: `withLiveBridge(html)` now puts the bridge straight after the opening `<head …>` tag (else after `<html …>`, else at the start). New message from the page: `{ rushes: "live-missing", count: number }`.

Bridge additions: a capture-phase `error` listener on `window` counting targets that are `IMG`, `VIDEO`, `SOURCE` inside a `VIDEO`, `SCRIPT`, or `LINK` with `rel` containing `stylesheet`; `document.fonts` `loadingerror` adds `fontfaces.length`. Audio is not counted. After `live-ready`, a 1.5 s timer restarted by each failure posts the count when it is above 0; a later rise posts again. Muting: every `audio` and `video` muted on a capture-phase `play` and `loadstart` and once at ready; `window.AudioContext` (and `webkitAudioContext`) replaced by a subclass that suspends itself when made and whose `resume()` resolves without resuming.

- [ ] **Step 1: Write the failing tests**

```ts
test("the bridge goes at the start of <head>, so a stylesheet's failure is heard", () => {
  expect(withLiveBridge("<html><head><link rel=stylesheet href=x.css></head><body></body></html>")).toMatch(/^<html><head><script data-rushes-live>/);
  expect(withLiveBridge("<p>no head</p>")).toMatch(/^<script data-rushes-live>/);
});
```
and in `e2e/live-final.spec.ts`: `test("a Live page with a missing image falls back to the last render", …)` asserting the message "Live couldn't load 1 file, showing the last render" and no `.liveframe` visible (lands with Task 7's fallback; write it here, expect it to pass after Task 7).

- [ ] **Step 2: Run and see the unit test fail**

Run: `npx vitest run test/server/live.test.ts`
Expected: FAIL, bridge still before `</body>`.

- [ ] **Step 3: Implement the bridge changes**

- [ ] **Step 4: Run the unit tests**

Run: `npx vitest run test/server/live.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/live.ts test/server/live.test.ts e2e/fixtures e2e/live-final.spec.ts
git commit -m "feat(live): bridge mutes the page and counts files that failed to load (§43.6)"
```

---

### Task 7: Live without a button

**Files:**
- Modify: `web/src/ui/Picture.tsx` (:153-162, :574, :817, :942, :984-987, :1011), `web/src/ui/desk/ToolStrip.tsx` (drop `live` prop, :20-21, :75-90), `web/src/ui/desk/LiveFrame.tsx` (`onProblem` becomes `onFallback`), `web/src/agent.ts`, `web/src/ui/agent/useNewCut.ts`, `web/src/ui/App.tsx` (:388), `web/src/desk.css` (:627)
- Delete: `web/src/liveTip.ts`, `test/web/live-tip.test.ts`
- Test: `test/web/agent.test.ts`, `e2e/live-final.spec.ts`

**Interfaces:**
- Consumes: `rendersForFilm` (Task 4), `live-missing` (Task 6).
- Produces:
  ```ts
  // web/src/agent.ts
  export function liveArrival(prevAt: string | null, at: string | null, newestAddedAt: string | null): boolean; // at changed, and is newer than the newest cut
  export function liveFallbackText(why: { kind: "error" } | { kind: "unseekable" } | { kind: "missing"; count: number }): string;
  export function grabRefusal(rendering: string | null): string; // "Grab works on renders: v13 is rendering" | "Grab works on renders once the next cut lands"
  // useNewCut.ts
  export function useNewLive(p: { film: string | null; at: string | null; newest: { id: string; addedAt: string } | null; shown: string | null | undefined; busy: boolean; select(id: string): void; toast: NewCut["toast"] }): string | null; // the cut for the Cut menu's dot
  // LiveFrame: onFallback(why: Parameters<typeof liveFallbackText>[0]): void
  ```
  `useNewLive` uses `cutAction(newest.id, shown, busy)` with the text "Live: the page's newest edit"; first load never acts (as `stepCuts`). A different film on screen: nothing.
  Picture: `showLive = liveAhead && liveOffered && !comparing && fallback === null`. `fallback` resets when `liveDraft.at` or `newest.id` changes. The message line under `.msg` shows `liveFallbackText(fallback)`. The corner label reads `" · Live preview"` plus `` ` · ${expected} rendering ${pct}%` `` when `rendersForFilm` gives a running render with progress (just `` ` · ${expected} rendering` `` without progress).

- [ ] **Step 1: Write the failing tests**

```ts
test("liveArrival: a new at newer than the newest cut arrives; the same at, or an older one, doesn't", () => {
  expect(liveArrival("2026-12-02T10:00:00Z", "2026-12-02T10:05:00Z", "2026-12-02T09:00:00Z")).toBe(true);
  expect(liveArrival("2026-12-02T10:05:00Z", "2026-12-02T10:05:00Z", "2026-12-02T09:00:00Z")).toBe(false);
  expect(liveArrival(null, "2026-12-02T10:05:00Z", "2026-12-02T11:00:00Z")).toBe(false);
});
test("fallback and grab words", () => {
  expect(liveFallbackText({ kind: "missing", count: 3 })).toBe("Live couldn't load 3 files, showing the last render");
  expect(liveFallbackText({ kind: "missing", count: 1 })).toBe("Live couldn't load 1 file, showing the last render");
  expect(liveFallbackText({ kind: "error" })).toBe("Live hit an error, showing the last render");
  expect(liveFallbackText({ kind: "unseekable" })).toBe("Live can't follow the playhead on this page, showing the last render");
  expect(grabRefusal("v13")).toBe("Grab works on renders: v13 is rendering");
  expect(grabRefusal(null)).toBe("Grab works on renders once the next cut lands");
});
```
`e2e/live-final.spec.ts`: rewrite the two toggle tests as:
- "Live comes on by itself with no button, and goes when the cut lands" (no `button[name="Live preview"]`; `.tcover` has "Live preview"; add a cut → gone).
- "a new Live edit on an older cut switches to the newest cut and shows Live" (on v1 of a two-cut film, set live → v2 shown, toast "Live: the page's newest edit").
- "while playing, a new Live edit is offered with Show" (toast with Show; Cut menu dot).
- "the corner label carries the render's progress" ("Live preview · v3 rendering 68%").
- "a page that can't seek falls back" and "a page that throws falls back" with their lines.
- "grab on Live says why" (toast "Grab works on renders: v3 is rendering").
- Task 6's missing-image test.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run test/web/agent.test.ts && npm run test:e2e -- e2e/live-final.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement; delete `liveTip.ts`, its test, the toggle and its CSS rule**

- [ ] **Step 4: Run the whole suite**

Run: `npm run typecheck && npx vitest run && npm run test:e2e`
Expected: PASS, both browsers.

- [ ] **Step 5: Commit**

```bash
git add -A web/src test/web e2e
git commit -m "feat(live): no Live button: Live follows the page by itself and falls back to the last render (§43.1)"
```

---

### Task 8: Docs and version

**Files:**
- Modify: `README.md` (Live paragraph at :82; a Rendering chip paragraph), `docs/specs/2026-12-01-rushes-live-and-final.md` (§42.3's toggle line points to §43), `package.json`, `package-lock.json` (2 places), `src/version.ts`, `.claude-plugin/plugin.json`, `test/package.test.ts`
- Test: `test/package.test.ts`, the `test/docs-*.test.ts` style if one covers the README's Live paragraph

- [ ] **Step 1:** Update `test/package.test.ts` to expect `0.24.0`; run `npx vitest run test/package.test.ts`, expect FAIL.
- [ ] **Step 2:** Bump the five places to `0.24.0`; rewrite the README's Live paragraph without the toggle (comes on by itself, falls back with a line, mutes the page) and add the chip; point §42.3 at §43.
- [ ] **Step 3:** Run `npm run typecheck && npx vitest run`; expect PASS.
- [ ] **Step 4: Commit**

```bash
git add README.md docs/specs/2026-12-01-rushes-live-and-final.md package.json package-lock.json src/version.ts .claude-plugin/plugin.json test/package.test.ts
git commit -m "chore: 0.24.0"
```

Release (push, CI, tag, npm publish) is a separate ask of Red's, by the usual flow.

---

### Task 9: render.mjs reports progress (Video Production)

**Files:**
- Modify: `~/Documents/Projects/Video Production/tools/html-render/render.mjs`, `tools/html-render/README.md`, `lessons-learned/RULES.md` (RULE 171)

**Interfaces:**
- Consumes: Task 2's report route.
- Produces: `--progress-url <url> --progress-header <value>`. Every 2 s while frames render, POST `{ progress: done / total * 0.95 }`; once ffmpeg starts, `0.95`; on any failure (a thrown error, ffmpeg's non-zero exit) POST `{ state: "failed", error }` before exiting; nothing on success. A POST that fails is ignored (never fails the render). Header sent as `x-rushes-project: <value>`.

- [ ] **Step 1:** Run against a local Rushes desk with a two-second test page: `node tools/html-render/render.mjs --page /tmp/t.html --duration 4 --out /tmp/t.mp4 --progress-url <reportUrl> --progress-header <id>`; with the flags not yet parsed, expect the record to stay at no progress (`GET /api/renders`).
- [ ] **Step 2:** Implement the flags.
- [ ] **Step 3:** Re-run; expect `GET /api/renders` to show progress rising to 0.95 during the run, and a failed record when `--page` points at a page that throws on `--ready` timeout.
- [ ] **Step 4:** README: a "Reporting to Rushes" section with the command. RULE 171: "Before a review render, call rushes_render and pass its reportUrl to render.mjs as --progress-url". Offer the same line for the house rules of Red's other projects through `rushes_suggest_rule` for Red to accept (the agent can only offer a rule).
- [ ] **Step 5: Commit** (in `~/Documents/Projects`, Video Production's repo)

```bash
git add "Video Production/tools/html-render/render.mjs" "Video Production/tools/html-render/README.md" "Video Production/lessons-learned/RULES.md"
git commit -m "feat(html-render): --progress-url reports render progress to Rushes"
```
