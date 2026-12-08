import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, hasFfmpeg, needsH264, pickVersion, type Rushes, test, cutButton, videoReady, reviewTab, openWorkspace, openMore, workspaceTab, openReviewTab, currentFilm, pickFilm, filmButton, proxiesButton, turnProxiesOn, openProxiesTab, rangeChip, ruler, shotBlocks, toolButton, transport, pictureTrack, CUT_SOUND_LANE, CUT_SOUND_WAVE, cutSoundIn, sendButton, sentDialog, statusSend, baselineText, shownTip } from "./fixture.js";

const CLIP = fileURLToPath(new URL("./fixtures/clip.mp4", import.meta.url));
// A 1x1 transparent PNG, reused for every screenshot the library tests need on disk: its
// content never matters to these tests, only its name and that it's a valid PNG.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("Review stays locked until the project has something, then unlocks live", async ({ page, rushes }) => {
  await page.goto(rushes.url);
  // Nothing to review yet: Review is the page that asks for cut 1, with no tabs.
  await expect(workspaceTab(page, "Review")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tablist", { name: "Review" })).toHaveCount(0);
  await expect(page.getByText("Watch each cut, leave timecoded notes and lock the picture.")).toBeVisible();
  await rushes.addCut("first cut");
  // No reload: the server's change event brings the tabs, the timeline unlocked.
  await expect(reviewTab(page, "Timeline")).not.toHaveAttribute("data-locked");
  await openReviewTab(page, "Timeline");
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
});

test("a locked tab opens, explains itself and offers a prompt for your agent (locked, §19.1)", async ({ page, rushes, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);

  // 1. Click Music: it opens (never a toast), shows what it's for, and there's no note box (the notes panel keeps only its
  // list, Activity and Send).
  // A locked tab is an ordinary enabled button -- never aria-disabled -- so an unmodified click
  // works exactly like it would on any other tab.
  const musicTab = reviewTab(page, "Music");
  await musicTab.click();
  await expect(page).toHaveURL(rushes.url);
  await expect(musicTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Compare music beds against the picture and pick one.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New note" })).toHaveCount(0);
  // Locked, but still announced as such: a visually hidden "Locked" word in the accessible name.
  await expect(musicTab).toHaveAccessibleName(/Locked/);

  // 2. Click Copy prompt: it copies the ready-to-paste request to the clipboard (Chromium), or
  // at least confirms with a toast (every browser, since WebKit grants no clipboard read here).
  await page.getByRole("button", { name: "Copy prompt for your agent" }).click();
  if (browserName === "chromium") {
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toContain('rushes_add_variant (stage "music")');
  } else {
    await expect(page.getByRole("status")).toHaveText("Prompt copied");
  }

  // 3. Hover (checked via the attribute that drives the tooltip) the locked Music tab.
  await expect(musicTab).toHaveAttribute("data-tip", "Locked: ask your agent for music beds");

  // 4. Press 4, the Music key, from elsewhere: the Music locked page opens.
  await openReviewTab(page, "Timeline");
  await videoReady(page);
  await page.keyboard.press("Shift+Digit4");
  await expect(musicTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Compare music beds against the picture and pick one.")).toBeVisible();
});

test("a note at the playhead is saved and survives a reload", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (let i = 0; i < 15; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
  await page.keyboard.press("m");
  await page.keyboard.type("Logo lands a beat early.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  await expect(page.locator(".note .t")).toHaveText("00:00.50");
  await page.reload();
  await expect(page.locator(".note .nx")).toHaveText("Logo lands a beat early.");
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0]).toMatchObject({ scope: "point", t: 0.5, frame: 15, version: "v1", video: "hero", by: "user" });
});

test("In and Out make a range note, with a frame grab and a box attached", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("i");
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("o");
  await expect(rangeChip(page)).toContainText("0:01.00–0:02.00");
  await page.keyboard.press("g");
  await expect(page.locator(".comp .chipx", { hasText: "Frame 60" })).toBeVisible();
  await page.keyboard.press("r");
  const frame = (await page.locator(".overlay").boundingBox())!;
  await page.mouse.move(frame.x + frame.width * 0.25, frame.y + frame.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width * 0.75, frame.y + frame.height * 0.75, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".comp .chipx", { hasText: "Box" })).toBeVisible();
  // Finishing the box must not start playback.
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.keyboard.press("m");
  await page.keyboard.type("This scene is too fast.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note .t")).toHaveText("00:01.00–00:02.00");
  await expect(page.locator(".note img.thumb")).toBeVisible();
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  // The test clip is 30fps, so frame 60 is 00m02.00s.
  expect(notes[0]).toMatchObject({ scope: "range", t: 1, tOut: 2, grab: "screenshots/hero_v1_00m02.00s_f60.png" });
  expect(notes[0].box.x).toBeCloseTo(0.25, 1);
  expect(notes[0].box.w).toBeCloseTo(0.5, 1);
  await access(join(rushes.root, "screenshots", "hero_v1_00m02.00s_f60.png"));
});

test("a box on a vertical cut is measured against the picture, not the 16:9 frame", async ({ page, rushes }) => {
  await rushes.addVerticalCut();
  await page.goto(rushes.url);
  await videoReady(page);
  // The frame must fit itself to the 9:16 cut, not stay letterboxed inside 16:9.
  const frame = (await page.locator(".frame").boundingBox())!;
  expect(frame.width / frame.height).toBeLessThan(1);
  expect(frame.width / frame.height).toBeCloseTo(360 / 640, 1);
  await page.keyboard.press("r");
  const overlay = (await page.locator(".overlay").boundingBox())!;
  // A few pixels in from the exact corner, clear of the frame's own rounded corner.
  await page.mouse.move(overlay.x + 6, overlay.y + 6);
  await page.mouse.down();
  await page.mouse.move(overlay.x + overlay.width * 0.5, overlay.y + overlay.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("m");
  await page.keyboard.type("Box on a vertical cut.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  const close = (v: number, exp: number) => expect(Math.abs(v - exp)).toBeLessThanOrEqual(0.02);
  // Measured from where the drag started, 6 px in: a fraction of the picture, whatever size the monitor gives it (the
  // timeline's rows take a little more of the column than when this was written).
  const inX = 6 / overlay.width;
  const inY = 6 / overlay.height;
  close(notes[0].box.x, inX);
  close(notes[0].box.y, inY);
  close(notes[0].box.w, 0.5 - inX);
  close(notes[0].box.h, 0.5 - inY);
});

test("a box on a vertical cut in a frame that doesn't fit it is still measured against the picture", async ({ page, rushes }) => {
  await rushes.addVerticalCut();
  await page.goto(rushes.url);
  await videoReady(page);
  // Force the frame back to 16:9, as Safari used to leave it: the 9:16 picture is pillarboxed
  // inside a wider overlay, so the overlay and the picture are no longer the same rect.
  // (As wide as the monitor's box allows at 16:9: with the notes panel at 360 px the box is wider than 16:9 at 1440×900.)
  await page.addStyleTag({ content: ".framebox .frame{width:min(100cqw, 100cqh * 16 / 9)!important;aspect-ratio:16/9!important}" });
  const overlay = (await page.locator(".overlay").boundingBox())!;
  expect(overlay.width / overlay.height).toBeCloseTo(16 / 9, 1);
  // The picture's rect follows the overlay's new size a frame later (ResizeObserver): wait until
  // it's centred in the wider overlay, not still where the fitted frame had it.
  await expect.poll(async () => {
    const p = (await page.locator(".pic").boundingBox())!;
    return Math.abs(p.x + p.width / 2 - (overlay.x + overlay.width / 2)) < 1 && Math.abs(p.height - overlay.height) < 1;
  }).toBe(true);
  const pic = (await page.locator(".pic").boundingBox())!;
  expect(pic.width / pic.height).toBeCloseTo(360 / 640, 1);
  expect(pic.x).toBeGreaterThan(overlay.x + 100);

  // The same drag as above, on the picture: from just inside its top-left corner to its centre.
  await page.keyboard.press("r");
  await page.mouse.move(pic.x + 1, pic.y + 1);
  await page.mouse.down();
  await page.mouse.move(pic.x + pic.width * 0.5, pic.y + pic.height * 0.5, { steps: 4 });
  await page.mouse.up();
  // The pending box is drawn inside the picture's rect.
  const bx = (await page.locator(".pic .bx").boundingBox())!;
  expect(bx.x).toBeGreaterThanOrEqual(pic.x - 1);
  expect(bx.y).toBeGreaterThanOrEqual(pic.y - 1);
  expect(bx.x + bx.width).toBeLessThanOrEqual(pic.x + pic.width + 1);
  expect(bx.y + bx.height).toBeLessThanOrEqual(pic.y + pic.height + 1);
  expect(bx.width).toBeCloseTo(pic.width * 0.5, -1);

  await page.keyboard.press("m");
  await page.keyboard.type("Box on a pillarboxed vertical cut.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  const close = (v: number, exp: number) => expect(Math.abs(v - exp)).toBeLessThanOrEqual(0.02);
  close(notes[0].box.x, 0);
  close(notes[0].box.y, 0);
  close(notes[0].box.w, 0.5);
  close(notes[0].box.h, 0.5);
});

test("a new cut mid-review waits for a click instead of dropping pending marks", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("i");
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("o");
  await page.keyboard.press("r");
  const frame = (await page.locator(".overlay").boundingBox())!;
  await page.mouse.move(frame.x + frame.width * 0.25, frame.y + frame.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width * 0.75, frame.y + frame.height * 0.75, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".comp .chipx", { hasText: "Box" })).toBeVisible();
  await page.getByLabel("New note").fill("Still deciding what this is about.");
  await rushes.addCut("tighter cut");
  await expect(cutButton(page)).toHaveAccessibleDescription("v2 is ready");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  // The marks made before the cut arrived are all still there.
  await expect(rangeChip(page)).toContainText("0:01.00–0:02.00");
  await expect(page.locator(".comp .chipx", { hasText: "Box" })).toBeVisible();
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(2, 2);
  // A second cut while still holding: the Cut button's dot names the newest one.
  await rushes.addCut("tighter still");
  await expect(cutButton(page)).toHaveAccessibleDescription("v3 is ready");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  await page.getByLabel("New note").press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0]).toMatchObject({ version: "v1", scope: "range", t: 1, tOut: 2 });
  expect(notes[0].box.x).toBeCloseTo(0.25, 1);
  expect(notes[0].box.w).toBeCloseTo(0.5, 1);
  // The dot stays rather than auto-switching once the pending work clears.
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  await expect(cutButton(page)).toHaveAccessibleDescription("v3 is ready");
  await expect(cutButton(page).locator(".vnewer")).toBeVisible();
  await pickVersion(page, "v3");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v3");
  await expect(cutButton(page).locator(".vnewer")).toHaveCount(0);
});

test("an agent's reply appears live, and ticking the circle marks a note done", async ({ page, rushes }) => {
  await rushes.addCut();
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Too dark." });
  await page.goto(rushes.url);
  await expect(page.locator(".note")).toHaveCount(1);
  await rushes.api("POST", "/api/replies", { replies: [{ id: note.id, reply: "Lifted the shadows.", status: "done" }] });
  await expect(page.locator(".note .nthread .ntext")).toHaveText("Lifted the shadows.");
  await expect(page.locator(".note")).toHaveClass(/done/);
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.locator(".note")).not.toHaveClass(/done/);
  const { notes } = await rushes.api("GET", "/api/notes");
  expect(notes[0].status).toBe("todo");
});

