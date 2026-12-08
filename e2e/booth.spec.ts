import type { Page } from "@playwright/test";
import { expect, test, videoReady } from "./fixture.js";

// §44: the Booth. Headless browsers never answer a real microphone request, so the page gets a stand-in: a tone through
// Web Audio, which runs the same path (the worklet, the meter, the take) as a real one.
async function fakeMic(page: Page): Promise<void> {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = new AudioContext();
      const o = c.createOscillator();
      const d = c.createMediaStreamDestination();
      o.connect(d);
      o.start();
      return d.stream;
    };
    navigator.mediaDevices.enumerateDevices = async () => [{ kind: "audioinput", deviceId: "test", label: "Test Microphone", groupId: "g", toJSON: () => ({}) } as MediaDeviceInfo];
  });
}

const booth = (page: Page) => page.locator(".booth");
const toast = (page: Page) => page.locator(".toast");
const controls = (page: Page) => page.locator(".bptr");
type BoothState = { project: { lanes: { id: string; stage: string; variants: { name: string; meta: Record<string, number | string> }[] }[] } };

const SCRIPT = [
  // The test clip is 4 s long.
  { start: 0.2, end: 1.2, current: "Every film starts as a page of words." },
  { start: 1.4, end: 2.4, current: "Then you watch it, and say what feels wrong." },
  { start: 2.6, end: 3.8, current: "And when it's right, you lock it." },
];

async function open(page: Page, rushes: { addCut(): Promise<unknown>; url: string; api(m: string, p: string, b?: unknown): Promise<unknown> }, withScript = true) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fakeMic(page);
  await rushes.addCut();
  if (withScript) await rushes.api("PUT", "/api/script", { replace: true, sections: SCRIPT });
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit6");
  await expect(page.getByRole("tab", { name: /^Booth/ })).toHaveAttribute("aria-selected", "true");
  await expect(booth(page)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Microphone: / })).toBeVisible();
  // Count-in off, so a take starts at once.
  await page.locator(".bmic").click();
  await page.getByRole("button", { name: "Off", exact: true }).click();
}

