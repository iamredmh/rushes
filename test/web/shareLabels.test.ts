import { describe, expect, it } from "vitest";
import { untilLabel } from "../../web/src/ui/desk/shareLabels.js";

describe("share link rows (§40)", () => {
  it("say when each link was made and until when it works", () => {
    const now = new Date("2026-11-28T12:00:00Z");
    expect(untilLabel("2026-11-28T10:00:00Z", "2026-12-28T10:00:00Z", now)).toBe("Made 28 Nov, until 28 Dec");
    expect(untilLabel(undefined, "2027-01-05T10:00:00Z", now)).toBe("Until 5 Jan 2027");
    expect(untilLabel(undefined, null, now)).toBe("No end date");
  });
});
