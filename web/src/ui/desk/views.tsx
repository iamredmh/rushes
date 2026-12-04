// The desk's three views of a cut (Red, 3 Dec 2026, from the desk-views prototype). One desk, the same panels in the
// same places: Theatre floats them on glass over a full-screen picture, Cutting room docks them around the picture in its
// own box (the desk as it was), and Tracks puts the picture away so the tracks get the room.
//
// Keys: Shift 1, 2 and 3 pick a view; ` jumps between Theatre and the last working view; H hides Theatre's panels.
import { createContext, type ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../Icon.js";

export type CutView = "theatre" | "cutting" | "tracks";

export const VIEWS: readonly { id: CutView; label: string; icon: string; n: number }[] = [
  { id: "theatre", label: "Theatre", icon: "theatre", n: 1 },
  { id: "cutting", label: "Cutting room", icon: "cutroom", n: 2 },
  { id: "tracks", label: "Tracks", icon: "lanes", n: 3 },
];

const isView = (v: unknown): v is CutView => v === "theatre" || v === "cutting" || v === "tracks";
const keyFor = (project: string) => `rushes.deskView.${project}`;

/** The view a project opens in: the one last used there, or `fallback` on first visit. */
export function readView(project: string, fallback: CutView): CutView {
  try {
    const v = localStorage.getItem(keyFor(project));
    return isView(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** What Picture needs to know: which view is on, and whether Theatre's panels are hidden. */
export const CutViewContext = createContext<{ view: CutView | null; hidden: boolean }>({ view: null, hidden: false });

export interface CutViewState {
  view: CutView;
  /** Cutting room or Timeline: the view ` returns to from Theatre. */
  last: CutView;
  hidden: boolean;
  /** Tracks only: a small picture above the tracks. */
  pip: boolean;
  setView(v: CutView): void;
  /** ` : Theatre, or back to the last working view. */
  flip(): void;
  setHidden(v: boolean): void;
  setPip(v: boolean): void;
}

/** The view, remembered per project in this browser. Hiding the panels is never remembered. */
export function useCutView(project: string, fallback: CutView): CutViewState {
  const [view, setViewNow] = useState<CutView>(() => readView(project, fallback));
  const [last, setLast] = useState<CutView>(() => (view === "theatre" ? "cutting" : view));
  const [hidden, setHidden] = useState(false);
  const [pip, setPip] = useState(false);
  useEffect(() => {
    const v = readView(project, fallback);
    setViewNow(v);
    if (v !== "theatre") setLast(v);
    setHidden(false);
  }, [project]);
  const setView = (v: CutView) => {
    setViewNow(v);
    if (v !== "theatre") setLast(v);
    setHidden(false);
    try {
      localStorage.setItem(keyFor(project), v);
    } catch {
      // A private window may refuse storage: the view still changes, it just isn't remembered.
    }
  };
  return { view, last, hidden, pip, setView, flip: () => setView(view === "theatre" ? last : "theatre"), setHidden, setPip };
}

/**
 * The top bar's view switch: an icon per view, the one in use named. Theatre adds Hide panels, Tracks Small picture on the
 * Timeline tab (`pip`; a sound tab's Tracks has its preview already).
 */
export function ViewSwitch({ state, pip = true, bin }: { state: CutViewState; pip?: boolean; /** Cutting room's Cuts button (round 3). */ bin?: ComponentChildren }) {
  const { view } = state;
  return (
    <div class="vswitch" role="group" aria-label="View">
      {view === "cutting" && bin}
      {view === "theatre" && (
        <button
          type="button"
          class="vsx"
          aria-pressed={state.hidden}
          aria-label="Hide panels"
          data-tip="Hide panels · H"
          onClick={() => state.setHidden(!state.hidden)}
        >
          <Icon name="eyeoff" />
        </button>
      )}
      {view === "tracks" && pip && (
        <button
          type="button"
          class="vsx"
          aria-pressed={state.pip}
          aria-label="Small picture"
          data-tip="Small picture"
          onClick={() => state.setPip(!state.pip)}
        >
          <Icon name="image" />
        </button>
      )}
      <span class="vseg">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            class={v.id === view ? "on" : ""}
            aria-pressed={v.id === view}
            aria-label={v.label}
            data-tip={`${v.label} · Shift ${v.n}`}
            onClick={() => state.setView(v.id)}
          >
            <Icon name={v.icon} />
            <span class="vname">{v.label}</span>
          </button>
        ))}
      </span>
    </div>
  );
}

/** Shown while Theatre's panels are hidden: how to bring them back. */
export function HiddenPill({ onShow }: { onShow(): void }) {
  return (
    <button type="button" class="dvpill" onClick={onShow}>
      Panels hidden <kbd>H</kbd> brings them back
    </button>
  );
}

/** The panels a pointer can pass through in Theatre while a drawing tool is on (the covered-corner fix). */
const SEE_THROUGH = [".shell > .top", ".deskcols > .npanel", ".tl > .dock"];
/** What never fades with its panel: the note field in the dock, which holds Draw (round 2), so the tool can be put down there. */
const KEEP = ".tl > .dock .dnote";

/**
 * In Theatre, with the box tool on, a floating panel under the pointer fades to a ghost and lets the drawing through to
 * the picture underneath. The tool strip never fades, so you can always change tool. Returns the cleanup.
 */
export function seeThrough(): () => void {
  const els = () => SEE_THROUGH.map((s) => document.querySelector<HTMLElement>(s)).filter((e): e is HTMLElement => !!e);
  const over = (r: DOMRect, e: PointerEvent, pad: number) => e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
  const move = (e: PointerEvent) => {
    const keep = document.querySelector<HTMLElement>(KEEP);
    const kept = !!keep && over(keep.getBoundingClientRect(), e, 0);
    for (const el of els()) el.classList.toggle("dvghost", !kept && over(el.getBoundingClientRect(), e, 6));
  };
  window.addEventListener("pointermove", move);
  return () => {
    window.removeEventListener("pointermove", move);
    for (const el of els()) el.classList.remove("dvghost");
  };
}
