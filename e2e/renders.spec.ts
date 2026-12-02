// §43.4: the Rendering chip beside the film. It shows what the agent reports through /api/renders, never a proxy job.
import { currentFilm, cutButton, expect, pickFilm, hasFfmpeg, openProxiesTab, test, videoReady, type Rushes } from "./fixture.js";

/** The project's id, from the dashboard URL. */
const projectOf = (rushes: Rushes) => rushes.url.match(/\/p\/([a-z2-9]{8})\//)![1];
const report = (rushes: Rushes, id: string, body: unknown) => rushes.api("POST", `/api/renders/${id}`, body, { "x-rushes-project": projectOf(rushes) });

test("the chip shows Rendering with a bar, Rendered when the cut lands, and Open goes to it", async ({ page, rushes }) => {
  await rushes.addCut("v1: first pass");
  await page.goto(rushes.url);
  await videoReady(page);
  const { id } = await rushes.api("POST", "/api/renders", { film: "Hero", label: "title up" });
  await report(rushes, id, { progress: 0.68 });
  const chip = page.locator(".renderchip");
  await expect(chip).toContainText("Rendering");
  await chip.locator("button").first().click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "68");
  await expect(page.locator(".rchipmenu")).toContainText("title up");
  await expect(page.locator(".rchipmenu")).toContainText("68%");
  await rushes.addCut("v2: title up", "Hero", { render: id });
  await expect(chip).toContainText("Rendered");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2"); // the new cut came in on its own
  // Move the desk away (another film), then Open must bring back the rendered film and its new cut.
  await page.keyboard.press("Escape");
  await rushes.addCut("other v1", "Other");
  await pickFilm(page, "Other");
  await expect(currentFilm(page)).toContainText("Other");
  await chip.locator("button").first().click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(currentFilm(page)).toContainText("Hero");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  await expect(page.locator(".rchipmenu")).toHaveCount(0);
});

test("Open shows the row's own cut, even when its film has a newer one and the film you are on has a cut of that name", async ({ page, rushes }) => {
  await rushes.addCut("v1: first pass");
  const { id } = await rushes.api("POST", "/api/renders", { film: "Hero", label: "title up" });
  await rushes.addCut("v2: title up", "Hero", { render: id });
  await rushes.addCut("v3: newer", "Hero");
  await rushes.addCut("other v1", "Other");
  await rushes.addCut("other v2", "Other"); // Other's own v2 is the cut it follows
  await page.goto(rushes.url);
  await pickFilm(page, "Other");
  await expect(currentFilm(page)).toContainText("Other");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  const chip = page.locator(".renderchip");
  await chip.locator("button").first().click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(currentFilm(page)).toContainText("Hero");
  await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
});

test("a failed render turns the chip red, and the drop-down shows its error", async ({ page, rushes }) => {
  await rushes.addCut("v1: first pass");
  await page.goto(rushes.url);
  const { id } = await rushes.api("POST", "/api/renders", { film: "Hero", label: "bad one" });
  await report(rushes, id, { state: "failed", error: "ffmpeg exited 1" });
  const chip = page.locator(".renderchip");
  await expect(chip).toContainText("Render failed");
  await expect(chip).toHaveClass(/over/);
  await chip.locator("button").first().click();
  await expect(page.locator(".rchipmenu")).toContainText("ffmpeg exited 1");
  const key = `rushes-renders-seen-${projectOf(rushes)}`;
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).not.toBeNull();
  await page.goto(rushes.url);
  await expect(page.locator(".renderchip")).toContainText("Render failed"); // ended under 10 min ago
  await page.keyboard.press("Escape");
});

test("two renders show Rendering 2", async ({ page, rushes }) => {
  await page.goto(rushes.url);
  await rushes.api("POST", "/api/renders", { film: "Hero", label: "one" });
  await rushes.api("POST", "/api/renders", { film: "Hero", label: "two" });
  await expect(page.locator(".renderchip")).toContainText("Rendering 2");
  await page.locator(".renderchip button").first().click();
  await expect(page.locator(".rchipmenu .rrow")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.locator(".rchipmenu")).toHaveCount(0);
});

test("a render that stops reporting turns the chip into an amber alert icon, its words on hover", async ({ page, rushes }) => {
  await page.clock.install();
  await page.goto(rushes.url);
  const { id } = await rushes.api("POST", "/api/renders", { film: "Hero", label: "went quiet" });
  await report(rushes, id, { progress: 0.4 });
  const chip = page.locator(".renderchip");
  await expect(chip).toContainText("Rendering");
  await expect(chip.locator(".aspin")).toHaveCount(1);
  await page.clock.fastForward("11:00"); // past the 10-minute stall time; the chip's minute tick redraws it
  const button = page.getByRole("button", { name: "No word from the render", exact: true });
  await expect(button).toBeVisible();
  await expect(chip).toHaveClass(/warn/);
  await expect(button).toHaveAttribute("data-tip", "No word from the render");
  await expect(button.locator("svg.awarn")).toBeVisible();
  await expect(button).toHaveText(""); // icon only: no words in the bar
  await expect(chip.locator(".aspin, .atext")).toHaveCount(0);
  expect((await button.boundingBox())!.width).toBeLessThanOrEqual(30);
  await button.hover();
  await expect(page.locator(".tiplayer")).toHaveText("No word from the render");
  await expect(page.locator(".tiplayer")).toHaveClass(/\bshow\b/);
  await button.click();
  await expect(page.locator(".rchipmenu")).toContainText("no word for 11 min");
  await expect(page.locator(".tiplayer")).not.toHaveClass(/\bshow\b/); // the tip gives way to the list
  await page.keyboard.press("Escape");
});

test.describe("proxy jobs", () => {
  test.skip(!hasFfmpeg, "needs ffmpeg and ffprobe");
  test("never show in the chip", async ({ page, rushes }) => {
    await rushes.addProResCut({}, "v1");
    await page.goto(rushes.url);
    const panel = await openProxiesTab(page);
    await panel.getByRole("switch", { name: "Always make proxies for this project" }).click();
    await rushes.addProResCut({}, "v2");
    await expect(page.locator(".renderchip")).toHaveCount(0);
    await page.waitForTimeout(1500);
    await expect(page.locator(".renderchip")).toHaveCount(0);
  });
});
