import { describe, expect, it } from "vitest";
import { noteJump } from "../../web/src/ui/desk/noteJump.js";

// Round 3: Previous and Next note in the transport.
describe("noteJump", () => {
  const notes = [{ n: "b", t: 2 }, { n: "a", t: 0.5 }, { n: "c", t: 3.2 }];
  it("finds the nearest note each way, in time order whatever the list's order", () => {
    expect(noteJump(notes, 1, 25)).toEqual({ prev: { n: "a", t: 0.5 }, next: { n: "b", t: 2 } });
    expect(noteJump(notes, 0, 25)).toEqual({ prev: null, next: { n: "a", t: 0.5 } });
    expect(noteJump(notes, 4, 25)).toEqual({ prev: { n: "c", t: 3.2 }, next: null });
    expect(noteJump([], 1, 25)).toEqual({ prev: null, next: null });
  });
  it("moves on from a note within half a frame of the playhead", () => {
    expect(noteJump(notes, 2.01, 25)).toEqual({ prev: { n: "a", t: 0.5 }, next: { n: "c", t: 3.2 } });
    expect(noteJump(notes, 2.04, 25).prev).toEqual({ n: "b", t: 2 });
    expect(noteJump(notes, 2, 0)).toEqual({ prev: { n: "a", t: 0.5 }, next: { n: "c", t: 3.2 } });
  });
});
