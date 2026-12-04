import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, openPlanPage, test, videoReady } from "./fixture.js";

// Desk views round 3 (Red, 4 Dec 2026): Cutting room's Cuts bin (the film's cuts, what the cut on screen was made from,
// the take in use for each sound), the title bar over the picture, and an approved brief's version and day.

const bin = (page: Page) => page.getByRole("complementary", { name: "Cuts" });
const cutsButton = (page: Page) => page.getByRole("group", { name: "View" }).getByRole("button", { name: "Cuts", exact: true });
const viewButton = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });

test("Cutting room's Cuts bin lists the cuts, opens one, says what it was made from, and stays closed once closed", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut("First cut");
  await rushes.addCut("Pushed in on shot 4, eased 1.2 s.\n- push in\n- ease", "Hero", {
    label: "title pushed in",
    source: { file: "titles.html", commit: "4f2a9c1e88d0b7a1c2d3e4f5a6b7c8d9e0f1a2b3" },
  });
  const voice = await rushes.addVariant("voice", "Eliza", { seconds: 2, freq: 220 });
  await rushes.api("PUT", "/api/picks", { video: "hero", lanes: { [voice.lane.id]: voice.variant.id } });
  await page.goto(rushes.url);
  await videoReady(page);

  // Newest first, the cut on screen marked.
  const rows = bin(page).locator(".cbrow");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute("data-version", "v2");
  await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
  await expect(rows.nth(0)).toContainText("title pushed in");
  // The bin sits between the tool strip and the picture.
  const strip = (await page.locator(".monitor .tools").boundingBox())!;
  const box = (await bin(page).boundingBox())!;
  const picture = (await page.locator(".monitor .framebox").boundingBox())!;
  expect(Math.round(box.x)).toBe(Math.round(strip.x + strip.width));
  expect(Math.round(picture.x)).toBe(Math.round(box.x + box.width));

  // Made from: the source the agent gave, and its summary line.
  const made = bin(page).getByLabel("What v2 was made from");
  await expect(made).toContainText("titles.html · commit 4f2a9c1");
  await expect(made).toContainText("Pushed in on shot 4, eased 1.2 s.");
  // Sound: the take in use.
  await expect(bin(page).locator(".cbsnd[data-stage='voice']")).toContainText("Eliza");

  // The title bar over the picture.
  const bar = page.locator(".monbar");
  await expect(bar).toContainText("Cut v2");
  await expect(bar).toContainText("Preview");
  await expect(bar).toContainText(/fps/);

  // A click opens that cut; an older cut with no source has no Made from box.
  await rows.nth(1).click();
  await expect(page.locator(".vbtn")).toHaveAttribute("data-version", "v1");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(bar).toContainText("Cut v1");
  await expect(bin(page).locator(".cbmade")).toHaveCount(0);

  // The top bar's Cuts button closes it, and the project remembers.
  await expect(cutsButton(page)).toHaveAttribute("aria-pressed", "true");
  await cutsButton(page).click();
  await expect(bin(page)).toHaveCount(0);
  await expect(cutsButton(page)).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await videoReady(page);
  await expect(bin(page)).toHaveCount(0);
  await cutsButton(page).click();
  await expect(bin(page)).toBeVisible();

  // Only Cutting room has the bin and the title bar.
  await viewButton(page, "Theatre").click();
  await expect(bin(page)).toHaveCount(0);
  await expect(page.locator(".monbar")).toHaveCount(0);
  await expect(cutsButton(page)).toHaveCount(0);
});

test("a cut's chip in the bin says it is locked, and one with notes to check says so", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut("First cut");
  const note = (await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1, text: "Hold longer" })).note;
  await rushes.addCut("Held longer");
  await rushes.api("POST", "/api/replies", { replies: [{ id: note.id, reply: "Held 0.5 s", status: "done", fixVersion: "v2" }] });
  await rushes.api("PUT", "/api/videos/hero/lock", { version: "v1" });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(bin(page).locator(".cbrow[data-version='v1']")).toContainText("Locked");
  await expect(bin(page).locator(".cbrow[data-version='v2']")).toContainText("1 to check");
  // The cut answered a note: Made from says so.
  await bin(page).locator(".cbrow[data-version='v2']").click();
  await expect(bin(page).getByLabel("What v2 was made from")).toContainText("1 note on v1");
});

test("an approved brief shows its version and the day it was approved", async ({ page, rushes }) => {
  await writeFile(join(rushes.root, "brief.md"), "# Brief: Hero\n\nStatus: draft\n\n## Purpose\nShow the lamp.\n");
  await page.goto(rushes.url);
  await openPlanPage(page, "Brief");
  await page.getByRole("button", { name: "Approve brief" }).click();
  const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  await expect(page.locator(".shead .okt")).toHaveText(`Approved · v1 · ${day}`);
  // Reopened and approved again, it is the second approved version.
  await page.getByRole("button", { name: "Approved", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve brief" })).toBeVisible();
  await page.getByRole("button", { name: "Approve brief" }).click();
  await expect(page.locator(".shead .okt")).toHaveText(`Approved · v2 · ${day}`);
});
