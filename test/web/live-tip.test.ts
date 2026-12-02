// §42.3 (0.23.2): the Live toggle's tip says on or off, what is on screen and what a click does.
import { describe, expect, it } from "vitest";
import { liveTip } from "../../web/src/liveTip.js";

describe("liveTip", () => {
  it("says on or off in its first words, so the blue state is never a guess", () => {
    expect(liveTip(true, false, "v3", null)).toMatch(/^Live is on: showing the page, not the render\. Click to turn off$/);
    expect(liveTip(false, false, "v3", null)).toMatch(/^Live is off: showing the render\. Click to show the page$/);
  });
  it("names the cut the page is ahead of", () => {
    expect(liveTip(true, true, "v3", null)).toBe("Live is on: showing the page, newer than v3 (its render is coming). Click to turn off");
    expect(liveTip(false, true, "v3", null)).toBe("Live is off: showing the render. The page is newer than v3. Click to turn on");
  });
  it("a problem with the page replaces the tip", () => {
    expect(liveTip(true, true, "v3", "This page can't be moved to a time.")).toBe("This page can't be moved to a time.");
  });
});
