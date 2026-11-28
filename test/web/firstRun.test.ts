import { describe, expect, it } from "vitest";
import { longNote } from "../../web/src/lib.js";

describe("long notes fold on the desk card", () => {
  it("folds over 280 characters or 6 lines, not before", () => {
    expect(longNote("x".repeat(280))).toBe(false);
    expect(longNote("x".repeat(281))).toBe(true);
    expect(longNote("a\nb\nc\nd\ne\nf")).toBe(false);
    expect(longNote("a\nb\nc\nd\ne\nf\ng")).toBe(true);
  });
});