test("a note fixed in the newer cut shows where it landed and where it came from", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.5, text: "Title card too short." });
  await rushes.addCut("held title");
  await rushes.api("POST", "/api/replies", { replies: [{ id: note.id, reply: "Held 0.6 s longer.", status: "done", fixT: 2.1, fixVersion: "v2" }] });
  await page.goto(rushes.url);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await expect(page.locator(".note .t")).toHaveText("00:02.10");
  await expect(page.locator(".note .from")).toHaveText("from v1 at 0:01.50");
});

test("script edits are saved, marked as changed, and can be reverted", async ({ page, rushes }) => {
  await rushes.api("PUT", "/api/script", { sections: [{ start: 0, end: 13, current: "Your work lives on one laptop." }] });
  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Plan")).toHaveAttribute("aria-selected", "true");
  const box = page.getByLabel("Your version of s1");
  await box.fill("Your work lives on one machine.");
  await expect(page.locator(".srow")).toHaveClass(/changed/);
  await expect.poll(async () => (await rushes.api("GET", "/api/script")).script.sections[0].proposed).toBe("Your work lives on one machine.");
  await page.getByRole("button", { name: "Flag" }).click();
  await expect.poll(async () => (await rushes.api("GET", "/api/script")).script.sections[0].status).toBe("flagged");
  await page.getByRole("button", { name: "Revert" }).click();
  await expect(box).toHaveValue("Your work lives on one laptop.");
  await expect.poll(async () => (await rushes.api("GET", "/api/script")).script.sections[0].proposed).toBe(null);
});

test("Send batches this tab's open notes and shows the prompt to paste", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Too dark." });
  await page.goto(rushes.url);
  await expect(sendButton(page)).toContainText("1");
  await sendButton(page).click();
  await expect(sentDialog(page)).toContainText("picture batch b_1");
  const { batch } = await rushes.api("GET", "/api/batches/latest");
  expect(batch.noteIds).toHaveLength(1);
  await page.keyboard.press("Escape");
  // Nothing is left open to send: Send goes until something waits again.
  await expect(sendButton(page)).toHaveCount(0);
});

test("Send sends every tab's open notes, whichever tab it is pressed on", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("POST", "/api/variants", { stage: "sfx", name: "Pass A", file: "audio/sfx/a.wav" });
  await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Too dark." });
  await rushes.api("POST", "/api/notes", { stage: "sfx", video: "hero", scope: "whole", text: "Softer taps." });
  await page.goto(rushes.url);
  await videoReady(page);
  // Voice has no notes of its own (and nothing to review yet: its tab is locked), and still sends both.
  await reviewTab(page, "Voice").click();
  await expect(reviewTab(page, "Voice")).toHaveAttribute("aria-selected", "true");
  await expect(sendButton(page)).toContainText("2");
  await sendButton(page).click();
  const dialog = sentDialog(page);
  await expect(dialog).toContainText("Work through batch b_1");
  await expect(dialog).toContainText("Picture: 1 note");
  await expect(dialog).toContainText("Sound effects: 1 note");
  const { batch } = await rushes.api("GET", "/api/batches/latest");
  expect(batch).toMatchObject({ stage: null });
  expect(batch.noteIds).toHaveLength(2);
});

test.describe("without ffmpeg", () => {
  test.use({ noFfmpeg: true });

  test("a cut the browser can't play says so instead of showing a black frame", async ({ page, rushes }) => {
    await writeFile(join(rushes.root, "renders", "prores.mov"), Buffer.alloc(4096, 1));
    await rushes.api("POST", "/api/versions", { video: "Hero", file: "renders/prores.mov" });
    await page.goto(rushes.url);
    await expect(page.getByText("This file won't play in a browser. Ask your agent for an H.264 MP4 of this cut.")).toBeVisible();
    // Nothing is offered without ffmpeg (§19.5).
    await expect(page.locator(".proxybar")).toHaveCount(0);
  });

  test("Grab Frame still saves a still, from the player itself", async ({ page, rushes }) => {
    await rushes.addCut();
    await page.goto(rushes.url);
    await videoReady(page);
    for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("g");
    await expect(page.getByRole("status")).toHaveText("Saved to screenshots/hero_v1_00m01.00s_f30.png");
  });
});

test("with ffmpeg, a cut the browser can't play gets the proxy offer instead: one message, not two", async ({ page, rushes }) => {
  test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");
  await writeFile(join(rushes.root, "renders", "prores.mov"), Buffer.alloc(4096, 1));
  await rushes.api("POST", "/api/versions", { video: "Hero", file: "renders/prores.mov" });
  await page.goto(rushes.url);
  await expect(page.locator(".proxybar")).toContainText("This cut may play slowly. The browser couldn't play this file.");
  await expect(page.getByText("This file won't play in a browser", { exact: false })).toHaveCount(0);
});

test("an agent's change doesn't overwrite a line you're still typing", async ({ page, rushes }) => {
  await rushes.api("PUT", "/api/script", { sections: [{ id: "s1", start: 0, end: 13, current: "First line." }] });
  await page.goto(rushes.url);
  const box = page.getByLabel("Your version of s1");
  await box.click();
  await box.press("End");
  await page.keyboard.type(" Still typing");
  await rushes.api("PUT", "/api/script", { sections: [{ id: "s1", start: 0, end: 13, current: "The agent's new line." }] });
  await expect(baselineText(page.locator(".srow"))).toHaveAttribute("data-before", "The agent's new line.");
  await expect(box).toHaveValue("First line. Still typing");
});

test("a broken hand edit shows a banner naming the file", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await writeFile(join(rushes.root, ".rushes", "picks.json"), "{ broken");
  await expect(page.getByText("picks.json has an error", { exact: false })).toBeVisible();
});

test("a script edit still waiting to save is kept when the agent replaces the script", async ({ page, rushes }) => {
  await rushes.api("PUT", "/api/script", { sections: [{ id: "s1", start: 0, end: 13, current: "First line." }] });
  await page.goto(rushes.url);
  const box = page.getByLabel("Your version of s1");
  // The save is held until the agent's replace is in, so the order never depends on the machine's speed: on a slow CI
  // runner the 500 ms save could otherwise land before the replace, and then nothing fails (it did, on WebKit).
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/script/s1", async (route) => { await held; await route.continue(); });
  await box.fill("First line, edited.");
  // Within the save delay, the agent replaces the whole script, so the row disappears.
  await rushes.api("PUT", "/api/script", { replace: true, sections: [{ id: "s9", start: 0, end: 13, current: "Brand new script." }] });
  await expect(page.getByLabel("Your version of s1")).toHaveCount(0);
  release();
  // The pending save is flushed, and since s1 is gone it fails visibly instead of silently.
  await expect(page.getByRole("status")).toContainText("Couldn't save S1");
});

test("a note the server rejects stays in the box and says why", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const long = "x".repeat(4001);
  await page.getByLabel("New note").fill(long);
  await page.getByLabel("New note").press("Enter");
  await expect(page.getByRole("status")).toContainText("Couldn't add the note");
  await expect(page.getByLabel("New note")).toHaveValue(long);
  await expect(page.locator(".note")).toHaveCount(0);
});

test("every project has its own address and title", async ({ page, rushes }) => {
  await page.goto(rushes.url);
  await expect(page).toHaveURL(/\/p\/[a-z2-9]{8}\/$/);
  await expect(page).toHaveTitle("My Film · Rushes");
  const id = new URL(rushes.url).pathname.match(/\/p\/([a-z2-9]{8})\//)![1];
  await expect(page.locator(".pid")).toHaveText(id);
});

test("the Film menu lists each film, and each film remembers where you were", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await filmButton(page).click();
  await expect(page.getByRole("menu", { name: "Films" }).getByRole("menuitem")).toHaveText([/Hero/, /Cutdown/]);
  await page.keyboard.press("Escape");
  await expect(currentFilm(page)).toHaveText("Hero");
  for (let i = 0; i < 15; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
  await page.keyboard.press("]");
  await expect(currentFilm(page)).toHaveText("Cutdown");
  await videoReady(page);
  await expect(page.getByLabel("Timecode")).toContainText("0:00.00");
  await page.keyboard.press("[");
  await expect(currentFilm(page)).toHaveText("Hero");
  await videoReady(page);
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
});

test("a film's restored playhead is used once on return, not reapplied when you pick another version", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("hero recut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  for (let i = 0; i < 15; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
  await page.keyboard.press("]");
  await videoReady(page);
  await page.keyboard.press("[");
  await videoReady(page);
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
  // The restore point was for coming back to the film, not for every cut on it: picking
  // another version now must start at 0, not reuse 0:00.50 a second time.
  await pickVersion(page, "v1");
  await videoReady(page);
  await expect(page.getByLabel("Timecode")).toContainText("0:00.00");
});

test("switching films with a note half-typed is refused, and the note is kept", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await page.getByLabel("New note").fill("Still deciding what this is about.");
  await pickFilm(page, "Cutdown", false);
  await expect(page.getByRole("status")).toHaveText("Add or clear your note on Hero first");
  await expect(currentFilm(page)).toHaveText("Hero");
  await expect(page.getByLabel("New note")).toHaveValue("Still deciding what this is about.");
});

test("tooltips in the top bar open below their button, inside the window", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (const name of [/^More$/, /the notes panel/]) {
    const button = page.locator("header.top").getByRole("button", { name });
    await button.hover();
    const tip = await shownTip(page, (await button.getAttribute("data-tip"))!);
    const buttonBottom = (await button.boundingBox())!.y + (await button.boundingBox())!.height;
    expect(tip.side).toBe("below");
    expect(tip.top).toBeGreaterThanOrEqual(buttonBottom);
    // And it stays inside the window, 8 px clear of its edge.
    expect(tip.right).toBeLessThanOrEqual(tip.vw - 8);
    await page.mouse.move(0, 400);
  }
});

test("a locked picture opens on the locked cut", async ({ page, rushes }) => {
  const { version: v1 } = await rushes.addCut("first cut");
  await rushes.addCut("second cut");
  await rushes.api("PUT", "/api/videos/Hero/lock", { version: v1.id });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  await expect(page.locator("footer.status")).toContainText("v1 locked");
  await expect(cutButton(page)).toHaveAccessibleDescription("v2 is ready");
  await cutButton(page).click();
  await page.getByRole("button", { name: /^Unlock picture/ }).click();
  await expect.poll(async () => (await rushes.api("GET", "/api/state")).project.videos[0].lockedVersion).toBeNull();
});

test("choosing the newest cut by hand on a locked film doesn't snap back to the lock", async ({ page, rushes }) => {
  const { version: v1 } = await rushes.addCut("first cut");
  await rushes.addCut("second cut");
  await rushes.api("PUT", "/api/videos/Hero/lock", { version: v1.id });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  await pickVersion(page, "v2");
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  const { project } = await rushes.api("GET", "/api/state");
  expect(project.videos[0].lockedVersion).toBe("v1");
});

test("the lock row names the locked cut even while viewing a newer one", async ({ page, rushes }) => {
  const { version: v1 } = await rushes.addCut("first cut");
  await rushes.addCut("second cut");
  await rushes.api("PUT", "/api/videos/Hero/lock", { version: v1.id });
  await page.goto(rushes.url);
  await videoReady(page);
  await pickVersion(page, "v2");
  await videoReady(page);
  await cutButton(page).click();
  await expect(page.getByRole("button", { name: /^Unlock picture/ })).toContainText("locked at v1");
  await page.keyboard.press("Escape");
  await expect(page.locator("footer.status")).toContainText("v2 · v1 locked");
});

