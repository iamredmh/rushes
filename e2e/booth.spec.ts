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

test("records a take, with a click to pause and carry on, and saves it to Voice", async ({ page, rushes, browserName }) => {
  test.skip(browserName === "webkit", "WebKit's headless build has no AudioWorklet input to stand in for a microphone");
  await page.setViewportSize({ width: 1440, height: 900 });
  await fakeMic(page);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit6");
  await expect(page.getByRole("tab", { name: /^Booth/ })).toHaveAttribute("aria-selected", "true");
  await expect(booth(page)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Microphone: / })).toBeVisible();
  // Set the count-in off, so the take starts at once.
  await page.locator(".bmic").click();
  await page.getByRole("button", { name: "Off", exact: true }).click();
  await page.keyboard.press("Enter");
  await expect(booth(page)).toHaveClass(/recording/);
  await expect(page.locator(".brow.live")).toBeVisible();
  // A click on the script pauses it and hands the pace over; a second carries on.
  await page.locator(".bptx").click();
  await expect(booth(page)).toHaveClass(/isheld/);
  await expect(page.locator(".bpmode")).toHaveText("Paused · click or Space to carry on");
  await page.locator(".bptx").click();
  await expect(booth(page)).not.toHaveClass(/isheld/);
  await page.waitForTimeout(1600);
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Take 1 is saved, in Voice under Booth.", { timeout: 10_000 });
  await expect(page.locator(".bscroll .brow")).toHaveCount(1);
  // It is a voice read in the Booth round, made for the cut.
  const state = (await rushes.api("GET", "/api/state")) as { project: { lanes: { id: string; stage: string; variants: { name: string; meta: { length: number } }[] }[] } };
  const lane = state.project.lanes.find((l) => l.id === "booth")!;
  expect(lane.stage).toBe("voice");
  expect(lane.variants[0].name).toBe("Take 1");
  expect(lane.variants[0].meta.length).toBeGreaterThan(1);
});

test("[ and ] move the divider and P puts the picture away, in the Booth only", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fakeMic(page);
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("Shift+Digit6");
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
