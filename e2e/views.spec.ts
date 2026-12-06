import type { Page } from "@playwright/test";
import { expect, test, videoReady, monitor, notesPanel, timelinePanel, toolButton, toolStrip, openReviewTab, takeRows, takeRow, takeCircle, takeBlock, takesList, transport, clickTakeAt } from "./fixture.js";

// The cut's three views (Red, 3 Dec 2026): Theatre floats the panels over a full-screen picture, Cutting room is the
// desk as it was, Tracks puts the picture away. 1-3 and ` switch; H hides the panels; the box tool sees
// through a panel in Theatre.

const viewButton = (page: Page, name: string) => page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
const shell = (page: Page) => page.locator(".shell");
const dock = (page: Page) => page.locator(".tl > .dock");

test("a project opens in Cutting room, and the switch moves between the three views", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await expect(viewButton(page, "Cutting room")).toHaveAttribute("aria-pressed", "true");
  await expect(shell(page)).not.toHaveClass(/dv-theatre|dv-tracks/);

  await viewButton(page, "Theatre").click();
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  // The picture fills the window; the notes and the dock float over it.
  const mon = (await monitor(page).boundingBox())!;
  expect(Math.round(mon.x)).toBe(0);
  expect(Math.round(mon.width)).toBe(1440);
  // Once the panels have glided into place (task V).
  await expect.poll(async () => { const b = (await notesPanel(page).boundingBox())!; return b.x + b.width; }).toBeLessThan(1440);
  await expect.poll(async () => (await notesPanel(page).boundingBox())!.y).toBeGreaterThan(40);
  await expect(dock(page)).toBeVisible();
  await expect(page.locator(".rtabrow")).toBeHidden();

  // ` goes back to the last working view, and 3 opens Tracks, where the picture is put away.
  await page.keyboard.press("`");
  await expect(shell(page)).not.toHaveClass(/dv-theatre/);
  await page.keyboard.press("3");
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  expect((await monitor(page).boundingBox())?.height ?? 0).toBeLessThan(2);
  const panel = (await timelinePanel(page).boundingBox())!;
  expect(panel.height).toBeGreaterThan(400);

  // The view is remembered for the project.
  await page.reload();
  await videoReady(page);
  await expect(shell(page)).toHaveClass(/dv-tracks/);
  await page.keyboard.press("2");
  await expect(shell(page)).not.toHaveClass(/dv-tracks/);
});

test("in Theatre, H hides the panels and the box tool draws through a panel", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);

  await page.keyboard.press("h");
  await expect(shell(page)).toHaveClass(/dv-hid/);
  await expect(page.getByRole("button", { name: /Panels hidden/ })).toBeVisible();
  await expect(notesPanel(page)).toHaveCSS("opacity", "0");
  await page.keyboard.press("h");
  await expect(shell(page)).not.toHaveClass(/dv-hid/);

  // With the box tool on, the notes panel under the pointer turns to a ghost and lets the drag reach the picture.
  await page.keyboard.press("r");
  const notes = (await notesPanel(page).boundingBox())!;
  const x = notes.x + 40;
  const y = notes.y + notes.height * 0.45;
  // The listener is attached in an effect after B, so under load the first move can land before it: move until it ghosts.
  await expect(async () => {
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await expect(notesPanel(page)).toHaveClass(/dvghost/, { timeout: 500 });
  }).toPass({ timeout: 5000 });
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 50, { steps: 5 });
  await page.mouse.up();
  // The box is drawn (it waits on the note box as an attachment), the tool is back to Select and the panel is solid again.
  await expect(page.getByRole("button", { name: "Remove box" })).toBeVisible();
  await expect(notesPanel(page)).not.toHaveClass(/dvghost/);
  await expect(toolStrip(page)).toBeVisible();
});

// ---- Round 2 (Red, 4 Dec 2026): Review's tabs in Theatre, and where the note box sits. ----

const reviewButton = (page: Page) => page.getByRole("tablist", { name: "Workspaces" }).getByRole("tab", { name: /^Review/ });
const flyout = (page: Page) => page.getByRole("menu", { name: "Review tabs" });
const dockBox = (page: Page) => dock(page).getByRole("textbox", { name: "New note" });
const panelBox = (page: Page) => notesPanel(page).getByRole("textbox", { name: "New note" });

