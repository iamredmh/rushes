// §43.4: the Rendering chip beside the film. It shows what the agent reports through /api/renders, never a proxy job.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activity, currentFilm, cutButton, expect, pickFilm, pickVersion, hasFfmpeg, openActivity, openProxiesTab, test, videoReady, type Rushes } from "./fixture.js";

const CLI = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));
const CLIP = fileURLToPath(new URL("./fixtures/clip.mp4", import.meta.url));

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
  // Reloaded with the drop-down still open: when the list was pulled inside the window after every render, about one
  // reload in seven never finished in Chromium under load (ERR_ABORTED). It is placed before it opens now.
  await videoReady(page);
  await page.reload();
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

test("the drop-down opens inside the window's edges, and stays inside when the window narrows", async ({ page, rushes }) => {
  await page.goto(rushes.url);
  await rushes.api("POST", "/api/renders", { film: "Hero", label: "a long label that runs on and on past the edge" });
  const inside = async () => {
    const r = await page.locator(".rchipmenu").evaluate((m) => {
      const b = m.getBoundingClientRect();
      return { left: b.left, right: b.right, edge: document.documentElement.clientWidth };
    });
    expect(r.left).toBeGreaterThanOrEqual(16 - 0.5);
    expect(r.right).toBeLessThanOrEqual(r.edge - 16 + 0.5);
  };
  await page.locator(".renderchip button").first().click();
  await expect(page.locator(".rchipmenu")).toBeVisible();
  await inside();
  await page.setViewportSize({ width: 900, height: 800 });
  await expect.poll(async () => (await page.locator(".rchipmenu").boundingBox())!.x + (await page.locator(".rchipmenu").boundingBox())!.width).toBeLessThanOrEqual(900 - 16 + 0.5);
  await inside();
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

test("rushes render shows in the chip and one Activity line, and lands the cut", async ({ page, rushes }) => {
  await rushes.addCut("v1: first pass");
  await page.goto(rushes.url);
  await videoReady(page);
  await openActivity(page);
  const rows = activity(page).locator(".lrow");
  await expect(rows).toHaveText([/v1 added: first pass/]);
  // The render's output is a new file (rushes render refuses one that is already there): the command writes it last.
  const out = join(rushes.root, "renders", "hero_v2.mp4");
  // 20%, then 80%, then it waits for the test to create `go` (or 25 s), so the running state is checked while it runs.
  const go = join(await mkdtemp(join(tmpdir(), "rushes render go ")), "go");
  const script = [
    'const fs = require("fs"); const [go, clip, out] = process.argv.slice(1); console.log("20%");',
    'setTimeout(() => { console.log("80%"); const end = Date.now() + 25000;',
    "const t = setInterval(() => { if (fs.existsSync(go) || Date.now() > end) { clearInterval(t); fs.copyFileSync(clip, out); } }, 100); }, 300);",
  ].join(" ");
  // Command mode never fetches tools; the desk's own config folder, as the server's (e2e/fixture.ts).
  const child = spawn(process.execPath, [CLI, "render", "--dir", rushes.root, "--film", "Hero", "--label", "title up", "--out", out, "--", process.execPath, "-e", script, go, CLIP, out], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, RUSHES_FETCH_TOOLS: "0", XDG_CONFIG_HOME: join(dirname(rushes.root), "config") },
  });
  let said = "";
  child.stdout!.on("data", (d) => (said += d));
  child.stderr!.on("data", (d) => (said += d));
  const exited = new Promise<number | null>((ok) => child.on("close", (code) => ok(code)));
  try {
    const chip = page.locator(".renderchip");
    await expect(chip).toContainText("Rendering");
    const line = rows.filter({ hasText: "Rendering Hero v2: title up" });
    await expect(line).toHaveCount(1);
    await expect(line.locator(".lpct")).toHaveText(" 80%");
    await expect(line).toHaveAccessibleName(/^Rendering Hero v2: title up 80% \(Picture, \d\d:\d\d, by the agent\)$/);
    await chip.locator("button").first().click();
    await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "80");
    await page.keyboard.press("Escape");
    expect(child.exitCode).toBeNull(); // all of that while it was still running
    await writeFile(go, "");
    expect(await exited, said).toBe(0);
    await expect(chip).toContainText("Rendered");
    // One line for the render, now saying it was rendered; the cut it landed as writes none of its own.
    await expect(rows).toHaveText([/^\d\d:\d\dPicture/, /v1 added: first pass/]);
    await expect(rows.first()).toContainText(/Rendered Hero v2: title up · \d\d:\d\d to \d\d:\d\d \(under a minute\)/);
    await expect(rows.first().locator(".lpct")).toHaveCount(0);
    await expect(rows.filter({ hasText: "v2 added" })).toHaveCount(0);
    // The line opens its cut: from v1, it goes to v2.
    await pickVersion(page, "v1");
    await rows.first().click();
    await expect(cutButton(page)).toHaveAttribute("data-version", "v2");
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await rm(dirname(go), { recursive: true, force: true });
  }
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