test("a version pin left over from peeking at a cut doesn't block the next one from following, once unlocked", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  await rushes.api("PUT", "/api/videos/Hero/lock", { version: "v1" });
  await page.goto(rushes.url);
  await videoReady(page);
  await rushes.addCut("second cut"); // v2, arrives while locked at v1
  await expect(cutButton(page)).toHaveAccessibleDescription("v2 is ready");
  await pickVersion(page, "v2"); // peek at v2 without unlocking: a version pin
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await cutButton(page).click();
  await page.getByRole("button", { name: /^Unlock picture/ }).click();
  await expect.poll(async () => (await rushes.api("GET", "/api/state")).project.videos[0].lockedVersion).toBeNull();
  await rushes.addCut("third cut"); // v3, now unlocked: the stale v2 pin must not swallow this
  await expect(cutButton(page)).toHaveAttribute("data-version", "v3");
});

test("Space on a button reached by keyboard presses it; after a mouse click it still plays (§19.8)", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const video = page.locator("video");
  const box = toolButton(page, "Box");
  // Reached by keyboard, the button owns Space.
  // (WebKit, like Safari, skips buttons on Tab unless Option is held.)
  const tab = test.info().project.name === "webkit" ? "Alt+Tab" : "Tab";
  for (let i = 0; i < 80 && !(await box.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press(tab);
  await expect(box).toBeFocused();
  await page.keyboard.press(" ");
  await expect(box).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(300);
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  // Clicked with the mouse instead, it doesn't: Space plays.
  await box.click();
  await expect(box).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press(" ");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
});

test("switching films pauses the one playing, and its playhead is remembered even mid-play", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press(" ");
  // Played for a while, however long a loaded machine takes to start: not a fixed wait.
  await expect.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);
  await page.keyboard.press("]");
  await expect(currentFilm(page)).toHaveText("Cutdown");
  await page.keyboard.press("[");
  await expect(currentFilm(page)).toHaveText("Hero");
  await videoReady(page);
  const tc = (await page.getByLabel("Timecode").textContent())!;
  const [mm, ss] = tc.split("/")[0]!.trim().split(":");
  const seconds = Number(mm) * 60 + Number(ss);
  expect(seconds).toBeGreaterThanOrEqual(0.4);
  expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
});

test("the Picture track names each shot, follows the playhead, and notes record their shot", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", {
    shots: [
      { name: "Title card", start: 0, tag: "establish" },
      { name: "Window rises in", start: 1.7, tag: "reveal" },
      { name: "Wide, cursor enters", start: 2.8 },
    ],
  });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(shotBlocks(page)).toHaveText(["01", "02", "03"]);
  for (const [i, name] of (["01 Title card", "02 Window rises in", "03 Wide, cursor enters"] as const).entries()) await expect(shotBlocks(page).nth(i)).toHaveAccessibleName(name);
  await expect(shotBlocks(page).nth(0)).toHaveAttribute("data-tip", "01 Title card · establish");
  await expect(shotBlocks(page).nth(0)).toHaveAttribute("aria-current", "true");
  await shotBlocks(page).nth(1).click();
  await expect(page.getByLabel("Timecode")).toContainText("0:01.70");
  await expect(shotBlocks(page).nth(1)).toHaveAttribute("aria-current", "true");
  // A block is reached by the keyboard too: Enter on it seeks there, and focus stays on it.
  await shotBlocks(page).nth(2).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Timecode")).toContainText("0:02.80");
  await expect(shotBlocks(page).nth(2)).toBeFocused();
  await shotBlocks(page).nth(1).click();
  await expect(shotBlocks(page).nth(1)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("m");
  await page.keyboard.type("Nice reveal here.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note .shotref")).toHaveText("Shot 02 · Window rises in");
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0].shot).toEqual({ n: 2, name: "Window rises in" });
});

test("appearance switches to light and is remembered", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const dark = await ground();
  // The box directly behind the picture is the same near-black in both modes.
  await expect(page.locator(".frame").first()).toHaveCSS("background-color", "rgb(10, 10, 10)");
  await openMore(page);
  await page.getByRole("menuitem", { name: "Appearance: Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("menuitem", { name: "Appearance: Light" })).toBeVisible(); // the menu stays open
  expect(await ground()).not.toBe(dark);
  await expect(page.locator(".frame").first()).toHaveCSS("background-color", "rgb(10, 10, 10)");
  await page.reload();
  await videoReady(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("a browser that refuses storage still opens, in dark", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await openMore(page);
  await page.getByRole("menuitem", { name: /Appearance/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light"); // for this page, though it cannot be kept
});

test("playing into the next shot never scrolls the page", async ({ page, rushes }) => {
  // A short window. §27, 5.6: the Picture track's blocks share its width, so every shot is in view and nothing scrolls.
  await page.setViewportSize({ width: 1440, height: 700 });
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", {
    shots: Array.from({ length: 12 }, (_, i) => ({ name: `Shot ${i + 1}`, start: Math.round(i * 20) / 100 })),
  });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(shotBlocks(page)).toHaveCount(12);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await transport(page).getByRole("button", { name: "Play" }).click();
  // The last shot starts at 2.2 s and stays current to the end of the cut, so the wait cannot miss it.
  await expect(shotBlocks(page).nth(11)).toHaveAttribute("aria-current", "true", { timeout: 10_000 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator("header.top")).toBeInViewport();
  await expect(shotBlocks(page).nth(11)).toBeInViewport();
  expect(await page.locator("main.body").evaluate((el) => el.scrollTop)).toBe(0);
});

test("clicking a shot that starts between frames lands a note in that shot, not the one before it", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "A", start: 0 }, { name: "B", start: 1.71 }] });
  await page.goto(rushes.url);
  await videoReady(page);
  await shotBlocks(page).nth(1).click();
  // 1.71s falls between frames at 30fps; the seek must land in B's frame, not snap back
  // to the frame before its start, which the track would still (wrongly) call A's.
  await expect(page.getByLabel("Timecode")).toContainText("0:01.73");
  await expect(shotBlocks(page).nth(1)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("m");
  await page.keyboard.type("Landed in B.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note .shotref")).toHaveText("Shot 02 · B");
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0].shot).toEqual({ n: 2, name: "B" });
});

test("a cut whose first shot starts after a lead-in gets a block at every shot, and no current shot before it", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Logo", start: 0.5 }, { name: "Hero", start: 2 }] });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(shotBlocks(page)).toHaveText(["01", "02"]);
  for (const [i, name] of (["01 Logo", "02 Hero"] as const).entries()) await expect(shotBlocks(page).nth(i)).toHaveAccessibleName(name);
  // The lead-in has no block: the first starts an eighth of the way along.
  const track = (await page.locator(".ptrack .tlane").boundingBox())!;
  const first = (await shotBlocks(page).nth(0).boundingBox())!;
  expect(first.x - track.x).toBeGreaterThan(track.width * 0.1);
  await expect(page.locator('.ptrack [aria-current="true"]')).toHaveCount(0);
  // Keys still work once the listener is bound only once: N focuses the note box, I sets In.
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Timecode")).toContainText("0:01.00");
  await expect(shotBlocks(page).nth(0)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("m");
  await expect(page.getByLabel("New note")).toBeFocused();
});

test("a tab left open after its project stops never writes into the project that takes its port", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("m");
  await page.getByLabel("New note").fill("Still here when it reconnects.");

  await rushes.swapProject();

  await expect(page.locator(".banner.lost")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".banner.lost")).toHaveAttribute("role", "alert");
  await expect(page.locator(".banner.lost")).toContainText("isn't running here any more");
  await expect(page.getByLabel("New note")).toBeVisible();
  await expect(page.getByLabel("New note")).toBeEnabled();

  await page.getByLabel("New note").press("Enter");
  await expect(page.getByLabel("New note")).toHaveValue("Still here when it reconnects.");

  const { notes } = await rushes.api("GET", "/api/notes");
  expect(notes).toEqual([]);
});

test("a grabbed frame is saved as a screenshot and shows up in Assets with its actions", async ({ page, rushes, context, browserName }) => {
  // WebKit has no clipboard permissions to grant; there the toast is what the test can see.
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toHaveText("Saved to screenshots/hero_v1_00m01.00s_f30.png");

  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  const tile = page.locator(".shot-tile");
  await expect(tile).toHaveCount(1);
  await expect(tile.locator("img")).toBeVisible();
  const dl = tile.getByRole("link", { name: "Download" });
  await expect(dl).toHaveAttribute("href", /download=1/);
  // Save as… needs the File System Access API, which Safari doesn't have: there it's left out.
  const canSaveAs = await page.evaluate(() => "showSaveFilePicker" in window);
  const saveAs = tile.getByRole("button", { name: "Save as…" });
  if (canSaveAs) await expect(saveAs).toBeVisible();
  else await expect(saveAs).toHaveCount(0);
  expect(canSaveAs).toBe(browserName === "chromium");

  await tile.getByRole("button", { name: /Show in Finder|Show in Explorer|Open folder/ }).click();
  await expect(page.getByRole("status")).toBeHidden();

  await tile.getByRole("button", { name: "Copy path" }).click();
  await expect(page.getByRole("status")).toHaveText("Path copied");
  if (browserName === "chromium") {
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    const { assets } = await rushes.api("GET", "/api/assets");
    expect(clipboard).toBe(assets[0].abs);
  }
});

test("the lightbox moves focus to Close, traps Tab inside itself, and returns focus on close", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");
  await page.keyboard.press("Shift+Digit8");
  const thumb = page.getByRole("button", { name: /full size/ });
  await thumb.click();

  const dialog = page.getByRole("dialog");
  const close = dialog.getByRole("button", { name: "Close" });
  await expect(close).toBeFocused();

  // Tab from the last control (Close) wraps round to the first.
  await page.keyboard.press("Tab");
  const download = dialog.getByRole("link", { name: "Download" });
  await expect(download).toBeFocused();

  // Shift+Tab from the first control wraps back to Close.
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(thumb).toBeFocused();
});

test("a grab alone doesn't stop you switching films", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");
  await page.keyboard.press("]");
  await expect(currentFilm(page)).toHaveText("Cutdown");
  await videoReady(page);
  await page.keyboard.press("[");
  await expect(currentFilm(page)).toHaveText("Hero");
  await videoReady(page);
  await page.keyboard.press("m");
  await page.keyboard.type("Kept the grab after switching films.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0].grab).toMatch(/^screenshots\/hero_v1_/);
});

test("a deleted file is marked missing in Assets", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await rm(join(rushes.root, "renders", "hero_v1.mp4"));
  await page.reload();
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await openWorkspace(page, "Assets");
  // The library's Cuts folder defaults to a poster-frame grid (§16.1); switch to the list view
  // to get back the plain row this test is about.
  await page.getByRole("button", { name: "List view" }).click();
  // The row itself isn't interactive, so it carries no aria-disabled -- just the "missing"
  // class for its own styling. The controls inside it are what AT and :hover see as disabled.
  const row = page.locator(".arow", { hasText: "hero_v1.mp4" });
  await expect(row).toHaveClass(/missing/);
  // A cut's actions are in its ⋯ menu (Red, 4 Dec 2026): there, a missing file's are disabled.
  await row.getByRole("button", { name: /^Actions for / }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Download" })).toBeDisabled();
});

test("Send works from Assets too, by the status bar's line, and shows its tooltip", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Too dark." });
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit8");
  await statusSend(page).click();
  const button = sendButton(page);
  await expect(button).toBeEnabled();
  // The tooltip fades in over 0.12s (styles.css), so poll for it rather than reading the mid-transition value.
  await button.hover();
  await shownTip(page);
  await button.click();
  await expect(sentDialog(page)).toContainText("picture batch b_1");
});

