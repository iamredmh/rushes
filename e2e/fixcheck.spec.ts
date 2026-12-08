// Before / After and the fix check (noteState.ts): a note the agent fixed in a newer cut is compared on one key, then
// kept or sent back. Send is never pressed here.
import type { Locator, Page } from "@playwright/test";
import { cutButton, expect, type Rushes, test, videoReady } from "./fixture.js";

const card = (page: Page, id: string): Locator => page.locator(`.npanel .note[data-note="${id}"]`);
const label = (page: Page): Locator => page.locator(".monitor .cmplabel");
const filterMenu = async (page: Page): Promise<Locator> => {
  await page.locator(".npanel").getByRole("button", { name: "Filter notes" }).click();
  return page.getByRole("menu", { name: "Filter notes" });
};
const main = (page: Page): Locator => page.locator(".monitor .frame video:not(.cmpvid)");
const timeOf = (v: Locator): Promise<number> => v.evaluate((el: HTMLVideoElement) => el.currentTime);

/** A note on v1 at 1.5 s with a box, fixed by the agent in v2 at 2.1 s (its reply over the agent's own route). */
async function fixedNote(rushes: Rushes, text = "Title card too short."): Promise<string> {
  const { note } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.5, text, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } });
  return note.id as string;
}
async function fix(rushes: Rushes, id: string): Promise<void> {
  await rushes.api("POST", "/api/replies", { replies: [{ id, reply: "Held 0.6 s longer.", status: "done", fixT: 2.1, fixVersion: "v2" }] });
}

test("Before / After shows the cut the note was written on and the cut that fixed it, each at its time, on one key", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const id = await fixedNote(rushes);
  await rushes.addCut("held title");
  await fix(rushes, id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  const c = card(page, id);
  // Not selected: no switch, and nothing over the picture.
  await expect(c.getByRole("group", { name: "Before or after the fix" })).toHaveCount(0);
  await c.locator(".t").click();
  const sw = c.getByRole("group", { name: "Before or after the fix" });
  await expect(sw).toBeVisible();
  await expect(label(page)).toHaveCount(0);

  // A: Before, the cut the note was written on, paused at the note's time, with its box.
  await page.keyboard.press("a");
  await expect(label(page)).toHaveText("Before · Cut v1");
  const before = page.locator(".monitor .cmpvid[data-version=v1]");
  await expect(before).toBeVisible();
  await expect.poll(() => timeOf(before), { timeout: 10_000 }).toBeCloseTo(1.5, 1);
  await expect(page.locator(".monitor .bx.saved")).toBeVisible();
  await expect(sw.getByRole("button", { name: "Before" })).toHaveAttribute("aria-pressed", "true");

  // A again: After, the fixing cut (the one on the desk), at the fix's time.
  await page.keyboard.press("a");
  await expect(label(page)).toHaveText("After · Cut v2");
  await expect(before).toBeHidden();
  await expect.poll(() => timeOf(main(page))).toBeCloseTo(2.1, 1);
  await expect(page.locator(".monitor .bx.saved")).toBeVisible();
  await expect(sw.getByRole("button", { name: "After" })).toHaveAttribute("aria-pressed", "true");

  // The switch over the picture flips it too, and so does the card's.
  await page.locator(".monitor .cmpbar").getByRole("button", { name: "Before" }).click();
  await expect(label(page)).toHaveText("Before · Cut v1");
  await sw.getByRole("button", { name: "After" }).click();
  await expect(label(page)).toHaveText("After · Cut v2");

  // Esc ends it; the desk is still on v2.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await expect(label(page)).toHaveCount(0);
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");

  // Play ends it as well.
  await page.keyboard.press("a");
  await expect(label(page)).toHaveText("Before · Cut v1");
  await page.keyboard.press(" ");
  await expect(label(page)).toHaveCount(0);
  await page.keyboard.press(" ");

  // The key is in the shortcuts.
  await page.keyboard.press("?");
  const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(keys).toContainText("Before or after, on a fixed note");
  await expect(keys).toContainText("Keep or send back a fix");
});

