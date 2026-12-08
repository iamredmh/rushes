// §47.2: Plan › References. A file added from the desk arrives in pieces, Rushes measures it, M pins the moment at the
// playhead and Backspace on a pin removes it, a link is kept alone, and a study the agent writes shows on the page.
// Send is never pressed here.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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

// §47.6: a reference beside the cut. The transport's eye button lists the film's playable references; the one picked plays
// muted in a panel over the monitor, and a note left while it shows records which reference and where it was.
test("show a reference beside the cut; a note left meanwhile records it; hide it again", async ({ page, rushes }) => {
  await rushes.addCut();
  await rushes.api("POST", "/api/references/add-file", { path: CLIP, title: "Launch film" });
  await page.goto(rushes.url);
  await videoReady(page);

  const pick = page.getByRole("button", { name: "Show a reference beside the cut" });
  await expect(pick).toBeVisible();
  await pick.click();
  await page.getByRole("menuitem", { name: /Launch film/ }).click();
  const panel = page.getByRole("region", { name: "Reference: Launch film" });
  await expect(panel).toBeVisible();
  await expect(panel.locator("video")).toHaveJSProperty("muted", true);
  await expect(panel.getByRole("button", { name: "Locked" })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Hear the reference" }).click();
  await expect(panel.locator("video")).toHaveJSProperty("muted", false);

  const box = page.getByRole("complementary", { name: "Notes panel" }).getByRole("textbox", { name: "New note" });
  await box.fill("Ours drags here; theirs has cut twice by now.");
  await box.press("Enter");
  await expect.poll(async () => (await rushes.api("GET", "/api/notes")).notes.at(-1)?.beside?.title).toBe("Launch film");

  await panel.getByRole("button", { name: "Close the reference" }).click();
  await expect(panel).toHaveCount(0);
  await pick.click();
  await page.getByRole("menuitem", { name: /Launch film/ }).click();
  await expect(panel).toBeVisible();
  await pick.click();
  await page.getByRole("menuitem", { name: "Hide the reference" }).click();
  await expect(panel).toHaveCount(0);
});

test("4 opens References when Plan is showing, and nowhere else", async ({ page, rushes }) => {
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const heading = page.getByRole("heading", { name: "Films to learn from" });
  // On the cut, 4 does nothing.
  await page.keyboard.press("Digit4");
  await expect(heading).toHaveCount(0);
  await workspaceTab(page, "Plan").click();
  await expect(heading).toHaveCount(0);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Digit4");
  await expect(heading).toBeVisible();
  await expect(page.locator("#ptab-references")).toHaveClass(/\bon\b/);
  await expect(page.locator("#ptab-references")).toHaveAttribute("data-tip", "Films to learn from · 4");
  // Shift 1 comes back to References now: it was the last Plan page used.
  await page.keyboard.press("Digit1");
  await expect(heading).toHaveCount(0);
  await page.keyboard.press("Shift+Digit1");
  await expect(heading).toBeVisible();
  // The shortcuts list it.
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText("References (on Plan)");
});

test("while the agent writes a study, References has a dot and the page says so", async ({ page, rushes }) => {
  await rushes.addCut();
  const { ref } = await rushes.api("POST", "/api/references", { link: "https://www.example.com/launch" });
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Plan").click();
  await page.locator("#ptab-references").click();
  const dot = page.locator("#ptab-references .dot");
  const card = page.locator(".refcard").filter({ hasText: "example.com" });
  await expect(card).toContainText("Not studied yet");
  await expect(dot).toHaveCount(0);

  // The agent reads it to study it: the dot, the card and the Study line show it, and nothing offers a second request.
  await rushes.api("GET", `/api/references/agent?study=${ref.id}`);
  await expect(dot).toBeVisible();
  await expect(card).toContainText("Being studied…");
  await expect(page.locator(".refstudying")).toContainText("writing a study of it now");
  await expect(page.getByRole("button", { name: /Copy the study prompt|Send to/ })).toHaveCount(0);

  // Written: the dot goes and the study shows.
  await rushes.api("PUT", `/api/references/${ref.id}/study`, { sections: [{ head: "Pace", body: "Cuts on the beat." }] });
  await expect(dot).toHaveCount(0);
  await expect(card).toContainText("Studied");
  await expect(page.locator(".refstudying")).toHaveCount(0);
  await expect(page.locator(".refsecs")).toContainText("Cuts on the beat.");
});

// §47.7: Save as style. With a brand in use and a study written, the Study area asks the agent to turn it into the style;
// what comes back is save offers, each kept or declined on the Brand page. Nothing changes the pack without a Keep.
test("Save as style: the agent's offers from a study are kept or declined one by one", async ({ page, rushes, context, browserName }) => {
  const dir = join(dirname(rushes.root), "config", "rushes", "brands", "lumen");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "pack.json"), JSON.stringify({ schema: 1, slug: "lumen", name: "Lumen", rev: 0, styles: [{ slug: "demo-video", name: "Demo video", rules: ["End card holds 2.5 s."], motion: [] }] }));
  const packNow = async () => JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0] as { rules: string[]; motion: string[] };
  await rushes.addCut();
  await rushes.api("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
  const { ref } = await rushes.api("POST", "/api/references", { link: "https://www.example.com/launch", title: "Launch film" });
  await rushes.api("PUT", `/api/references/${ref.id}/study`, { sections: [{ head: "Pace", body: "Holds the product two beats before each cut." }, { head: "What not to copy", body: "Their music." }] });

  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Plan").click();
  await page.locator("#ptab-references").click();
  await page.locator(".refcard").filter({ hasText: "Launch film" }).click();
  await expect(page.locator(".refstudy dt").first()).toHaveText("Pace");

  // The ask names the reference and the offer tool, and says the user keeps or declines.
  const copy = page.getByRole("button", { name: "Copy a Save as style prompt" });
  await expect(copy).toBeVisible();
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await copy.click();
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(prompt).toContain(`Turn your study of the reference "Launch film" (id ${ref.id}) into parts of this project's brand style`);
    expect(prompt).toContain("rushes_save_to_brand");
    expect(prompt).toContain("I keep or decline them on the desk");
  }

  // The agent offers a motion rule and a rule. The desk says so; the pack is untouched until Keep.
  await rushes.api("POST", "/api/brand/offers", { kind: "motion", text: "Hold on the product two beats before the cut.", why: "From the study's Pace." });
  await expect(page.getByRole("status").filter({ hasText: 'offers to save a motion rule ("Hold on the product two beats before the cut.")' })).toBeVisible();
  await rushes.api("POST", "/api/brand/offers", { kind: "rule", text: "Use the reference's music.", why: "From the study." });
  const toast = page.getByRole("status").filter({ hasText: 'offers to save a rule ("Use the reference\'s music.")' });
  await expect(toast).toBeVisible();
  expect(await packNow()).toEqual(expect.objectContaining({ rules: ["End card holds 2.5 s."], motion: [] }));

  // Look first opens the Brand page with both offers waiting.
  await toast.getByRole("button", { name: "Look first" }).click();
  await expect(page.locator(".boffer")).toHaveCount(2);
  const motion = page.locator(".boffer").filter({ hasText: "Hold on the product" });
  await expect(motion).toContainText("From the study's Pace.");

  // Keep the motion rule; decline the rule.
  await motion.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("status")).toContainText("Saved to the brand pack");
  await page.locator(".boffer").filter({ hasText: "the reference's music" }).getByRole("button", { name: "No thanks" }).click();
  await expect(page.locator(".boffer")).toHaveCount(0);
  await expect.poll(packNow).toEqual(expect.objectContaining({ rules: ["End card holds 2.5 s."], motion: ["Hold on the product two beats before the cut."] }));
});
