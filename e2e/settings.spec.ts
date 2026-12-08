// §46.6-7: Settings › Brand packs. The gear opens it; a kit is made and downloaded, imported elsewhere after seeing every
// item (a clash shown side by side and skipped unless chosen), and an import is undone from the history.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "./fixture.js";

async function writePack(root: string, rules: string[]) {
  const dir = join(dirname(root), "config", "rushes", "brands", "lumen");
  await mkdir(join(dir, "files"), { recursive: true });
  await writeFile(join(dir, "files", "brand.md"), "# Lumen");
  await writeFile(join(dir, "pack.json"), JSON.stringify({ schema: 1, slug: "lumen", name: "Lumen", rev: 0, colours: [{ name: "Ink", hex: "#1C1917" }], guidelines: [{ name: "brand.md", file: "files/brand.md" }], styles: [{ slug: "demo-video", name: "Demo video", rules }] }));
  return dir;
}

test("make a kit, import it with a clash, and undo an import", async ({ page, rushes }) => {
  const dir = await writePack(rushes.root, ["End card holds 3 s."]);
  await page.goto(rushes.url);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Brand packs" }).click();
  await expect(dialog.getByRole("heading", { name: "Brand packs" })).toBeVisible();
  await expect(dialog.locator(".setpacks")).toContainText("Lumen");

  // Make a kit of Lumen: it downloads.
  await dialog.getByRole("textbox", { name: "Kit name" }).fill("Studio");
  await dialog.locator(".setchecks").getByText("Lumen").click();
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Make kit" }).click()]);
  expect(download.suggestedFilename()).toBe("studio.rushes-kit");
  const kit = join(dirname(rushes.root), "studio.rushes-kit");
  await download.saveAs(kit);

  // Change ours, then open the kit: a clash, yours and theirs side by side, skipped unless chosen.
  await writePack(rushes.root, ["End card holds 5 s."]);
  await dialog.getByLabel("Kit file").setInputFiles(kit);
  const item = dialog.locator(".kititem").filter({ hasText: "Lumen" });
  await expect(item.locator(".kitst")).toHaveText("Clash");
  await expect(item.locator(".kitdiff")).toContainText("End card holds 5 s.");
  await expect(item.locator(".kitdiff")).toContainText("End card holds 3 s.");
  await expect(item.getByRole("button", { name: "Skip" })).toHaveAttribute("aria-pressed", "true");
  await item.getByRole("button", { name: "Add" }).click();
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Imported 1 change");
  await expect(dialog.locator(".setpacks")).toContainText("Lumen (Studio)");
  expect(JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].rules).toEqual(["End card holds 5 s."]);

  // Undo it from the history: the pack added beside ours goes.
  await dialog.getByRole("button", { name: "Undo Lumen (Studio)" }).click();
  await expect(page.getByRole("status")).toContainText("Undone");
  await expect(dialog.locator(".setpacks")).not.toContainText("Lumen (Studio)");
  await expect(dialog.locator(".kithist")).toContainText("Undone");

  // Escape closes it.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await rm(kit, { force: true });
});

test("under 1320 px the gear makes way, and Settings is in More", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(rushes.url);
  await expect(page.getByRole("button", { name: "Settings" })).toBeHidden();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
});