test("a late grab doesn't attach to the wrong film", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/grabs", async (route) => {
    await gate;
    await route.continue();
  });

  await page.keyboard.press("g");
  // Switch films before the grab's POST resolves.
  await page.keyboard.press("]");
  await expect(currentFilm(page)).toHaveText("Cutdown");
  await videoReady(page);

  release();
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");

  // The late grab must never attach to Cutdown's note box: it was taken on Hero.
  await expect(page.locator(".comp .chipx", { hasText: "Frame" })).toHaveCount(0);

  await page.keyboard.press("[");
  await videoReady(page);
  // Nor does it retroactively attach back on Hero on return: nothing was watching to carry
  // it across the switch, so a grab that arrives after you've moved on is dropped from the
  // "attach to the next note" convenience entirely. The file itself is still saved to disk
  // (and still shows up in Assets) regardless.
  await expect(page.locator(".comp .chipx", { hasText: "Frame" })).toHaveCount(0);
});

test("a late grab doesn't attach to a newer cut of the same film", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  await page.goto(rushes.url);
  await videoReady(page);

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/grabs", async (route) => {
    await gate;
    await route.continue();
  });

  await page.keyboard.press("g");
  // A new cut on the same film lands before the grab's POST resolves. Nothing's pending (a
  // grab alone doesn't count), so the player follows it straight away -- no held chip, just
  // a new version prop under the same mounted Picture instance.
  await rushes.addCut("tighter cut");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");

  release();
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");

  // The late grab was taken against v1; it must never attach to v2's note box.
  await expect(page.locator(".comp .chipx", { hasText: "Frame" })).toHaveCount(0);
});

test("a grab belongs to one film, never the next one you switch to", async ({ page, rushes }) => {
  await rushes.addCut("hero cut");
  await rushes.addCut("cutdown cut", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);

  const chip = page.locator(".comp .chipx", { hasText: "Frame" });
  const goTo = async (key: string, name: string) => {
    await page.keyboard.press(key);
    await expect(currentFilm(page)).toHaveText(name);
    await videoReady(page);
  };

  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");

  // G on Hero, then ], [, ]: Cutdown never shows Hero's chip, and Hero keeps its own.
  await goTo("]", "Cutdown");
  await expect(chip).toHaveCount(0);
  await goTo("[", "Hero");
  await expect(chip).toHaveCount(1);
  await goTo("]", "Cutdown");
  await expect(chip).toHaveCount(0);

  // Submitting the note on Hero clears its grab; it doesn't come back on a later return.
  await goTo("[", "Hero");
  await page.keyboard.press("m");
  await page.keyboard.type("Attached the grab before switching away.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await goTo("]", "Cutdown");
  await goTo("[", "Hero");
  await expect(chip).toHaveCount(0);
});

test("a grab survives leaving the Picture tab and coming back", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);

  const chip = page.locator(".comp .chipx", { hasText: "Frame" });
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");

  await page.keyboard.press("Shift+Digit8");
  await expect(workspaceTab(page, "Assets")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Shift+Digit2");
  await videoReady(page);
  await expect(chip).toHaveCount(1);

  await page.keyboard.press("m");
  await page.keyboard.type("Still has the grab after a tab round trip.");
  await page.keyboard.press("Enter");
  await expect(page.locator(".note")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.keyboard.press("Shift+Digit8");
  await page.keyboard.press("Shift+Digit2");
  await videoReady(page);
  await expect(chip).toHaveCount(0);
});

test("the note box's send button stays inside the box, empty and grown with text", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const input = page.getByLabel("New note");
  const send = page.getByRole("button", { name: "Add note" });

  // Design package, task N: the ↵ key sits in the note field's foot, under the words, inside the field's box.
  const field = page.locator(".comp .cbox", { has: input });
  const expectSendInsideInput = async () => {
    const inputBox = (await field.boundingBox())!;
    const sendBox = (await send.boundingBox())!;
    expect(sendBox.x + sendBox.width).toBeLessThanOrEqual(inputBox.x + inputBox.width - 4);
    expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(inputBox.y + inputBox.height - 4);
  };

  await expectSendInsideInput();
  await input.fill("Line one\nLine two\nLine three\nLine four\nLine five");
  await expectSendInsideInput();
});

// ---- Plan 2d, Task 2: the Assets library (§16) ----

test("the library has a folder sidebar with counts, and ↑/↓ moves between folders", async ({ page, rushes }) => {
  await mkdir(join(rushes.root, "screenshots"), { recursive: true });
  await writeFile(join(rushes.root, "screenshots", "hero_v1_00m00.00s_f1.png"), TINY_PNG);
  await writeFile(join(rushes.root, "screenshots", "hero_v1_00m01.00s_f30.png"), TINY_PNG);
  await rushes.addCut();
  await writeFile(join(rushes.root, "script.md"), "# Title\n");
  await writeFile(join(rushes.root, "image.png"), TINY_PNG);
  await rushes.api("POST", "/api/files", { file: "image.png", kind: "image" });

  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");

  const sidebar = page.getByRole("navigation", { name: "Folders" });
  const screenshots = sidebar.getByRole("button", { name: /Screenshots/ });
  const cuts = sidebar.getByRole("button", { name: /Cuts/ });
  const docs = sidebar.getByRole("button", { name: /Scripts & docs/ });
  const images = sidebar.getByRole("button", { name: /Images/ });
  const exports_ = sidebar.getByRole("button", { name: /Exports/ });

  await expect(screenshots).toBeVisible();
  await expect(screenshots.locator(".count")).toHaveText("2");
  await expect(cuts).toBeVisible();
  await expect(cuts.locator(".count")).toHaveText("1");
  await expect(docs).toBeVisible();
  await expect(docs.locator(".count")).toHaveText("1");
  await expect(images).toBeVisible();
  await expect(images.locator(".count")).toHaveText("1");
  // Exports always shows, even with nothing in it yet.
  await expect(exports_).toBeVisible();
  await expect(exports_.locator(".count")).toHaveText("0");
  // Empty folders (no voiceover, music, sfx, captions, delivery or edit files registered) never show.
  await expect(sidebar.getByRole("button", { name: /Voiceover/ })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /^Music/ })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /Sound effects/ })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /Captions/ })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /Delivery/ })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: /Edit files/ })).toHaveCount(0);

  // Screenshots sorts first, and is already selected.
  await expect(screenshots).toHaveAttribute("aria-current", "true");
  await screenshots.focus();
  await page.keyboard.press("ArrowDown");
  await expect(cuts).toHaveAttribute("aria-current", "true");
  await expect(screenshots).not.toHaveAttribute("aria-current", "true");
  await expect(page.locator(".aheader h2")).toContainText("Cuts");
  await page.keyboard.press("ArrowUp");
  await expect(screenshots).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".aheader h2")).toContainText("Screenshots");
});

test("holding G grabs once: key repeats are ignored (Minor 10)", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const grabs: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/grabs$/.test(r.url())) grabs.push(r.url());
  });
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
    for (let i = 0; i < 5; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", repeat: true, bubbles: true }));
  });
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");
  await page.waitForTimeout(500);
  expect(grabs).toHaveLength(1);
});

test("Copy prompt says what happened when the clipboard is refused: the prompt is selected (Minor 11)", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("denied")) } });
  });
  // Music is locked: its page offers the prompt.
  await reviewTab(page, "Music").click();
  await expect(reviewTab(page, "Music")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Copy prompt for your agent" }).click();
  const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform));
  await expect(page.getByRole("status")).toHaveText(`Prompt selected: press ${mac ? "⌘C" : "Ctrl+C"}`);
  const selected = await page.locator("textarea.promptbox").evaluate((el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart === el.value.length);
  expect(selected).toBe(true);
});

test("search and the film filter narrow the screenshots", async ({ page, rushes }) => {
  await rushes.addCut("", "Hero");
  await rushes.addCut("", "Cutdown");
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");
  await page.keyboard.press("]");
  await videoReady(page);
  await page.keyboard.press("g");
  await expect(page.getByRole("status")).toContainText("Saved to screenshots/");

  // §31.5: Assets opens on the film in the top bar (Cutdown, after ]): its screenshot alone. All films shows both.
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".shot-tile")).toHaveCount(1);
  const film = page.getByRole("combobox", { name: "Film" });
  await film.selectOption({ label: "All films" });
  await expect(page.locator(".shot-tile")).toHaveCount(2);

  const search = page.getByRole("searchbox", { name: "Search" });
  await search.fill("hero");
  await expect(page.locator(".shot-tile")).toHaveCount(1);
  await search.fill("");
  await expect(page.locator(".shot-tile")).toHaveCount(2);

  await film.selectOption({ label: "Cutdown" });
  await expect(page.locator(".shot-tile")).toHaveCount(1);
  await film.selectOption({ label: "All films" });
  await expect(page.locator(".shot-tile")).toHaveCount(2);
});

test("a script previews as Markdown, safely", async ({ page, rushes }) => {
  await writeFile(join(rushes.root, "script.md"), "# Title\n\nSome text with <script>alert(1)</script> in it.\n");
  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");

  // The title itself is the select control (I3), not the whole row.
  await page.locator(".arow.previewable", { hasText: "script.md" }).getByRole("button", { name: "script.md" }).click();
  const preview = page.locator(".apreview");
  await expect(preview.locator("h1")).toHaveText("Title");
  await expect(preview).toContainText("<script>alert(1)</script>");
  // The literal text renders -- never a real <script> element inside the preview.
  await expect(preview.locator("script")).toHaveCount(0);
});

test("keyboard users can trigger a preview row's actions and select it (I3)", async ({ page, rushes, context, browserName }) => {
  // WebKit has no clipboard permissions to grant; there the toast is what the test can see.
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await writeFile(join(rushes.root, "brief.md"), "# Brief\n");
  await writeFile(join(rushes.root, "notes.md"), "# Notes\n");

  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".aheader h2")).toContainText("Scripts & docs");

  // "brief.md" sorts first and previews by default; its Copy-path button must fire on a keyboard
  // Enter the same as a click does (the old row-level keydown handler ate this).
  const briefRow = page.locator(".arow.previewable", { hasText: "brief.md" });
  await briefRow.getByRole("button", { name: "Copy path" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Path copied");

  // The title is its own select control: Tab to "notes.md" and press Enter to preview it.
  const notesSelect = page.locator(".arow.previewable", { hasText: "notes.md" }).getByRole("button", { name: "notes.md" });
  await notesSelect.focus();
  await page.keyboard.press("Enter");
  await expect(notesSelect).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".apreview h1")).toHaveText("Notes");
});

test("audio plays inline, one at a time, and stops when you leave the folder", async ({ page, rushes, browserName }) => {
  needsH264(browserName);
  await copyFile(CLIP, join(rushes.root, "bed-a.mp4"));
  await copyFile(CLIP, join(rushes.root, "bed-b.mp4"));
  await rushes.api("POST", "/api/variants", { stage: "music", name: "Bed A", file: "bed-a.mp4" });
  await rushes.api("POST", "/api/variants", { stage: "music", name: "Bed B", file: "bed-b.mp4" });

  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".aheader h2")).toContainText("Music");
  // A list-only folder never offers the grid/list toggle (I5) -- Music's tiles would be
  // non-images under an <img>, and the Play button would vanish into the broken grid.
  await expect(page.locator('.seg[aria-label="View"]')).toHaveCount(0);

  const rows = page.locator(".arow");
  await expect(rows).toHaveCount(2);
  const audio = page.locator("audio");
  // Row order depends on modified time (Newest is the default sort), which isn't something to
  // pin a test to -- just use whichever row comes first. The accessible name is stable
  // ("Play <name>") regardless of state (M4); aria-pressed, not a swapped label, says whether
  // it's currently playing.
  const playA = rows.nth(0).getByRole("button", { name: /^Play / });
  const playB = rows.nth(1).getByRole("button", { name: /^Play / });

  await playA.click();
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).paused)).toBe(false);
  await expect(playA).toHaveAttribute("aria-pressed", "true");

  // Only one plays at a time: starting the second row's playback takes over the one shared player.
  await playB.click();
  await expect(playA).toHaveAttribute("aria-pressed", "false");
  await expect(playB).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).paused)).toBe(false);

  // Leaving the folder stops it.
  await page.getByRole("navigation", { name: "Folders" }).getByRole("button", { name: /Exports/ }).click();
  await expect.poll(() => audio.evaluate((el) => (el as HTMLAudioElement).paused)).toBe(true);
});