test("Keep: a fixed note is to check, under its own filter, until it is kept; K keeps the selected one", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const a = await fixedNote(rushes, "Title card too short.");
  const b = await fixedNote(rushes, "Logo too small.");
  await rushes.addCut("held title");
  await fix(rushes, a);
  await fix(rushes, b);
  await page.goto(rushes.url);
  await videoReady(page);
  const ca = card(page, a);
  await expect(ca.getByRole("group", { name: "Check the fix" })).toBeVisible();
  // Check, with its count, only while there is something to check.
  const menu = await filterMenu(page);
  await expect(menu.getByRole("menuitemradio")).toHaveText(["All", "To do", "Done", "Check2"]);
  await menu.getByRole("menuitemradio", { name: /^Check/ }).click();
  await expect(page.locator(".npanel .note")).toHaveCount(2);

  await ca.getByRole("button", { name: "Keep" }).click();
  await expect.poll(async () => (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === a).checked).toBe(true);
  await expect(page.locator(".npanel .note")).toHaveCount(1);
  await expect((await filterMenu(page)).getByRole("menuitemradio", { name: /^Check/ })).toHaveText("Check1");
  await page.keyboard.press("Escape");

  // K on the selected note.
  const cb = card(page, b);
  await cb.locator(".t").click();
  await page.keyboard.press("k");
  await expect.poll(async () => (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === b).checked).toBe(true);
  await expect(page.locator(".npanel .none")).toHaveText("Nothing to check.");

  // Kept: a quiet mark on the card, no buttons, still done.
  await (await filterMenu(page)).getByRole("menuitemradio", { name: "All" }).click();
  await expect((await filterMenu(page)).getByRole("menuitemradio", { name: /^Check/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Desk views, round 3 (Red, 4 Dec 2026): the card's chip says so, with the cut the fix is in.
  await expect(ca.locator(".nchip")).toHaveText("Kept · v2");
  await expect(ca.getByRole("group", { name: "Check the fix" })).toHaveCount(0);
  await expect(ca).toHaveClass(/\bdone\b/);
});

test("Send back: the one line, Esc cancels, and the note lands in To do with the user's reply", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const id = await fixedNote(rushes);
  await rushes.addCut("held title");
  await fix(rushes, id);
  await page.goto(rushes.url);
  await videoReady(page);
  const c = card(page, id);
  const line = c.getByRole("textbox", { name: "What's still wrong?" });

  // Esc cancels, and leaves the note to check.
  await c.getByRole("button", { name: "Send back" }).click();
  await expect(line).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(line).toHaveCount(0);
  await expect(c.getByRole("group", { name: "Check the fix" })).toBeVisible();

  // X opens it on the selected note.
  await c.locator(".t").click();
  await page.keyboard.press("x");
  await expect(line).toBeFocused();
  await line.fill("Still cut off at the end");
  await page.keyboard.press("Enter");

  await expect.poll(async () => (await rushes.api("GET", "/api/notes")).notes.find((n: { id: string }) => n.id === id)).toMatchObject({ status: "todo", batch: null, checked: null, state: "todo" });
  const { notes } = await rushes.api("GET", "/api/notes");
  expect(notes.find((n: { id: string }) => n.id === id).replies.at(-1)).toMatchObject({ by: "user", text: "Still cut off at the end", back: true });
  // On the card: to do again, the user's line in its thread, nothing left to check.
  await expect(c).not.toHaveClass(/\bdone\b/);
  await expect(c.locator(".nline.user .ntext")).toHaveText("Still cut off at the end");
  await expect(c.getByRole("group", { name: "Check the fix" })).toHaveCount(0);
  await (await filterMenu(page)).getByRole("menuitemradio", { name: "To do" }).click();
  await expect(page.locator(`.npanel .note[data-note="${id}"]`)).toBeVisible();
});
