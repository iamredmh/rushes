// §46.5: Assets › Brand. A fixture pack in the test's own config folder; the agent sets the project's brand, the desk
// says so with Change, and the page shows the style working: the lower third in a sandboxed frame over the cut, swatches,
// and rules edited in place.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test, videoReady, workspaceTab } from "./fixture.js";

async function writeFixturePack(root: string) {
  const dir = join(dirname(root), "config", "rushes", "brands", "lumen");
  await mkdir(join(dir, "files"), { recursive: true });
  await writeFile(join(dir, "files", "lower-third.html"), `<div class="lt" style="position:absolute;left:5%;bottom:10%;background:#fff;padding:8px">{{name}}<br>{{role}}</div><script>parent.document.title="escaped"</script>`);
  await writeFile(join(dir, "files", "brand.md"), "# Lumen");
  await writeFile(join(dir, "pack.json"), JSON.stringify({
    schema: 1, slug: "lumen", name: "Lumen", rev: 0,
    colours: [{ name: "Ink", hex: "#1C1917" }, { name: "Accent", hex: "#2B69F6" }],
    guidelines: [{ name: "brand.md", file: "files/brand.md" }],
    styles: [
      { slug: "demo-video", name: "Demo video", lowerThird: { file: "files/lower-third.html", inSec: 0.2, holdSec: 1, outSec: 0.2 }, rules: ["End card holds 2.5 s."], motion: ["One focal point a shot."] },
      { slug: "announcement", name: "Announcement card" },
    ],
  }));
  return dir;
}

test("the agent sets the brand; Change opens Assets › Brand with the style playing over the cut", async ({ page, rushes, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const dir = await writeFixturePack(rushes.root);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);

  // The agent names the brand: the desk says so, with Change.
  await rushes.api("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
  const toast = page.getByRole("status").filter({ hasText: "set this project's brand to Lumen · Demo video" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Change" }).click();
  await expect(workspaceTab(page, "Assets")).toHaveAttribute("aria-selected", "true");
  const brandFolder = page.locator(".afolder-btn.abrand");
  await expect(brandFolder).toHaveAttribute("aria-current", "true");
  await expect(brandFolder).toContainText("Lumen");

  // The lower third plays in a frame with no script and an opaque origin, its slots filled.
  const frame = page.locator(".blt iframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(page.frameLocator(".blt iframe").locator(".lt")).toContainText("Alex Rivera");
  expect(await page.title()).not.toBe("escaped");
  await expect(page.locator(".bstage video.bstill")).toHaveCount(1);

  // A swatch copies its hex.
  await page.getByRole("button", { name: "Accent, #2B69F6. Copy" }).click();
  await expect(page.getByRole("status")).toContainText("#2B69F6");

  // A rule edited in place is saved to the user's own pack.
  const rule = page.getByRole("textbox", { name: "Rule 1", exact: true });
  await rule.fill("End card holds 3 s.");
  await rule.press("Enter");
  await expect(page.getByRole("status")).toContainText("Saved to the brand pack");
  await expect.poll(async () => JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].rules).toEqual(["End card holds 3 s."]);

  // The style switch moves the project to the pack's other style.
  await page.getByRole("group", { name: "Style" }).getByRole("button", { name: "Announcement card" }).click();
  await expect(page.locator(".bnone")).toContainText("no lower third or end card");
  await expect.poll(async () => (await rushes.api("GET", "/api/brand")).style).toBe("announcement");
});

test("with no brand, the packs on this computer are offered as cards", async ({ page, rushes }) => {
  await writeFixturePack(rushes.root);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Assets").click();
  await page.locator(".afolder-btn.abrand").click();
  await expect(page.getByText("Give this project a brand")).toBeVisible();
  await page.locator(".bpackcard").getByRole("button", { name: "Demo video" }).click();
  await expect(page.locator(".afolder-btn.abrand")).toContainText("Lumen");
  await expect(page.locator(".blt iframe, .bstage")).not.toHaveCount(0);
});

test("a save offer waits with Keep, Look first and No thanks; Keep puts it in the pack", async ({ page, rushes }) => {
  const dir = await writeFixturePack(rushes.root);
  await rushes.addCut();
  await rushes.api("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
  await page.goto(rushes.url);
  await videoReady(page);

  // The agent offers an end card it built and a rule; the desk says so with Look first.
  const card = join(rushes.root, "end-card.html");
  await writeFile(card, `<div class="ec">{{name}} end card</div>`);
  await rushes.api("POST", "/api/brand/offers", { kind: "endCard", path: card, why: "The launch film's end card." });
  const toast = page.getByRole("status").filter({ hasText: "offers to save an end card to Lumen · Demo video" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Look first" }).click();
  await expect(page.locator(".afolder-btn.abrand .dot")).toHaveCount(1);
  const offer = page.locator(".boffer").filter({ hasText: "an end card" });
  await expect(offer).toContainText("The launch film's end card.");

  // Look first shows it in a sandboxed frame.
  await offer.getByRole("button", { name: "Look first" }).click();
  await expect(offer.locator("iframe")).toHaveAttribute("sandbox", "");
  await expect(offer.frameLocator("iframe").locator(".ec")).toContainText("Alex Rivera end card");

  // Keep: into the pack, and off the desk.
  await offer.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("status")).toContainText("Saved to the brand pack");
  await expect(page.locator(".boffer")).toHaveCount(0);
  await expect.poll(async () => JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].endCard?.file).toBe("files/end-card.html");

  // No thanks leaves the pack as it was.
  await rushes.api("POST", "/api/brand/offers", { kind: "rule", text: "Captions never cover a face." });
  await page.locator(".boffer").getByRole("button", { name: "No thanks" }).click();
  await expect(page.locator(".boffer")).toHaveCount(0);
  expect(JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].rules).toEqual(["End card holds 2.5 s."]);
});

