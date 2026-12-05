// Red, 5 Dec 2026 (the Activity pill): the agent's chip and the Rendering chip are one pill in the top bar. It gives the
// gist (Working, with a count; Rendering 42%; Waiting for you; Render failed; Done) and its drop-down gives the detail.
// Anything that needs the user turns the pill amber or red and keeps it still, so it can't hide in the drop-down.
// Mockup: rushes-site docs/research/desk-activity.
import type { RenderRecord } from "../../src/core/renders.js";
import { chipShows, chipText, chipTone, type NoteLite } from "./agent.js";
import { chipLook } from "./renders.js";
import type { AgentStatus } from "./types.js";

export type PillTone = "busy" | "todo" | "warn" | "done" | "over";

export interface PillLook {
  tone: PillTone;
  /** The words on the pill. */
  text: string;
  /** How many things are running (the agent counts as one); the pill shows it when it is more than one. */
  running: number;
  /** The whole state in words, for the pill's accessible name: the agent's line, then the renders'. */
  label: string;
  /** The agent's line, when the agent has a chip to show. */
  agent: { text: string; tone: "busy" | "todo" | "done" | "over" } | null;
  /** Whether the renders have anything to show. */
  renders: boolean;
}

/** The pill's look at `now`, or null when nothing is going on and nothing ended in the last 10 minutes. */
export function pillLook(
  status: AgentStatus | null,
  notes: readonly NoteLite[],
  renders: readonly RenderRecord[],
  now: number,
  failedSeenAt: number | null,
): PillLook | null {
  const agentText = status && chipShows(status, now) ? chipText(status, notes) : null;
  const agent = status && agentText !== null ? { text: agentText, tone: chipTone(status.phase) } : null;
  const r = chipLook(renders, now, failedSeenAt);
  if (!agent && !r) return null;

  const agentRunning = agent?.tone === "busy" || agent?.tone === "todo";
  const rendering = renders.filter((x) => x.state === "running");
  const running = (agentRunning ? 1 : 0) + rendering.length;
  const label = [agent?.text, r?.text].filter(Boolean).join(" · ");
  const look = (tone: PillTone, text: string): PillLook => ({ tone, text, running, label, agent, renders: r !== null });

  // What needs the user comes first.
  if (agent?.tone === "todo") return look("todo", "Waiting for you");
  // A failure stays red while nothing else runs (a render running hides an older failure, as the Rendering chip did).
  if (running === 0 && r?.tone === "over") return look("over", "Render failed");
  if (running === 0 && agent?.tone === "over") return look("over", "Didn't finish");
  // Every render quiet past the stall time, and no agent at work: say so rather than look busy.
  if (r?.tone === "warn" && !agentRunning) return look("warn", rendering.length > 1 ? `No word from ${rendering.length} renders` : "No word from the render");
  if (running === 1 && rendering.length === 1) {
    const p = rendering[0].progress;
    return look("busy", p === null ? "Rendering" : `Rendering ${Math.round(p * 100)}%`);
  }
  if (running > 0) return look("busy", "Working");
  return look("done", "Done");
}
