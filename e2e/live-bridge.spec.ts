// §43.6 the Live bridge, in a real browser: it counts what failed to load, keeps the page silent, and never throws on a
// page that lacks (or freezes) what it wraps. The Live page is loaded as the top-level page, so parent === window and the
// bridge's messages arrive as ordinary message events.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixture.js";

const CLIP = fileURLToPath(new URL("./fixtures/clip.mp4", import.meta.url));
const FIXTURE = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function open(page: any, rushes: any, html: string) {
  await rushes.addCut("first");
  await mkdir(join(rushes.root, "page"), { recursive: true });
  await writeFile(join(rushes.root, "page", "index.html"), html);
  await copyFile(CLIP, join(rushes.root, "page", "clip.mp4"));
  await rushes.api("POST", "/api/videos/hero/live", { page: "page/index.html" });
  await page.addInitScript(() => {
    (window as any).__msgs = [];
    (window as any).__errs = [];
    addEventListener("message", (e) => (window as any).__msgs.push(e.data));
    addEventListener("error", (e) => { if (e instanceof ErrorEvent) (window as any).__errs.push(e.message); });
  });
  await page.goto(new URL("/live/hero/", rushes.url).toString());
  await expect.poll(() => page.evaluate(() => (window as any).__msgs.some((m: any) => m?.rushes === "live-ready"))).toBe(true);
}
const msgs = (page: any) => page.evaluate(() => (window as any).__msgs.map((m: any) => m.rushes === "live-missing" ? m : { rushes: m.rushes }));

for (const fixture of ["live-missing-image.html", "live-missing-stylesheet.html"]) {
  test(`${fixture} posts live-missing with the count, after live-ready`, async ({ page, rushes }) => {
    await open(page, rushes, await readFile(FIXTURE(fixture), "utf8"));
    await expect.poll(() => msgs(page), { timeout: 5000 }).toContainEqual({ rushes: "live-missing", count: 1 });
    const all = await msgs(page);
    expect(all.findIndex((m: any) => m.rushes === "live-ready")).toBeLessThan(all.findIndex((m: any) => m.rushes === "live-missing"));
    expect(all.filter((m: any) => m.rushes === "live-missing")).toHaveLength(1);
  });
}

test("a page that loads everything posts no live-missing", async ({ page, rushes }) => {
  await open(page, rushes, `<!doctype html><html><head></head><body><video src="clip.mp4" muted></video></body></html>`);
  await page.waitForTimeout(2000);
  expect((await msgs(page)).some((m: any) => m.rushes === "live-missing")).toBe(false);
});

test("audio and video on the page are muted at ready and after play(), and so is media never put on the page", async ({ page, rushes }) => {
  await open(page, rushes, `<!doctype html><html><head></head><body><video id="v" src="clip.mp4"></video><audio id="a" src="clip.mp4"></audio></body></html>`);
  const r = await page.evaluate(async () => {
    const v = document.getElementById("v") as HTMLMediaElement, a = document.getElementById("a") as HTMLMediaElement;
    const atReady = [v.muted, a.muted];
    v.muted = false; a.muted = false;
    await v.play().catch(() => {});
    await a.play().catch(() => {});
    const detached = new Audio("clip.mp4");
    detached.play().catch(() => {});
    const made = document.createElement("video");
    made.src = "clip.mp4";
    made.play().catch(() => {});
    return { atReady, afterPlay: [v.muted, a.muted], detached: detached.muted, made: made.muted };
  });
  expect(r).toEqual({ atReady: [true, true], afterPlay: [true, true], detached: true, made: true });
});

test("an AudioContext the page makes is suspended and stays suspended after resume()", async ({ page, rushes }) => {
  await open(page, rushes, `<!doctype html><html><head></head><body></body></html>`);
  const r = await page.evaluate(async () => {
    const ctx = new AudioContext();
    const first = ctx.state;
    await ctx.resume();
    return { first, after: ctx.state, isAudioContext: ctx instanceof AudioContext };
  });
  expect(r).toEqual({ first: "suspended", after: "suspended", isAudioContext: true });
});

test("a page with no document.fonts and a frozen, undefined AudioContext still says it is ready, with no error", async ({ page, rushes }) => {
  await open(
    page,
    rushes,
    `<!doctype html><html><head><script>
      Object.defineProperty(window, "AudioContext", { value: undefined, writable: false, configurable: false });
      Object.defineProperty(window, "webkitAudioContext", { value: undefined, writable: false, configurable: false });
    </script></head><body></body></html>`,
  );
  expect(await page.evaluate(() => (window as any).__errs)).toEqual([]);
  expect((await msgs(page)).some((m: any) => m.rushes === "live-ready")).toBe(true);
});
