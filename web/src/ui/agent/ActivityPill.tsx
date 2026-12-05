// Red, 5 Dec 2026 (the Activity pill): one pill in the top bar for everything in progress, in place of the agent's chip
// (§28) and the Rendering chip (§43.4), because the bar is short of room. A soft sheen crosses it now and then while
// anything runs; it turns amber or red, and keeps still, when something needs the user. Hovering opens the drop-down
// (a click keeps it open): the agent's line with Stop, then each render with its bar and time left. The list scrolls past
// half the window's height. It shows while anything runs and for ten minutes after; a minute's tick lets it go.
import { useEffect, useRef, useState } from "preact/hooks";
import { matchesFilm, type RenderRecord } from "../../../../src/core/renders.js";
import { pillLook } from "../../activity.js";
import { agentName, canStop, type NoteLite } from "../../agent.js";
import { projectId } from "../../api.js";
import { rowText } from "../../renders.js";
import type { AgentStatus } from "../../types.js";
import { Icon } from "../Icon.js";
import { useDismiss } from "../useDismiss.js";

export interface ActivityPillProps {
  /** Live.agent: null before the first answer, and from a server without Send to AI. */
  status: AgentStatus | null;
  /** The desk's notes, for "note 2 of 3". */
  notes: readonly NoteLite[];
  renders: readonly RenderRecord[];
  films: { id: string; name: string }[];
  /** Opens the notes panel on Activity. */
  onActivity(): void;
  /** POST /api/agent/stop. */
  onStop(): void;
  /** An Open on a landed render: the film and the version it landed as. */
  onOpen(film: string, version: string): void;
}

const EDGE = 16;
/** The list's width, as .actmenu sets it: min(380px, 100vw - 32px). */
const listWidth = () => Math.min(380, window.innerWidth - 2 * EDGE);

/**
 * How far left the list moves to stay inside the window's right edge (and never past its left one), worked out from the
 * pill before the list opens (§43.4: measuring the open list and pulling it back left reloads unable to finish).
 */
function placeFor(pill: HTMLElement | null): number {
  if (!pill) return 0;
  const left = pill.getBoundingClientRect().left;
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

export function ActivityPill({ status, notes, renders, films, onActivity, onStop, onOpen }: ActivityPillProps) {
  const [, tick] = useState(0);
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const [seen, setSeen] = useState<number | null>(readSeen);
  const [shift, setShift] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = pinned || hover;
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  useDismiss(pinned, wrap, (focusButton) => {
    setPinned(false);
    setHover(false);
    if (focusButton) button.current?.focus();
  });
  // Opening counts as seeing a failure (§43.4), and places the list inside the window's right edge, again on resize.
  useEffect(() => {
    if (!open) return;
    const at = Date.now();
    writeSeen(at);
    setSeen(at);
    setShift(placeFor(wrap.current));
    const onResize = () => setShift(placeFor(wrap.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  const now = Date.now();
  // While the list is open a failure shows as unseen, so opening it doesn't turn the pill from red to green under the hand.
  const look = pillLook(status, notes, renders, now, open ? null : seen);
  if (!look) return null;
  const rows = [...renders].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const filmOf = (r: RenderRecord) => films.find((f) => matchesFilm(r, f)) ?? null;
  const close = () => {
    setPinned(false);
    setHover(false);
  };
  const stop = status ? `Stop ${agentName(status.agent)}` : "";
  const why = status?.phase === "failed" && status.error ? status.error : null;
  const busy = look.tone === "busy";

  return (
    <div
      class={`agentchip actpill ${look.tone}`}
      ref={wrap}
      onMouseEnter={() => {
        setShift(placeFor(wrap.current));
        setHover(true);
      }}
      onMouseLeave={() => setHover(false)}
    >
      <button
        ref={button}
        type="button"
        class="achip"
        aria-label={`Activity: ${look.label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (pinned) close();
          else {
            setShift(placeFor(wrap.current));
            setPinned(true);
          }
        }}
      >
        {/* Keyed on the count, so something new starting sweeps at once; then every 15 s (agent.css). */}
        {busy && <span class="asheen" key={look.running} aria-hidden="true" />}
        {look.tone === "warn" ? <Icon name="alert" class="awarn" /> : <span class="adot" aria-hidden="true" />}
        <span class="atext">{look.text}</span>
        {look.running > 1 && <span class="acount">{look.running}</span>}
      </button>
      {open && (
        <div class="actmenu" role="dialog" aria-label="Activity" style={shift ? { left: `-${shift}px` } : undefined}>
          {look.agent && status && (
            <>
              <div class="agrp">{agentName(status.agent)}</div>
              <div class={`arow ${look.agent.tone}`}>
                <button
                  type="button"
                  class="arowmain"
                  data-tip="Open Activity"
                  onClick={() => {
                    close();
                    onActivity();
                  }}
                >
                  <span class="aname">{look.agent.text}</span>
                  {why && <span class="awhy">{why}</span>}
                </button>
                {canStop(status.phase) && (
                  <button type="button" class="ibtn astop" aria-label={stop} data-tip={stop} onClick={onStop}>
                    <Icon name="stop" />
                  </button>
                )}
              </div>
            </>
          )}
          {look.renders && rows.length > 0 && (
            <>
              <div class="agrp">{rows.length > 1 ? `Renders · ${rows.length}` : "Render"}</div>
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
                            close();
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
            </>
          )}
        </div>
      )}
    </div>
  );
}
