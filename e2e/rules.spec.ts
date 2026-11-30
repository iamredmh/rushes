// §41 house rules on the desk: the agent's offer at the top of the notes panel (Keep rule, Edit first, No thanks), "Make
// a house rule" on the selected note, and Plan › House rules. The agent's offers go in over its own route (no desk
// header); every keep, add, switch and remove is the user's, in the page. Send is never pressed here.
import type { Page } from "@playwright/test";
import { expect, openPlanPage, planTab, type Rushes, test } from "./fixture.js";

async function notes(rushes: Rushes, texts: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const text of texts) ids.push((await rushes.api("POST", "/api/notes", { stage: "script", scope: "whole", text })).note.id);
  return ids;
}
const offer = (page: Page) => page.getByRole("region", { name: "Your agent suggests a house rule" });
const stored = async (rushes: Rushes) => (await rushes.api("GET", "/api/rules")).rules as { text: string; status: string; by: string }[];

test("the agent's offer waits at the top of the notes panel; Keep rule turns it on", async ({ page, rushes }) => {
  const from = await notes(rushes, ["The effects are too loud", "Effects over the music again"]);
  await rushes.api("POST", "/api/rules/offer", { text: "Sound effects sit 3 dB under the music.", from });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await openPlanPage(page, "Script");
  const card = offer(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Sound effects sit 3 dB under the music.");
  await expect(card).toContainText("From 2 notes of yours. Nothing changes until you keep it.");
  // An offer waiting puts a dot on the House rules tab.
  await expect(planTab(page, "House rules").locator(".dot")).toBeVisible();
  await card.getByRole("button", { name: "Keep rule" }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => stored(rushes)).toEqual([expect.objectContaining({ text: "Sound effects sit 3 dB under the music.", status: "on", by: "agent" })]);
});

test("Edit first keeps the rule in the user's words; No thanks drops an offer", async ({ page, rushes }) => {
  const from = await notes(rushes, ["one", "two"]);
  await rushes.api("POST", "/api/rules/offer", { text: "Slower fades.", from });
  await rushes.api("POST", "/api/rules/offer", { text: "Bigger logo.", from });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  await openPlanPage(page, "Script");
  // The first offer; once it is a field its words are the field's value, so it is found by place, not text.
  const first = offer(page).first();
  await expect(first).toContainText("Slower fades.");
  await first.getByRole("button", { name: "Edit first" }).click();
  const field = first.getByRole("textbox", { name: "The rule, in your words" });
  await field.fill("Fades last at least half a second.");
  await field.press("Enter");
  await offer(page).filter({ hasText: "Bigger logo." }).getByRole("button", { name: "No thanks" }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect.poll(() => stored(rushes)).toEqual([expect.objectContaining({ text: "Fades last at least half a second.", status: "on" })]);
});

test("Make a house rule on the selected note; Plan › House rules switches, edits, adds and removes", async ({ page, rushes }) => {
  await rushes.addCut("first cut");
  const { note: n } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.5, text: "Let the pad fall away under the last line." });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(rushes.url);
  const note = page.locator(`.npanel .note[data-note="${n.id}"]`);
  // Only on the selected note.
  await expect(note).toBeVisible();
  await expect(note.getByRole("button", { name: "Make a house rule" })).toHaveCount(0);
  await note.locator(".t").click();
  await note.getByRole("button", { name: "Make a house rule" }).click();
  const field = note.getByRole("textbox", { name: "The house rule" });
  await expect(field).toHaveValue("Let the pad fall away under the last line.");
  await field.fill("Music fades out under the last line, never cuts.");
  await note.getByRole("button", { name: "Make rule" }).click();
  await expect.poll(() => stored(rushes)).toEqual([expect.objectContaining({ text: "Music fades out under the last line, never cuts.", status: "on", by: "user" })]);

  await openPlanPage(page, "House rules");
  const list = page.getByRole("list", { name: "House rules" });
  const row = list.getByRole("listitem").filter({ hasText: "Music fades out" });
  await expect(row).toContainText("Written by you");
  await expect(row).toContainText("from 1 note");
  await row.getByRole("switch", { name: "Rule on" }).click();
  await expect(row).toContainText("Off");
  await expect.poll(async () => (await stored(rushes))[0].status).toBe("off");

  await row.getByRole("button", { name: "Edit the rule" }).click();
  const edit = list.getByRole("textbox", { name: "Edit the rule" });
  await edit.fill("Music fades under the last line.");
  await list.getByRole("button", { name: "Save" }).click();
  await expect(list).toContainText("Music fades under the last line.");

  const add = page.getByRole("textbox", { name: "A new house rule" });
  await add.fill("No em dashes in captions.");
  await add.press("Enter");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(add).toHaveValue("");

  await list.getByRole("listitem").filter({ hasText: "No em dashes" }).getByRole("button", { name: "Remove the rule" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect.poll(async () => (await stored(rushes)).map((r) => [r.text, r.status])).toEqual([["Music fades under the last line.", "off"]]);
});
