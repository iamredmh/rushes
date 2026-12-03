// §43.4: the Rendering chip, beside the agent's. It says what the agent is rendering (blue, with a spinner), that a cut
// landed (green) or that a render failed (red). When every running render has gone quiet it is an amber alert icon
// alone (the top bar is tight), its words "No word from the render" the tooltip and accessible name.
// It opens a list of the renders with a bar for each running one. It shows while anything renders and for ten minutes
// after the newest ends; a minute's tick lets it go on its own. Proxy jobs never come through here: the list is the
// agent's own reports.
import { useEffect, useRef, useState } from "preact/hooks";
import { matchesFilm, type RenderRecord } from "../../../../src/core/renders.js";
import { projectId } from "../../api.js";
import { chipLook, rowText } from "../../renders.js";
import { Icon } from "../Icon.js";
import { useDismiss } from "../useDismiss.js";

export interface RenderChipProps {
  renders: readonly RenderRecord[];
  films: { id: string; name: string }[];
  /** An Open on a done row: the film and the version it landed as. */
  onOpen(film: string, version: string): void;
}

const EDGE = 16;
/** The list's width, as .rchipmenu sets it: min(380px, 100vw - 32px). */
const listWidth = () => Math.min(380, window.innerWidth - 2 * EDGE);

/**
 * How far left the list moves to stay inside the window's right edge (and never past its left one). Worked out from the
 * chip before the list opens, not measured from the open list: laid out past the edge and pulled back after every
 * render, it left about one reload in seven unable to finish in Chromium under load. It moves by `left`, not a
 * transform: the opening animation (vmenu-in) animates transform, so a transform shift made the list slide in sideways
 * from past the edge.
 */
function placeFor(chip: HTMLElement | null): number {
  if (!chip) return 0;
  const left = chip.getBoundingClientRect().left;
  return Math.max(0, Math.min(left + listWidth() - (document.documentElement.clientWidth - EDGE), left - EDGE));
}
const seenKey = () => `rushes-renders-seen-${projectId() ?? ""}`;

/** When the drop-down was last opened, from storage; null = never (or no storage). */
function readSeen(): number | null {
  try {
    const n = Number(localStorage.getItem(seenKey()));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}
function writeSeen(at: number): void {
  try {
    localStorage.setItem(seenKey(), String(at));
  } catch {
    /* no storage: the time lasts for the tab */
  }
}

export function RenderChip({ renders, films, onOpen }: RenderChipProps) {
  const [, tick] = useState(0);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<number | null>(readSeen);
  const [shift, setShift] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  useDismiss(open, wrap, (focusButton) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  });
  // Keep the list inside the window's right edge, again if the window is resized while it's open.
  useEffect(() => {
    if (!open) return;
    const onResize = () => setShift(placeFor(wrap.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  const now = Date.now();
  const look = chipLook(renders, now, seen);
  if (!look) return null;
  const rows = [...renders].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const toggle = () => {
    if (!open) {
      const at = Date.now();
      writeSeen(at);
      setSeen(at);
      setShift(placeFor(wrap.current)); // placed before it opens, so it is laid out inside the window the first time
    }
    setOpen(!open);
  };
  const filmOf = (r: RenderRecord) => films.find((f) => matchesFilm(r, f)) ?? null;

  return (
    <div class={`agentchip renderchip ${look.tone}`} ref={wrap}>
      <button ref={button} type="button" class="achip" aria-label={look.text} data-tip={look.tone === "warn" && !open ? look.text : undefined} aria-haspopup="true" aria-expanded={open} onClick={toggle}>
        {look.tone === "warn" ? (
          <Icon name="alert" class="awarn" />
        ) : (
          <>
            {look.tone === "busy" ? <Icon name="spin" class="aspin" /> : <span class="adot" aria-hidden="true" />}
            <span class="atext">{look.text}</span>
          </>
        )}
      </button>
      {open && (
        <div class="rchipmenu" style={shift ? { left: `-${shift}px` } : undefined}>
          {rows.map((r) => {
            const film = filmOf(r);
            const t = rowText(r, now);
            return (
              <div class={`rrow ${r.state}`} key={r.id}>
                <div class="rhead">
                  <span class="rfilm">{film?.name ?? r.film}</span>
                  <span class="rver">{t.version}</span>
                  <span class="rlabel">{r.label}</span>
                </div>
                {r.state === "running" && t.pct !== null ? (
                  <div class="rprog">
                    <div class="rbar" role="progressbar" aria-label={`${r.label} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={t.pct}>
                      <i style={{ width: `${t.pct}%` }} />
                    </div>
                    <span class="rpct">{t.pct}%</span>
                  </div>
                ) : null}
                <div class="rfoot">
                  <span class="rstatus">{t.status}</span>
                  {/* No Open once the film is gone: there is nothing to go to. */}
                  {r.state === "done" && r.version && film && (
                    <button
                      type="button"
                      class="ropen"
                      onClick={() => {
                        setOpen(false);
                        onOpen(film.id, r.version!);
                      }}
                    >
                      Open
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
