// §41: house rules. Standing instructions for the whole project that the agent reads before every round. The user makes
// them (from a note, or typed); the agent can only offer one, which changes nothing until the user keeps it.
import { InvalidError, NotFoundError, RushesError } from "./errors.js";
import { newId } from "./ids.js";
import { visibleText } from "./notes.js";
import { RULE_TEXT_MAX, RULES_MAX, type Rule, type RulesFile } from "./schema.js";
import { activeRules, rulesPreamble } from "./shared.js";

// The preamble is import-free (shared.ts), so the desk builds the same lines for a prompt it copies.
export { activeRules, rulesPreamble };

/** Offers waiting for an answer at once: more is the agent repeating itself, so it's refused. */
export const OFFERS_MAX = 5;
/** An offer is for a pattern: the agent names at least this many notes it came from. */
export const OFFER_MIN_NOTES = 2;

/**
 * A rule's words as kept: what shows is what the agent reads (no invisible or format characters, no control characters),
 * on one line, trimmed. Empty or too long is refused.
 */
export function ruleText(given: unknown): string {
  // Control characters go; line breaks become spaces.
  const text = visibleText(typeof given === "string" ? given : "").replace(/[\r\n\t]+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "").replace(/\s{2,}/g, " ").trim();
  if (!text) throw new InvalidError("Write the rule.");
  if (text.length > RULE_TEXT_MAX) throw new InvalidError(`A rule is up to ${RULE_TEXT_MAX} characters.`);
  return text;
}

const same = (a: string, b: string) => a.toLocaleLowerCase("en") === b.toLocaleLowerCase("en");

function find(file: RulesFile, id: string): Rule {
  const r = file.rules.find((x) => x.id === id);
  if (!r) throw new NotFoundError("rule", id);
  return r;
}

function room(file: RulesFile): void {
  if (file.rules.length >= RULES_MAX) throw new RushesError(`A project holds up to ${RULES_MAX} house rules. Remove one you no longer need.`, 409, "rules_full");
}

/** The user's own rule, typed or made from a note: on at once. The same words as an existing rule are refused. */
export function addRule(file: RulesFile, input: { text: unknown; from?: string[] }, now = new Date()): Rule {
  const text = ruleText(input.text);
  if (file.rules.some((r) => r.status !== "offered" && same(r.text, text))) throw new RushesError("That's already a house rule.", 409, "rule_exists");
  room(file);
  const at = now.toISOString();
  const rule: Rule = { id: newId("r"), text, status: "on", by: "user", from: [...new Set(input.from ?? [])].slice(0, 50), createdAt: at, keptAt: at };
  file.rules.push(rule);
  return rule;
}

/**
 * The agent's offer: waits as "offered" until the user keeps or declines it. It must name the notes it came from (two or
 * more, all in the project), since an offer is for a pattern the user has asked for more than once.
 */
export function offerRule(file: RulesFile, input: { text: unknown; from: unknown }, noteIds: ReadonlySet<string>, now = new Date()): Rule {
  const text = ruleText(input.text);
  const from = [...new Set(Array.isArray(input.from) ? input.from.filter((x): x is string => typeof x === "string") : [])];
  if (from.length < OFFER_MIN_NOTES) throw new InvalidError(`Name the notes the rule comes from: at least ${OFFER_MIN_NOTES}.`);
  const unknown = from.filter((id) => !noteIds.has(id));
  if (unknown.length) throw new InvalidError(`There's no note ${unknown.slice(0, 3).join(", ")}.`);
  if (file.rules.some((r) => same(r.text, text))) throw new RushesError("That's already a house rule, or already offered.", 409, "rule_exists");
  if (file.rules.filter((r) => r.status === "offered").length >= OFFERS_MAX) {
    throw new RushesError(`The user has ${OFFERS_MAX} offers to answer already. Wait for those before offering another.`, 409, "offers_full");
  }
  room(file);
  const rule: Rule = { id: newId("r"), text, status: "offered", by: "agent", from: from.slice(0, 50), createdAt: now.toISOString(), keptAt: null };
  file.rules.push(rule);
  return rule;
}

/** The user keeps an offer, as it stands or in their own words: it is on from now. */
export function keepRule(file: RulesFile, id: string, text?: unknown, now = new Date()): Rule {
  const r = find(file, id);
  if (r.status !== "offered") throw new RushesError("That rule isn't waiting to be kept.", 409, "not_offered");
  const words = text === undefined ? r.text : ruleText(text);
  if (file.rules.some((x) => x !== r && x.status !== "offered" && same(x.text, words))) throw new RushesError("That's already a house rule.", 409, "rule_exists");
  r.text = words;
  r.status = "on";
  r.keptAt = now.toISOString();
  return r;
}

/** The user says no to an offer: it goes, and nothing changes. */
export function declineRule(file: RulesFile, id: string): void {
  const r = find(file, id);
  if (r.status !== "offered") throw new RushesError("That rule isn't waiting to be kept.", 409, "not_offered");
  file.rules = file.rules.filter((x) => x !== r);
}

/** The user edits a kept rule, or switches it on or off. An offer is answered with keep or decline instead. */
export function setRule(file: RulesFile, id: string, change: { text?: unknown; on?: boolean }): Rule {
  const r = find(file, id);
  if (r.status === "offered") throw new RushesError("Keep or decline the offer first.", 409, "offered");
  if (change.text !== undefined) {
    const text = ruleText(change.text);
    if (file.rules.some((x) => x !== r && x.status !== "offered" && same(x.text, text))) throw new RushesError("That's already a house rule.", 409, "rule_exists");
    r.text = text;
  }
  if (change.on !== undefined) r.status = change.on ? "on" : "off";
  return r;
}

/** The user removes a kept rule for good. */
export function removeRule(file: RulesFile, id: string): void {
  find(file, id);
  file.rules = file.rules.filter((x) => x.id !== id);
}

/** What ends every batch: how the agent offers a rule. The user decides whether to keep it. */
export const OFFER_LINE = "If you see the same kind of note again and again, offer a house rule with rushes_suggest_rule, naming the notes. The user decides whether to keep it.";

/** A batch's prompt with the project's rules before it and the offer line after it. */
// §46.4: with a brand, the style's rules join the house rules and the brand line follows them.
export function withRules(prompt: string, file: Pick<RulesFile, "rules">, brand: { rules: readonly string[]; line: string } = { rules: [], line: "" }): string {
  return [rulesPreamble(file, brand.rules), brand.line, prompt, OFFER_LINE].filter(Boolean).join("\n\n");
}