test("in Theatre the Review tabs open under Review on hover or focus; a click toggles them, Escape and a pick close them", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await rushes.addVariant("voice", "Gerald", { round: "Round 1", seconds: 2, freq: 220 });
  await page.goto(rushes.url);
  await videoReady(page);
  // Cutting room keeps the row; Review is a plain tab there.
  await expect(page.locator(".rtabrow")).toBeVisible();
  await expect(reviewButton(page)).not.toHaveAttribute("aria-haspopup", "menu");
  await expect(flyout(page)).toHaveCount(0);

  await page.keyboard.press("1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  await expect(page.locator(".rtabrow")).toBeHidden();
  await expect(reviewButton(page)).toHaveAttribute("aria-haspopup", "menu");
  await expect(flyout(page)).toBeHidden();

  // Hover: the flyout, with each tab's count and its new takes.
  await reviewButton(page).hover();
  await expect(flyout(page)).toBeVisible();
  await expect(flyout(page).getByRole("menuitemradio")).toHaveText([/^Timeline/, /^Voice\s*1 new/, /^Booth/, /^Music/, /^Effects/]);
  await expect(flyout(page).getByRole("menuitemradio", { name: /^Timeline/ })).toHaveAttribute("aria-checked", "true");
  // Escape closes it while the pointer is still there; it comes back when the pointer does.
  await page.keyboard.press("Escape");
  await expect(flyout(page)).toBeHidden();
  await page.mouse.move(700, 450);
  await reviewButton(page).hover();
  await expect(flyout(page)).toBeVisible();
  // A click toggles it.
  await reviewButton(page).click();
  await expect(flyout(page)).toBeHidden();
  await reviewButton(page).click();
  await expect(flyout(page)).toBeVisible();
  await expect(flyout(page).getByRole("menuitemradio", { name: /^Timeline/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(flyout(page)).toBeHidden();
  await expect(reviewButton(page)).toBeFocused();
  await page.mouse.move(700, 450);

  // From the keyboard: focus shows it, ↓ goes in, the arrows move along it, Enter picks and closes it.
  await reviewButton(page).blur();
  await reviewButton(page).focus();
  await expect(flyout(page)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(flyout(page).getByRole("menuitemradio", { name: /^Timeline/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(flyout(page).getByRole("menuitemradio", { name: /^Voice/ })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(flyout(page).getByRole("menuitemradio", { name: /^Timeline/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(flyout(page)).toBeHidden();

  // Tracks keeps the row too.
  await page.keyboard.press("3");
  await expect(page.locator(".rtabrow")).toBeVisible();
  await expect(reviewButton(page)).not.toHaveAttribute("aria-haspopup", "menu");
});

test("the note box: in Theatre's dock; at the foot of the notes in Cutting room and Tracks, in the dock while they're closed", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  // Cutting room: at the foot of the notes, above Send.
  await expect(panelBox(page)).toBeVisible();
  await expect(dockBox(page)).toHaveCount(0);

  // Theatre: one field in the dock, with its target menu and Draw; the panel has none.
  await page.keyboard.press("1");
  await expect(dockBox(page)).toBeVisible();
  await expect(panelBox(page)).toHaveCount(0);
  await expect(dockBox(page)).toHaveAttribute("placeholder", /^Note at 00:00\.00…$/);
  await page.keyboard.press("m");
  await expect(dockBox(page)).toBeFocused();
  await page.keyboard.type("Hold the title a beat longer.");
  await page.keyboard.press("Enter");
  await expect(notesPanel(page).locator(".list > .note .nx")).toHaveText(["Hold the title a beat longer."]);
  await expect(dockBox(page)).toHaveValue("");
  // What the note is on: The whole mix from the dock's menu, and the pen is Draw (Red, 4 Dec 2026; Box keeps its own tool).
  const aim = dock(page).getByRole("combobox", { name: "Aim the note at" });
  await aim.selectOption({ label: "The whole mix" });
  await expect(aim).toHaveValue("mix");
  await dock(page).getByRole("button", { name: "Clear the selection · Esc" }).click();
  await expect(aim).toHaveValue("frame");
  const draw = dock(page).getByRole("button", { name: "Draw on the picture" });
  await draw.click();
  await expect(draw).toHaveAttribute("aria-pressed", "true");
  await expect(toolButton(page, "Draw")).toHaveAttribute("aria-pressed", "true");
  await draw.click();
  await expect(draw).toHaveAttribute("aria-pressed", "false");

  // Cutting room with the notes closed: in the dock, and N writes there without opening them; a half-typed note goes along.
  await page.keyboard.press("2");
  await panelBox(page).fill("Half a thought");
  await page.keyboard.press("Escape");
  await page.keyboard.press("\\");
  await expect(notesPanel(page)).toBeHidden();
  await expect(dockBox(page)).toHaveValue("Half a thought");
  await dockBox(page).blur();
  await page.keyboard.press("m");
  await expect(dockBox(page)).toBeFocused();
  await expect(notesPanel(page)).toBeHidden();
  await dockBox(page).blur();

  // Tracks: the same, at the foot of the notes once they're open again.
  await page.keyboard.press("3");
  await expect(dockBox(page)).toBeVisible();
  await page.keyboard.press("\\");
  await expect(notesPanel(page)).toBeVisible();
  await expect(panelBox(page)).toHaveValue("Half a thought");
  await expect(dockBox(page)).toHaveCount(0);
});

test("the format switch works from the dock", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addFormatsCut([{ width: 640, height: 360 }, { width: 360, height: 640 }]);
  await page.goto(rushes.url);
  await videoReady(page);
  await page.keyboard.press("1");
  const scope = dock(page).getByRole("radiogroup", { name: "This note applies to" });
  await expect(scope.getByRole("radio", { name: /^This format/ })).toHaveAttribute("aria-checked", "true");
  await scope.getByRole("radio", { name: "All formats" }).click();
  await page.keyboard.press("m");
  await page.keyboard.type("Drop the first sound.");
  await page.keyboard.press("Enter");
  await expect(notesPanel(page).locator(".list > .note .ftag.all")).toHaveText("All");
});

// ---- Round 2's sound tabs (Red, 4 Dec 2026): Theatre floats the takes in the dock, Cutting room keeps the picture in the
// Timeline tab's box with the takes below it, Tracks is the sound tab as it was. ----

test("a sound tab in each view: below the Timeline's picture in Cutting room, in Theatre's dock, as it was in Tracks", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await rushes.addVariant("voice", "Alice", { round: "Round 1", seconds: 4, freq: 220 });
  await rushes.addVariant("voice", "Gerald", { round: "Round 1", seconds: 4, freq: 262 });
  await page.goto(rushes.testUrl());
  await videoReady(page);
  const onTimeline = (await monitor(page).boundingBox())!;

  // Cutting room: the picture in the same box, at the same size; the takes below it; Blind in the transport.
  await openReviewTab(page, "Voice");
  await expect(takeRows(page)).toHaveCount(2);
  const onVoice = (await monitor(page).boundingBox())!;
  for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(onVoice[k] - onTimeline[k])).toBeLessThan(2);
  expect((await takesList(page).boundingBox())!.y).toBeGreaterThanOrEqual(onVoice.y + onVoice.height - 1);
  await expect(transport(page).getByRole("button", { name: "Blind" })).toBeVisible();
  await expect(page.locator(".soundside")).toHaveCount(0);
  // Each take says Use, or In use; the ones not in use are dimmed.
  await takeRow(page, "Alice").getByRole("button", { name: "Use Alice" }).click();
  await expect(takeCircle(page, "Alice")).toHaveAttribute("aria-checked", "true");
  await expect(takeRow(page, "Alice").locator(".kinuse")).toHaveText("In use");
  await expect(takeRow(page, "Gerald").getByRole("button", { name: "Use Gerald" })).toBeVisible();
  await expect(takeBlock(page, "Gerald")).toHaveClass(/\bdim\b/);
  await expect(takeBlock(page, "Alice")).not.toHaveClass(/\bdim\b/);
  // The note box names the take it writes on.
  const length = await page.evaluate(() => window.__rushesAudio!.engine!.length);
  await clickTakeAt(page, "Gerald", 1, length);
  await expect(panelBox(page)).toHaveAttribute("placeholder", /^Note on Gerald at 0:01\.\d\d$/);

  // Theatre: Review names the tab; the takes, the ruler and the note box float in the dock; no Blind.
  await page.keyboard.press("1");
  await expect(shell(page)).toHaveClass(/dv-theatre/);
  await expect(page.getByRole("tab", { name: "Review: Voice" })).toBeVisible();
  await expect(dock(page).locator(".takes")).toBeVisible();
  await expect(dock(page).locator(".ruler")).toBeVisible();
  await expect(dockBox(page)).toHaveAttribute("placeholder", /^Note on Gerald at 0:01\.\d\d…$/);
  await expect(panelBox(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Blind" })).toHaveCount(0);
  expect(Math.round((await monitor(page).boundingBox())!.width)).toBe(1440);
  await takeRow(page, "Gerald").getByRole("button", { name: "Use Gerald" }).click();
  await expect(takeCircle(page, "Gerald")).toHaveAttribute("aria-checked", "true");
  await expect(takeBlock(page, "Alice")).toHaveClass(/\bdim\b/);

  // Tracks: today's sound tab, the preview above the notes, Blind on the ruler's row, no Use labels.
  await page.keyboard.press("3");
  await expect(page.locator(".soundside")).toBeVisible();
  await expect(page.locator(".takes .kuse, .takes .kinuse")).toHaveCount(0);
  await expect(page.locator(".rrow").getByRole("button", { name: "Blind" })).toBeVisible();
});

// Round 3 fixes (Red, 4 Dec 2026, the mockup's top bar): one group of toggles left of the views, Cuts bin (Cutting room),
// Notes (every view), Small picture (Tracks) and Hide panels (every view); outside the desk views Notes stays as it was.
test("the top bar's right side: the toggles, then the views, in each view's order", async ({ page, rushes }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await rushes.addCut();
  await page.goto(rushes.url);
  await videoReady(page);
  const order = () => page.locator("header.top .vswitch button").evaluateAll((bs) => bs.map((b) => (b.getAttribute("aria-label") ?? "").replace(/^(Show|Hide) the notes panel · N$/, "Notes")));
  const views = ["Theatre", "Cutting room", "Tracks"];
  await expect.poll(order).toEqual(["Cuts", "Notes", "Hide panels", ...views]);
  await viewButton(page, "Theatre").click();
  await expect.poll(order).toEqual(["Notes", "Hide panels", ...views]);
  await viewButton(page, "Tracks").click();
  await expect.poll(order).toEqual(["Notes", "Small picture", "Hide panels", ...views]);
  // One notes toggle, a speech bubble, in the group; the toggles come before the views.
  await expect(page.locator("header.top .ntoggle")).toHaveCount(1);
  await expect(page.locator("header.top .vswitch .vtg .ntoggle")).toHaveCount(1);
  // (Polled: the view's name glides open as it's picked.)
  await expect.poll(async () => {
    const tg = (await page.locator("header.top .vswitch .vtg").boundingBox())!;
    const seg = (await page.locator("header.top .vswitch .vseg").boundingBox())!;
    return seg.x - (tg.x + tg.width);
  }).toBeGreaterThanOrEqual(0);
  // Hide panels is an open eye, pressed while the panels are hidden.
  await expect(viewButton(page, "Hide panels")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("h");
  await expect(viewButton(page, "Hide panels")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("h");
  // The group's Notes still opens and closes the notes.
  await page.keyboard.press("2");
  await page.locator("header.top .vtg .ntoggle").click();
  await expect(page.locator("header.top .vtg .ntoggle")).toHaveAttribute("aria-label", "Show the notes panel · N");
  await page.locator("header.top .vtg .ntoggle").click();
  await expect(page.locator("header.top .vtg .ntoggle")).toHaveAttribute("aria-label", "Hide the notes panel · N");
});
