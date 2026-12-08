// Desk views, round 3, task N (Red, 4 Dec 2026): the notes panel. The list in headed groups, each card naming who wrote it
// and its mark, Fixed in <v> or Kept · <v> on the right; the slim tab left on the window's edge when the
// panel is folded; and Undo at the foot of the tool strip (and Cmd/Ctrl+Z) for the last change you made to notes.
import type { Locator, Page } from "@playwright/test";
import { expect, filmButton, notesPanel, reviewTab, test, toolStrip, videoReady, filterNotes } from "./fixture.js";

const card = (page: Page, id: string): Locator => page.locator(`.npanel .note[data-note="${id}"]`);
const groups = (page: Page): Locator => page.locator(".npanel .ngrp");
const undo = (page: Page): Locator => toolStrip(page).locator(".undotool");
const noteState = async (rushes: { api(m: string, p: string): Promise<any> }, id: string): Promise<string> =>
  (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === id).state;

test("the notes are grouped To do, With your agent, Check and Done; each card names who wrote it and its mark", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  const add = async (body: Record<string, unknown>) => (await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", ...body })).note.id as string;
  const boxed = await add({ t: 0.5, text: "Push in on the logo.", box: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } });
  const plain = await add({ t: 1, text: "Title lands late." });
  const kept = await add({ t: 1.5, text: "Warmer grade.", box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } });
  const done = await add({ t: 2, text: "Hold the end card." });
  await rushes.api("POST", "/api/replies", { replies: [{ id: boxed, reply: "Pushed in.", status: "done", fixVersion: "v1" }, { id: kept, reply: "Warmer.", status: "done", fixVersion: "v1" }] });
  await rushes.api("POST", `/api/notes/${kept}/keep`, {});
  await rushes.api("PATCH", `/api/notes/${done}`, { status: "done" });
  await page.goto(rushes.url);
  await videoReady(page);

  await expect(groups(page)).toHaveText(["To do · 1", "Check · 1", "Done · 2"]);
  // Each card under its heading, Check before Done.
  const order = await page.locator(".npanel .list > .ngrp, .npanel .list > .note").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.note ?? e.textContent));
  expect(order).toEqual(["To do · 1", plain, "Check · 1", boxed, "Done · 2", kept, done]);

  // Who, the time and the mark, numbered as the picture numbers them; Fixed in v1, or Kept · v1 once kept.
  await expect(card(page, plain).locator(".nav")).toHaveText("Y");
  await expect(card(page, plain).locator(".nby")).toHaveText("You");
  await expect(card(page, plain).locator(".nmk")).toHaveCount(0);
  await expect(card(page, boxed).locator(".nmk")).toHaveText("Box 1");
  await expect(card(page, kept).locator(".nmk")).toHaveText("Box 2");
  await expect(card(page, boxed).locator(".nchip")).toHaveText("Fixed in v1");
  await expect(card(page, kept).locator(".nchip")).toHaveText("Kept · v1");
  await expect(card(page, done).locator(".nchip")).toHaveCount(0);

  // The filter works inside the groups; an empty group doesn't show.
  await filterNotes(page, "Done");
  await expect(groups(page)).toHaveText(["Check · 1", "Done · 2"]);
  await filterNotes(page, "To do");
  await expect(groups(page)).toHaveText(["To do · 1"]);
});

test("a sent note, waiting on the agent, gets its own heading", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Sent along." });
  await page.goto(rushes.url);
  await videoReady(page);
  await page.getByRole("button", { name: /^Send/ }).first().click();
  await expect(groups(page)).toHaveText(["With your agent · 1"]);
});

test("folded, the notes leave a tab on the window's edge with the count, in every view; clicking it opens them", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  for (const t of [0.5, 1]) await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t, text: `At ${t}.` });
  await page.goto(rushes.url);
  await videoReady(page);
  const edge = page.getByRole("button", { name: /^Open notes/ });
  await expect(edge).toHaveCount(0);
  for (const view of ["2", "1", "3"]) {
    await page.keyboard.press(view);
    // Tracks starts with its notes closed (task V, Red 4 Dec 2026); the other views fold them with \.
    if (view !== "3") await page.keyboard.press("\\");
    await expect(notesPanel(page)).toBeHidden();
    await expect(edge).toBeVisible();
    await expect(edge).toHaveAccessibleName("Open notes, 2 to do");
    await expect(edge.locator(".nedge-n")).toHaveText("2");
    const box = (await edge.boundingBox())!;
    expect(box.x + box.width).toBeGreaterThan(1440 - 24);
    expect(box.width).toBeLessThan(40);
    await edge.click();
    await expect(notesPanel(page)).toBeVisible();
    await expect(edge).toHaveCount(0);
  }
});

