# Rushes §44: the Booth. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Booth tab in Review where Red records voiceover takes against the silent cut from a prompter, and each take lands in Voice already lined up with the picture.

**Architecture:** The pure parts (prompter position, line stepping, WAV encoding, the sync trim) live in `web/src/booth.ts` and are unit tested. The recorder (`web/src/audio/boothRecorder.ts`) wraps getUserMedia and an AudioWorklet. `web/src/ui/Booth.tsx` is the tab: picture, prompter, divider, tray and mic menu, styled from the desk tokens in `web/src/booth.css`. The server gains `POST /api/booth/takes`, which writes the WAV and registers it as a voice read in the "Booth" round through `addVariant`.

**Tech Stack:** TypeScript, Hono, zod, Preact, Vitest, Playwright.

**Spec:** `docs/specs/2026-12-05-rushes-booth.md` (§44). Mockup: `docs/specs/2026-12-04-rushes-booth-mockup.html`.

## Global Constraints

- Divider split 0.3 to 0.7, default 0.5; pace 0.60 to 1.60 in steps of 0.05; count-in 3, 2 or 0 s, default 3.
- Recording from a line starts 2 s before its `start`.
- Wheel: steps of 40 px, at most one line per 180 ms; a gap over 400 ms resets the sum. Mid-line threshold 20%.
- Take files: `audio/voiceover/booth/<film-slug>-take-<n>.wav`, mono 24-bit PCM, padded with silence to film time 0.
- Upload cap 256 MB; lane "Booth" (id `booth`), name "Take N", `madeFor[film] = version`.
- Remembered per project in localStorage `rushes.booth.<project>`: split, pic, mode, pace, countIn, deviceId.
- The desk's copy rules: plain words, full sentences in toasts, no jargon ("microphone", not "input device").

## Review Focus

- A microphone that is unplugged mid-take: the take stops, is kept if longer than 1 s, and a toast says the mic went away. (Task 3)
- The tab left while recording (switching tab or film): the take stops and is kept, never lost silently. (Task 4)
- No access given to the microphone: the record button explains how to allow it rather than doing nothing. (Task 4)
- A film with no script: the prompter says so and recording still works. (Task 4)
- A WAV body that isn't a WAV, or a version that isn't the film's: the server refuses with 400/404 and writes nothing. (Task 2)

---

### Task 1: The Booth's pure logic

**Files:** Create `web/src/booth.ts`; Test `test/web/booth.test.ts`

**Interfaces — produces:**
- `type Line = { start: number; end: number; text: string; words: number }`
- `linesFrom(sections: { start: number; end: number; current: string }[]): Line[]`
- `followPos(lines: Line[], t: number): number` — fractional line index (i + share of line i).
- `pacePos(lines: Line[], wordsRead: number): number`
- `wordsAt(lines: Line[], pos: number): number`
- `stepLine(lines: Line[], wordsRead: number, dir: -1 | 1): number` — new wordsRead at a line start, per the 20% rule.
- `startFor(lines: Line[], line: number | null): number` — `max(0, start - 2)`, or 0.
- `wheelStepper(): (deltaY: number, deltaMode: number, now: number) => -1 | 0 | 1`
- `encodeWav(samples: Float32Array, rate: number): Uint8Array` — mono 24-bit PCM.
- `takeSamples(rec: Float32Array, rate: number, startSample: number, from: number): Float32Array` — drops samples before `startSample`, prepends `from × rate` zeros.
- `syncStartSample(o: { capturedAtCtx: number; frameCtx: number; latency: number; rate: number }): number`
- `isBluetooth(label: string): boolean`
- `clampSplit(v: number): number`, `bumpPace(p: number, d: number): number`

