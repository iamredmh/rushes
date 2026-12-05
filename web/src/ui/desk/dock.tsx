// Desk views, round 3 (Red, 4 Dec 2026): the Timeline's dock in Theatre is slim. Thin coloured lines for the sounds under
// the shots' frames, a legend naming them, and Open tracks for the full rows (Close tracks puts them away), remembered per
// project. The sound tabs keep their detail: this is the Timeline's dock only.
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../Icon.js";

const keyFor = (project: string) => `rushes.openTracks.${project}`;

function readOpen(project: string): boolean {
  try {
    return localStorage.getItem(keyFor(project)) === "1";
  } catch {
    return false;
  }
}

/** Whether Theatre's dock shows the full rows (Open tracks), remembered per project in this browser. Slim at first. */
export function useOpenTracks(project: string): [boolean, (open: boolean) => void] {
  const [open, setOpenNow] = useState(() => readOpen(project));
  useEffect(() => setOpenNow(readOpen(project)), [project]);
  const setOpen = (v: boolean) => {
    setOpenNow(v);
    try {
      if (v) localStorage.setItem(keyFor(project), "1");
      else localStorage.removeItem(keyFor(project));
    } catch {
      // A private window may refuse storage: the dock still changes, it just isn't remembered.
    }
  };
  return [open, setOpen];
}

export interface DockLane {
  name: string;
  /** Its track colour, a token. */
  color: string;
}

/** Under the dock's lines: which colour is which sound, then Open tracks or Close tracks. */
export function DockLegend({ lanes, open, onToggle }: { lanes: DockLane[]; open: boolean; onToggle(): void }) {
  return (
    <div class="dlegend">
      {!open && lanes.map((l) => (
        <span key={l.name} class="dlkey" style={{ "--c": l.color }}><i aria-hidden="true" />{l.name}</span>
      ))}
      <span class="sp" />
      <button
        type="button"
        class={`dltog${open ? " open" : ""}`}
        aria-expanded={open}
        onClick={(e) => {
          if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
          onToggle();
        }}
      >
        {open ? "Close tracks" : "Open tracks"}
        <Icon name="chev" />
      </button>
    </div>
  );
}