test("audio stops when you switch tabs (Assets → Picture and back)", async ({ page, rushes }) => {
  await rushes.addCut();
  await copyFile(CLIP, join(rushes.root, "bed.mp4"));
  await rushes.api("POST", "/api/variants", { stage: "music", name: "Bed", file: "bed.mp4" });

  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit8");
  // A cut also exists (to unlock Picture), so Cuts -- not Music -- is the default folder.
  await page.getByRole("navigation", { name: "Folders" }).getByRole("button", { name: /^Music/ }).click();
  await expect(page.locator(".aheader h2")).toContainText("Music");
  await page.getByRole("button", { name: "Play Bed" }).click();
  await expect.poll(() => page.locator("audio").evaluate((el) => (el as HTMLAudioElement).paused)).toBe(false);

  // Assets unmounts entirely on a tab switch, taking the shared <audio> element with it --
  // there's nothing left in the DOM that could keep playing.
  await page.keyboard.press("Shift+Digit2");
  await videoReady(page);
  await expect(page.locator("audio")).toHaveCount(0);

  // Back on Assets, Music gets a fresh player that never auto-resumes. (Cuts is the default
  // folder again -- the selection isn't remembered across a tab round trip -- so select Music.)
  await page.keyboard.press("Shift+Digit8");
  await page.getByRole("navigation", { name: "Folders" }).getByRole("button", { name: /^Music/ }).click();
  await expect(page.locator(".aheader h2")).toContainText("Music");
  await expect(page.locator("audio")).toHaveCount(1);
  await expect.poll(() => page.locator("audio").evaluate((el) => (el as HTMLAudioElement).paused)).toBe(true);
});

test("a rejected play() resets the row and shows a toast, instead of claiming to be playing (M4)", async ({ page, rushes, browserName }) => {
  needsH264(browserName);
  await copyFile(CLIP, join(rushes.root, "bed.mp4"));
  await rushes.api("POST", "/api/variants", { stage: "music", name: "Bed", file: "bed.mp4" });

  // Forces every play() to reject, standing in for a browser blocking it or a bad file -- real
  // media playback has nothing reliable to fail on in a test environment otherwise.
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.reject(new Error("blocked"));
  });

  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".aheader h2")).toContainText("Music");

  const playBed = page.getByRole("button", { name: "Play Bed" });
  await playBed.click();
  await expect(page.getByRole("status")).toContainText("Couldn't play");
  await expect(playBed).toHaveAttribute("aria-pressed", "false");
});

test("Open is offered for a doc and not for an unsafe file, and Export notes adds a file to Exports", async ({ page, rushes }) => {
  await writeFile(join(rushes.root, "brief.md"), "# Brief\n");
  await writeFile(join(rushes.root, "x.command"), "#!/bin/sh\necho hi\n");
  await rushes.api("POST", "/api/files", { file: "x.command", kind: "edit" });

  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");

  // Scripts & docs sorts before Edit files, so it's already selected.
  await expect(page.locator(".aheader h2")).toContainText("Scripts & docs");
  const docRow = page.locator(".arow", { hasText: "brief.md" });
  await expect(docRow.getByRole("button", { name: "Open" })).toBeVisible();

  const sidebar = page.getByRole("navigation", { name: "Folders" });
  await sidebar.getByRole("button", { name: /Edit files/ }).click();
  const editRow = page.locator(".arow", { hasText: "x.command" });
  await expect(editRow).toBeVisible();
  await expect(editRow.getByRole("button", { name: "Open" })).toHaveCount(0);

  await sidebar.getByRole("button", { name: /Exports/ }).click();
  await expect(page.locator(".aheader h2")).toContainText("Exports");
  await expect(page.locator(".arow")).toHaveCount(0);
  await page.getByRole("button", { name: "Export notes" }).click();
  await expect(page.getByRole("status")).toContainText("Saved to exports/");
  // Export notes writes the notes and, beside them, the Change Log (R17).
  await expect(page.locator(".arow")).toHaveCount(2);
  await expect(page.locator(".arow", { hasText: "-notes-" })).toHaveCount(1);
  await expect(page.locator(".arow", { hasText: "change-log-" })).toHaveCount(1);
});

test("a file dropped into the project root appears once something refreshes Assets (I7)", async ({ page, rushes }) => {
  await writeFile(join(rushes.root, "existing.md"), "# Existing\n");
  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".aheader h2")).toContainText("Scripts & docs");
  await expect(page.locator(".arow")).toHaveCount(1);

  // The watcher only covers .rushes/, so a new root file needs one of I7's own triggers. Written
  // only after the first render, so it's genuinely new to this tab, not just loaded late.
  await writeFile(join(rushes.root, "notes2.md"), "# Notes 2\n");

  // Switching folders and back is one of those triggers (Exports always shows, so it's always
  // there to switch to).
  const sidebar = page.getByRole("navigation", { name: "Folders" });
  await sidebar.getByRole("button", { name: /Exports/ }).click();
  await sidebar.getByRole("button", { name: /Scripts & docs/ }).click();
  await expect(page.locator(".arow")).toHaveCount(2);
  // Order isn't asserted here: the default sort is newest-first, so it depends on mtime.
  await expect(page.locator(".arow", { hasText: "existing.md" })).toHaveCount(1);
  await expect(page.locator(".arow", { hasText: "notes2.md" })).toHaveCount(1);
});

test("a screenshot card holds its thumbnail and its actions, at any window width", async ({ page, rushes }) => {
  // Real grabs, at the clip's full size: a large image is what pushed the card wider than its column.
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("g");
    await expect(page.getByRole("status")).toContainText("Saved to screenshots/");
    for (let k = 0; k < 10; k++) await page.keyboard.press("ArrowRight");
  }
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".shot-tile")).toHaveCount(3);
  for (const width of [1440, 1180, 1000, 760]) {
    await page.setViewportSize({ width, height: 900 });
    const spills = await page.locator(".shot-tile").evaluateAll((tiles) =>
      tiles.flatMap((tile) => {
        const box = tile.getBoundingClientRect();
        return [...tile.querySelectorAll(".shot-thumb, .aact, .aact > *")]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.left < box.left - 0.5 || r.right > box.right + 0.5)
          .map((r) => `${Math.round(r.right - box.right)}px past the edge`);
      }),
    );
    expect(spills, `at ${width}px wide`).toEqual([]);
  }
});

test("200 screenshots stay usable", async ({ page, rushes }) => {
  await mkdir(join(rushes.root, "screenshots"), { recursive: true });
  await Promise.all(
    Array.from({ length: 200 }, (_, i) => writeFile(join(rushes.root, "screenshots", `hero_v1_00m00.00s_f${i}.png`), TINY_PNG)),
  );
  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".shot-tile")).toHaveCount(200);

  const search = page.getByRole("searchbox", { name: "Search" });
  await search.fill("f199");
  await expect(page.locator(".shot-tile")).toHaveCount(1);
});

test("Cuts posters are lazy: not every tile loads a video before you scroll (I6)", async ({ page, rushes, browserName }) => {
  needsH264(browserName);
  // 40 versions of the same film, all pointing at one reused clip file.
  await copyFile(CLIP, join(rushes.root, "renders", "hero.mp4"));
  for (let i = 0; i < 40; i++) {
    await rushes.api("POST", "/api/versions", { video: "Hero", file: "renders/hero.mp4" });
  }
  await page.goto(rushes.url);
  await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
  await page.keyboard.press("Shift+Digit8");
  await expect(page.locator(".aheader h2")).toContainText("Cuts");

  const tiles = page.locator(".shot-tile");
  await expect(tiles).toHaveCount(40);
  // Every tile mounts a <video> element, but only the ones near the viewport get a src (§16.1 /
  // I6) -- loading metadata for all 40 at once is exactly what this rule exists to prevent.
  await expect(page.locator(".shot-tile video")).toHaveCount(40);
  const withSrc = await page.locator(".shot-tile video[src]").count();
  expect(withSrc).toBeLessThan(40);
});

// ---- §19.5 proxies: offered, never silent ----

/** Records, from before the click, whether the "Creating proxy" row was ever on screen: the
 *  6-second fixture's proxy can be made faster than a poll would notice the row. */
async function watchForProgress(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __sawProgress: boolean };
    w.__sawProgress = false;
    const check = () => {
      if (document.querySelector(".proxyrow.working")) w.__sawProgress = true;
    };
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    check();
  });
}

/** The timeline track and the note box sit wholly inside the 1440×900 window. */
async function expectPlayerOnScreen(page: import("@playwright/test").Page): Promise<void> {
  const b = await page.evaluate(() => ({
    height: innerHeight,
    track: document.querySelector('[aria-label="Picture track"]')!.getBoundingClientRect().bottom,
    note: document.querySelector(".comp textarea")!.getBoundingClientRect().bottom,
  }));
  expect(b.height).toBe(900);
  expect(b.track).toBeLessThanOrEqual(900);
  expect(b.note).toBeLessThanOrEqual(900);
}

/** The width in a PNG's IHDR chunk. */
function pngWidth(png: Buffer): number {
  return png.readUInt32BE(16);
}

/** Wait until the server has recorded a proxy for `version` of Hero. */
async function proxyRecorded(rushes: { api<T = any>(m: string, p: string, b?: unknown): Promise<T> }, version: string) {
  await expect
    .poll(async () => {
      const s = await rushes.api("GET", "/api/state");
      return s.project.videos[0].versions.find((v: { id: string }) => v.id === version)?.proxies?.["1080l"]?.file ?? null;
    }, { timeout: 20_000 })
    .toBe(`proxies/hero_${version}_proxy-1080l.mp4`);
}

