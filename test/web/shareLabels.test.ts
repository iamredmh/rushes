import { describe, expect, it } from "vitest";
import { approvedLabel, gb, planLine, untilLabel } from "../../web/src/ui/desk/shareLabels.js";

describe("share link rows (§40)", () => {
  it("say when each link was made and until when it works", () => {
    const now = new Date("2026-11-28T12:00:00Z");
    expect(untilLabel("2026-11-28T10:00:00Z", "2026-12-28T10:00:00Z", now)).toBe("Made 28 Nov, until 28 Dec");
    expect(untilLabel(undefined, "2027-01-05T10:00:00Z", now)).toBe("Until 5 Jan 2027");
    expect(untilLabel(undefined, null, now)).toBe("No end date");
  });

  it("says which plan is in force and what is in use", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const pro = { name: "Pro", limits: { liveLinks: null, days: 30, cutMinutes: 60, storageBytes: 20 * 1024 ** 3 }, usage: { liveLinks: 2, bytes: 1.25 * 1024 ** 3 } };
    expect(planLine({ ...pro, trial: true, trialEndsAt: "2026-12-10T12:00:00Z" }, now)).toBe("Pro trial, 12 days left · 1.3 GB of 20 GB used");
    expect(planLine({ ...pro, trial: false, trialEndsAt: null }, now)).toBe("Pro · 1.3 GB of 20 GB used");
  });

  it("on Free, says the first link starts the Pro trial, then the free limits once the trial is over", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const free = { plan: "free", name: "Free", trial: false, limits: { liveLinks: 1, days: 7, cutMinutes: 10, storageBytes: 2 * 1024 ** 3 }, usage: { liveLinks: 0, bytes: 0 } };
    expect(planLine({ ...free, trialEndsAt: null }, now)).toBe("Your first link starts a 14-day Pro trial");
    // Without the plan's key (an older Rushes Cloud), the name says it is Free.
    const { plan: _plan, ...unkeyed } = free;
    expect(planLine({ ...unkeyed, trialEndsAt: null }, now)).toBe("Your first link starts a 14-day Pro trial");
    expect(planLine({ ...free, trialEndsAt: "2026-11-20T12:00:00Z" }, now)).toBe("Free · 1 live link, each lasts 7 days");
  });

  it("sizes in MB under a gigabyte", () => {
    expect(gb(0)).toBe("0 MB");
    expect(gb(3 * 1024 ** 2)).toBe("3 MB");
    expect(gb(1.25 * 1024 ** 3)).toBe("1.3 GB");
    expect(gb(20 * 1024 ** 3)).toBe("20 GB");
  });

  it("names who signed off the newest cut", () => {
    const a = [{ name: "Sam", version: "v4" }, { name: "Jo", version: "v4" }, { name: "Ali", version: "v3" }];
    expect(approvedLabel("v4", a)).toBe("Approved by Sam and Jo");
    expect(approvedLabel("v3", a)).toBe("Approved by Ali");
    expect(approvedLabel("v4", undefined)).toBeNull();
    expect(approvedLabel("v2", [])).toBeNull();
  });

  it("says which cut an earlier approval was for, so it never reads as the new cut's", () => {
    const a = [{ name: "Ali", version: "v3" }, { name: "Sam", version: "v4" }, { name: "Jo", version: "v4" }, { name: "Sam", version: "v4" }];
    expect(approvedLabel("v5", a)).toBe("Cut v4 approved by Sam and Jo");
    expect(approvedLabel("v5", [{ name: "Ali", version: "v3" }])).toBe("Cut v3 approved by Ali");
  });
});
