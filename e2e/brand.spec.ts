// §46.5: Assets › Brand. A fixture pack in the test's own config folder; the agent sets the project's brand, the desk
// says so with Change, and the page shows the style working: the lower third in a sandboxed frame over the cut, swatches,
// and rules edited in place.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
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

test("the Brand page's own fields and menu keep their shape beside the Booth's styles, and captions are set in the pack's font (0.27.1)", async ({ page, rushes }) => {
  const dir = await writeFixturePack(rushes.root);
  // A pack with a caption font it carries, a held lower third and end card, and a sound with a level.
  await copyFile(fileURLToPath(new URL("../node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2", import.meta.url)), join(dir, "files", "Caption.woff2"));
  await writeFile(join(dir, "files", "end-card.html"), "<p>Lumen</p>");
  await writeFile(join(dir, "files", "chime.wav"), Buffer.alloc(64));
  const pack = JSON.parse(await readFile(join(dir, "pack.json"), "utf8"));
  pack.type = [{ role: "Captions", family: "Caption Sans", file: "files/Caption.woff2" }];
  Object.assign(pack.styles[0], {
    lowerThird: { file: "files/lower-third.html", inSec: 0.2, holdSec: 3, outSec: 0.2 },
    endCard: { file: "files/end-card.html", holdSec: 2.5 },
    captions: { font: "Caption Sans", size: 42, colour: "#FFFFFF", box: null },
    sounds: [{ name: "Chime", file: "files/chime.wav", db: -10 }],
  });
  await writeFile(join(dir, "pack.json"), JSON.stringify(pack));
  await rushes.addCut();
  await rushes.api("PUT", "/api/brand", { pack: "lumen", style: "demo-video" });
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Assets").click();
  await page.locator(".afolder-btn.abrand").click();

  // Each number field shows its value at full width, inside its own row (the Booth's .bnum once made them 26 px,
  // pushed off to the left).
  for (const [name, value] of [["Lower third holds, seconds", "3"], ["End card holds, seconds", "2.5"]] as const) {
    const field = page.getByRole("spinbutton", { name });
    await expect(field).toHaveValue(value);
    const box = (await field.boundingBox())!;
    const row = (await field.locator("xpath=..").boundingBox())!;
    expect(box.width).toBeGreaterThan(50);
    expect(box.x).toBeGreaterThanOrEqual(row.x);
  }
  const level = page.getByRole("spinbutton", { name: "Chime level, dB" });
  await expect(level).toHaveValue("-10");
  expect((await level.boundingBox())!.width).toBeGreaterThan(50);

  // Change opens its menu below the button, not above it (the Booth's .bmenu opens upwards).
  const change = page.getByRole("button", { name: "Change", exact: true });
  await change.click();
  const menu = page.getByRole("menu", { name: "Brand packs" });
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())!.y).toBeGreaterThan((await change.boundingBox())!.y);
  await page.keyboard.press("Escape");

  // The caption sample is set in the face the pack carries, not a fallback.
  const sample = page.locator(".bcap span");
  await expect.poll(() => sample.evaluate((el) => getComputedStyle(el).fontFamily.split(",")[0].replace(/"/g, "").trim())).toMatch(/^rushes-brand-lumen-/);
  const face = await sample.evaluate((el) => getComputedStyle(el).fontFamily.split(",")[0].replace(/"/g, "").trim());
  expect(await page.evaluate((f) => [...document.fonts].some((x) => x.family.replace(/"/g, "") === f && x.status === "loaded"), face)).toBe(true);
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


test("Settings › Brand packs: a kit of Lumen, imported after Lumen changed here, is a Clash; Add puts theirs beside, Undo takes it away", async ({ page, rushes }, info) => {
  const dir = await writeFixturePack(rushes.root);
  await page.goto(rushes.url);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Brand packs" }).click();

  // Make a kit of Lumen: one file, downloaded.
  const make = dialog.getByRole("region", { name: "Make a kit" });
  await make.getByLabel("Kit name").fill("Studio kit");
  await make.getByRole("checkbox", { name: "Lumen" }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), make.getByRole("button", { name: "Make kit" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.rushes-kit$/);
  const kit = join(info.outputDir, download.suggestedFilename());
  await download.saveAs(kit);

  // Lumen changes here after the kit was made.
  const ours = JSON.parse(await readFile(join(dir, "pack.json"), "utf8"));
  ours.styles[0].rules = ["End card holds 3 s."];
  await writeFile(join(dir, "pack.json"), JSON.stringify(ours));

  // Import it: every item shown before anything changes. Lumen is a Clash, yours and theirs side by side, Skip chosen.
  const imp = dialog.getByRole("region", { name: "Import a kit" });
  await imp.getByLabel("Kit file").setInputFiles(kit);
  const item = imp.locator(".kititem").filter({ hasText: "Lumen" });
  await expect(item.locator(".kitst")).toHaveText("Clash");
  await expect(item).toContainText("You have another pack by this name.");
  await expect(item.locator(".kitdiff > div").first().locator("li.chg")).toContainText("Rule: End card holds 3 s.");
  await expect(item.locator(".kitdiff > div").last().locator("li.chg")).toContainText("Rule: End card holds 2.5 s.");
  const choice = item.getByRole("group", { name: "Lumen: what to do" });
  await expect(choice.getByRole("button", { name: "Skip" })).toHaveAttribute("aria-pressed", "true");
  expect(JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].rules).toEqual(["End card holds 3 s."]);

  // Add: theirs lands beside ours, which is left as it is.
  await choice.getByRole("button", { name: "Add" }).click();
  await imp.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.locator(".toast").last()).toContainText("Imported 1 change. Undo is in Import history.");
  await expect(dialog.locator(".setpacks")).toContainText("Lumen (Studio kit)");
  const beside = join(dirname(dir), "lumen-2", "pack.json");
  expect(JSON.parse(await readFile(beside, "utf8")).styles[0].rules).toEqual(["End card holds 2.5 s."]);
  expect(JSON.parse(await readFile(join(dir, "pack.json"), "utf8")).styles[0].rules).toEqual(["End card holds 3 s."]);

  // Import history: Undo takes the added pack away again.
  const history = dialog.getByRole("region", { name: "Import history" });
  await expect(history).toContainText("Studio kit");
  await history.getByRole("button", { name: "Undo Lumen (Studio kit)" }).click();
  await expect(page.locator(".toast").last()).toContainText("Undone");
  await expect(history).toContainText("Undone");
  await expect(dialog.locator(".setpacks")).not.toContainText("Lumen (Studio kit)");
  await expect(readFile(beside, "utf8")).rejects.toThrow();
});

test("with no packs at all, Make a brand pack asks the name, takes a folder's logos, fonts and guidelines, and uses it", async ({ page, rushes }, info) => {
  // A brand folder as someone keeps one: two logos, a font, a guideline, and things Rushes leaves alone.
  const folder = join(info.outputDir, "Aster brand");
  await mkdir(join(folder, "logos", "dark"), { recursive: true });
  await mkdir(join(folder, "node_modules"), { recursive: true });
  await writeFile(join(folder, "logos", "aster-wordmark.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>`);
  await writeFile(join(folder, "logos", "dark", "aster-mark.png"), "png");
  await writeFile(join(folder, "Sans-Regular.woff2"), "font");
  await writeFile(join(folder, "guidelines.md"), "# Aster");
  await writeFile(join(folder, "team-photo.png"), "not a logo");
  await writeFile(join(folder, "node_modules", "logo.svg"), "skipped");
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Assets").click();
  await page.locator(".afolder-btn.abrand").click();
  await expect(page.locator(".bnopacks")).toHaveText("No brand packs on this computer yet. Make one for a brand you work with or represent.");
  await page.getByRole("button", { name: "Make a brand pack" }).click();

  const form = page.locator(".makepack");
  await expect(form.getByRole("heading", { name: "What's the brand called?" })).toBeVisible();
  await expect(form.getByRole("button", { name: "Next" })).toBeDisabled();
  await form.getByLabel("Brand name").fill("Aster");
  await form.getByLabel("Brand name").press("Enter");
  await expect(form.getByRole("heading", { name: "Have a folder with Aster's logos, fonts or guidelines?" })).toBeVisible();
  await form.getByLabel("Brand folder").setInputFiles(folder);
  await expect(form.getByRole("status")).toHaveText("Found 2 logos, 1 font and 1 guideline in Aster brand.");
  await form.getByRole("button", { name: "Make Aster" }).click();

  await expect(page.locator(".toast").last()).toContainText("Made Aster with 2 logos, 1 font and 1 guideline. This project uses it now.");
  await expect(page.locator(".afolder-btn.abrand")).toContainText("Aster");
  const pack = JSON.parse(await readFile(join(dirname(rushes.root), "config", "rushes", "brands", "aster", "pack.json"), "utf8"));
  expect(pack.logos.map((l: { file: string }) => l.file).sort()).toEqual(["files/logos-aster-wordmark.svg", "files/logos-dark-aster-mark.png"]);
  expect(pack.type.map((t: { family: string }) => t.family)).toEqual(["Sans"]);
  expect(pack.guidelines.map((g: { name: string }) => g.name)).toEqual(["guidelines.md"]);
});

test("Settings › Brand packs: Make a brand pack with no folder starts it empty; a name already taken is said so", async ({ page, rushes }) => {
  await page.goto(rushes.url);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Brand packs" }).click();
  await expect(dialog).toContainText("None on this computer yet. Make one for a brand you work with or represent, or import a kit below.");
  for (const attempt of [1, 2]) {
    await dialog.getByRole("button", { name: "Make a brand pack" }).click();
    await dialog.getByLabel("Brand name").fill("Lumen");
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("button", { name: "Start it empty" }).click();
    if (attempt === 1) {
      await expect(page.locator(".toast").last()).toContainText("Made Lumen. Use it on a project and your agent can save its lower third, end card and rules to it.");
      await expect(dialog.locator(".setpacks")).toContainText("Lumen");
    } else {
      await expect(dialog.getByRole("alert")).toHaveText("There's already a brand pack called Lumen. Choose another name.");
      await expect(dialog.getByRole("heading", { name: "What's the brand called?" })).toBeVisible();
    }
  }
});

test("Fill it in with your agent: the proposal arrives on the Brand page, is edited, and only what's ticked is saved", async ({ page, rushes, context, browserName }) => {
  const project = new URL(rushes.url).pathname.split("/")[2];
  const asUser = { "x-rushes-project": project };
  await rushes.api("POST", "/api/brands", { name: "Lumen" }, asUser);
  await rushes.api("POST", "/api/brands/lumen/add", { path: "guidelines.md", data: Buffer.from("# Lumen").toString("base64") }, asUser);
  await rushes.api("PUT", "/api/brand", { pack: "lumen" }, asUser);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await workspaceTab(page, "Assets").click();
  await page.locator(".afolder-btn.abrand").click();

  const ask = page.getByRole("region", { name: "Fill it in with your agent" });
  await expect(ask).toContainText("Your agent reads Lumen's guidelines and proposes its colours, type and a first style.");
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await ask.getByRole("button", { name: "Copy prompt for your agent" }).click();
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(prompt).toContain('Fill in the Lumen brand pack in Rushes. Read it with rushes_get_brand (pack "lumen")');
    expect(prompt).toContain("rushes_propose_brand");
  }

  // The agent proposes (no project header: it's the agent).
  await rushes.api("POST", "/api/brands/lumen/fill", {
    colours: [{ name: "Ink", hex: "#1C1917", why: "Colour page" }, { name: "Signal", hex: "#2B69F6" }],
    type: [{ role: "Headings", family: "Sans Display" }],
    style: { name: "Demo video", rules: ["One idea per shot."], motion: ["Ease out."] },
    note: "Nothing on captions.",
  });
  const review = page.getByRole("region", { name: "Your agent's proposal for Lumen" });
  await expect(review.getByRole("heading")).toHaveText("Your agent proposes 2 colours, 1 typeface and a Demo video style for Lumen");
  await expect(review).toContainText("Not in the guidelines: Nothing on captions.");
  await expect(ask).toHaveCount(0);

  await review.getByLabel("Keep Signal").uncheck();
  await review.getByLabel("Ink hex").fill("#1C19");
  await expect(review.getByRole("button", { name: "Save what's ticked" })).toBeDisabled();
  await review.getByLabel("Ink hex").fill("#111111");
  await review.getByLabel("Style name").fill("Product demo");
  await review.getByRole("button", { name: "Save what's ticked" }).click();
  await expect(page.locator(".toast").last()).toContainText("Saved to Lumen: 1 colour, 1 typeface and a Product demo style");
  await expect(review).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ink, #111111. Copy" })).toBeVisible();
  // The project named only the pack: the style kept here becomes its style, and the page shows it working.
  await expect(page.locator(".bstagerow")).toBeVisible();
  expect((await rushes.api("GET", "/api/brand", undefined, asUser)).style).toBe("product-demo");

  const pack = JSON.parse(await readFile(join(dirname(rushes.root), "config", "rushes", "brands", "lumen", "pack.json"), "utf8"));
  expect(pack.colours).toEqual([{ name: "Ink", hex: "#111111" }]);
  expect(pack.type).toEqual([{ role: "Headings", family: "Sans Display" }]);
  expect(pack.styles.map((s: { name: string; rules: string[] }) => [s.name, s.rules])).toEqual([["Product demo", ["One idea per shot."]]]);
});

test("Settings › Brand packs: Fill it in waits for the agent's proposal, shows it, and No thanks drops it", async ({ page, rushes }) => {
  const asUser = { "x-rushes-project": new URL(rushes.url).pathname.split("/")[2] };
  await rushes.api("POST", "/api/brands", { name: "Aster" }, asUser);
  await page.goto(rushes.url);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Brand packs" }).click();
  await dialog.getByRole("button", { name: "Fill it in" }).click();
  await expect(dialog.getByRole("region", { name: "Fill it in with your agent" })).toContainText("Aster has no guidelines yet, so your agent will ask you where they are");
  await rushes.api("POST", "/api/brands/aster/fill", { colours: [{ name: "Night", hex: "#0B0B10" }] });
  const review = dialog.getByRole("region", { name: "Your agent's proposal for Aster" });
  await expect(review).toContainText("Your agent proposes 1 colour for Aster", { timeout: 10_000 });
  await review.getByRole("button", { name: "No thanks" }).click();
  await expect(page.locator(".toast").last()).toContainText("Not saved");
  await expect(dialog.getByRole("button", { name: "Fill it in" })).toBeVisible();
  const pack = JSON.parse(await readFile(join(dirname(rushes.root), "config", "rushes", "brands", "aster", "pack.json"), "utf8"));
  expect(pack.colours).toEqual([]);
});