test.describe("proxies (§19.5)", () => {
  test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");

  test("a ProRes cut offers a proxy with its reason; making one shows progress, turns Proxies on and plays it, keeping your place", async ({ page, rushes }) => {
    await rushes.addProResCut();
    await page.goto(rushes.url);
    const offer = page.locator(".proxybar");
    await expect(offer).toContainText("This cut may play slowly. It's a ProRes file, which browsers struggle with.");
    const create = offer.getByRole("button", { name: "Create proxy" });
    await expect(create).toHaveAttribute(
      "data-tip",
      "Makes a lightweight 1080p Low copy on your drive so this cut previews smoothly. About 10 MB. Your original isn't changed.",
    );
    // §36.7: Proxies is off to begin with in a new browser.
    const toggle = proxiesButton(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toHaveAttribute("data-tip", "Proxies off · playing originals · Shift P");

    await watchForProgress(page);
    await create.click();
    await expect(offer).toContainText("✓ Proxy ready");
    await expect(offer.locator(".mono", { hasText: "proxies/hero_v1_proxy-1080l.mp4" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __sawProgress: boolean }).__sawProgress)).toBe(true);
    await expect(create).toHaveCount(0);

    // A proxy asked for from the player turns Proxies on, so it plays once ready.
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveAttribute("data-tip", "Proxies on · playing 1080p Low · Shift P");
    const video = page.locator("video");
    await expect(video).toHaveAttribute("src", /proxies%2Fhero_v1_proxy-1080l\.mp4/);

    await videoReady(page);
    for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowRight");
    await expect(page.getByLabel("Timecode")).toContainText("0:02.00");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(video).toHaveAttribute("src", /renders%2Fhero_v1\.mov/);
    // The playhead stays where it was, even on a file this browser may not be able to play.
    await expect(page.getByLabel("Timecode")).toContainText("0:02.00");

    await page.keyboard.press("Shift+P");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(video).toHaveAttribute("src", /proxies%2Fhero_v1_proxy-1080l\.mp4/);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 1 && Math.abs(v.currentTime - 2) < 0.02)).toBe(true);
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await expect(page.getByLabel("Timecode")).toContainText("0:02.00");

    // Its × folds "✓ Proxy ready" away: with nothing more to say, the bar goes.
    await offer.getByRole("button", { name: "Dismiss" }).click();
    await expect(offer).not.toContainText("Proxy ready");
    await expect(offer).toBeHidden();
  });

  test("Cancel stops a proxy part-way, returns to the offer and leaves nothing in proxies/", async ({ page, rushes }) => {
    await rushes.addProResCut({ long: true });
    await page.goto(rushes.url);
    const offer = page.locator(".proxybar");
    await cutSoundIn(page);
    await offer.getByRole("button", { name: "Create proxy" }).click();
    await expect(offer).toContainText("Creating proxy");
    await expect(offer.locator(".proxyrow.working .mono")).toHaveText(/^\d+%$/);
    await offer.getByRole("button", { name: "Cancel" }).click();
    await expect(offer.getByRole("button", { name: "Create proxy" })).toBeVisible();
    await expect(offer).not.toContainText("Creating proxy");
    await expect.poll(async () => (await readdir(join(rushes.root, "proxies")).catch(() => [])).length).toBe(0);
    const state = await rushes.api("GET", "/api/state");
    expect(state.project.videos[0].versions[0].proxies).toEqual({});
    expect(state.proxies.jobs).toEqual([]);
  });

  test("progress reaches every open tab", async ({ page, rushes, context }) => {
    await rushes.addProResCut({ long: true });
    const other = await context.newPage();
    await page.goto(rushes.url);
    await other.goto(rushes.url);
    await expect(other.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible();
    await cutSoundIn(page);
    await page.locator(".proxybar").getByRole("button", { name: "Create proxy" }).click();
    await expect(other.locator(".proxybar")).toContainText("Creating proxy");
    // A tab opened mid-job picks the job up from the state, before the next progress tick.
    const late = await context.newPage();
    await late.goto(rushes.url);
    await expect(late.locator(".proxybar")).toContainText("Creating proxy");
    // Cancelled from the tab opened last. The tabs share one event stream (§19.8), so three of them
    // and their long file loading no longer fill Chromium's six connections to one host.
    await late.locator(".proxybar").getByRole("button", { name: "Cancel" }).click();
    for (const tab of [page, other, late]) {
      await expect(tab.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible();
    }
  });

  test("§36: the Always make proxies switch saves alwaysProxy, and a new cut starts its proxy by itself", async ({ page, rushes }) => {
    await rushes.addCut();
    await page.goto(rushes.url);
    await videoReady(page);
    // The More menu's Proxies row opens the Proxies tab, where the switch is.
    await openMore(page);
    await page.getByRole("menuitem", { name: "Proxies" }).click();
    const panel = page.getByRole("tabpanel", { name: "Proxies" });
    const auto = panel.getByRole("switch", { name: "Always make proxies for this project" });
    await expect(auto).toHaveAttribute("aria-checked", "false");
    await auto.click();
    await expect.poll(async () => (await rushes.api("GET", "/api/state")).project.alwaysProxy).toBe(true);
    await expect(auto).toHaveAttribute("aria-checked", "true");
    // Turning it on made the latest cut's proxy.
    await proxyRecorded(rushes, "v1");

    const added = await rushes.addProResCut({ long: true }, "prores cut");
    expect(["queued", "running"]).toContain(added.proxyJobs?.[0]?.state);
    await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
    const offer = page.locator(".proxybar");
    await expect(offer).toContainText("Creating proxy");
    await expect(offer.locator(".proxyrow.working .mono")).toHaveText(/^\d+%$/);
    await cutSoundIn(page);
    await offer.getByRole("button", { name: "Cancel" }).click();
    await expect(offer.getByRole("button", { name: "Create proxy" })).toBeVisible();
  });

  test("Assets › Proxies lists each proxy with its size, and Delete removes it", async ({ page, rushes }) => {
    await rushes.addProResCut();
    await page.goto(rushes.url);
    // Wait for the dashboard to be up before its key: a 7 pressed before then is lost.
    await expect(workspaceTab(page, "Assets")).not.toHaveAttribute("data-locked");
    await page.keyboard.press("Shift+Digit8");
    const sidebar = page.getByRole("navigation", { name: "Folders" });
    await expect(sidebar.getByRole("button", { name: /Cuts/ })).toBeVisible();
    await expect(sidebar.getByRole("button", { name: /Proxies/ })).toHaveCount(0);

    await rushes.api("POST", "/api/videos/hero/versions/v1/proxy", {});
    await proxyRecorded(rushes, "v1");
    await sidebar.getByRole("button", { name: /Proxies/ }).click();
    const row = page.locator(".arow", { hasText: "hero_v1_proxy-1080l.mp4" });
    await expect(row).toBeVisible();
    await expect(row.locator(".ameta")).toHaveText(/^[\d.]+ (B|KB|MB) · 640×360 · from v1$/);

    await row.getByRole("button", { name: "Delete proxy" }).click();
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(sidebar.getByRole("button", { name: /Proxies/ })).toHaveCount(0);
    await expect.poll(() => access(join(rushes.root, "proxies", "hero_v1_proxy-1080l.mp4")).then(() => true, () => false)).toBe(false);
    await access(join(rushes.root, "renders", "hero_v1.mov"));
    const state = await rushes.api("GET", "/api/state");
    expect(state.project.videos[0].versions[0].proxies).toEqual({});
  });

  test("a cut the browser can't play is offered a proxy; when the original's gone, the failure says why and the offer returns", async ({ page, rushes }) => {
    await rushes.addProResCut();
    await rm(join(rushes.root, "renders", "hero_v1.mov"));
    await page.goto(rushes.url);
    const offer = page.locator(".proxybar");
    // The server can't see the file, so it has no reason of its own: the browser's refusal is the reason.
    await expect(offer).toContainText("This cut may play slowly. The browser couldn't play this file.");
    await offer.getByRole("button", { name: "Create proxy" }).click();
    await expect(page.getByRole("status")).toHaveText("The original file is missing");
    await expect(offer.getByRole("button", { name: "Create proxy" })).toBeVisible();
    await expect(offer).not.toContainText("Creating proxy");
    expect(await readdir(join(rushes.root, "proxies")).catch(() => [])).toEqual([]);
  });

  test("at 1440×900 the bar keeps the timeline and the note box on screen: offer and progress", async ({ page, rushes }) => {
    await rushes.addProResCut({ long: true });
    await page.goto(rushes.url);
    const offer = page.locator(".proxybar");
    await expect(offer.getByRole("button", { name: "Create proxy" })).toBeVisible();
    await cutSoundIn(page);
    await expectPlayerOnScreen(page);
    await offer.getByRole("button", { name: "Create proxy" }).click();
    await expect(offer.locator(".proxyrow.working .mono")).toHaveText(/^\d+%$/);
    await expectPlayerOnScreen(page);
    await offer.getByRole("button", { name: "Cancel" }).click();
    await expect(offer.getByRole("button", { name: "Create proxy" })).toBeVisible();
  });

  test("at 1440×900 \"✓ Proxy ready\" keeps everything on screen, then folds away by itself", async ({ page, rushes }) => {
    await rushes.addProResCut();
    await page.goto(rushes.url);
    const bar = page.locator(".proxybar");
    await bar.getByRole("button", { name: "Create proxy" }).click();
    await expect(bar).toContainText("✓ Proxy ready");
    await expectPlayerOnScreen(page);
    await expect(bar).not.toContainText("Proxy ready", { timeout: 10_000 });
    await expect(bar).toBeHidden();
    await expectPlayerOnScreen(page);
  });

  test("changing version while Create proxy is on its way never shows \"Creating proxy\" on the other cut", async ({ page, rushes }) => {
    await rushes.addProResCut({}, "first");
    await rushes.addProResCut({ long: true }, "second");
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    await page.route(/\/api\/videos\/hero\/versions\/v2\/proxy$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(rushes.url);
    const bar = page.locator(".proxybar");
    await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
    await cutSoundIn(page);
    await bar.getByRole("button", { name: "Create proxy" }).click();
    await expect(bar).toContainText("Creating proxy");
    await pickVersion(page, "v1");
    await expect(bar.getByRole("button", { name: "Create proxy" })).toBeVisible();
    await expect(bar).not.toContainText("Creating proxy");
    release();
    await expect.poll(async () => (await rushes.api("GET", "/api/state")).proxies.jobs.length).toBe(1);
    await expect(bar).not.toContainText("Creating proxy");
    const { proxies } = await rushes.api("GET", "/api/state");
    await rushes.api("DELETE", `/api/proxy-jobs/${proxies.jobs[0].id}`, {});
  });

  test("only the latest grab is kept, however the ffmpeg stills finish, and the camera shows it's busy", async ({ page, rushes }) => {
    await rushes.addCut();
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    let first = true;
    await page.route(/\/frame\?t=/, async (route) => {
      if (first) {
        first = false;
        await held;
      }
      await route.continue();
    });
    await page.goto(rushes.url);
    await videoReady(page);
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("g");
    const camera = toolButton(page, "Grab");
    await expect(camera).toHaveAttribute("aria-busy", "true");
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("g");
    await expect(page.getByRole("status")).toHaveText("Saved to screenshots/hero_v1_00m00.67s_f20.png");
    release();
    await expect(camera).toHaveAttribute("aria-busy", "false");
    await access(join(rushes.root, "screenshots", "hero_v1_00m00.33s_f10.png"));
    await expect(page.locator(".comp .chipx", { hasText: "Frame 20" })).toBeVisible();
    await expect(page.locator(".comp .chipx", { hasText: "Frame 10" })).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText("Saved to screenshots/hero_v1_00m00.67s_f20.png");
  });

  test("switching file while playing keeps it playing, from the same place", async ({ page, rushes }) => {
    await rushes.addProResCut({ codec: "h264", width: 3840, height: 2160, seconds: 10 });
    await rushes.api("POST", "/api/videos/hero/versions/v1/proxy", {});
    await proxyRecorded(rushes, "v1");
    await page.goto(rushes.url);
    await turnProxiesOn(page);
    const video = page.locator("video");
    await expect(video).toHaveAttribute("src", /proxies%2F/);
    await videoReady(page);
    await page.keyboard.press(" ");
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0.3)).toBe(true);
    const before = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    await proxiesButton(page).click();
    await expect(video).toHaveAttribute("src", /renders%2Fhero_v1\.mp4/);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime >= 0.3)).toBe(true);
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(before - 0.05);
    await proxiesButton(page).click();
    await expect(video).toHaveAttribute("src", /proxies%2F/);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime >= 0.3)).toBe(true);
    await page.keyboard.press(" ");
  });

  test("a proxy deleted while you watch goes back to the original, and the bar says there's no proxy", async ({ page, rushes }) => {
    await rushes.addProResCut();
    await rushes.api("POST", "/api/videos/hero/versions/v1/proxy", {});
    await proxyRecorded(rushes, "v1");
    await page.goto(rushes.url);
    await turnProxiesOn(page);
    const video = page.locator("video");
    await expect(video).toHaveAttribute("src", /proxies%2F/);
    await rushes.api("DELETE", "/api/videos/hero/versions/v1/proxy", {});
    await expect(video).toHaveAttribute("src", /renders%2Fhero_v1\.mov/);
    // §36.7: no per-film switch any more; Proxies stays on, and the bar offers to make one.
    await expect(page.getByRole("button", { name: "Original", exact: true })).toHaveCount(0);
    await expect(proxiesButton(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".proxybar")).toContainText("No proxy for this cut.");
    await expect(page.locator(".proxybar").getByRole("button", { name: "Make proxy" })).toBeVisible();
  });

  test("Grab Frame on the proxy saves the original's full-size frame", async ({ page, rushes }) => {
    await rushes.addProResCut({ width: 2400, height: 1350, seconds: 1 });
    await rushes.api("POST", "/api/videos/hero/versions/v1/proxy", {});
    await proxyRecorded(rushes, "v1");
    await page.goto(rushes.url);
    await turnProxiesOn(page);
    await expect(page.locator("video")).toHaveAttribute("src", /proxies%2F/);
    await videoReady(page);
    expect(await page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(1920);
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("g");
    await expect(page.getByRole("status")).toHaveText("Saved to screenshots/hero_v1_00m00.33s_f10.png");
    const png = await readFile(join(rushes.root, "screenshots", "hero_v1_00m00.33s_f10.png"));
    expect(pngWidth(png)).toBe(2400);
  });
});

