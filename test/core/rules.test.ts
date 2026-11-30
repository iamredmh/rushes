import { describe, expect, it } from "vitest";
import {
  activeRules, addRule, declineRule, keepRule, OFFER_LINE, OFFERS_MAX, offerRule, removeRule, ruleText, rulesPreamble, setRule, withRules,
} from "../../src/core/rules.js";
import { RULE_TEXT_MAX, RULES_MAX, RulesFileSchema, type RulesFile } from "../../src/core/schema.js";

const empty = (): RulesFile => ({ schema: 1, rev: 0, rules: [] });
const notes = new Set(["n_1", "n_2", "n_3"]);
const now = new Date("2026-11-30T10:00:00Z");

describe("ruleText", () => {
  it("keeps the words as seen: one line, no hidden characters", () => {
    expect(ruleText("  Captions\nstay inside\r\nthe safe area. ")).toBe("Captions stay inside the safe area.");
    expect(ruleText("No​ end‮ chord")).toBe("No end chord");
    expect(ruleText("Hold\x07 the  logo")).toBe("Hold the logo");
  });
  it("refuses empty, too long, or not text", () => {
    expect(() => ruleText("   ")).toThrow(/Write the rule/);
    expect(() => ruleText(42)).toThrow(/Write the rule/);
    expect(() => ruleText("x".repeat(RULE_TEXT_MAX + 1))).toThrow(/up to/);
    expect(ruleText("x".repeat(RULE_TEXT_MAX))).toHaveLength(RULE_TEXT_MAX);
  });
});

describe("the user's own rules", () => {
  it("are on at once, by the user, and fit the schema", () => {
    const f = empty();
    const r = addRule(f, { text: "Never end on a chord.", from: ["n_1", "n_1"] }, now);
    expect(r).toMatchObject({ text: "Never end on a chord.", status: "on", by: "user", from: ["n_1"], keptAt: now.toISOString() });
    expect(r.id).toMatch(/^r_/);
    expect(RulesFileSchema.parse(f)).toEqual(f);
  });
  it("refuse the same words twice, in any case", () => {
    const f = empty();
    addRule(f, { text: "Never end on a chord." });
    expect(() => addRule(f, { text: "never END on a chord." })).toThrow(/already a house rule/);
  });
  it("stop at the limit", () => {
    const f = empty();
    for (let i = 0; i < RULES_MAX; i++) addRule(f, { text: `Rule ${i}` });
    expect(() => addRule(f, { text: "One more" })).toThrow(/up to 100/);
  });
  it("edit, switch off and on, and remove", () => {
    const f = empty();
    const a = addRule(f, { text: "Keep the logo still." });
    addRule(f, { text: "Use the house cursor." });
    setRule(f, a.id, { text: "Keep the logo still for a second." });
    expect(a.text).toBe("Keep the logo still for a second.");
    expect(() => setRule(f, a.id, { text: "use the HOUSE cursor." })).toThrow(/already/);
    setRule(f, a.id, { on: false });
    expect(activeRules(f).map((r) => r.text)).toEqual(["Use the house cursor."]);
    setRule(f, a.id, { on: true });
    expect(activeRules(f)).toHaveLength(2);
    removeRule(f, a.id);
    expect(f.rules).toHaveLength(1);
    expect(() => removeRule(f, a.id)).toThrow(/not found/);
  });
});

describe("the agent's offers", () => {
  it("wait as offered and change nothing until kept", () => {
    const f = empty();
    const r = offerRule(f, { text: "Captions stay inside the safe area.", from: ["n_1", "n_2"] }, notes, now);
    expect(r).toMatchObject({ status: "offered", by: "agent", keptAt: null, from: ["n_1", "n_2"] });
    expect(activeRules(f)).toEqual([]);
    expect(withRules("x", f)).not.toContain("safe area");
  });
  it("need two or more real notes", () => {
    const f = empty();
    expect(() => offerRule(f, { text: "A", from: ["n_1"] }, notes)).toThrow(/at least 2/);
    expect(() => offerRule(f, { text: "A", from: ["n_1", "n_1"] }, notes)).toThrow(/at least 2/);
    expect(() => offerRule(f, { text: "A", from: "n_1,n_2" }, notes)).toThrow(/at least 2/);
    expect(() => offerRule(f, { text: "A", from: ["n_1", "n_9"] }, notes)).toThrow(/no note n_9/);
    expect(f.rules).toEqual([]);
  });
  it("refuse a rule that exists or is already offered", () => {
    const f = empty();
    addRule(f, { text: "No end chord." });
    expect(() => offerRule(f, { text: "no end chord.", from: ["n_1", "n_2"] }, notes)).toThrow(/already/);
    offerRule(f, { text: "Hold the logo.", from: ["n_1", "n_2"] }, notes);
    expect(() => offerRule(f, { text: "Hold the logo.", from: ["n_2", "n_3"] }, notes)).toThrow(/already/);
  });
  it("stop at five waiting", () => {
    const f = empty();
    for (let i = 0; i < OFFERS_MAX; i++) offerRule(f, { text: `Offer ${i}`, from: ["n_1", "n_2"] }, notes);
    expect(() => offerRule(f, { text: "Offer 6", from: ["n_1", "n_2"] }, notes)).toThrow(/Wait for those/);
  });
  it("are kept as they stand or in the user's words", () => {
    const f = empty();
    const a = offerRule(f, { text: "Captions stay in the safe area.", from: ["n_1", "n_2"] }, notes);
    const b = offerRule(f, { text: "Slower fades.", from: ["n_2", "n_3"] }, notes);
    keepRule(f, a.id, undefined, now);
    expect(a).toMatchObject({ status: "on", keptAt: now.toISOString(), by: "agent" });
    keepRule(f, b.id, "Fades at least half a second.");
    expect(b.text).toBe("Fades at least half a second.");
    expect(() => keepRule(f, a.id)).toThrow(/isn't waiting/);
    expect(activeRules(f)).toHaveLength(2);
  });
  it("can't be edited or switched before they're answered", () => {
    const f = empty();
    const a = offerRule(f, { text: "Slower fades.", from: ["n_1", "n_2"] }, notes);
    expect(() => setRule(f, a.id, { on: true })).toThrow(/Keep or decline/);
  });
  it("go when declined", () => {
    const f = empty();
    const a = offerRule(f, { text: "Slower fades.", from: ["n_1", "n_2"] }, notes);
    declineRule(f, a.id);
    expect(f.rules).toEqual([]);
    const b = addRule(f, { text: "Mine" });
    expect(() => declineRule(f, b.id)).toThrow(/isn't waiting/);
  });
});

describe("rulesPreamble and withRules", () => {
  it("number the rules that are on, before the notes, with the offer line last", () => {
    const f = empty();
    addRule(f, { text: "Never end on a chord." });
    const off = addRule(f, { text: "Switched off." });
    setRule(f, off.id, { on: false });
    addRule(f, { text: "Use the house cursor." });
    expect(rulesPreamble(f)).toBe("House rules for this project. Follow them in every change, on every film:\n1. Never end on a chord.\n2. Use the house cursor.");
    const p = withRules("In Rushes project \"X\", 3 notes", f);
    expect(p.startsWith(rulesPreamble(f) + "\n\nIn Rushes project")).toBe(true);
    expect(p.endsWith(OFFER_LINE)).toBe(true);
    expect(p).not.toContain("Switched off");
  });
  it("with none on, add only the offer line", () => {
    expect(rulesPreamble(empty())).toBe("");
    expect(withRules("Notes", empty())).toBe(`Notes\n\n${OFFER_LINE}`);
  });
});
