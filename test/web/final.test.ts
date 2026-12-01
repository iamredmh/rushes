// §42.4 Preview and Final on the desk: every cut is a preview until a final comes back with every check passed.
import { describe, expect, it } from "vitest";
import { finalPrompt, finalState, finalTag } from "../../web/src/final.js";

const check = (name: string, ok: boolean, detail = "") => ({ name, ok, detail });
const final = (checks: ReturnType<typeof check>[]) => ({ at: "2026-12-01T12:00:00.000Z", checks, delivery: null });

describe("§42.4 finalState and finalTag", () => {
  it("a cut with no final is a preview", () => {
    expect(finalState({})).toBe("preview");
    expect(finalTag({ addedAt: "2026-12-01T10:00:00.000Z" })).toMatchObject({ text: "Preview", tone: "preview" });
  });
  it("Final only when every check passed", () => {
    const v = { addedAt: "2026-12-01T12:00:00.000Z", final: final([check("Loudness", true), check("End card", true)]) };
    expect(finalState(v)).toBe("final");
    expect(finalTag(v)).toMatchObject({ text: "Final", tone: "final" });
  });
  it("a failed check keeps it a preview, saying which", () => {
    const v = { addedAt: "2026-12-01T12:00:00.000Z", final: final([check("Loudness", true), check("End card", false, "bursts")]) };
    expect(finalState(v)).toBe("failed");
    expect(finalTag(v)).toMatchObject({ text: "Preview", tone: "failed", tip: "Not final: End card" });
  });
  it("a final with no checks isn't one", () => {
    expect(finalState({ final: final([]) })).toBe("failed");
  });
  it("counts the notes made since the final", () => {
    const v = { addedAt: "2026-12-01T12:00:00.000Z", final: final([check("Loudness", true)]) };
    const tag = finalTag(v, [{ createdAt: "2026-12-01T11:00:00.000Z", version: "v2" }, { createdAt: "2026-12-01T13:00:00.000Z", version: "v2" }]);
    expect(tag.tip).toBe("Final render. 1 note since");
  });
});

describe("§42.4 finalPrompt", () => {
  it("names the film and the locked cut, the checks, the file, delivery by the house rules, and how to hand it back", () => {
    const p = finalPrompt({ name: "Make a call" }, { id: "v18", duration: 44.6 });
    expect(p).toContain('Make the final render of "Make a call" from the locked cut, v18.');
    expect(p).toContain("-16 LUFS");
    expect(p).toContain("the length matching v18 (44.60 s)");
    expect(p).toContain('"Make a call vN - 1080p.mp4"');
    expect(p).toContain("where the house rules say finals go");
    expect(p).toContain("rushes_add_version");
    expect(p).toContain("`final`");
  });
});
