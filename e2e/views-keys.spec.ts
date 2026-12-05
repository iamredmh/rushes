import type { Page } from "@playwright/test";
import { expect, monitor, notesPanel, test, toolButton, videoReady } from "./fixture.js";

// Task V (Red, 4 Dec 2026, the mockup's keys): 1 2 3 pick a view, H hides the panels in any view, N folds the notes, B the
// Cuts bin, P Tracks' small picture; each view keeps its own panels; a switch and a tool say so in a toast; the panels
// glide between views (not with reduced motion); none of the keys fire while you type.

const shell = (page: Page) => page.locator(".shell");
const toast = (page: Page) => page.locator(".toast");
const bin = (page: Page) => page.getByRole("complementary", { name: "Cuts" });
const viewButton = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });

test("1, 2 and 3 switch views and name them for a moment; Shift with a number opens a place", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  await expect(toast(page)).toHaveText("Theatre");
  await page.keyboard.press("3");
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  await expect(toast(page)).toHaveText("Tracks · P shows a small picture");
  await page.keyboard.press("2");
  await expect(shell(page)).not.toHaveClass(/dv-tracks|dv-theatre/);
  await expect(toast(page)).toHaveText("Cutting room");
  await expect(toast(page)).toHaveCount(0, { timeout: 4000 });
  // The tooltips name the new keys.
  await expect(viewButton(page, "Theatre")).toHaveAttribute("data-tip", "Theatre · 1");
  await expect(toolButton(page, "Note")).toHaveAttribute("data-tip", "Note at the playhead · M");
  // Shift 8 is Assets now, and Shift 2 the Timeline again; 2 on Assets brings you back to the cut in Cutting room.
  await page.keyboard.press("Shift+Digit8");
  await expect(page.getByRole("tab", { name: /^Assets/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("3");
  await videoReady(page);
  await expect(shell(page)).toHaveClass(/dv-tracks/);
});

test("H hides the panels in Cutting room and Tracks too; Escape brings them back", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  for (const view of ["2", "3"]) {
    await page.keyboard.press(view);
    await page.keyboard.press("h");
    await expect(shell(page)).toHaveClass(/dv-hid/);
    await expect(page.getByRole("button", { name: /Panels hidden/ })).toBeVisible();
    await expect(bin(page)).toHaveCount(0);
    // The picture alone, the width of the window (in Tracks too, which otherwise puts it away).
    await expect.poll(async () => Math.round((await monitor(page).boundingBox())?.width ?? 0)).toBe(1440);
    await expect(page.locator("header.top")).toHaveCSS("opacity", "0");
    await page.keyboard.press("Escape");
    await expect(shell(page)).not.toHaveClass(/dv-hid/);
  }
  await expect(viewButton(page, "Hide panels")).toHaveAttribute("data-tip", "Hide panels · H");
});

test("each view keeps its own notes: closed in Tracks at first, N folds them in one view only, remembered", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(notesPanel(page)).toBeVisible();
  await page.keyboard.press("3");
  await expect(notesPanel(page)).toBeHidden();
  await page.keyboard.press("n");
  await expect(notesPanel(page)).toBeVisible();
  await page.keyboard.press("1");
  await expect(notesPanel(page)).toBeVisible();
  await page.keyboard.press("n");
  await expect(notesPanel(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /^Open notes/ })).toBeVisible();
  await page.keyboard.press("2");
  await expect(notesPanel(page)).toBeVisible();
  await page.reload();
  await videoReady(page);
  await expect(notesPanel(page)).toBeVisible();
  await page.keyboard.press("1");
  await expect(notesPanel(page)).toBeHidden();
  await page.keyboard.press("3");
  await expect(notesPanel(page)).toBeVisible();
});

test("B is Cutting room's bin and P Tracks' small picture; elsewhere a toast says where they live", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(bin(page)).toBeVisible();
  await page.keyboard.press("b");
  await expect(bin(page)).toHaveCount(0);
  await page.keyboard.press("b");
  await expect(bin(page)).toBeVisible();
  await page.keyboard.press("p");
  await expect(toast(page)).toHaveText("P shows a small picture in Tracks · 3");
  await expect(shell(page)).not.toHaveClass(/dv-pip/);

  await page.keyboard.press("3");
  expect((await monitor(page).boundingBox())?.height ?? 0).toBeLessThan(2);
  await page.keyboard.press("p");
  await expect(shell(page)).toHaveClass(/dv-pip/);
  await expect.poll(async () => (await monitor(page).boundingBox())?.height ?? 0).toBeGreaterThan(150);
  await page.keyboard.press("b");
  await expect(toast(page)).toHaveText("The Cuts bin lives in Cutting room · 2");
  // The small picture is remembered for the project.
  await page.reload();
  await videoReady(page);
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  await expect(shell(page)).toHaveClass(/dv-pip/);
});

test("the tools' new keys: M note, R box, T point, D draw, Shift P proxies; picking a mark says what to do", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("r");
  await expect(toolButton(page, "Box")).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page)).toHaveText("Box: drag on the picture.");
  await page.keyboard.press("t");
  await expect(toolButton(page, "Point")).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page)).toHaveText("Point: click the picture.");
  await page.keyboard.press("1");
  await page.keyboard.press("d");
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page)).toHaveText("Draw: drag on the picture. Panels go see-through as you pass over them.");
  await page.keyboard.press("v");
  await expect(toolButton(page, "Select")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("m");
  const box = page.getByRole("textbox", { name: "New note" });
  await expect(box).toBeFocused();

  // Typing in the note: none of the keys fire.
  await page.keyboard.type("1 2 3 h n b p r t d m `");
  await expect(box).toHaveValue("1 2 3 h n b p r t d m `");
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  await expect(shell(page)).not.toHaveClass(/dv-hid/);
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "false");
});

test("the panels glide between views, and keep still with reduced motion", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  // Whether any panel was set moving (an inline translate) since the last look.
  const watch = () =>
    page.evaluate(() => {
      const w = window as unknown as { __glided: boolean; __glideObs?: MutationObserver };
      w.__glided = false;
      w.__glideObs?.disconnect();
      w.__glideObs = new MutationObserver((ms) => {
        // Set and let go in one task, so it shows in the value the style had before the next change.
        if (ms.some((m) => /translate:/.test(m.oldValue ?? ""))) w.__glided = true;
      });
      w.__glideObs.observe(document.body, { attributes: true, attributeFilter: ["style"], attributeOldValue: true, subtree: true });
    });
  const glided = () => page.evaluate(() => (window as unknown as { __glided: boolean }).__glided);
  await watch();
  await page.keyboard.press("1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  await expect.poll(glided).toBe(true);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await watch();
  await page.keyboard.press("2");
  await expect(shell(page)).not.toHaveClass(/dv-theatre/);
  await page.waitForTimeout(200);
  expect(await glided()).toBe(false);
});
