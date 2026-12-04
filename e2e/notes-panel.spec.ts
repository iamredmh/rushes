// Desk views, round 3, task N (Red, 4 Dec 2026): the notes panel. The list in headed groups, each card naming who wrote it
// and its mark, Fixed in <v> or Kept · <v> on the right; the Picks tab; the slim tab left on the window's edge when the
// panel is folded; and Undo at the foot of the tool strip (and Cmd/Ctrl+Z) for the last change you made to notes.
import type { Locator, Page } from "@playwright/test";
import { expect, notesPanel, reviewTab, test, toolStrip, videoReady } from "./fixture.js";

const card = (page: Page, id: string): Locator => page.locator(`.npanel .note[data-note="${id}"]`);
const groups = (page: Page): Locator => page.locator(".npanel .ngrp");
const undo = (page: Page): Locator => toolStrip(page).locator(".undotool");
const noteState = async (rushes: { api(m: string, p: string): Promise<any> }, id: string): Promise<string> =>
  (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === id).state;

test("the notes are grouped To do, With your agent, To check and Done; each card names who wrote it and its mark", async ({ page, rushes }) => {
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

  await expect(groups(page)).toHaveText(["To do · 1", "To check · 1", "Done · 2"]);
  // Each card under its heading, To check before Done.
  const order = await page.locator(".npanel .list > .ngrp, .npanel .list > .note").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.note ?? e.textContent));
  expect(order).toEqual(["To do · 1", plain, "To check · 1", boxed, "Done · 2", kept, done]);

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
  await page.getByRole("combobox", { name: "Filter notes" }).selectOption("done");
  await expect(groups(page)).toHaveText(["To check · 1", "Done · 2"]);
  await page.getByRole("combobox", { name: "Filter notes" }).selectOption("todo");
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

test("Picks lists the take each sound uses, and Open in Voice goes to it", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  const a = await rushes.addVariant("voice", "Voice A", { seconds: 2, freq: 220, video: "hero" });
  await rushes.addVariant("voice", "Voice B", { seconds: 2, freq: 330, video: "hero" });
  await rushes.addVariant("music", "Warm pad", { seconds: 2, freq: 110, video: "hero" });
  await rushes.api("PUT", "/api/picks", { video: "hero", lanes: { [a.lane.id]: a.variant.id } });
  await page.goto(rushes.url);
  await videoReady(page);

  const tab = notesPanel(page).getByRole("tab", { name: "Picks" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const rows = notesPanel(page).locator(".pkrow");
  await expect(rows.locator(".pkname")).toHaveText(["Voice A", /Warm pad|Nothing in use/]);
  await expect(rows.first().locator(".pkmeta")).toContainText("Voice");
  // The arrows move between the tabs, as on the others.
  await tab.press("ArrowLeft");
  await expect(notesPanel(page).getByRole("tab", { name: /^Activity/ })).toHaveAttribute("aria-selected", "true");
  await notesPanel(page).getByRole("tab", { name: "Picks" }).click();

  await rows.first().getByRole("button", { name: "Open in Voice: Voice A" }).click();
  await expect(reviewTab(page, "Voice")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`.take[data-take="${a.lane.id}/${a.variant.id}"] .knm`)).toBeFocused();

  // N (the Note tool) still reaches the note box from Picks.
  await reviewTab(page, "Timeline").click();
  await videoReady(page);
  await notesPanel(page).getByRole("tab", { name: "Picks" }).click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("m");
  await expect(notesPanel(page).getByRole("textbox", { name: "New note" })).toBeFocused();
  await expect(notesPanel(page).getByRole("tab", { name: /^Notes/ })).toHaveAttribute("aria-selected", "true");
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

test("Undo takes back marking a note done or reopening it, on the button or Cmd/Ctrl+Z; a new note ends what can be undone", async ({ page, rushes }) => {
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

  // In the note box, Cmd/Ctrl+Z is the box's own; a note added can't be taken back by the server, so it ends the list.
  await card(page, id).locator(".chk").click();
  await expect(undo(page)).toHaveAttribute("aria-disabled", "false");
  const box = notesPanel(page).getByRole("textbox", { name: "New note" });
  await box.fill("A second note.");
  await box.press("ControlOrMeta+z");
  expect(await noteState(rushes, id)).toBe("todo");
  await box.fill("A second note.");
  await box.press("Enter");
  await expect(notesPanel(page).locator(".note")).toHaveCount(2);
  await expect(undo(page)).toHaveAttribute("aria-disabled", "true");
});
