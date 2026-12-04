import type { Page } from "@playwright/test";
import { expect, test, videoReady, notesPanel, toolButton } from "./fixture.js";

// Red, 4 Dec 2026: Draw and Point. Point drops a pin with one click; Draw draws freehand strokes, several to a drawing.
// Each waits on the note being written, as a box does, and saves with it. Only the selected note's mark is ever drawn on
// the picture, with its number; clicking a card selects it and moves the playhead to it.

const pic = async (page: Page) => (await page.locator(".pic").boundingBox())!;
const cards = (page: Page) => notesPanel(page).locator(".list > .note");
const newNote = (page: Page) => page.getByRole("textbox", { name: "New note" });

/** One stroke across the picture, from (x0, y0) to (x1, y1) as fractions of it. */
async function stroke(page: Page, x0: number, y0: number, x1: number, y1: number) {
  const p = await pic(page);
  await page.mouse.move(p.x + p.width * x0, p.y + p.height * y0);
  await page.mouse.down();
  await page.mouse.move(p.x + p.width * ((x0 + x1) / 2), p.y + p.height * ((y0 + y1) / 2 + 0.05), { steps: 4 });
  await page.mouse.move(p.x + p.width * x1, p.y + p.height * y1, { steps: 4 });
  await page.mouse.up();
}

test("Point drops a pin with one click, goes back to Select, and the pin saves with the note", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await toolButton(page, "Point").click();
  await expect(toolButton(page, "Point")).toHaveAttribute("aria-pressed", "true");
  const p = await pic(page);
  await page.mouse.click(p.x + p.width * 0.25, p.y + p.height * 0.75);
  // The pin waits on the note; the tool is Select again and the picture didn't start playing.
  await expect(page.getByRole("button", { name: "Remove point" })).toBeVisible();
  await expect(page.locator(".pic .mkpin:not(.saved)")).toHaveCount(1);
  await expect(toolButton(page, "Select")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Play · Space", exact: true })).toBeVisible();

  await newNote(page).fill("Look here");
  await newNote(page).press("Enter");
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove point" })).toHaveCount(0);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(Math.abs(notes[0].pin.x - 0.25)).toBeLessThan(0.02);
  expect(Math.abs(notes[0].pin.y - 0.75)).toBeLessThan(0.02);
  expect(notes[0].box).toBeNull();
});

test("Draw takes several strokes as one drawing, ends when the note is written, and saves it simplified", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await toolButton(page, "Draw").click();
  await stroke(page, 0.1, 0.2, 0.6, 0.3);
  // Draw stays on for the next stroke; the drawing waits on the note.
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Remove drawing" })).toBeVisible();
  await stroke(page, 0.2, 0.6, 0.8, 0.7);
  await expect(page.locator(".pic .mkdraw:not(.saved) path")).toHaveAttribute("d", /^M[^M]+M[^M]+$/);
  // Writing the note ends the drawing: the tool goes back.
  await newNote(page).click();
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.type("Follow these lines");
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(1);
  await expect(page.locator(".pic .mkdraw:not(.saved)")).toHaveCount(0);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  const strokes = notes[0].drawing.strokes as [number, number][][];
  expect(strokes).toHaveLength(2);
  for (const s of strokes) {
    expect(s.length).toBeGreaterThanOrEqual(2);
    expect(s.length).toBeLessThan(12);
    for (const [x, y] of s) expect(x >= 0 && x <= 1 && y >= 0 && y <= 1).toBe(true);
  }
  expect(Math.abs(strokes[0][0][0] - 0.1)).toBeLessThan(0.02);
  expect(Math.abs(strokes[1].at(-1)![1] - 0.7)).toBeLessThan(0.02);
});

test("clicking a card selects it, moves the playhead to it and shows its mark alone, numbered", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  // Three marked notes and a plain one: a drawing at 0.5 s, a box at 1 s, a pin at 1.5 s, nothing at 0.2 s.
  const at = (t: number, text: string, extra: object) =>
    rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t, frame: Math.round(t * 30), text, ...extra });
  await at(0.2, "Plain note", {});
  await at(0.5, "The drawn one", { drawing: { strokes: [[[0.1, 0.1], [0.4, 0.4]]] } });
  await at(1, "The boxed one", { box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } });
  await at(1.5, "The pinned one", { pin: { x: 0.8, y: 0.3 } });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(cards(page)).toHaveCount(4);
  // Nothing selected: no mark on the picture.
  await expect(page.locator(".pic .bx.saved, .pic .mkpin.saved, .pic .mkdraw.saved, .pic .mkno")).toHaveCount(0);

  await cards(page).filter({ hasText: "The pinned one" }).locator(".nx").click();
  await expect(cards(page).filter({ hasText: "The pinned one" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByLabel("Timecode")).toContainText("0:01.50");
  await expect(page.locator(".pic .mkpin.saved")).toHaveCount(1);
  await expect(page.locator(".pic .bx.saved, .pic .mkdraw.saved")).toHaveCount(0);
  await expect(page.locator(".pic .mkno")).toHaveText("3");

  await cards(page).filter({ hasText: "The drawn one" }).locator(".nx").click();
  await expect(page.getByLabel("Timecode")).toContainText("0:00.50");
  await expect(page.locator(".pic .mkdraw.saved path")).toHaveAttribute("d", "M10 10L40 40");
  await expect(page.locator(".pic .bx.saved, .pic .mkpin.saved")).toHaveCount(0);
  await expect(page.locator(".pic .mkno")).toHaveText("1");

  await cards(page).filter({ hasText: "The boxed one" }).locator(".nx").click();
  await expect(page.locator(".pic .bx.saved")).toHaveCount(1);
  await expect(page.locator(".pic .mkno")).toHaveText("2");

  // A plain note has no mark and no number.
  await cards(page).filter({ hasText: "Plain note" }).locator(".nx").click();
  await expect(page.getByLabel("Timecode")).toContainText("0:00.20");
  await expect(page.locator(".pic .bx.saved, .pic .mkpin.saved, .pic .mkdraw.saved, .pic .mkno")).toHaveCount(0);
});

test("in Theatre, Draw and Point see through a panel to the picture", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit1");
  await expect(page.locator(".shell")).toHaveClass(/dv-theatre/);
  const notes = (await notesPanel(page).boundingBox())!;
  const x = notes.x + 40;
  const y = notes.y + notes.height * 0.45;
  for (const tool of ["Point", "Draw"] as const) {
    await toolButton(page, tool).click();
    // The listener is attached in an effect after the click, so move until the panel ghosts.
    await expect(async () => {
      await page.mouse.move(x - 4, y);
      await page.mouse.move(x, y);
      await expect(notesPanel(page)).toHaveClass(/dvghost/, { timeout: 500 });
    }).toPass({ timeout: 5000 });
    if (tool === "Point") {
      await page.mouse.click(x, y);
      await expect(page.getByRole("button", { name: "Remove point" })).toBeVisible();
      // Back to Select: the panel is solid again.
      await expect(notesPanel(page)).not.toHaveClass(/dvghost/);
    } else {
      await page.mouse.down();
      await page.mouse.move(x + 80, y + 50, { steps: 5 });
      await page.mouse.up();
      // A drawing replaces the pin: one mark per note.
      await expect(page.getByRole("button", { name: "Remove drawing" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Remove point" })).toHaveCount(0);
      await toolButton(page, "Select").click();
      await expect(notesPanel(page)).not.toHaveClass(/dvghost/);
    }
  }
});
