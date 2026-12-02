// §42.3 Live preview and §42.4 Final render on the desk. Live: the film's HTML page over the picture, moved to the
// playhead; a toggle in the tool strip. Final render: in the Cut menu, it locks the cut and sends (here, with Send to AI
// off, copies) the final job. Send to AI is never pressed with a real agent here.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixture.js";

const PAGE = `<!doctype html><html><body style="margin:0;background:#123;color:#fff;font:40px sans-serif">
<div id="t">t=none</div>
<script>window.rushesSeek = (t) => { document.getElementById("t").textContent = "t=" + t.toFixed(2); };</script>
</body></html>`;

test("Live shows the film's page at the playhead, on by itself while it's newer than the cut; the toggle turns it off", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await mkdir(join(rushes.root, "page"), { recursive: true });
  await writeFile(join(rushes.root, "page", "index.html"), PAGE);
  await rushes.api("POST", "/api/videos/hero/live", { page: "page/index.html", label: "new title" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const toggle = page.getByRole("button", { name: "Live preview" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const live = page.frameLocator("iframe.liveframe");
  await expect(live.locator("#t")).toHaveText("t=0.00");
  await page.locator(".frame video").evaluate((v: HTMLVideoElement) => { v.currentTime = 2; });
  await expect(live.locator("#t")).toHaveText("t=2.00");
  await expect(page.locator(".tcover")).toContainText("Live preview");
  await expect(toggle).toHaveAttribute("data-tip", /^Live is on: /);
  await toggle.click();
  await expect(page.getByText("Live preview off")).toBeVisible();
  await expect(toggle).toHaveAttribute("data-tip", /^Live is off: /);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("iframe.liveframe")).toHaveCount(0);
  await expect(page.locator(".tcover")).not.toContainText("Live");
});

test("a cut newer than the Live page turns Live off; the toggle still shows it", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await mkdir(join(rushes.root, "page"), { recursive: true });
  await writeFile(join(rushes.root, "page", "index.html"), PAGE);
  await rushes.api("POST", "/api/videos/hero/live", { page: "page/index.html" });
  await rushes.addCut("rendered");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const toggle = page.getByRole("button", { name: "Live preview" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(page.getByText("Live preview on")).toBeVisible();
  await expect(page.frameLocator("iframe.liveframe").locator("#t")).toHaveText("t=0.00");
});

// 0.23.2: a bundled HyperFrames page has no rushesSeek; its runtime answers to window.__player.seek.
const HF_PAGE = `<!doctype html><html><body style="margin:0;background:#123;color:#fff;font:40px sans-serif">
<div id="t">t=none</div>
<script>window.__player = { seek: (t) => { document.getElementById("t").textContent = "player=" + t.toFixed(2); } };</script>
</body></html>`;

test("a page that only has the HyperFrames player is moved through window.__player.seek", async ({ page, rushes }) => {
  await rushes.addCut("first");
  await mkdir(join(rushes.root, "page"), { recursive: true });
  await writeFile(join(rushes.root, "page", "index.html"), HF_PAGE);
  await rushes.api("POST", "/api/videos/hero/live", { page: "page/index.html" });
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