// ---- One live connection for every open tab (§19.8) ----

test.describe("tabs share one live connection (§19.8)", () => {
  type Live = { __rushesLive?: { role(): string } };
  /** Event streams the server has open now. */
  const streams = async (rushes: Rushes) => (await rushes.api<{ sse: number }>("GET", "/api/health?test=1")).sse;
  /** Four tabs on the project, each up and showing its cut. */
  async function fourTabs(page: Page, context: BrowserContext, rushes: Rushes) {
    const tabs = [page, ...(await Promise.all([1, 2, 3].map(() => context.newPage())))];
    for (const tab of tabs) {
      await tab.goto(rushes.testUrl());
      await expect(cutButton(tab)).toHaveAttribute("data-version", "v1");
    }
    await expect.poll(() => Promise.all(tabs.map((t) => t.evaluate(() => (window as Live).__rushesLive?.role() ?? null)))).toEqual(
      ["leader", "follower", "follower", "follower"],
    );
    return tabs;
  }
  const note = (rushes: Rushes, text: string) =>
    rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text }).then((r) => r.note.id as string);

  test("four tabs hold one event stream between them, and a change reaches all four", async ({ page, context, rushes }) => {
    await rushes.addCut();
    const tabs = await fourTabs(page, context, rushes);
    await expect.poll(() => streams(rushes)).toBe(1);
    const id = await note(rushes, "From the agent.");
    for (const tab of tabs) await expect(tab.locator(`.note[data-note="${id}"]`)).toBeVisible();
    expect(await streams(rushes)).toBe(1);
  });

  test("when the leader tab closes, another takes the stream and changes still reach the rest", async ({ page, context, rushes }) => {
    await rushes.addCut();
    const [leader, ...rest] = await fourTabs(page, context, rushes);
    await leader.close();
    await expect.poll(() => Promise.all(rest.map((t) => t.evaluate(() => (window as Live).__rushesLive!.role())))).toContain("leader");
    await expect.poll(() => streams(rushes)).toBe(1);
    const id = await note(rushes, "After the leader left.");
    for (const tab of rest) await expect(tab.locator(`.note[data-note="${id}"]`)).toBeVisible();
  });

  test("with four tabs open, Cancel on a proxy from the fourth completes promptly", async ({ page, context, rushes }) => {
    test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");
    await rushes.addProResCut({ long: true });
    const tabs = [page, ...(await Promise.all([1, 2, 3].map(() => context.newPage())))];
    for (const tab of tabs) {
      await tab.goto(rushes.testUrl());
      await expect(tab.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible();
    }
    await expect.poll(() => streams(rushes)).toBe(1);
    await cutSoundIn(tabs[0]);
    await tabs[0].locator(".proxybar").getByRole("button", { name: "Create proxy" }).click();
    const fourth = tabs[3].locator(".proxybar");
    await expect(fourth).toContainText("Creating proxy");
    await fourth.getByRole("button", { name: "Cancel" }).click();
    // Promptly: well inside the time a stalled request would wait for a free socket.
    for (const tab of tabs) await expect(tab.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible({ timeout: 3000 });
    expect((await rushes.api("GET", "/api/state")).proxies.jobs).toEqual([]);
  });
});

// ---- §19.9 the Picture waveform ----

/** How many of the waveform canvas's pixels are drawn on (alpha above 0); 0 when there's no canvas. */
function wavePixels(page: Page): Promise<number> {
  return page.evaluate((sel) => {
    const c = document.querySelector<HTMLCanvasElement>(sel);
    if (!c || !c.width || !c.height) return 0;
    const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
    return n;
  }, CUT_SOUND_WAVE);
}

/** Two animation frames, then a few checks over half a second: long enough for an answer the page
 *  has just had to be rendered, if it was going to be. */
async function settledNoWave(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  for (let i = 0; i < 5; i++) {
    await expect(page.locator(CUT_SOUND_WAVE)).toHaveCount(0);
    await page.waitForTimeout(100);
  }
}

/** Wait until the server has answered a cut's peaks with something other than 202. */
async function peaksSettled(rushes: Rushes, version: string): Promise<number> {
  let status = 0;
  await expect
    .poll(async () => {
      status = (await fetch(`${rushes.base}/api/videos/hero/versions/${version}/peaks`)).status;
      return status;
    }, { timeout: 15_000 })
    .not.toBe(202);
  return status;
}

// §27, 5.6: the picture's waveform is drawn on the Cut sound row, under the Picture track, whenever the cut has a sound of its own.
test.describe("the Picture waveform (§19.9)", () => {
  test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");

  test("a vertical cut with audio draws its waveform in the timeline, hidden from screen readers, and playback never redraws it", async ({ page, rushes }) => {
    await rushes.addProResCut({ codec: "h264", width: 360, height: 640, seconds: 3, audio: true });
    await page.goto(rushes.testUrl());
    const wave = page.locator(CUT_SOUND_WAVE);
    await expect(wave).toBeVisible();
    await expect(wave).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    // It sits inside the bar, under the playhead.
    const box = await page.evaluate(([lane, canvas]) => {
      const t = document.querySelector(lane)!.getBoundingClientRect();
      const c = document.querySelector(canvas)!.getBoundingClientRect();
      const z = (sel: string) => Number(getComputedStyle(document.querySelector(sel)!).zIndex);
      return { th: t.height, inside: c.top >= t.top && c.bottom <= t.bottom && c.left >= t.left && c.right <= t.right, wave: z(canvas), head: z(`${lane} .playhead`) };
    }, [CUT_SOUND_LANE, CUT_SOUND_WAVE]);
    // Red, 16 Nov: the tracks share the timeline panel's height, so the row is at least its old 40 px.
    expect(box.th).toBeGreaterThanOrEqual(40);
    expect(box.inside).toBe(true);
    expect(box.wave).toBeLessThan(box.head);

    await videoReady(page);
    const draws = () => page.evaluate(() => window.__rushesPicture!.waveDraws());
    const before = await draws();
    await transport(page).getByRole("button", { name: "Play · Space" }).click();
    await expect.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);
    await transport(page).getByRole("button", { name: "Pause · Space" }).click();
    expect(await draws()).toBe(before);
  });

  test("moving to a screen with another pixel ratio redraws the waveform at that ratio (fix round 2)", async ({ page, rushes }) => {
    // Neither browser can move a page to another screen, and Chromium's CDP override changes the
    // ratio without firing the media query, so the window's ratio and its (resolution) queries are
    // stood in for: `__moveToScreen(n)` sets devicePixelRatio and fires what a real move would.
    await page.addInitScript(() => {
      let dpr = 1;
      Object.defineProperty(window, "devicePixelRatio", { get: () => dpr, configurable: true });
      const lists: { query: string; fns: Set<EventListener> }[] = [];
      const real = window.matchMedia.bind(window);
      window.matchMedia = ((query: string) => {
        if (!/resolution/.test(query)) return real(query);
        const entry = { query, fns: new Set<EventListener>() };
        lists.push(entry);
        return {
          media: query,
          get matches() { return query === `(resolution: ${dpr}dppx)`; },
          addEventListener: (_: string, fn: EventListener) => entry.fns.add(fn),
          removeEventListener: (_: string, fn: EventListener) => entry.fns.delete(fn),
        } as unknown as MediaQueryList;
      }) as typeof window.matchMedia;
      (window as unknown as { __moveToScreen(n: number): void }).__moveToScreen = (n: number) => {
        const was = `(resolution: ${dpr}dppx)`;
        dpr = n;
        for (const l of lists.filter((x) => x.query === was)) for (const fn of [...l.fns]) fn(new Event("change"));
      };
    });
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    await page.goto(rushes.url);
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    const backing = () => page.evaluate((sel) => { const c = document.querySelector<HTMLCanvasElement>(sel)!; return { w: c.width, css: c.getBoundingClientRect().width }; }, CUT_SOUND_WAVE);
    const one = await backing();
    expect(one.w).toBe(Math.round(one.css));
    const move = (n: number) => page.evaluate((x) => (window as unknown as { __moveToScreen(n: number): void }).__moveToScreen(x), n);
    await move(2);
    await expect.poll(async () => (await backing()).w).toBe(Math.round(one.css * 2));
    // Listening again at the new ratio: a second move is heard too.
    await move(1);
    await expect.poll(async () => (await backing()).w).toBe(Math.round(one.css));
    expect(await wavePixels(page)).toBeGreaterThan(50);
  });

  test("while the next cut's waveform is still on its way, the last cut's is never shown (fix round 2)", async ({ page, rushes }) => {
    // Both cuts have audio, so the last check can only pass if v2's own waveform is drawn.
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    expect(await peaksSettled(rushes, "v1")).toBe(200);
    expect(await peaksSettled(rushes, "v2")).toBe(200);
    // v2's answer is held back until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/videos/hero/versions/v2/peaks", async (route) => {
      await held;
      await route.continue().catch(() => undefined);
    });
    await page.goto(rushes.url);
    const versions = cutButton(page);
    await pickVersion(page, "v1");
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    await pickVersion(page, "v2");
    await expect(versions).toHaveAttribute("data-version", "v2");
    await settledNoWave(page);
    const answered = page.waitForResponse((r) => r.url().includes("/versions/v2/peaks") && r.status() === 200);
    release();
    await answered;
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
  });

  test("a slow answer for a cut you've already left is never drawn on the one you're on (fix round 2)", async ({ page, rushes }) => {
    await rushes.addCut();
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    expect(await peaksSettled(rushes, "v2")).toBe(200);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let asked = 0;
    await page.route("**/api/videos/hero/versions/v2/peaks", async (route) => {
      asked++;
      await held;
      await route.continue().catch(() => undefined);
    });
    await page.goto(rushes.url);
    const versions = cutButton(page);
    await expect(versions).toHaveAttribute("data-version", "v2");
    await expect.poll(() => asked).toBeGreaterThan(0);
    const v1Answered = page.waitForResponse((r) => r.url().includes("/versions/v1/peaks") && r.status() === 204);
    await pickVersion(page, "v1");
    await expect(versions).toHaveAttribute("data-version", "v1");
    await v1Answered;
    release();
    await settledNoWave(page);
  });

  test("a cut with no audio shows no waveform", async ({ page, rushes }) => {
    await rushes.addCut();
    expect(await peaksSettled(rushes, "v1")).toBe(204);
    // The dashboard asks, hears "no audio", and draws nothing.
    const answered = page.waitForResponse((r) => r.url().includes("/versions/v1/peaks") && r.status() === 204);
    await page.goto(rushes.url);
    await answered;
    await videoReady(page);
    await expect(pictureTrack(page)).toBeVisible();
    // Checked once the answer has had time to be drawn, not straight after it arrives.
    await settledNoWave(page);
  });

  test("with the proxy offer showing, the timeline and its waveform still sit inside a 1440×900 window", async ({ page, rushes }) => {
    await rushes.addProResCut({ audio: true });
    await page.goto(rushes.url);
    await expect(page.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible();
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    await expectPlayerOnScreen(page);
    expect(await page.evaluate((lane) => document.querySelector(lane)!.getBoundingClientRect().height, CUT_SOUND_LANE)).toBeGreaterThanOrEqual(40);
  });

  test("switching to another cut never shows the last one's waveform", async ({ page, rushes }) => {
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    await rushes.addCut();
    expect(await peaksSettled(rushes, "v1")).toBe(200);
    expect(await peaksSettled(rushes, "v2")).toBe(204);
    await page.goto(rushes.url);
    const versions = cutButton(page);
    await expect(versions).toHaveAttribute("data-version", "v2");
    await expect(page.locator(CUT_SOUND_WAVE)).toHaveCount(0);
    await pickVersion(page, "v1");
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    await pickVersion(page, "v2");
    await expect(page.locator(CUT_SOUND_WAVE)).toHaveCount(0);
    await pickVersion(page, "v1");
    await expect(page.locator(CUT_SOUND_WAVE)).toHaveCount(1);
  });

  test("a cut added while you watch gets its waveform once the server has made it", async ({ page, rushes }) => {
    await rushes.addCut();
    await page.goto(rushes.url);
    await videoReady(page);
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
  });

  test("without ffmpeg on the server (501), the browser decodes a small cut itself", async ({ page, rushes }) => {
    await rushes.addProResCut({ codec: "h264", seconds: 3, audio: true });
    const peaksAsked: number[] = [];
    await page.route("**/api/videos/*/versions/*/peaks", (route) => {
      peaksAsked.push(Date.now());
      return route.fulfill({ status: 501, contentType: "application/json", body: JSON.stringify({ error: "no_ffmpeg", message: "no ffmpeg" }) });
    });
    const media = page.waitForRequest((r) => r.url().includes("/media?path=renders%2Fhero_v1.mp4") && !r.headers()["range"]);
    await page.goto(rushes.url);
    await media;
    await expect.poll(() => wavePixels(page)).toBeGreaterThan(50);
    expect(peaksAsked.length).toBeGreaterThanOrEqual(1);
  });
});

