// The desk's three views of a cut (Red, 3 Dec 2026, from the desk-views prototype). One desk, the same panels in the
// same places: Theatre floats them on glass over a full-screen picture, Cutting room docks them around the picture in its
// own box (the desk as it was), and Tracks puts the picture away so the tracks get the room.
//
// Keys (Red, 4 Dec 2026, the mockup's): 1, 2 and 3 pick a view; ` jumps between Theatre and the last working view; H hides
// the panels in any view. Each view keeps its own panels (round 3, task V): the notes open or folded, Tracks' small
// picture; Cutting room's Cuts bin and Theatre's Open tracks are remembered where they live (CutsBin.tsx, dock.tsx).
import { createContext, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../Icon.js";

export type CutView = "theatre" | "cutting" | "tracks";

export const VIEWS: readonly { id: CutView; label: string; icon: string; n: number }[] = [
  { id: "theatre", label: "Theatre", icon: "theatre", n: 1 },
  { id: "cutting", label: "Cutting room", icon: "cutroom", n: 2 },
  { id: "tracks", label: "Tracks", icon: "lanes", n: 3 },
];

const isView = (v: unknown): v is CutView => v === "theatre" || v === "cutting" || v === "tracks";
const keyFor = (project: string) => `rushes.deskView.${project}`;
const panelsKey = (project: string) => `rushes.deskPanels.${project}`;

/** The view a project opens in: the one last used there, or `fallback` on first visit. */
export function readView(project: string, fallback: CutView): CutView {
  try {
    const v = localStorage.getItem(keyFor(project));
    return isView(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** What each view left open, per project: the notes (by view) and Tracks' small picture. */
export interface ViewPanels {
  notes: Partial<Record<CutView, boolean>>;
  pip: boolean;
}

/** A project's remembered panels; anything unreadable is as if never set. */
export function readPanels(project: string): ViewPanels {
  const none: ViewPanels = { notes: {}, pip: false };
  try {
    const raw = JSON.parse(localStorage.getItem(panelsKey(project)) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return none;
    const r = raw as { notes?: unknown; pip?: unknown };
    const notes: ViewPanels["notes"] = {};
    if (r.notes && typeof r.notes === "object") {
      for (const [k, v] of Object.entries(r.notes as Record<string, unknown>)) if (isView(k) && typeof v === "boolean") notes[k] = v;
    }
    return { notes, pip: r.pip === true };
  } catch {
    return none;
  }
}

function writePanels(project: string, p: ViewPanels): void {
  try {
    localStorage.setItem(panelsKey(project), JSON.stringify(p));
  } catch {
    // A private window may refuse storage: the panels still change, they just aren't remembered.
  }
}

/**
 * Whether the notes are open in a view: as you left them there; else closed in Tracks (Red, 4 Dec 2026: the tracks get the
 * room), and in Theatre and Cutting room as the notes panel is everywhere else (`elsewhere`).
 */
export function notesOpenIn(panels: ViewPanels, view: CutView, elsewhere: boolean): boolean {
  return panels.notes[view] ?? (view === "tracks" ? false : elsewhere);
}

/** What Picture needs to know: which view is on, and whether its panels are hidden. */
export const CutViewContext = createContext<{ view: CutView | null; hidden: boolean }>({ view: null, hidden: false });

export interface CutViewState {
  view: CutView;
  /** Cutting room or Tracks: the view ` returns to from Theatre. */
  last: CutView;
  /** H: the panels are hidden, the picture alone on screen. Any view; never remembered. */
  hidden: boolean;
  /** Tracks only: a small picture above the tracks. Remembered per project. */
  pip: boolean;
  /** What each view left open, per project. */
  panels: ViewPanels;
  setView(v: CutView): void;
  /** ` : Theatre, or back to the last working view. */
  flip(): void;
  setHidden(v: boolean): void;
  setPip(v: boolean): void;
  /** Opens or folds the notes in one view, remembered for that view. */
  setNotes(view: CutView, open: boolean): void;
  /** Measures the panels now, so the next layout glides them from here into their new places. */
  glide(): void;
}

/**
 * The view, remembered per project in this browser, with each view's own panels. `announce` is told of a switch (the toast
 * that names the view). Hiding the panels is never remembered.
 */
export function useCutView(project: string, fallback: CutView, announce?: (v: CutView) => void): CutViewState {
  const [view, setViewNow] = useState<CutView>(() => readView(project, fallback));
  const [last, setLast] = useState<CutView>(() => (view === "theatre" ? "cutting" : view));
  const [hidden, setHiddenNow] = useState(false);
  const [panels, setPanels] = useState<ViewPanels>(() => readPanels(project));
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => {
    const v = readView(project, fallback);
    setViewNow(v);
    if (v !== "theatre") setLast(v);
    setHiddenNow(false);
    setPanels(readPanels(project));
  }, [project]);
  // After the layout has changed (children's effects included), the panels measured before it glide into place.
  useLayoutEffect(() => {
    const play = pending.current;
    if (!play) return;
    pending.current = null;
    play();
  });
  const glide = () => {
    pending.current = captureGlide();
  };
  const keepPanels = (p: ViewPanels) => {
    setPanels(p);
    writePanels(project, p);
  };
  const setView = (v: CutView) => {
    if (v === view && !hidden) return;
    glide();
    setViewNow(v);
    if (v !== "theatre") setLast(v);
    setHiddenNow(false);
    try {
      localStorage.setItem(keyFor(project), v);
    } catch {
      // A private window may refuse storage: the view still changes, it just isn't remembered.
    }
    if (v !== view) announce?.(v);
  };
  return {
    view,
    last,
    hidden,
    pip: panels.pip,
    panels,
    setView,
    flip: () => setView(view === "theatre" ? last : "theatre"),
    setHidden: (v: boolean) => {
      if (v === hidden) return;
      glide();
      setHiddenNow(v);
    },
    setPip: (v: boolean) => {
      glide();
      keepPanels({ ...panels, pip: v });
    },
    setNotes: (to: CutView, open: boolean) => {
      glide();
      keepPanels({ ...panels, notes: { ...panels.notes, [to]: open } });
    },
    glide,
  };
}

/**
 * The panels that glide between views (task V): each is measured before a switch and, once the new layout is in, slid from
 * where it was to where it is. The picture scales as well; the panels only move, so their text never stretches. Nothing
 * moves when the system asks for reduced motion.
 */
const GLIDE: readonly { sel: string; scale?: true }[] = [
  { sel: ".shell > .top > .tleft" },
  { sel: ".shell > .top > .ws" },
  { sel: ".shell > .top > .tright" },
  { sel: ".monitor .tools" },
  { sel: ".monitor .frame", scale: true },
  { sel: ".tl > .dock" },
  { sel: ".deskcols > .npanel" },
  { sel: ".cbin" },
  { sel: ".nedge" },
];
const GLIDE_MS = 450;
const GLIDE_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** Measures the panels now; the function it returns glides them from there to wherever the next layout puts them. */
export function captureGlide(): (() => void) | null {
  if (typeof document === "undefined") return null;
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  const first = new Map<string, DOMRect>();
  for (const { sel } of GLIDE) {
    const el = document.querySelector<HTMLElement>(sel);
    const r = el?.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) first.set(sel, r);
  }
  if (first.size === 0) return null;
  return () => {
    for (const { sel, scale } of GLIDE) {
      const a = first.get(sel);
      const el = document.querySelector<HTMLElement>(sel);
      if (!a || !el) continue;
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) continue;
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      const sx = scale ? a.width / b.width : 1;
      const sy = scale ? a.height / b.height : 1;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
      el.style.transition = "none";
      el.style.translate = `${dx}px ${dy}px`;
      if (scale) {
        el.style.transformOrigin = "0 0";
        el.style.scale = `${sx} ${sy}`;
      }
      void el.offsetWidth;
      el.style.transition = `translate ${GLIDE_MS}ms ${GLIDE_EASE}, scale ${GLIDE_MS}ms ${GLIDE_EASE}, opacity 0.25s`;
      el.style.translate = "";
      el.style.scale = "";
      const done = () => {
        el.removeEventListener("transitionend", done);
        el.style.transition = "";
        el.style.transformOrigin = "";
      };
      el.addEventListener("transitionend", done);
      window.setTimeout(done, GLIDE_MS + 100);
    }
  };
}

/**
 * The top bar's view switch: an icon per view, the one in use named, and Hide panels. Cutting room adds the Cuts bin's
 * button, Tracks Small picture on the Timeline tab (`pip`; a sound tab's Tracks has its preview already).
 */
export function ViewSwitch({ state, pip = true, bin, notes }: {
  state: CutViewState;
  pip?: boolean;
  /** Cutting room's Cuts button (round 3). */
  bin?: ComponentChildren;
  /** The notes panel's toggle (PanelToggle), in every view. */
  notes?: ComponentChildren;
}) {
  const { view } = state;
  // Red, 4 Dec 2026 (round 3 fixes, as the mockup's top bar): one group of toggles left of the views, Cuts bin (Cutting
  // room), Notes (every view), Small picture (Tracks) and Hide panels (every view), then Theatre / Cutting room / Tracks.
  return (
    <div class="vswitch" role="group" aria-label="View">
      <span class="vtg">
        {view === "cutting" && bin}
        {notes}
        {view === "tracks" && pip && (
          <button
            type="button"
            class="vsx"
            aria-pressed={state.pip}
            aria-label="Small picture"
            data-tip="Small picture · P"
            onClick={() => state.setPip(!state.pip)}
          >
            <Icon name="image" />
          </button>
        )}
        {/* Red, 4 Dec 2026 (round 3): H hides the panels in every view, not only Theatre. An open eye, pressed while they're
            hidden, as the mockup's. */}
        <button
          type="button"
          class="vsx"
          aria-pressed={state.hidden}
          aria-label="Hide panels"
          data-tip="Hide panels · H"
          onClick={() => state.setHidden(!state.hidden)}
        >
          <Icon name="eye" />
        </button>
      </span>
      <span class="vseg">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            class={v.id === view ? "on" : ""}
            aria-pressed={v.id === view}
            aria-label={v.label}
            data-tip={`${v.label} · ${v.n}`}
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

/** Shown while the panels are hidden (H, any view): how to bring them back. */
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
