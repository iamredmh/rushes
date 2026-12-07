// §45.2-45.3: Other computers, with a stand-in helper (fixtures/fake-link.mjs) in place of Tailscale. Settings: Turn on
// fetches the helper from a fake release (checked against its SHA-256 list), Open sign-in opens the sign-in page and
// the step moves on by itself, the other computers are listed and one is forgotten, Turn off goes back to the start.
// The Desks menu: the other computers' groups, an offline one greyed, and a desk opened from one names it in the top bar.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { arch } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";
import { expect, openRushes, videoReady, type OpenRushes } from "./fixture.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-link.mjs", import.meta.url));
const asset = () => {
  const a = arch() === "arm64" ? "arm64" : "x64";
  return process.platform === "darwin" ? `rushes-link-darwin-${a}` : process.platform === "win32" ? "rushes-link-win-x64.exe" : `rushes-link-linux-${a}`;
};

const test = base.extend<{ opened: OpenRushes; release: string }>({
  release: async ({}, use) => {
    const body = readFileSync(FAKE);
    const sums = `${createHash("sha256").update(body).digest("hex")}  ${asset()}\n`;
    const server: Server = createServer((req, res) => {
      if (req.url?.endsWith("/rushes-link-SHA256SUMS")) return res.end(sums);
      if (req.url?.endsWith(`/${asset()}`)) {
        res.setHeader("content-length", String(body.length));
        return res.end(body);
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    await use(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1`);
    await new Promise<void>((ok) => server.close(() => ok()));
  },
  opened: async ({ browserName, release }, use, info) => {
    const fetchIt = info.title.includes("Settings");
    const opened = await openRushes({ noFfmpeg: false, browserName, env: fetchIt ? { RUSHES_LINK_URL: release, XDG_CACHE_HOME: join(info.outputDir, "cache") } : { RUSHES_LINK_BIN: FAKE } });
    await use(opened);
    // The helper outlives the desk (it's detached, as the real one is): stop it.
    const dir = join(dirname(opened.rushes.root), "config", "rushes", "link");
    const ctl = await readFile(join(dir, "control.json"), "utf8").then((t) => JSON.parse(t) as { pid: number }, () => null);
    if (ctl) {
      try {
        process.kill(ctl.pid);
      } catch {
        // gone
      }
    }
    await opened.close();
  },
});

const linkDir = (o: OpenRushes) => join(dirname(o.rushes.root), "config", "rushes", "link");
const projectOf = (o: OpenRushes) => new URL(o.rushes.url).pathname.split("/")[2];
const asUser = (o: OpenRushes) => ({ "x-rushes-project": projectOf(o) });

test("Settings › Other computers: turn on, sign in, see and forget a computer, turn off", async ({ page, opened, context }) => {
  const { rushes } = opened;
  await page.goto(rushes.url);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("heading", { name: "Other computers", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: /^Link this (Mac|computer) with your other computers\?$/ })).toBeVisible();
  await expect(dialog).toContainText("Uses your own Tailscale account.");

  await dialog.getByRole("button", { name: "Turn on" }).click();
  // Fetched (checked against the fake release's list), started, then the sign-in step.
  await expect(dialog.getByRole("heading", { name: "Sign in to Tailscale" })).toBeVisible({ timeout: 20_000 });
  const [popup] = await Promise.all([context.waitForEvent("page"), dialog.getByRole("button", { name: "Open sign-in" }).click()]);
  await expect(popup.getByRole("heading", { name: "Signed in" })).toBeVisible();
  await popup.close();
  await expect(dialog.getByRole("heading", { name: /^Linked as rushes-/ })).toBeVisible({ timeout: 10_000 });

  await writeFile(join(linkDir(opened), "fake.json"), JSON.stringify({
    peers: [{ id: "n1", host: "rushes-studio-mac", online: true }],
    desks: { n1: { computer: { name: "Studio Mac", kind: "desktop" }, desks: [{ id: "aa22bb33", name: "Teaser", films: 1, running: true, port: 4590, changedAt: new Date().toISOString() }] } },
  }));
  // The list is read when the page shows; going away and back reads it again.
  await dialog.getByRole("button", { name: "Brand packs" }).click();
  await dialog.getByRole("button", { name: "Other computers" }).click();
  const list = dialog.getByRole("region", { name: "Your other computers" });
  await expect(list).toContainText("Studio Mac");
  await expect(list).toContainText("Online");
  await expect(list).toContainText("1 project");
  await list.getByRole("button", { name: "Forget Studio Mac" }).click();
  await expect(list).not.toContainText("Studio Mac");
  await expect(list).toContainText("None yet.");

  await dialog.getByRole("button", { name: "Turn off" }).click();
  await expect(dialog.getByRole("button", { name: "Turn on" })).toBeVisible();
  expect((await rushes.api("GET", "/api/link", undefined, asUser(opened))).on).toBe(false);
});

test("the Desks menu lists the other computers; a desk opened from one names it", async ({ page, opened }) => {
  const { rushes } = opened;
  const port = Number(new URL(rushes.url).port);
  await rushes.api("POST", "/api/link/on", {}, asUser(opened));
  await expect.poll(async () => (await rushes.api("GET", "/api/link", undefined, asUser(opened))).running).toBe(true);
  await fetch((await rushes.api("GET", "/api/link", undefined, asUser(opened))).authURL);
  // The "remote" desk is this one, reached through the forward, so opening it lands back here, named as on that computer.
  await writeFile(join(linkDir(opened), "fake.json"), JSON.stringify({
    peers: [
      { id: "n1", host: "rushes-reds-macbook-pro", online: true },
      { id: "n2", host: "rushes-old-imac", online: false, lastSeen: new Date(Date.now() - 3 * 3600_000).toISOString() },
    ],
    desks: { n1: { computer: { name: "Red's MacBook Pro", kind: "laptop" }, desks: [{ id: projectOf(opened), name: "Launch film", films: 2, running: false, port: null, changedAt: new Date().toISOString() }] } },
    startPort: port,
    forwardTo: port,
  }));

  await page.goto(rushes.url);
  await page.getByRole("button", { name: /Desks on this computer$/ }).click();
  const menu = page.getByRole("menu", { name: "Desks on this computer" });
  const mbp = menu.getByRole("group", { name: "Red's MacBook Pro" });
  await expect(mbp).toContainText("Online");
  await expect(mbp.getByRole("menuitem", { name: /Launch film/ })).toContainText("Stopped");
  const imac = menu.getByRole("group", { name: "old-imac" });
  await expect(imac).toContainText("Last seen 3 h ago");

  await mbp.getByRole("menuitem", { name: /Launch film/ }).click();
  await expect(page).toHaveURL(rushes.url);
  await expect(page.locator(".proj .pon")).toHaveText("on Red's MacBook Pro");
  await expect(page.getByRole("button", { name: /, on Red's MacBook Pro\. Desks on this computer$/ })).toBeVisible();
  // Its menu now lists that computer's projects, headed with its name, and offers no other computers from there.
  await page.getByRole("button", { name: /Desks on this computer$/ }).click();
  const there = page.getByRole("menu", { name: "Desks on this computer" });
  await expect(there.locator(".hd").first()).toHaveText("Red's MacBook Pro");
  await expect(there.getByRole("group")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const calls = await readFile(join(linkDir(opened), "fake-calls.log"), "utf8");
  expect(calls).toContain(`POST /remote/n1/desks/${projectOf(opened)}/start`);
});

// §45.6: a note left through the forward lands in the project. Here the stand-in's forward is a real one on a port of
// its own, passing bytes untouched as the real helper's does, so the desk's page and every write arrive from another
// port than the desk's: Host and Origin both carry the forward's port, and the desk takes them.
test("a note left on a desk opened from another computer, through its forward, lands in the project", async ({ page, opened }) => {
  const { rushes } = opened;
  const port = Number(new URL(rushes.url).port);
  await rushes.addCut();
  await rushes.api("POST", "/api/link/on", {}, asUser(opened));
  await expect.poll(async () => (await rushes.api("GET", "/api/link", undefined, asUser(opened))).running).toBe(true);
  await fetch((await rushes.api("GET", "/api/link", undefined, asUser(opened))).authURL);
  await writeFile(join(linkDir(opened), "fake.json"), JSON.stringify({
    peers: [{ id: "n1", host: "rushes-studio-mac", online: true }],
    desks: { n1: { computer: { name: "Studio Mac", kind: "desktop" }, desks: [{ id: projectOf(opened), name: "Launch film", films: 1, running: true, port, changedAt: new Date().toISOString() }] } },
    startPort: port,
    proxyTo: port,
  }));

  await page.goto(rushes.url);
  await page.getByRole("button", { name: /Desks on this computer$/ }).click();
  await page.getByRole("menu", { name: "Desks on this computer" }).getByRole("group", { name: "Studio Mac" }).getByRole("menuitem", { name: /^Launch film/ }).click();
  await expect(page.locator(".proj .pon")).toHaveText("on Studio Mac");
  const there = new URL(page.url());
  expect(Number(there.port)).not.toBe(port);
  expect(there.pathname).toBe(new URL(rushes.url).pathname);
  await videoReady(page);

  const box = page.getByRole("textbox", { name: "New note" });
  await box.fill("Left from the MacBook.");
  await box.press("Enter");
  await expect(page.locator(".note .nx")).toHaveText(["Left from the MacBook."]);
  expect((await rushes.api("GET", "/api/notes")).notes.map((n: { text: string }) => n.text)).toEqual(["Left from the MacBook."]);
});