test("Undo takes back marking a note done or reopening it, on the button or Cmd/Ctrl+Z; a new note is the next to take back", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Title lands a beat late." });
  const id = note.id as string;
  await page.goto(rushes.url);
  await videoReady(page);

  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");
  await expect(undo(page)).toHaveAttribute("data-tip", /^Nothing to undo · (⌘|Ctrl\+)Z$/);
  // The Proxies button stays under it, where there is one.
  await card(page, id).locator(".chk").click();
  await expect.poll(() => noteState(rushes, id)).toBe("done");
  await expect(undo(page)).toHaveAttribute("aria-disabled", "false");
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo marking done: Title lands a beat late\. · (⌘|Ctrl\+)Z$/);
  await undo(page).click();
  await expect.poll(() => noteState(rushes, id)).toBe("todo");
  await expect(groups(page)).toHaveText(["To do · 1"]);
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");

  // Reopening, and the keys.
  await rushes.api("PATCH", `/api/notes/${id}`, { status: "done" });
  await expect(groups(page)).toHaveText(["Done · 1"]);
  await card(page, id).locator(".chk").click();
  await expect.poll(() => noteState(rushes, id)).toBe("todo");
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo reopening/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => noteState(rushes, id)).toBe("done");

  // In the note box, Cmd/Ctrl+Z is the box's own. A note added is the next change to take back (Red, 4 Dec 2026).
  await card(page, id).locator(".chk").click();
  await expect(undo(page)).toHaveAttribute("aria-disabled", "false");
  const box = notesPanel(page).getByRole("textbox", { name: "New note" });
  await box.fill("A second note.");
  await box.press("ControlOrMeta+z");
  expect(await noteState(rushes, id)).toBe("todo");
  await box.fill("A second note.");
  await box.press("Enter");
  await expect(notesPanel(page).locator(".note")).toHaveCount(2);
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo add note: A second note\. · /);
});

// Red, 4 Dec 2026: "In order to remove a note, we just have a little cross on it… Add a little cross that removes it."
const cross = (page: Page, id: string): Locator => card(page, id).getByRole("button", { name: "Remove note" });
const ids = async (rushes: { api(m: string, p: string): Promise<any> }): Promise<string[]> => (await rushes.api("GET", "/api/notes")).notes.map((n: { id: string }) => n.id);

test("a note's cross shows on hover, removes it at once with Undo in the toast, and Undo brings it back with its words and mark", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  const add = async (body: Record<string, unknown>) => (await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", ...body })).note.id as string;
  const boxed = await add({ t: 0.5, text: "Push in on the logo.", box: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } });
  const other = await add({ t: 1, text: "Title lands late." });
  await page.goto(rushes.url);
  await videoReady(page);

  // Hidden until the card is hovered, top right, and showing it moves nothing.
  const head = card(page, boxed).locator(".nhead");
  const before = await head.boundingBox();
  await expect(cross(page, boxed)).toHaveCSS("opacity", "0");
  await card(page, boxed).hover();
  await expect(cross(page, boxed)).toHaveCSS("opacity", "1");
  await expect(cross(page, boxed)).toHaveAttribute("data-tip", "Remove note");
  expect(await head.boundingBox()).toEqual(before);
  const c = (await card(page, boxed).boundingBox())!;
  const x = (await cross(page, boxed).boundingBox())!;
  expect(x.x + x.width).toBeGreaterThan(c.x + c.width - 12);
  expect(x.y).toBeLessThan(c.y + 12);

  await cross(page, boxed).click();
  await expect(card(page, boxed)).toHaveCount(0);
  await expect.poll(() => ids(rushes)).toEqual([other]);
  const toast = page.getByRole("status").filter({ hasText: "Note removed" });
  await expect(toast).toBeVisible();
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo remove note: Push in on the logo\. · /);

  // The toast's Undo puts it back as it was: same id, words and box.
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(card(page, boxed)).toBeVisible();
  await expect(card(page, boxed).locator(".nx")).toHaveText("Push in on the logo.");
  await expect(card(page, boxed).locator(".nmk")).toHaveText("Box 1");
  const back = (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === boxed);
  expect(back).toMatchObject({ text: "Push in on the logo.", box: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 }, t: 0.5 });
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");

  // Removed again, Undo on the tool strip (and Cmd/Ctrl+Z) brings it back too.
  await card(page, boxed).hover();
  await cross(page, boxed).click();
  await expect(card(page, boxed)).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+z");
  await expect(card(page, boxed)).toBeVisible();
  await expect(card(page, boxed).locator(".nmk")).toHaveText("Box 1");
  expect((await ids(rushes)).sort()).toEqual([boxed, other].sort());
});

test("the selected card always shows its cross; a note added is removed again by Undo", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Title lands late." });
  await page.goto(rushes.url);
  await videoReady(page);
  await card(page, note.id).locator(".nx").click();
  await expect(card(page, note.id)).toHaveAttribute("aria-current", "true");
  await page.mouse.move(4, 450);
  await expect(cross(page, note.id)).toHaveCSS("opacity", "1");

  const box = notesPanel(page).getByRole("textbox", { name: "New note" });
  await box.fill("Warmer grade.");
  await box.press("Enter");
  await expect(notesPanel(page).locator(".note")).toHaveCount(2);
  await expect(undo(page)).toHaveAttribute("data-tip", /^Undo add note: Warmer grade\. · /);
  await undo(page).click();
  await expect(notesPanel(page).locator(".note")).toHaveCount(1);
  await expect.poll(() => ids(rushes)).toEqual([note.id]);
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");
});

test("a shelved film's cards, which only look, have no cross", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut("Hero cut", "Hero");
  await rushes.addCut("Cutdown cut", "Cutdown");
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "cutdown", version: "v1", scope: "point", t: 0.5, text: "Cutdown fix." });
  await rushes.api("PUT", "/api/videos/cutdown/shelve", { shelved: true });
  await page.goto(rushes.url);
  await videoReady(page);
  await filmButton(page).click();
  await page.getByRole("menuitem", { name: "Open Cutdown" }).click();
  await videoReady(page);
  await expect(page.locator(".shbanner")).toContainText("Shelved");
  await expect(card(page, note.id)).toBeVisible();
  await card(page, note.id).hover();
  await expect(card(page, note.id).getByRole("button", { name: "Remove note" })).toHaveCount(0);
});
