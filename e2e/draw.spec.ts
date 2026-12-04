import type { Page } from "@playwright/test";
import { expect, test, videoReady, notesPanel, toolButton, toolStrip } from "./fixture.js";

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
  // One path a stroke (each in its own colour, Red, 4 Dec 2026).
  await expect(page.locator(".pic .mkdraw:not(.saved) path")).toHaveCount(2);
  await expect(page.locator(".pic .mkdraw:not(.saved) path").first()).toHaveAttribute("d", /^M[^M]+$/);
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
  await page.keyboard.press("1");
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

// Round 3 fixes (Red, 4 Dec 2026): the pen's three colours, picked from a flyout on Draw, and Undo for a waiting stroke.
const swatch = (page: Page, name: "Green" | "Red" | "Blue") => toolStrip(page).getByRole("group", { name: "Pen colour" }).getByRole("button", { name, exact: true });
const waitingPaths = (page: Page) => page.locator(".pic .mkdraw:not(.saved) path");
const undo = (page: Page) => toolStrip(page).locator(".undotool");
/** Picks a colour from Draw's flyout, which opens on hover. */
async function pickPen(page: Page, name: "Green" | "Red" | "Blue") {
  await toolButton(page, "Draw").hover();
  await swatch(page, name).click();
}

test("hovering Draw offers green, red and blue; a colour picked turns Draw on, and the stroke is drawn in it", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(swatch(page, "Blue")).toBeHidden();
  await toolButton(page, "Draw").hover();
  for (const name of ["Green", "Red", "Blue"] as const) {
    await expect(swatch(page, name)).toBeVisible();
    await expect(swatch(page, name)).toHaveAttribute("data-tip", name);
  }
  // Red is the pen's colour until another is picked.
  await expect(swatch(page, "Red")).toHaveAttribute("aria-pressed", "true");
  await swatch(page, "Blue").click();
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "true");
  await stroke(page, 0.2, 0.3, 0.7, 0.4);
  await expect(waitingPaths(page)).toHaveCount(1);
  await expect(waitingPaths(page)).toHaveClass(/pen-blue/);
  expect(await waitingPaths(page).evaluate((el) => getComputedStyle(el).stroke)).toBe("rgb(47, 128, 255)");
  // The note field's Drawing chip shows the colour used.
  await expect(page.locator(".chipx .pendot")).toHaveCount(1);
  await expect(page.locator(".chipx .pendot")).toHaveClass(/pen-blue/);
  // Remembered for the project: D turns Draw on in blue after a reload.
  await page.reload();
  await videoReady(page);
  await toolButton(page, "Draw").hover();
  await expect(swatch(page, "Blue")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(5, 450);
  await page.keyboard.press("d");
  await stroke(page, 0.2, 0.6, 0.7, 0.7);
  await expect(waitingPaths(page)).toHaveClass(/pen-blue/);
});

test("two strokes in two colours save with the note, and the selected note draws each in its colour", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await pickPen(page, "Green");
  await stroke(page, 0.1, 0.2, 0.4, 0.4);
  await pickPen(page, "Blue");
  await stroke(page, 0.5, 0.5, 0.9, 0.7);
  await expect(page.locator(".chipx .pendot")).toHaveCount(2);
  await newNote(page).click();
  await page.keyboard.type("In the green circle tighten; in the blue one brighten");
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(1);
  const { notes } = await rushes.api("GET", "/api/notes?stage=picture");
  expect(notes[0].drawing.colors).toEqual(["green", "blue"]);
  expect(notes[0].drawing.strokes).toHaveLength(2);

  await cards(page).first().locator(".nx").click();
  const saved = page.locator(".pic .mkdraw.saved path");
  await expect(saved).toHaveCount(2);
  await expect(saved.nth(0)).toHaveClass(/pen-green/);
  await expect(saved.nth(1)).toHaveClass(/pen-blue/);
  expect(await saved.nth(0).evaluate((el) => getComputedStyle(el).stroke)).toBe("rgb(34, 224, 107)");
});

test("Cmd/Ctrl+Z and Undo take back the last waiting stroke, then the drawing; in the note field Cmd+Z stays the field's", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(undo(page)).toHaveAttribute("data-tip", /^Nothing to undo · (⌘|Ctrl\+)Z$/);
  await pickPen(page, "Green");
  await stroke(page, 0.1, 0.2, 0.4, 0.4);
  await pickPen(page, "Blue");
  await stroke(page, 0.5, 0.5, 0.9, 0.7);
  await expect(waitingPaths(page)).toHaveCount(2);
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo stroke · (⌘|Ctrl\+)Z$/);

  // In the note field, Cmd/Ctrl+Z is the field's own undo: the strokes stay.
  await newNote(page).click();
  await page.keyboard.type("x");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(waitingPaths(page)).toHaveCount(2);
  await newNote(page).fill("");
  await newNote(page).blur();

  await page.keyboard.press("ControlOrMeta+z");
  await expect(waitingPaths(page)).toHaveCount(1);
  await expect(waitingPaths(page)).toHaveClass(/pen-green/);
  await expect(page.locator(".chipx .pendot")).toHaveCount(1);
  await undo(page).click();
  await expect(page.locator(".pic .mkdraw")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove drawing" })).toHaveCount(0);
  await expect(undo(page)).toHaveAttribute("data-tip", /^Nothing to undo · (⌘|Ctrl\+)Z$/);

  // A waiting box goes the same way.
  await toolButton(page, "Box").click();
  const p = await pic(page);
  await page.mouse.move(p.x + p.width * 0.2, p.y + p.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(p.x + p.width * 0.5, p.y + p.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Remove box" })).toBeVisible();
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo box · /);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("button", { name: "Remove box" })).toHaveCount(0);
});
