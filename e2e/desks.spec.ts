// §45.1: the Desks menu. The project's name in the top bar lists every project this computer has opened.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "./fixture.js";

test("the project's name opens the desks on this computer: this one ticked, another stopped one can be forgotten", async ({ page, rushes }) => {
  // The fixture's server keeps its config in <tmp>/config, beside the project folder.
  const file = join(dirname(rushes.root), "config", "rushes", "desks.json");
  await expect.poll(async () => (await readFile(file, "utf8").catch(() => "")).includes(rushes.root)).toBe(true);
  const reg = JSON.parse(await readFile(file, "utf8"));
  const other = join(dirname(rushes.root), "Other Film");
  await mkdir(other, { recursive: true });
  const at = new Date(Date.now() - 3 * 3600_000).toISOString();
  reg.desks.push({ id: "zzzz9999", name: "Other Film", root: other, films: 2, port: null, openedAt: at, changedAt: at });
  await writeFile(file, JSON.stringify(reg));

  await page.goto(rushes.url);
  const button = page.getByRole("button", { name: /Desks on this computer/ });
  await button.click();
  const menu = page.getByRole("menu", { name: "Desks on this computer" });
  await expect(menu).toBeVisible();
  const here = menu.getByRole("menuitem").filter({ hasText: "This desk" });
  await expect(here).toHaveAttribute("aria-current", "true");
  const row = menu.getByRole("menuitem").filter({ hasText: "Other Film" });
  await expect(row).toContainText("2 films · 3 h ago");
  await expect(row).toContainText("Stopped");
  await menu.getByRole("menuitem", { name: "Forget Other Film" }).click();
  await expect(menu.getByText("Other Film")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
});
