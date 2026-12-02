// §42.3 Live preview and §42.4 Final render on the desk. Live (§43.1): the film's HTML page over the picture, moved to the
// playhead, on by itself while its edit is newer than the newest cut, with no button; a page that can't be shown falls back
// to the last render with one line. Final render: in the Cut menu, it locks the cut and sends (here, with Send to AI off,
// copies) the final job. Send to AI is never pressed with a real agent here.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { cutButton, expect, pickVersion, test, toolButton, toolStrip, videoReady, type Rushes } from "./fixture.js";

const PAGE = `<!doctype html><html><body style="margin:0;background:#123;color:#fff;font:40px sans-serif">
<div id="t">t=none</div>
<script>window.rushesSeek = (t) => { document.getElementById("t").textContent = "t=" + t.toFixed(2); };</script>
</body></html>`;

/** Writes the film's page and says it is the Live page now (its edit time is now). */
async function setLive(rushes: Rushes, html: string = PAGE): Promise<void> {
  await mkdir(join(rushes.root, "page"), { recursive: true });
  await writeFile(join(rushes.root, "page", "index.html"), html);
  await rushes.api("POST", "/api/videos/hero/live", { page: "page/index.html" });
}

const toastEl = (page: Page) => page.locator(".toast");
const projectOf = (rushes: Rushes) => rushes.url.match(/\/p\/([a-z2-9]{8})\//)![1];

/** Starts a render of Hero and reports its progress; gives the version it is expected to become. */
async function rendering(rushes: Rushes, progress: number | null): Promise<string> {
  const { id, expected } = await rushes.api("POST", "/api/renders", { film: "Hero", label: "title up" });
  if (progress !== null) await rushes.api("POST", `/api/renders/${id}`, { progress }, { "x-rushes-project": projectOf(rushes) });
  return expected;
}

/** Starts the picture playing (muted, looping so it is still playing when the test looks). */
async function startPlaying(page: Page): Promise<void> {
  const v = page.locator(".frame video");
  await v.evaluate((el: HTMLVideoElement) => {
    el.muted = true;
    el.loop = true;
    return el.play();
  });
  await expect.poll(() => v.evaluate((el: HTMLVideoElement) => !el.paused)).toBe(true);
}

test("Live comes on by itself with no button, and goes when the cut lands", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const live = page.frameLocator("iframe.liveframe");
  await expect(live.locator("#t")).toHaveText("t=0.00");
  await expect(toolStrip(page).getByRole("button", { name: "Live preview" })).toHaveCount(0);
  await expect(page.locator(".tools .livetoggle")).toHaveCount(0);
  await page.locator(".frame video").evaluate((v: HTMLVideoElement) => { v.currentTime = 2; });
  await expect(live.locator("#t")).toHaveText("t=2.00");
  await expect(page.locator(".tcover")).toContainText("Live preview");
  await page.locator(".monitor").screenshot({ path: test.info().outputPath("live-on-1440.png") });
  await rushes.addCut("rendered");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await expect(page.locator("iframe.liveframe")).toHaveCount(0);
  await expect(page.locator(".tcover")).not.toContainText("Live");
});

test("a new Live edit on an older cut switches to the newest cut and shows Live", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await rushes.addCut("second");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await videoReady(page);
  await pickVersion(page, "v1");
  await setLive(rushes);
  await expect(toastEl(page)).toContainText("Live: the page's newest edit");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await expect(page.frameLocator("iframe.liveframe").locator("#t")).toHaveText("t=0.00");
});

test("while playing, a new Live edit is offered with Show", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await rushes.addCut("second");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await videoReady(page);
  await pickVersion(page, "v1");
  await startPlaying(page);
  await setLive(rushes);
  await expect(toastEl(page)).toContainText("Live: the page's newest edit");
  const show = toastEl(page).getByRole("button", { name: "Show" });
  await expect(show).toBeVisible();
  // The picture stays where it was, and the Cut menu carries a dot for the newest cut.
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
  await expect(cutButton(page).locator(".vnewer")).toBeVisible();
  await show.click();
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await expect(cutButton(page).locator(".vnewer")).toHaveCount(0);
  await expect(page.frameLocator("iframe.liveframe").locator("#t")).not.toHaveText("t=none");
});

test("the corner label carries the render's progress", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await expect(page.frameLocator("iframe.liveframe").locator("#t")).toHaveText("t=0.00");
  const expected = await rendering(rushes, 0.68);
  await expect(page.locator(".tcover")).toContainText(`Live preview · ${expected} rendering 68%`);
  await page.locator(".monitor").screenshot({ path: test.info().outputPath("live-rendering-1440.png") });
});