- [ ] Tests: `followPos` at a section's start is its index and halfway is i + 0.5 (capped at i + 0.98); `stepLine` back from 50% into line 2 → start of line 2, from 10% → start of line 1, never below 0 or past the last; `wheelStepper` gives 1 for one deltaY 100 and for ten 6 px steps 16 ms apart, 0 within 180 ms of a step; `encodeWav` writes a 44-byte header with `RIFF`, `WAVE`, 1 channel, 24 bits, and 3 bytes per sample, with 1.0 clamped to 0x7FFFFF; `takeSamples` with from 2 at 10 Hz gives 20 zeros then the samples from `startSample`; `syncStartSample` = round((frameCtx − capturedAtCtx − latency) × rate), never negative; `isBluetooth("AirPods Pro")` true, `"MacBook Pro Microphone"` false.
- [ ] Run `npx vitest run test/web/booth.test.ts`; fail; implement; pass; commit.

### Task 2: Saving a take on the server

**Files:** Modify `src/server/app.ts` (route beside `/api/grabs`); Test `test/server/booth.test.ts`

**Interfaces — produces:** `POST /api/booth/takes?video&version&from&line` with body `audio/wav` → 201 `{ lane, variant }`.

- [ ] Tests: a valid 1 s WAV for film A at v1 writes `audio/voiceover/booth/<slug>-take-1.wav` and returns a variant in lane `booth` named "Take 1" with `videos: [A]`, `madeFor: { A: "v1" }` and `meta.from`; a second post is "Take 2"; a body without RIFF/WAVE is 400 and writes nothing; an unknown version is 404.
- [ ] Implement with `c.req.arrayBuffer()`, the 256 MB cap, temp-file-and-rename, `store.update("project", …addVariant…)`, then set `madeFor`, and `log.add(variantEvent)`. Add `boothTake(video, version, from, line, wav)` to `web/src/api.ts`.
- [ ] Run `npx vitest run test/server/booth.test.ts`; pass; commit.

### Task 3: The recorder

**Files:** Create `web/src/audio/boothRecorder.ts`, `web/public/booth-worklet.js` (or an inline Blob URL module)

**Interfaces — produces:** `class BoothRecorder { open(deviceId?: string): Promise<void>; devices(): Promise<MediaDeviceInfo[]>; level(): { rms: number; peak: number }; start(): void; stop(): Float32Array; ctxTimeOfSample0: number; latency: number; rate: number; close(): void; onEnded?: () => void }`

- [ ] Constraints off as the spec says; worklet posts Float32 blocks; `start()` notes the context time of the first sample captured; the track's `ended` event calls `onEnded`.
- [ ] Verified in Task 5's browser check (a fake microphone in Chromium).

### Task 4: The Booth tab

**Files:** Create `web/src/ui/Booth.tsx`, `web/src/booth.css`; Modify `web/src/desk.ts` (DeskView "booth", review tab "booth", Shift+6), `web/src/ui/App.tsx` (REVIEW_TABS row, render, key handler skips [ ] and P on Booth, dv for booth), `web/src/ui/desk/ReviewTabs.tsx` if it maps tabs, `web/src/ui/Icon.tsx` (mic icon); Test `test/web/desk.test.ts` (deskPlace/viewForKey for booth)

- [ ] Layout per the mockup in all three views and with the picture off; divider drag, double-click, arrow keys, [ ]; prompter with Follow / My pace, click, wheel, ↑↓, Space, − and =; tray with numbered lines (click picks the start line), take lanes (play against the picture, Use = `setPick`), live recording lane; mic menu (microphones, count-in), level meter, Bluetooth and too-loud toasts; secure-context message; no-script message.
- [ ] Record: count-in, play the cut muted from `startFor`, rVFC stamp → `syncStartSample`, stop → `takeSamples` → `encodeWav` → `boothTake`; leaving the tab while recording stops and saves.
- [ ] `npm run typecheck`; `npx vitest run test/web`; commit.

### Task 5: Check it in the browser

- [ ] Run the demo project in the dev server, open Booth in Chromium with `--use-fake-device-for-media-stream`, record a take from line 2, confirm it lands in Voice › Booth with the right length and lines up; check the three views, picture off, 30/70 splits for clipped text; screenshot.
- [ ] Add an e2e spec `e2e/booth.spec.ts` that records with the fake mic and finds "Take 1" in the tray. Commit.