test("records with the picture, pausing the picture and the mic together, and saves the take to Voice", async ({ page, rushes, browserName }) => {
  test.skip(browserName === "webkit", "WebKit's headless build has no AudioWorklet input to stand in for a microphone");
  await open(page, rushes);
  await expect(page.getByRole("group", { name: "What Play runs" }).getByRole("button", { name: "With picture" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(booth(page)).toHaveClass(/recording/);
  await expect(page.locator(".brow.live")).toBeVisible();
  await expect(page.locator(".brecst")).toContainText("REC");
  // A click on the script pauses the picture and the mic; a second carries on in the same take.
  await page.locator(".bptx").click();
  await expect(page.locator(".bpbadge")).toHaveText("Paused · picture and mic wait");
  await expect(page.locator(".brecst")).toContainText("PAUSED");
  await expect(controls(page).getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await page.locator(".bptx").click();
  await expect(page.locator(".bpbadge")).toHaveCount(0);
  await expect(controls(page).getByRole("button", { name: "Pause" })).toBeVisible();
  await page.waitForTimeout(1600);
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Take 1 is saved, in Voice under Booth.", { timeout: 10_000 });
  await expect(page.locator(".bscroll .brow")).toHaveCount(1);
  const state = (await rushes.api("GET", "/api/state")) as BoothState;
  const lane = state.project.lanes.find((l) => l.id === "booth")!;
  expect(lane.stage).toBe("voice");
  expect(lane.variants[0].name).toBe("Take 1");
  expect(Number(lane.variants[0].meta.length)).toBeGreaterThan(1);
  expect(lane.variants[0].meta.free).toBeUndefined();
});

test("Script only records a free read: the picture waits, and the take starts at 0:00 to line up later", async ({ page, rushes, browserName }) => {
  test.skip(browserName === "webkit", "WebKit's headless build has no AudioWorklet input to stand in for a microphone");
  await open(page, rushes);
  await page.keyboard.press("b");
  const scriptOnly = page.getByRole("group", { name: "What Play runs" }).getByRole("button", { name: "Script only" });
  await expect(scriptOnly).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Faster" })).toBeVisible();
  // Two sections on, then record from there.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".bsecpos")).toHaveText("Section 3 of 3");
  const before = await page.evaluate(() => document.querySelector<HTMLVideoElement>(".bvid")!.currentTime);
  await controls(page).getByRole("button", { name: "Record a take" }).click();
  await expect(booth(page)).toHaveClass(/scriptonly/);
  await expect(page.locator(".bwaits")).toBeVisible();
  await expect(scriptOnly).toBeDisabled();
  await page.waitForTimeout(1500);
  // The picture never moved.
  expect(await page.evaluate(() => document.querySelector<HTMLVideoElement>(".bvid")!.currentTime)).toBeCloseTo(before, 1);
  await controls(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(toast(page)).toContainText("Take 1 is saved, in Voice under Booth, as a free read to line up later.", { timeout: 10_000 });
  await expect(page.locator(".bscroll .brow.free")).toContainText("free read");
  // Stop goes back to where Record was pressed.
  await expect(page.locator(".bsecpos")).toHaveText("Section 3 of 3");
  const state = (await rushes.api("GET", "/api/state")) as BoothState;
  const take = state.project.lanes.find((l) => l.id === "booth")!.variants[0];
  expect(take.meta).toMatchObject({ free: 1, from: 0, line: 3 });
});

test("going to another section mid-take moves the picture and keeps recording into the same take", async ({ page, rushes, browserName }) => {
  test.skip(browserName === "webkit", "WebKit's headless build has no AudioWorklet input to stand in for a microphone");
  await open(page, rushes);
  await page.keyboard.press("Enter");
  await expect(booth(page)).toHaveClass(/recording/);
  await page.waitForTimeout(800);
  // On to section 3: the picture runs up to it from 2 s before (0.6 s), and the take carries on to the film's end.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".bsecpos")).toHaveText("Section 3 of 3");
  await expect(toast(page)).toContainText("Take 1 is saved", { timeout: 10_000 });
  const state = (await rushes.api("GET", "/api/state")) as BoothState;
  const takes = state.project.lanes.find((l) => l.id === "booth")!.variants;
  expect(takes).toHaveLength(1);
  // From 0:00 to the film's end on its clock: the first stretch, then section 3 onwards.
  expect(Number(takes[0].meta.length)).toBeGreaterThan(3.5);
  expect(Number(takes[0].meta.length)).toBeLessThan(4.5);
});

test("a take playing back stops with its own button, with Stop, and pauses with Space", async ({ page, rushes, browserName }) => {
  test.skip(browserName === "webkit", "WebKit's headless build has no AudioWorklet input to stand in for a microphone");
  await open(page, rushes);
  await page.keyboard.press("Enter");
  await expect(booth(page)).toHaveClass(/recording/);
  await page.waitForTimeout(1500);
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Take 1 is saved", { timeout: 10_000 });
  await page.getByRole("button", { name: "Play Take 1" }).click();
  const stopIt = page.getByRole("button", { name: "Stop Take 1" });
  await expect(stopIt).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".bpbadge")).toHaveText("Playing Take 1");
  await expect(page.locator(".bwho")).toHaveText("Playing Take 1");
  // The switch can't change while a take plays.
  await expect(page.getByRole("button", { name: "Script only" })).toBeDisabled();
  await page.keyboard.press(" ");
  await expect(page.locator(".bpbadge")).toHaveText("Paused");
  await stopIt.click();
  await expect(page.getByRole("button", { name: "Play Take 1" })).toBeVisible();
  await expect(controls(page).getByRole("button", { name: "Stop", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Play Take 1" }).click();
  await expect(page.getByRole("button", { name: "Stop Take 1" })).toBeVisible();
  await controls(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play Take 1" })).toBeVisible();
});

test("the text is edited a section at a time: + adds one below, − takes one away, a pasted block splits, and the copy is the film's own", async ({ page, rushes }) => {
  await open(page, rushes);
  await expect(page.locator(".blines .ln")).toHaveCount(3);
  await page.keyboard.press("e");
  const box = (n: number) => page.getByRole("textbox", { name: `Section ${n} text` });
  await expect(box(1)).toBeFocused();
  await expect(box(1)).toHaveValue(SCRIPT[0].current);
  await expect(box(3)).toHaveValue(SCRIPT[2].current);
  // + adds an empty section below, ready to type in.
  await page.getByRole("button", { name: "Add a section after section 1" }).click();
  await expect(box(2)).toBeFocused();
  await expect(box(2)).toHaveValue("");
  await page.keyboard.type("A new line, read with a smile.");
  await page.getByRole("textbox", { name: "Section 2 direction" }).fill("Bright");
  // − takes the old second section away.
  await expect(box(3)).toHaveValue(SCRIPT[1].current);
  await page.getByRole("button", { name: "Remove section 3" }).click();
  await expect(box(3)).toHaveValue(SCRIPT[2].current);
  await expect(page.locator(".bhint b")).toHaveText("3 sections.");
  // Shift+Return splits a section where the cursor is.
  await page.getByRole("button", { name: "Add a section after section 3" }).click();
  await page.keyboard.type("One.");
  await page.keyboard.press("Shift+Enter");
  await expect(box(5)).toBeFocused();
  await page.keyboard.type("Two.");
  // A pasted block with blank lines splits into sections where it lands.
  await page.getByRole("button", { name: "Add a section after section 5" }).click();
  await expect(box(6)).toBeFocused();
  await box(6).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "Pasted one.\n\nPasted two.");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(box(6)).toHaveValue("Pasted one.");
  await expect(box(7)).toHaveValue("Pasted two.");
  await expect(page.locator(".bhint b")).toHaveText("7 sections.");
  // Esc closes the editor and keeps every change.
  await page.keyboard.press("Escape");
  await expect(page.locator(".blines .ln")).toHaveCount(7);
  await expect(page.locator(".blines .bdir")).toHaveText("Bright");
  await expect(page.locator(".bsecpos")).toHaveText("Section 1 of 7");
  // Plan's script is untouched.
  const script = (await rushes.api("GET", "/api/state")) as { script: { sections: { current: string }[] } };
  expect(script.script.sections.map((s) => s.current)).toEqual(SCRIPT.map((s) => s.current));
  // The Booth keeps its copy for the film.
  await page.reload();
  await videoReady(page);
  await page.keyboard.press("Shift+Digit6");
  await expect(page.locator(".blines .ln")).toHaveCount(7);
  // The number in the margin jumps to a section; ← and → step through them.
  await page.getByRole("button", { name: "Go to section 3" }).click();
  await expect(page.locator(".bsecpos")).toHaveText("Section 3 of 7");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".bsecpos")).toHaveText("Section 2 of 7");
  // Back to the film's script.
  await page.getByRole("button", { name: "Edit the text" }).click();
  await page.getByRole("button", { name: "Use the film's script" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".blines .ln")).toHaveCount(3);
  await expect(page.locator(".blines .bdir")).toHaveCount(0);
});

test("the editor opens while a read is playing, and a Script only read stops at the end of the script", async ({ page, rushes }) => {
  await open(page, rushes);
  const pencil = page.getByRole("button", { name: "Edit the text" });
  // With the picture rolling, E stops it and opens the editor.
  await controls(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(controls(page).getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("e");
  await expect(page.getByRole("button", { name: "Add a section after section 1" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".bped")).toHaveCount(0);
  // Script only, read from the last section at full pace: it runs out and stops by itself.
  await page.keyboard.press("b");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 12; i++) await page.keyboard.press("=");
  await controls(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(controls(page).getByRole("button", { name: "Play", exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(pencil).toBeEnabled();
  // And the pencil opens it mid-read too.
  await controls(page).getByRole("button", { name: "Play", exact: true }).click();
  await pencil.click();
  await expect(page.getByRole("button", { name: "Add a section after section 1" })).toBeVisible();
});

test("with no script, the editor starts empty and Add a section begins one", async ({ page, rushes }) => {
  await open(page, rushes, false);
  await expect(page.locator(".bnoscript")).toBeVisible();
  await page.getByRole("button", { name: "Edit the text" }).click();
  await page.getByRole("button", { name: "+ Add a section" }).click();
  const first = page.getByRole("textbox", { name: "Section 1 text" });
  await expect(first).toBeFocused();
  await page.keyboard.type("One.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Two.");
  await page.keyboard.press("Meta+Enter");
  await expect(page.locator(".blines .ln")).toHaveCount(2);
  await expect(page.locator(".blines .btx")).toHaveText(["One.", "Two."]);
});

test("[ and ] move the divider and P puts the picture away, in the Booth only", async ({ page, rushes }) => {
  await open(page, rushes);
  const div = page.getByRole("separator", { name: /Move the line/ });
  await expect(div).toHaveAttribute("aria-valuenow", "50");
  await page.keyboard.press("]");
  await expect(div).toHaveAttribute("aria-valuenow", "55");
  await page.keyboard.press("[");
  await page.keyboard.press("[");
  await expect(div).toHaveAttribute("aria-valuenow", "45");
  await div.dblclick();
  await expect(div).toHaveAttribute("aria-valuenow", "50");
  await page.keyboard.press("p");
  await expect(booth(page)).toHaveClass(/nopic/);
  await page.keyboard.press("p");
  await expect(booth(page)).not.toHaveClass(/nopic/);
});