test("a page that can't seek falls back to the last render", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes, `<!doctype html><html><body style="margin:0;background:#123"><div id="t">no seek</div></body></html>`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await expect(page.locator(".frame .msg")).toHaveText("Live can't follow the playhead on this page, showing the last render");
  await expect(page.locator("iframe.liveframe")).toHaveCount(0);
  await expect(page.locator(".frame video")).toBeVisible();
  await expect(page.locator(".tcover")).not.toContainText("Live");
  await expect(page.locator(".frame .msg")).toHaveAttribute("aria-live", "polite");
  // On a narrow picture the line wraps inside it rather than running past its edges.
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(async () => {
    const msg = (await page.locator(".frame .msg").boundingBox())!;
    const frame = (await page.locator(".frame").boundingBox())!;
    expect(msg.x).toBeGreaterThanOrEqual(frame.x);
    expect(msg.x + msg.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(msg.height).toBeGreaterThan(24); // two lines or more
  }).toPass();
});

test("a page that throws falls back to the last render", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes, `<!doctype html><html><body style="margin:0;background:#123">
<script>window.rushesSeek = () => { throw new Error("boom"); };</script></body></html>`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await expect(page.locator(".frame .msg")).toHaveText("Live hit an error, showing the last render");
  await expect(page.locator("iframe.liveframe")).toHaveCount(0);
});

test("a Live page with a missing image falls back to the last render", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes, await readFile(fileURLToPath(new URL("./fixtures/live-missing-image.html", import.meta.url)), "utf8"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await expect(page.locator(".frame .msg")).toHaveText("Live couldn't load 1 file, showing the last render");
  await expect(page.locator(".liveframe")).not.toBeVisible();
  await page.locator(".monitor").screenshot({ path: test.info().outputPath("live-fallback-1440.png") });
});

test("grab on Live says why", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await expect(page.frameLocator("iframe.liveframe").locator("#t")).toHaveText("t=0.00");
  await toolButton(page, "Grab").click();
  await expect(toastEl(page)).toHaveText("Grab works on renders once the next cut lands");
  const expected = await rendering(rushes, null);
  await expect(page.locator(".tcover")).toContainText(`Live preview · ${expected} rendering`);
  await toolButton(page, "Grab").click();
  await expect(toastEl(page)).toHaveText(`Grab works on renders: ${expected} is rendering`);
});

// 0.23.2: a bundled HyperFrames page has no rushesSeek; its runtime answers to window.__player.seek.
const HF_PAGE = `<!doctype html><html><body style="margin:0;background:#123;color:#fff;font:40px sans-serif">
<div id="t">t=none</div>
<script>window.__player = { seek: (t) => { document.getElementById("t").textContent = "player=" + t.toFixed(2); } };</script>
</body></html>`;

test("a page that only has the HyperFrames player is moved through window.__player.seek", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await setLive(rushes, HF_PAGE);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const live = page.frameLocator("iframe.liveframe");
  await expect(live.locator("#t")).toHaveText("player=0.00");
  await page.locator(".frame video").evaluate((v: HTMLVideoElement) => { v.currentTime = 1; });
  await expect(live.locator("#t")).toHaveText("player=1.00");
});

test("the Cut button says Preview; Final render locks the cut and copies the final job while Send to AI is off", async ({ page, rushes, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  await rushes.addCut("first");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const cut = page.getByRole("button", { name: /^Cut: v1/ });
  await expect(cut.locator(".vtag")).toHaveText("Preview");
  await cut.click();
  await page.getByRole("button", { name: /Final render/ }).click();
  await expect(page.getByText(/so the final-render job is copied instead/)).toBeVisible();
  await expect.poll(async () => (await rushes.api("GET", "/api/state")).project.videos[0].lockedVersion).toBe("v1");
});

test("a final with every check passed shows Final, and its checks in the Cut menu", async ({ page, rushes }) => {
  const first = await rushes.addCut("first");
  const file = (await rushes.api("GET", "/api/state")).project.videos[0].versions[0].file;
  await rushes.api("POST", "/api/versions", { video: "Hero", file, label: "Final", final: { checks: [{ name: "Loudness", ok: true, detail: "-16.1 LUFS" }, { name: "End card", ok: true }], delivery: { url: "https://example.com/final" } } });
  expect(first.version.id).toBe("v1");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const cut = page.getByRole("button", { name: /^Cut: v2/ });
  await expect(cut.locator(".vtag")).toHaveText("Final");
  await cut.click();
  await page.locator(".vrow[data-version='v2']").hover();
  await expect(page.locator(".vchecks")).toContainText("Loudness: -16.1 LUFS");
  await expect(page.locator(".vchecks a")).toHaveText("Delivered");
});
