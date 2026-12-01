// §42.4: Preview and Final. Every cut is a preview until a final render the user asked for comes back with every check
// passed. "Final render" (the Cut menu) locks the cut and sends the agent one clear job, below.
import type { Note, Version, Video } from "./types.js";

export type FinalState = "final" | "failed" | "preview";

/** Final when every check passed; failed when the agent ran checks and one didn't pass; otherwise a preview. */
export function finalState(v: Pick<Version, "final">): FinalState {
  const f = v.final;
  if (!f) return "preview";
  return f.checks.length > 0 && f.checks.every((c) => c.ok) ? "final" : "failed";
}

/** The small tag on the Cut button and in its list: "Final", or "Preview" (with why, when a final's check failed). */
export function finalTag(v: Pick<Version, "final" | "addedAt">, notes: Pick<Note, "createdAt" | "version">[] = []): { text: string; tone: FinalState; tip: string } {
  const s = finalState(v);
  if (s === "final") {
    const since = notes.filter((n) => n.createdAt > (v.final?.at ?? v.addedAt)).length;
    return since > 0
      ? { text: "Final", tone: "final", tip: `Final render. ${since === 1 ? "1 note" : `${since} notes`} since` }
      : { text: "Final", tone: "final", tip: "Final render: every check passed" };
  }
  if (s === "failed") {
    const failed = (v.final?.checks ?? []).filter((c) => !c.ok).map((c) => c.name).join("; ");
    return { text: "Preview", tone: "failed", tip: `Not final: ${failed}` };
  }
  return { text: "Preview", tone: "preview", tip: "A preview. Final render, in this menu, makes the final" };
}

/** The job "Final render" sends: what a final means, the checks, and how to hand it back. */
export function finalPrompt(film: Pick<Video, "name">, cut: Pick<Version, "id" | "duration">): string {
  const length = cut.duration !== null ? ` (${cut.duration.toFixed(2)} s)` : "";
  return [
    `Make the final render of "${film.name}" from the locked cut, ${cut.id}.`,
    "1. Render every frame fresh at full quality from the cut's source (an HTML film: double resolution scaled down, or 4K where it's needed). Reuse nothing from review renders.",
    "2. Mix the picked voice, music and effects (rushes_get_picks) at the user's levels, then bring the whole to about -16 LUFS with true peaks under -1 dB. Keep the balance as set.",
    `3. Check it: no frozen or repeated frames; no placeholder text, mock labels or private data in picture; sound in sync and the length matching ${cut.id}${length}; the end card lands cleanly; the music and effects were made for this cut.`,
    `4. The file: H.264 MP4, BT.709, AAC, named "${film.name} vN - 1080p.mp4" with N the new version.`,
    "5. Deliver it where the house rules say finals go. If they say nothing, put it in the project's exports/ folder.",
    "6. Register it with rushes_add_version, label \"Final\", and `final`: every check above with ok and detail (the loudness numbers, what failed), and the delivery (url and/or file). If a check fails, register it anyway with that check failed and say why.",
  ].join("\n");
}