// ---- a tall cut leaves room for the timeline and the note box (§19.9, fix round 1; §27, 5.4: the Timeline tab's column) ----

/**
 * The bottoms of everything that must stay on screen with the picture, and where the work area ends (§27, 5.1: the
 * window less the status bar under it), which is the screen's bottom as far as Picture is concerned.
 */
async function playerBottoms(page: Page) {
  return page.evaluate(() => {
    const bottom = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().bottom;
    return { height: bottom("main.body"), bar: bottom(".transport"), ruler: bottom(".ruler"), track: bottom(".ptrack"), composer: bottom(".comp") };
  });
}

/** The column ends at the work area's edge less its 24 px padding: the picture gave way only as much as it had to. */
async function expectColumnFilled(page: Page): Promise<void> {
  const b = await page.evaluate(() => ({ height: document.querySelector("main.body")!.getBoundingClientRect().bottom, column: document.querySelector(".tl")!.getBoundingClientRect().bottom }));
  expect(b.column).toBeGreaterThanOrEqual(b.height - 24 - 2);
}

async function expectAllOnScreen(page: Page): Promise<void> {
  // The frame settles to the cut's shape once its metadata loads.
  await expect.poll(async () => {
    const b = await playerBottoms(page);
    return Math.max(b.bar, b.ruler, b.track, b.composer) <= b.height;
  }, { timeout: 5000 }).toBe(true);
  const b = await playerBottoms(page);
  for (const k of ["bar", "ruler", "track", "composer"] as const) expect(b[k], k).toBeLessThanOrEqual(b.height);
}

const frameBox = async (page: Page) => (await page.locator(".frame").boundingBox())!;

test.describe("a tall cut (fix round 1)", () => {
  test("a 9:16 cut at 1440×900 keeps the controls, the timeline, its labels and the note box on screen", async ({ page, rushes }) => {
    await rushes.addVerticalCut();
    await page.goto(rushes.url);
    await videoReady(page);
    await expectAllOnScreen(page);
    await expectColumnFilled(page);
    const f = await frameBox(page);
    // Still the cut's own shape, just shorter.
    expect(f.width / f.height).toBeCloseTo(360 / 640, 1);
    // Red, 16 Nov: the timeline starts at 40% of the column, so the picture gives it the room.
    expect(f.height).toBeGreaterThan(380);
  });

  test("a 9:16 4K cut with the proxy offer showing still fits", async ({ page, rushes }) => {
    test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");
    await rushes.addProResCut({ codec: "h264", width: 2160, height: 3840, seconds: 2 });
    await page.goto(rushes.url);
    await expect(page.locator(".proxybar").getByRole("button", { name: "Create proxy" })).toBeVisible();
    // Measured once the frame has taken the cut's shape (16:9 until its metadata loads).
    await expect.poll(async () => { const f = await frameBox(page); return Math.abs(f.width / f.height - 9 / 16) < 0.05; }, { timeout: 10_000 }).toBe(true);
    await expectAllOnScreen(page);
    await expectColumnFilled(page);
  });

  test("with a shot list, the note box still fits, and the Picture track is the first row, straight under the ruler", async ({ page, rushes }) => {
    await rushes.addVerticalCut();
    await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Turn", start: 1 }] });
    await page.goto(rushes.url);
    await videoReady(page);
    await expect(shotBlocks(page)).toHaveCount(2);
    await expectAllOnScreen(page);
    await expectColumnFilled(page);
    // Red, 4 Dec 2026 ("match the mockup"): Picture is the first row, straight under the ruler; the zoom sits in the
    // ruler's head, with no row of its own.
    const track = (await page.locator(".ptrack").boundingBox())!;
    const r = (await ruler(page).boundingBox())!;
    expect(track.y).toBeGreaterThanOrEqual(r.y + r.height - 1);
    expect(track.y - (r.y + r.height)).toBeLessThan(3);
    await expect(page.locator(".zrow")).toHaveCount(0);
    await expect(page.locator(".rrow .zctl .zbar")).toBeVisible();
  });

  test("a 16:9 cut fills the monitor at 1440×900: its full width or its full height, whichever it meets first", async ({ page, rushes }) => {
    await rushes.addCut();
    await page.goto(rushes.url);
    await videoReady(page);
    const fit = (await page.locator(".monitor .fitbox").boundingBox())!;
    // §27, 5.7: with the notes panel 360 px wide the monitor's box is wider than 16:9 here, so the picture meets its height.
    await expect.poll(async () => {
      const f = await frameBox(page);
      return Math.round(f.width) === Math.round(fit.width) || Math.round(f.height) === Math.round(fit.height);
    }).toBe(true);
    const f = await frameBox(page);
    expect(Math.abs(f.height - f.width * (9 / 16))).toBeLessThanOrEqual(2);
    await expectAllOnScreen(page);
  });

  test("a taller window gives a 9:16 cut more room: at 1440×1100 it is over 500 px", async ({ page, rushes }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await rushes.addVerticalCut();
    await page.goto(rushes.url);
    await videoReady(page);
    // Red, 16 Nov: the timeline's 40% comes first; the picture still grows with the window.
    await expect.poll(async () => Math.round((await frameBox(page)).height)).toBeGreaterThan(500);
    const f = await frameBox(page);
    expect(f.width / f.height).toBeCloseTo(360 / 640, 1);
    await expectAllOnScreen(page);
  });
});

test.describe("the player follows the real height of the bars above it (fix round 2)", () => {
  test("a top bar that grows without the page re-rendering still leaves the timeline and note box on screen", async ({ page, rushes }) => {
    await rushes.addVerticalCut();
    await page.goto(rushes.url);
    await videoReady(page);
    await expectAllOnScreen(page);
    const before = await playerBottoms(page);
    const tall = (await frameBox(page)).height;
    // A taller top bar (a late web font, a zoomed page): no state changes, so the app doesn't render.
    await page.addStyleTag({ content: "header.top { height: 114px; }" });
    await expect.poll(async () => (await page.locator("header.top").boundingBox())!.height).toBe(114);
    await expectAllOnScreen(page);
    await expectColumnFilled(page);
    // The picture gave way by what the bar took.
    expect((await playerBottoms(page)).height).toBe(before.height);
    expect((await frameBox(page)).height).toBeLessThan(tall - 40);
  });
});

test.describe("a very short window (fix round 3, M2)", () => {
  for (const height of [520, 440]) test(`at ${height} px high the column stops shrinking and the Picture track sits below the ruler, never over it`, async ({ page, rushes }) => {
    await page.setViewportSize({ width: 1440, height });
    await rushes.addVerticalCut();
    await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Turn", start: 1 }] });
    await page.goto(rushes.url);
    await videoReady(page);
    await expect(shotBlocks(page)).toHaveCount(2);
    const r = await page.evaluate(() => {
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      return { monitor: box(".monitor").height, column: box(".tl"), ruler: box(".ruler").bottom, track: box(".ptrack"), tracks: box(".tracks"), frame: box(".frame").height };
    });
    // The column keeps its 360 px floor (the work area scrolls instead), and the monitor its 140.
    expect(r.column.height).toBeGreaterThanOrEqual(359);
    expect(r.monitor).toBeGreaterThanOrEqual(139);
    expect(r.frame).toBeGreaterThan(100);
    expect(r.track.top).toBeGreaterThanOrEqual(r.ruler - 1);
    // The tracks scroll inside their own box when the window is this short; that box stays inside the column.
    expect(r.column.bottom).toBeGreaterThanOrEqual(r.tracks.bottom - 1);
  });
});

test.describe("a tall cut without ffmpeg (fix round 1)", () => {
  test.use({ noFfmpeg: true });

  test("with no proxy row at all, a 9:16 cut still fits at 1440×900", async ({ page, rushes }) => {
    await rushes.addVerticalCut();
    await page.goto(rushes.url);
    await videoReady(page);
    await expect(page.locator(".proxybar")).toHaveCount(0);
    await expectAllOnScreen(page);
  });
});

test("the server's version shows faintly in the corner and never gets in the way", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const { version } = await rushes.api("GET", "/api/health");
  const ver = page.getByLabel(`Rushes version ${version}`);
  await expect(ver).toHaveText(`v${version}`);
  // Subtle: small and faint, fixed to the bottom-right, and it passes clicks through.
  const style = await ver.evaluate((el) => {
    const s = getComputedStyle(el);
    return { fontSize: s.fontSize, opacity: Number(s.opacity), position: s.position, pointerEvents: s.pointerEvents };
  });
  expect(style).toEqual({ fontSize: "11px", opacity: 0.45, position: "fixed", pointerEvents: "none" });
});
