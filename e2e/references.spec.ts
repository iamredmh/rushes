// §47.2: Plan › References. A file added from the desk arrives in pieces, Rushes measures it, M pins the moment at the
// playhead and Backspace on a pin removes it, a link is kept alone, and a study the agent writes shows on the page.
// Send is never pressed here.
import { fileURLToPath } from "node:url";
import { expect, test, videoReady, workspaceTab } from "./fixture.js";

const CLIP = fileURLToPath(new URL("./fixtures/clip.mp4", import.meta.url));

test("add a reference, pin moments, keep a link, and see the agent's study", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Plan").click();
  await page.locator("#ptab-references").click();
  await expect(page.getByRole("heading", { name: "Films to learn from" })).toBeVisible();
  await expect(page.getByText("References are for study only")).toBeVisible();

  // A file from the desk: sent in pieces, then measured.
  await page.getByLabel("Reference file").setInputFiles(CLIP);
  const card = page.locator(".refcard").filter({ hasText: "clip" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Not studied yet", { timeout: 20_000 });
  await expect(page.locator(".refmeasured .figs")).toContainText(" s", { timeout: 20_000 });
  await expect(page.locator("#ptab-references .pcount")).toHaveText("1");

  // M pins the moment at the playhead; the pin's words are edited in place; Backspace on its time removes it.
  const video = page.locator(".refplayer video");
  await expect(video).toBeVisible();
  await video.evaluate((v: HTMLVideoElement) => new Promise<void>((ok) => {
    if (v.readyState >= 1) ok();
    else v.addEventListener("loadedmetadata", () => ok(), { once: true });
  }));
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 0.5; });
  await page.locator(".refhd h2").click();
  await page.keyboard.press("m");
  const pinText = page.getByRole("textbox", { name: /^Pin at .*, what it is$/ });
  await expect(pinText).toHaveCount(1);
  await pinText.fill("the whip");
  await pinText.press("Enter");
  await expect.poll(async () => (await rushes.api("GET", "/api/references")).refs[0].pins[0]?.text).toBe("the whip");
  await page.getByRole("button", { name: /^Pin at .*Backspace removes it$/ }).focus();
  await page.keyboard.press("Backspace");
  await expect(pinText).toHaveCount(0);
  await expect.poll(async () => (await rushes.api("GET", "/api/references")).refs[0].pins.length).toBe(0);

  // Before a study: the ask. Then the agent writes one and it shows.
  await expect(page.locator(".refstudy")).toContainText("writes what to take from it");
  const id = (await rushes.api("GET", "/api/references")).refs[0].id;
  await rushes.api("PUT", `/api/references/${id}/study`, { sections: [{ head: "Pace", body: "A cut every second for the first ten." }, { head: "What not to copy", body: "Their music." }] });
  await expect(page.locator(".refstudy dt").first()).toHaveText("Pace");
  await expect(page.locator(".refstudy")).toContainText("A cut every second");
  await expect(card).toContainText("Studied");

  // A link alone is kept, and selected.
  await page.getByLabel("Reference link").fill("https://www.example.com/launch");
  await page.getByRole("button", { name: "Keep" }).click();
  await expect(page.locator(".refcard.on")).toContainText("example.com");
  await expect(page.locator(".refplayer")).toContainText("Only the link so far");

  // ⋯ › Remove takes it away.
  await page.getByRole("button", { name: "More for this reference" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(page.locator(".refcard")).toHaveCount(1);
});
