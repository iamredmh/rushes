// Assets, round 2 (Red, 4 Dec 2026): the folders dock to the left edge; a cut card says where its cut stands and what it
// was made from, with Open in Review on show over the picture and the file's other actions behind ⋯; a take row says
// whether it is the one in use and opens it on its tab in Review.
import type { Locator, Page } from "@playwright/test";
import { cutButton, expect, openWorkspace, reviewTab, test, videoReady, workspaceTab } from "./fixture.js";

const card = (page: Page, title: string): Locator => page.locator(".acard").filter({ has: page.locator(".atitle", { hasText: title }) });
const opacity = (el: Locator): Promise<number> => el.evaluate((e) => Number(getComputedStyle(e).opacity));

test("the folders sit against the left edge, full height, Project folder last", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await openWorkspace(page, "Assets");
  const side = page.getByRole("navigation", { name: "Folders" });
  const [box, body] = await Promise.all([side.boundingBox(), page.locator("main.body").boundingBox()]);
  expect(box!.x).toBe(0);
  expect(Math.round(box!.y)).toBe(Math.round(body!.y));
  expect(Math.round(box!.height)).toBe(Math.round(body!.height));
  await expect(side.locator("button").last()).toHaveText("Project folder");
});

test("a cut card says what it was made from and what waits on it, and opens in Review", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Hold the title longer." });
  await rushes.addCut("held title");
  await rushes.api("POST", "/api/replies", { replies: [{ id: note.id, reply: "Held 0.6 s longer.", status: "done", fixT: 2, fixVersion: "v2" }] });
  await rushes.api("PUT", "/api/videos/hero/lock", { version: "v1" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await openWorkspace(page, "Assets");
  const v2 = card(page, "Hero · v2");
  const v1 = card(page, "Hero · v1");
  await expect(v2.locator(".astate")).toHaveText("1 to check");
  await expect(v2.locator(".amade")).toHaveText("Made from 1 note on v1");
  await expect(v1.locator(".astate")).toHaveText("Locked");
  await expect(v1.locator(".amade")).toHaveCount(0);

  // The one action shows over the picture on hover, not before.
  const hov = v1.locator(".ahov");
  await page.mouse.move(1400, 880);
  await expect.poll(() => opacity(hov)).toBe(0);
  await v1.hover();
  await expect.poll(() => opacity(hov)).toBe(1);
  await v1.getByRole("button", { name: "Open in Review" }).click();
  await expect(workspaceTab(page, "Review")).toHaveAttribute("aria-selected", "true");
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v1");
});

test("the ⋯ menu holds every file action, and works from the keyboard", async ({ page, rushes, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await rushes.addCut();
  await page.goto(rushes.url);
  await openWorkspace(page, "Assets");
  const c = card(page, "Hero · v1");
  // Focus alone shows the actions: Open in Review, then ⋯.
  await c.getByRole("button", { name: "Open in Review" }).focus();
  await expect.poll(() => opacity(c.locator(".ahov"))).toBe(1);
  // WebKit moves focus to buttons with Alt+Tab (Safari's own default).
  await page.keyboard.press(test.info().project.name === "webkit" ? "Alt+Tab" : "Tab");
  const more = c.getByRole("button", { name: "Actions for Hero · v1" });
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Actions for Hero · v1" });
  const items = menu.getByRole("menuitem");
  const canSaveAs = await page.evaluate(() => "showSaveFilePicker" in window);
  const names = ["Download", ...(canSaveAs ? ["Save as…"] : []), /Show in Finder|Show in Explorer|Open folder/, "Copy path", "Open"];
  await expect(items).toHaveCount(names.length);
  for (const [i, n] of names.entries()) await expect(items.nth(i)).toHaveText(n);
  await expect(menu).toContainText("renders/hero_v1.mp4");
  await expect(items.nth(0)).toBeFocused();
  await expect(items.nth(0)).toHaveAttribute("href", /download=1/);
  await page.keyboard.press("End");
  await expect(items.last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();

  // Copy path, by the keyboard: open, arrow to it, Enter.
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Path copied");
  await expect(menu).toHaveCount(0);

  const reveal = page.waitForResponse((r) => r.url().endsWith("/api/reveal") && r.status() === 200);
  await more.click();
  await menu.getByRole("menuitem", { name: /Show in|Open folder/ }).click();
  await reveal;
});

test("Voiceover marks the take in use, and Open in Voice opens that take in Review", async ({ page, rushes }) => {
  await rushes.addCut();
  const a = await rushes.addVariant("voice", "Voice A", { seconds: 2, freq: 220 });
  const b = await rushes.addVariant("voice", "Voice B", { seconds: 2, freq: 330 });
  await rushes.api("PUT", "/api/picks", { video: "hero", lanes: { [b.lane.id]: b.variant.id } });
  await page.goto(rushes.url);
  await openWorkspace(page, "Assets");
  await page.getByRole("navigation", { name: "Folders" }).getByRole("button", { name: /Voiceover/ }).click();
  const row = (name: string) => page.locator(".arow.atake").filter({ has: page.locator(".atitle", { hasText: name }) });
  await expect(row("Voice B").locator(".iu")).toHaveText("In use");
  await expect(row("Voice A").locator(".iu")).toHaveCount(0);

  const open = row("Voice A").getByRole("button", { name: "Open in Voice" });
  await expect.poll(() => opacity(row("Voice A").locator(".ahover"))).toBe(0);
  await row("Voice A").hover();
  await expect.poll(() => opacity(row("Voice A").locator(".ahover"))).toBe(1);
  await open.click();
  await expect(workspaceTab(page, "Review")).toHaveAttribute("aria-selected", "true");
  await expect(reviewTab(page, "Voice")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`.take[data-take="${a.lane.id}/${a.variant.id}"] .knm`)).toBeFocused();
});
