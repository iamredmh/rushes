import type { Page } from "@playwright/test";
import { expect, hasFfmpeg, pictureTrack, ruler, shotBlocks, soundTrack, test, transport, videoReady } from "./fixture.js";

// Desk views, round 3 (Red, 4 Dec 2026): the timeline's look. Theatre's dock is slim (thin lines under the shots' frames, a
// legend, Open tracks), the Picture row shows a frame from each shot, the playhead is red with a pointed head in Cutting
// room and Tracks, and the buttons either side of Play go from note to note.

const viewButton = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
const legend = (page: Page) => page.locator(".tl > .dock > .dlegend");
const timecode = (page: Page) => page.getByLabel("Timecode");

/** The colour a token resolves to on the shell, as getComputedStyle writes colours. */
const token = (page: Page, name: string) =>
  page.evaluate((n) => {
    const d = document.createElement("div");
    d.style.color = `var(${n})`;
    document.querySelector(".shell")!.appendChild(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  }, name);

test("Theatre's dock is slim: thin lines under the shots, a legend, and Open tracks for the full rows, remembered", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Turn", start: 2 }] });
  const read = await rushes.addVariant("voice", "Gerald", { round: "Round 1 · Voices", seconds: 2, freq: 220 });
  await rushes.api("PUT", "/api/picks", { video: "hero", lanes: { [read.lane.id]: read.variant.id } });
  await page.goto(rushes.url);
  await videoReady(page);
  // Cutting room keeps its full rows, with no legend.
  await expect(legend(page)).toBeHidden();
  const voice = soundTrack(page, "Voice");
  await expect(voice.getByRole("button", { name: "Mute Voice" })).toBeVisible();

  await viewButton(page, "Theatre").click();
  await expect(legend(page)).toBeVisible();
  await expect(legend(page).locator(".dlkey")).toHaveText(["Voice", "Music", "Effects"]);
  // No row heads, a thin line per sound in its colour, and the shots above the sounds.
  await expect(voice.getByRole("button", { name: "Mute Voice" })).toBeHidden();
  const lane = (await voice.locator(".tlane").boundingBox())!;
  expect(lane.height).toBeLessThanOrEqual(12);
  expect(await voice.locator(".sblock").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(await token(page, "--vo"));
  const pic = (await pictureTrack(page).boundingBox())!;
  expect(pic.y + pic.height).toBeLessThanOrEqual(lane.y + 1);
  const slimDock = (await page.locator(".tl > .dock").boundingBox())!;

  // Open tracks brings the full rows back, Picture at their foot again, and the dock is remembered so.
  await legend(page).getByRole("button", { name: "Open tracks" }).click();
  await expect(voice.getByRole("button", { name: "Mute Voice" })).toBeVisible();
  await expect(legend(page).locator(".dlkey")).toHaveCount(0);
  expect((await voice.locator(".tlane").boundingBox())!.height).toBeGreaterThan(20);
  expect((await pictureTrack(page).boundingBox())!.y).toBeGreaterThan((await voice.boundingBox())!.y);
  expect((await page.locator(".tl > .dock").boundingBox())!.height).toBeGreaterThan(slimDock.height);
  await page.reload();
  await videoReady(page);
  await expect(legend(page).getByRole("button", { name: "Close tracks" })).toHaveAttribute("aria-expanded", "true");
  await expect(voice.getByRole("button", { name: "Mute Voice" })).toBeVisible();
  await legend(page).getByRole("button", { name: "Close tracks" }).click();
  await expect(voice.getByRole("button", { name: "Mute Voice" })).toBeHidden();
  await expect(legend(page).getByRole("button", { name: "Open tracks" })).toHaveAttribute("aria-expanded", "false");

  // The shade over the picture is Theatre's, under the panels; Cutting room has none.
  const shade = () => page.locator(".tl > .monitor .framebox").evaluate((e) => getComputedStyle(e, "::after").backgroundImage);
  expect(await shade()).toContain("linear-gradient");
  await viewButton(page, "Cutting room").click();
  expect(await shade()).toBe("none");
});

test("the Picture row shows a frame from each shot under its number, and how many shots there are", async ({ page, rushes }) => {
  test.skip(!hasFfmpeg, "The shots' frames need ffmpeg");
  await rushes.addCut();
  await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Turn", start: 1 }, { name: "Logo", start: 2.5 }] });
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(pictureTrack(page).locator(".pcount")).toHaveText("3 shots");
  await expect(shotBlocks(page)).toHaveText(["01", "02", "03"]);
  await expect(pictureTrack(page).locator(".pblock.pthumb")).toHaveCount(3);
  await expect
    .poll(() => pictureTrack(page).locator("img.pload").evaluateAll((els) => els.every((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0)))
    .toBe(true);
  expect(await shotBlocks(page).nth(1).evaluate((e) => getComputedStyle(e).backgroundImage)).toContain("/shots/2/thumb");
  // The server keeps them, and answers again without making them again.
  const res = await page.request.get(`${new URL(rushes.url).origin}/api/videos/hero/versions/v1/shots/2/thumb`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
});

test.describe("without ffmpeg", () => {
  test.use({ noFfmpeg: true });
  test("the Picture row keeps its numbered blocks", async ({ page, rushes }) => {
    await rushes.addCut();
    await rushes.api("PUT", "/api/videos/hero/shots", { shots: [{ name: "Open", start: 0 }, { name: "Turn", start: 2 }] });
    await page.goto(rushes.url);
    await videoReady(page);
    await expect(shotBlocks(page)).toHaveText(["01", "02"]);
    await expect(pictureTrack(page).locator(".pcount")).toHaveText("2 shots");
    await expect(pictureTrack(page).locator(".pthumb, img")).toHaveCount(0);
  });
});

test("the playhead is red with a pointed head in Cutting room and Tracks, and white with a pointed head in Theatre", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const red = await token(page, "--ph");
  const head = () => ruler(page).locator(".playhead").evaluate((e) => {
    const s = getComputedStyle(e, "::before");
    return { width: s.width, top: s.borderTopColor };
  });
  const line = (where: ReturnType<typeof ruler>) => where.locator(".playhead").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  for (const view of ["Cutting room", "Tracks"]) {
    await viewButton(page, view).click();
    expect(await line(ruler(page))).toBe(red);
    expect(await line(pictureTrack(page))).toBe(red);
    expect(await head()).toEqual({ width: "0px", top: red });
  }
  await viewButton(page, "Theatre").click();
  expect(await line(ruler(page))).not.toBe(red);
  // Task T (design package): Theatre's playhead is white, with the same pointed head as the mockup's.
  expect(await line(ruler(page))).toBe("rgb(255, 255, 255)");
  expect(await head()).toEqual({ width: "0px", top: "rgb(255, 255, 255)" });
});

test("Previous and Next note go from note to note on the cut and select each; the arrow keys still step frames", async ({ page, rushes }) => {
  await rushes.addCut();
  const { note: a } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 0.5, text: "Hold the title." });
  const { note: b } = await rushes.api("POST", "/api/notes", { stage: "picture", video: "hero", version: "v1", scope: "point", t: 1.5, text: "Cut sooner." });
  await page.goto(rushes.url);
  await videoReady(page);
  const prev = transport(page).getByRole("button", { name: "Previous note" });
  const next = transport(page).getByRole("button", { name: "Next note" });
  const card = (id: string) => page.locator(`.note[data-note="${id}"]`);
  await expect(prev).toBeDisabled();
  await expect(next).toHaveAttribute("data-tip", "Next note");

  await next.click();
  await expect(timecode(page)).toContainText("0:00.50");
  await expect(card(a.id)).toHaveAttribute("aria-current", "true");
  await next.click();
  await expect(timecode(page)).toContainText("0:01.50");
  await expect(card(b.id)).toHaveAttribute("aria-current", "true");
  await expect(next).toBeDisabled();
  await prev.click();
  await expect(timecode(page)).toContainText("0:00.50");
  await expect(card(a.id)).toHaveAttribute("aria-current", "true");

  // The arrow keys keep stepping frames, and Previous note then comes back to the note just passed.
  await page.keyboard.press("ArrowRight");
  await expect(timecode(page)).not.toContainText("0:00.50");
  await prev.click();
  await expect(timecode(page)).toContainText("0:00.50");
  await expect(prev).toBeDisabled();
});
