// §27, 5.4 to 5.6: Review's tabs. The timeline, then a tab per sound carrying its count of takes (a quiet number, or
// "N new" on the accent while takes wait to be chosen). The mix plays on the timeline, so it has no tab (5.6).
//
// Red, 4 Dec 2026 (desk views round 2): in Theatre the row is hidden and the same tabs open in a flyout under Review in
// the top bar (ReviewMenu), on hover or focus; Cutting room and Tracks keep the row.
import { useEffect, useRef, useState } from "preact/hooks";
import type { DeskView } from "../../desk.js";
import { Icon } from "../Icon.js";
import { useMenu } from "./useMenu.js";

export interface ReviewTabRow {
  view: DeskView;
  label: string;
  icon: string;
  /** No takes (or no cut) yet: the tab opens its "nothing here yet" page. */
  locked: boolean;
  /** What a locked tab's tooltip asks your agent for. */
  ask: string;
  /** Takes on this film: all of them, and how many are new. Null for the timeline. */
  takes: { all: number; fresh: number } | null;
  /** Open notes on this tab. */
  todo: number;
}

/** What a tab carries after its name: the lock, or its count of takes ("N new") and its open-notes dot. */
function TabBits({ r }: { r: ReviewTabRow }) {
  return r.locked ? (
    <>
      <Icon name="lock" class="lk" />
      {/* Visually hidden, not aria-hidden: an enabled, clickable tab is announced as locked. */}
      <span class="vh"> Locked</span>
    </>
  ) : (
    <>
      {r.takes && r.takes.all > 0 && (
        <>
          {" "}
          <span class={`tcount mono${r.takes.fresh > 0 ? " new" : ""}`}>{r.takes.fresh > 0 ? `${r.takes.fresh} new` : r.takes.all}</span>
        </>
      )}
      {r.todo > 0 && <span class="dot" aria-hidden="true" />}
    </>
  );
}

const tabTip = (r: ReviewTabRow) => (r.locked ? `Locked: ask your agent for ${r.ask}` : r.todo > 0 ? `${r.todo} open` : undefined);

export function ReviewTabs({ rows, selected, onPick }: { rows: ReviewTabRow[]; selected: DeskView; onPick(view: DeskView): void }) {
  return (
    <nav class="rtabs" role="tablist" aria-label="Review">
      {rows.map((r) => (
        <button
          key={r.view}
          type="button"
          class="tab"
          role="tab"
          aria-selected={selected === r.view}
          data-locked={r.locked ? "true" : undefined}
          data-tip={tabTip(r)}
          onClick={() => onPick(r.view)}
        >
          <Icon name={r.icon} />
          {r.label}
          <TabBits r={r} />
        </button>
      ))}
    </nav>
  );
}

export interface ReviewMenuProps {
  rows: ReviewTabRow[];
  selected: DeskView;
  onPick(view: DeskView): void;
}

/**
 * Theatre's Review button (Red, 4 Dec 2026). It names the tab you're on ("Review · Timeline", "Review · Voice"),
 * and the Review tabs open in a flyout under it while the pointer is over it or it has focus. A click (or ↓) opens the
 * flyout as a menu, with the keys of the top bar's other menus; a second click, Escape or picking a tab closes it.
 */
export function ReviewMenu({ rows, selected, onPick }: ReviewMenuProps) {
  const at = Math.max(0, rows.findIndex((r) => r.view === selected));
  const menu = useMenu(rows.length, (text) => {
    const i = rows.findIndex((r) => r.label.toLowerCase().startsWith(text));
    return i < 0 ? null : i;
  }, true);
  // Shown without being opened as a menu: the pointer is over it, or the button has focus.
  const [peek, setPeek] = useState(false);
  const shown = menu.open || peek;
  // The menu closing for any reason (a pick, Escape, a click away) closes the flyout too, until the pointer comes back.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !menu.open) setPeek(false);
    wasOpen.current = menu.open;
  }, [menu.open]);
  // Escape closes a flyout that is only peeking, wherever focus is (the opened menu's Escape is useMenu's).
  useEffect(() => {
    if (!peek || menu.open) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setPeek(false);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [peek, menu.open]);
  const inside = (el: EventTarget | null) => el instanceof Node && !!menu.wrap.current?.contains(el);
  const current = rows[at];
  // Task T (design package): the mockup names the Timeline too ("Review · Timeline").
  const named = current ? current.label : null;
  return (
    <span
      class={`rv${shown ? " open" : ""}`}
      ref={menu.wrap}
      onPointerEnter={() => setPeek(true)}
      onPointerLeave={() => setPeek(false)}
      onFocusOut={(e) => {
        if (!inside(e.relatedTarget)) setPeek(false);
      }}
    >
      <button
        ref={menu.button}
        type="button"
        class="tab rvbtn"
        role="tab"
        aria-selected={true}
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-controls="rvfly"
        aria-label={named ? `Review: ${named}` : "Review"}
        // Focus coming back from the flyout (Escape, a pick) doesn't open it again.
        onFocus={(e) => {
          if (!inside(e.relatedTarget)) setPeek(true);
        }}
        onClick={(e) => {
          // A key (Enter, Space) opens it as a menu; a click toggles what's on screen.
          const open = e.detail === 0 ? menu.open : shown;
          if (open) {
            menu.close(false);
            setPeek(false);
          } else menu.show(at);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !menu.open) {
            e.preventDefault();
            e.stopPropagation();
            menu.show(at);
          }
        }}
      >
        <Icon name="film" />
        Review
        {named && <span class="rvtab"> · {named}</span>}
      </button>
      <span class="fly rvfly" id="rvfly" role="menu" aria-label="Review tabs" onKeyDown={menu.onKeyDown}>
        {rows.map((r, i) => (
          <button
            key={r.view}
            ref={menu.row(i)}
            type="button"
            class="tab"
            role="menuitemradio"
            aria-checked={selected === r.view}
            tabIndex={-1}
            data-locked={r.locked ? "true" : undefined}
            data-tip={tabTip(r)}
            onClick={() => {
              menu.close(true);
              setPeek(false);
              onPick(r.view);
            }}
          >
            <Icon name={r.icon} />
            {r.label}
            <TabBits r={r} />
          </button>
        ))}
      </span>
    </span>
  );
}
