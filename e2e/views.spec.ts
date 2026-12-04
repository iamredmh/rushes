import type { Page } from "@playwright/test";
import { expect, test, videoReady, monitor, notesPanel, timelinePanel, toolStrip } from "./fixture.js";

// The cut's three views (Red, 3 Dec 2026): Theatre floats the panels over a full-screen picture, Cutting room is the
// desk as it was, Tracks puts the picture away. Shift 1-3 and ` switch; H hides Theatre's panels; the box tool sees
// through a panel in Theatre.

const viewButton = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
const shell = (page: Page) => page.locator(".shell");
const dock = (page: Page) => page.locator(".tl > .dock");

test("a project opens in Cutting room, and the switch moves between the three views", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(viewButton(page, "Cutting room")).toHaveAttribute("aria-pressed", "true");
  await expect(shell(page)).not.toHaveClass(/dv-theatre|dv-tracks/);

  await viewButton(page, "Theatre").click();
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  // The picture fills the window; the notes and the dock float over it.
  const mon = (await monitor(page).boundingBox())!;
  expect(Math.round(mon.x)).toBe(0);
  expect(Math.round(mon.width)).toBe(1440);
  const notes = (await notesPanel(page).boundingBox())!;
  expect(notes.x + notes.width).toBeLessThan(1440);
  expect(notes.y).toBeGreaterThan(40);
  await expect(dock(page)).toBeVisible();
  await expect(page.locator(".rtabrow")).toBeHidden();

  // ` goes back to the last working view, and Shift 3 opens Tracks, where the picture is put away.
  await page.keyboard.press("`");
  await expect(shell(page)).not.toHaveClass(/dv-theatre/);
  await page.keyboard.press("Shift+Digit3");
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  expect((await monitor(page).boundingBox())?.height ?? 0).toBeLessThan(2);
  const panel = (await timelinePanel(page).boundingBox())!;
  expect(panel.height).toBeGreaterThan(400);

  // The view is remembered for the project.
  await page.reload();
  await videoReady(page);
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  await page.keyboard.press("Shift+Digit2");
  await expect(shell(page)).not.toHaveClass(/dv-tracks/);
});

test("in Theatre, H hides the panels and the box tool draws through a panel", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);

  await page.keyboard.press("h");
  await expect(shell(page)).toHaveClass(/dv-hid/);
  await expect(page.getByRole("button", { name: /Panels hidden/ })).toBeVisible();
  await expect(notesPanel(page)).toHaveCSS("opacity", "0");
  await page.keyboard.press("h");
  await expect(shell(page)).not.toHaveClass(/dv-hid/);

  // With the box tool on, the notes panel under the pointer turns to a ghost and lets the drag reach the picture.
  await page.keyboard.press("b");
  const notes = (await notesPanel(page).boundingBox())!;
  const x = notes.x + 40;
  const y = notes.y + notes.height * 0.45;
  // The listener is attached in an effect after B, so under load the first move can land before it: move until it ghosts.
  await expect(async () => {
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await expect(notesPanel(page)).toHaveClass(/ghost/, { timeout: 500 });
  }).toPass({ timeout: 5000 });
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 50, { steps: 5 });
  await page.mouse.up();
  // The box is drawn (it waits on the note box as an attachment), the tool is back to Select and the panel is solid again.
  await expect(page.getByRole("button", { name: "Remove box" })).toBeVisible();
  await expect(notesPanel(page)).not.toHaveClass(/ghost/);
  await expect(toolStrip(page)).toBeVisible();
});
