import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { modulesPulledIn } from "../helpers/imports.js";

it("shared.ts has no import of any kind, so the desk bundles it without zod or Node (audit 2026-11-30)", () => {
  const text = readFileSync(new URL("../../src/core/shared.ts", import.meta.url), "utf8");
  expect(modulesPulledIn(text)).toEqual([]);
});
