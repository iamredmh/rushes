// §27, 5.7: the notes panel, the right-hand column of Review and Plan. Two tabs, Notes (the list, its filter and the note
// box with its target line) and Activity (the Change Log), and at its foot Send, with what is waiting. It is as tall as
// the work area, 360 px wide until its divider is dragged (remembered per browser), and `\` hides or shows it; under
// 1100 px it is a drawer over the work area. One component, mounted by every view that has notes: what they share (the
// tab chosen, Activity, Send, whether it is shown and how wide) comes from the desk through PanelContext. §28: above Send,
// the Send to AI row (AgentRow); under it, what Send does now (footLine). Under the tab row, on every tab, the agent's
// pending permission asks (AskCards).
import { createContext, type RefObject } from "preact";
import { localStore, recall, remember } from "../../changelog.js";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { revealText } from "../../agent.js";
import { toCheck } from "../../desk.js";
import { lastVisit } from "../../noteCards.js";
import { projectId } from "../../api.js";
import { AgentRow, type AgentPanel } from "../agent/AgentRow.js";
import { AskCards } from "../agent/AskCard.js";
import { LiveStrip } from "../agent/LiveStrip.js";
import type { ChangeLogState } from "../ChangeLog.js";
import { RuleOffers } from "../HouseRules.js";
import { Icon } from "../Icon.js";
import type { Rule } from "../../types.js";
import { type Filter, NoteFilterMenu, Notes, type NotesProps } from "../Notes.js";
import { ActivityList, type ActivityListProps } from "./ActivityList.js";
import { PicksTab, type PicksTabProps } from "./PicksTab.js";
import { ProxiesTab, type ProxiesTabProps } from "./ProxiesTab.js";

/** The panel's width: 368 px until dragged (the mockup's, design package task L; Red, 16 Nov: room for the notes), kept between these. */
export const PANEL_WIDTH = 368;
export const PANEL_MIN = 240;
export const PANEL_MAX = 560;
/** Below this the panel is a drawer over the work area. */
export const PANEL_DRAWER_BELOW = 1100;

export interface PanelShared {
  log: ChangeLogState;
  activity: Omit<ActivityListProps, "log" | "onEscape">;
  /** What Send sends that is still waiting, and Send itself. `always`: shown even with nothing waiting (on its own Brief or
   *  Storyboard page, Send always carries that page's line). */
  send: {
    count: number;
    /** Design package, task N: anything waiting is an edit rather than a note, so the button says "changes". */
    edits?: boolean;
    always?: boolean;
    onSend(): void;
    /** I3: notes Send filed that never reached the agent (refused while Send to AI was on), and §35.7 notes the agent's
     *  turn ended without answering: the row's line, its colour (to do, or sent), and Send again. */
    again?: { count: number; text: string; tone: "todo" | "sent"; onSendAgain(): void } | null;
  };
  /** §41: the house rules, for the agent's offers at the top of the Notes tab. */
  rules?: { list: Rule[]; toast(message: string): void; onChanged(): void };
  /** §35.7: by batch id, the status line of a batch the agent's turn ended without answering ("Not finished: …"). */
  unfinished?: Readonly<Record<string, string>>;
  /** §28: the Send to AI row, from the agent's status; null before the first answer and from a server without Send to AI. */
  agent: AgentPanel | null;
  /** §36.7: the Proxies view: whether it is on show (over Notes and Activity), and what it shows. Design package, task N:
   *  no longer a tab; it is opened from the filter menu, as a view of the panel. */
  proxies?: { open: boolean; setOpen(open: boolean): void; view: ProxiesTabProps };
  /** Desk views, round 3, task N: the Picks tab, after Activity, where there is a film: whether it is on show, and its rows. */
  picks?: { open: boolean; setOpen(open: boolean): void; view: PicksTabProps };
  /** On screen: not hidden (wide), or the drawer open (narrow). */
  shown: boolean;
  /** Under 1100 px: the panel is a drawer. */
  narrow: boolean;
  setShown(shown: boolean): void;
  width: number;
  /** A new width while dragging; `keep` saves it for this browser. */
  setWidth(width: number, keep: boolean): void;
  /** Send is to be brought into view and given focus (the status bar's Send, from a page with no panel), by whichever
   *  panel is mounted. */
  reveal: boolean;
  onRevealed(): void;
  /** Shows the panel on its Notes tab (opening the drawer under 1100 px), then runs `then` once it is on screen. */
  revealNotes(then: () => void): void;
}

export const PanelContext = createContext<PanelShared | null>(null);

/**
 * Focuses a view's note box (N, the Note tool): the panel is shown on its Notes tab first when it is hidden, the drawer
 * is closed or Activity is on show, since a box inside a hidden panel cannot take focus. A box in the dock (desk views,
 * Red 4 Dec 2026: Theatre, or the notes closed) is always on screen, so it just takes focus.
 */
export function useNoteBox(box: RefObject<HTMLTextAreaElement>): () => void {
  const desk = useContext(PanelContext);
  return () => {
    if (box.current?.closest(".dnote")) box.current.focus();
    else if (desk && (!desk.shown || desk.log.open || desk.proxies?.open || desk.picks?.open)) desk.revealNotes(() => box.current?.focus());
    else box.current?.focus();
  };
}

/** What a menu, a dialog or a popover that an Escape closes looks like on the page. */
const CLOSES_ON_ESCAPE = '[role="dialog"], [role="menu"], [role="listbox"], .fmtpop.open';

/**
 * Whether an Escape pressed on the desk itself is free to let go of the note's target (§27, 5.7): not when something
 * else takes it (a field, or a menu, dialog or popover it closes; one Escape does one thing), and not from a control in
 * the notes panel, whose own Escape is the note box's.
 */
export function escapeIsFree(e: KeyboardEvent): boolean {
  if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(CLOSES_ON_ESCAPE) !== null) return false;
  const from = e.target instanceof Element ? e.target : null;
  return !from?.closest(".npanel");
}

const WIDTH_KEY = "rushes:notes-width";
const ALL_TABS_KEY = "rushes:notes-all-tabs";
const HIDDEN_KEY = "rushes:notes-hidden";

// A refused storage (a private window): the setting holds for this visit only.
const recallKey = (key: string) => recall(localStore(), key);
const keep = (key: string, value: string | null) => remember(localStore(), key, value);
const narrowQuery = () => (typeof matchMedia === "function" ? matchMedia(`(max-width: ${PANEL_DRAWER_BELOW - 1}px)`) : null);

/**
 * The panel's place on the desk: its width and whether it is hidden, both remembered per browser; under 1100 px, whether
 * the drawer is open (closed until asked for, and not remembered).
 */
export function usePanelPlace() {
  const [width, setWidthState] = useState(() => {
    const n = Number(recallKey(WIDTH_KEY));
    return recallKey(WIDTH_KEY) !== null && Number.isFinite(n) ? Math.min(PANEL_MAX, Math.max(PANEL_MIN, n)) : PANEL_WIDTH;
  });
  const [hidden, setHidden] = useState(() => recallKey(HIDDEN_KEY) === "1");
  const [drawer, setDrawer] = useState(false);
  const [narrow, setNarrow] = useState(() => narrowQuery()?.matches ?? false);
  useEffect(() => {
    const q = narrowQuery();
    if (!q) return;
    const on = () => setNarrow(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  const shown = narrow ? drawer : !hidden;
  const setShown = (to: boolean) => {
    if (narrow) setDrawer(to);
    else {
      setHidden(!to);
      keep(HIDDEN_KEY, to ? null : "1");
    }
  };
  const setWidth = (w: number, save: boolean) => {
    setWidthState(w);
    if (save) keep(WIDTH_KEY, w === PANEL_WIDTH ? null : String(w));
  };
  return { width, setWidth, narrow, shown, setShown, toggle: () => setShown(!shown) };
}

/** §35.3: the sound tabs' "All tabs" switch, off by default and remembered per browser. */
export function useAllTabs(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => recallKey(ALL_TABS_KEY) === "1");
  return [on, (to: boolean) => {
    setOn(to);
    keep(ALL_TABS_KEY, to ? "1" : null);
  }];
}

/** The top bar's button that hides and shows the panel (opens and closes the drawer under 1100 px). */
// Red, 4 Dec 2026 (round 3): N folds the notes (\\ still does).
const HIDE = "Hide the notes panel · N";
/** Design package, task N: the panel's own fold, at the right of its tab row (the mockup's "Fold notes away"). */
const FOLD = "Fold notes away · N";
const SHOW = "Show the notes panel · N";

export function PanelToggle({ shown, onToggle, buttonRef, inViews = false }: {
  shown: boolean;
  onToggle(): void;
  buttonRef?: RefObject<HTMLButtonElement>;
  /** In the desk views' group of toggles, left of the view switch (Red, 4 Dec 2026), drawn as its neighbours. */
  inViews?: boolean;
}) {
  const name = shown ? HIDE : SHOW;
  // A speech bubble (Red, 4 Dec 2026, the mockup's): the Note tool keeps the note icon.
  return (
    <button ref={buttonRef} type="button" class={inViews ? "vsx ntoggle" : "ibtn ntoggle"} aria-label={name} data-tip={name} aria-pressed={shown} onClick={onToggle}>
      <Icon name="chat" />
    </button>
  );
}

export type NotesPanelProps = NotesProps;

/** The Send button's words, as the mockup's "Send 2 notes" ("changes" when anything waiting is an edit). */
export const sendWords = (count: number, edits: boolean): string =>
  count > 0 ? `Send ${count} ${edits ? (count === 1 ? "change" : "changes") : count === 1 ? "note" : "notes"}` : "Send";

export function NotesPanel(props: NotesPanelProps) {
  const desk = useContext(PanelContext);
  const notesTab = useRef<HTMLButtonElement>(null);
  const activityTab = useRef<HTMLButtonElement>(null);
  const picksTab = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLElement>(null);
  const drag = useRef<{ right: number } | null>(null);
  // The notes' filter, in the tab row beside Notes and Activity (Red, round 2: the list gets the line it had).
  const [noteFilter, setNoteFilter] = useState<Filter>("all");
  // The status bar's Send brings Send into view and gives it focus, once the panel it opened is on screen.
  useEffect(() => {
    if (!desk?.reveal || !desk.shown) return;
    const el = sendRef.current;
    desk.onRevealed();
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
    el.focus();
  }, [desk?.reveal, desk?.shown]);
  if (!desk) return <Notes {...props} />;
  // Task N: the New chip's one piece of data, this project's last visit on this device (noteCards.ts lastVisit).
  const project = projectId();
  const newSince = project ? lastVisit(project) : null;
  const { log, activity, send, shown, narrow, agent } = desk;
  // Send shows while something waits. The Send to AI row and its who-line stay whenever the desk knows the agent's
  // status, so the switch never vanishes under the pointer and Set up is there before the first note.
  const sendShown = send.count > 0 || !!send.always;
  // I3: notes that read "With your agent" but never reached it get their own way out, so they are never stranded.
  const again = send.again && send.again.count > 0 ? send.again : null;
  const proxies = desk.proxies;
  const picks = desk.picks;
  type Tab = "notes" | "activity" | "picks" | "proxies";
  const tab: Tab = proxies?.open ? "proxies" : log.open ? "activity" : picks?.open ? "picks" : "notes";
  const todo = props.todoCount ?? props.notes.filter((n) => n.status === "todo").length;
  const choose = (to: Tab, focusList = true) => {
    if (picks && picks.open !== (to === "picks")) picks.setOpen(to === "picks");
    if (to === "proxies") return proxies?.setOpen(true);
    if (proxies?.open) proxies.setOpen(false);
    if ((to === "activity") !== log.open) log.setOpen(to === "activity", focusList);
  };
  // A radio-like tablist: the arrows move between the tabs. Proxies is a view the filter menu opens, not a tab (task N).
  const order: Tab[] = ["notes", "activity", ...(picks ? ["picks" as const] : [])];
  const refs: Record<Tab, typeof notesTab> = { notes: notesTab, activity: activityTab, picks: picksTab, proxies: notesTab };
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const i = Math.max(0, order.indexOf(tab));
    const to = order[(i + (e.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
    choose(to, false);
    refs[to].current?.focus();
  };
  // A strip line that names a note: back to the Notes tab, the card in view.
  const showNote = (id: string) => {
    choose("notes", false);
    setNoteFilter("all");
    requestAnimationFrame(() => {
      const card = root.current?.querySelector<HTMLElement>(`[data-note="${CSS.escape(id)}"]`);
      if (!card) return;
      card.scrollIntoView({ block: "nearest" });
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
    });
  };
  const widthAt = (clientX: number) => {
    const d = drag.current;
    if (!d) return null;
    const w = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, d.right - clientX)));
    desk.setWidth(w, false);
    return w;
  };

  // Desk views, round 3, task N (Red, 4 Dec 2026): folded (\\), the panel leaves a slim tab on the window's right edge with
  // the notes count; clicking it opens the panel again. Not under 1100 px, where the panel is a drawer the top bar opens.
  const edge = !shown && !narrow ? (
    <button type="button" class="nedge" aria-label={`Open notes${todo > 0 ? `, ${todo} to do` : ""}`} data-tip={SHOW} onClick={() => desk.setShown(true)}>
      <span class="nedge-l">Notes</span>
      {todo > 0 && <b class="nedge-n">{todo}</b>}
    </button>
  ) : null;

  return (
    <>
    {edge}
    <aside class={`npanel${narrow ? " drawer" : ""}`} ref={root} aria-label="Notes panel" hidden={!shown}>
      {!narrow && (
        <div
          class="nresize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the notes panel"
          aria-valuemin={PANEL_MIN}
          aria-valuemax={PANEL_MAX}
          aria-valuenow={desk.width}
          tabIndex={0}
          onPointerDown={(e) => {
            if (e.button !== 0 || !root.current) return;
            drag.current = { right: root.current.getBoundingClientRect().right };
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => widthAt(e.clientX)}
          onPointerUp={(e) => {
            const w = widthAt(e.clientX);
            drag.current = null;
            if (w !== null) desk.setWidth(w, true);
          }}
          onDblClick={() => desk.setWidth(PANEL_WIDTH, true)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            e.stopPropagation();
            desk.setWidth(Math.min(PANEL_MAX, Math.max(PANEL_MIN, desk.width + (e.key === "ArrowLeft" ? 16 : -16))), true);
          }}
        />
      )}
      <div class="ntabs">
        <div class="ntablist" role="tablist" aria-label="Notes panel">
          <button
            ref={notesTab}
            type="button"
            role="tab"
            id="ntab-notes"
            class="ntab"
            aria-selected={tab === "notes"}
            aria-controls="npanel-notes"
            tabIndex={tab === "notes" ? 0 : -1}
            onClick={() => choose("notes")}
            onKeyDown={onTabKey}
          >
            Notes{todo > 0 && <span class="n">{todo}</span>}
          </button>
          <button
            ref={activityTab}
            type="button"
            role="tab"
            id="ntab-activity"
            class="ntab"
            aria-selected={tab === "activity"}
            aria-controls="npanel-activity"
            aria-label={log.alert ? "Activity (needs your attention)" : log.dot ? "Activity (new entries)" : "Activity"}
            tabIndex={tab === "activity" ? 0 : -1}
            onClick={() => choose("activity")}
            onKeyDown={onTabKey}
          >
            Activity{(log.dot || log.alert) && <span class={`cdot${log.alert ? " alert" : ""}`} aria-hidden="true" />}
          </button>
          {picks && (
            <button
              ref={picksTab}
              type="button"
              role="tab"
              id="ntab-picks"
              class="ntab"
              aria-selected={tab === "picks"}
              aria-controls="npanel-picks"
              data-tip="The takes this cut uses"
              tabIndex={tab === "picks" ? 0 : -1}
              onClick={() => choose("picks")}
              onKeyDown={onTabKey}
            >
              Picks
            </button>
          )}
        </div>
        <span class="sp" />
        {tab === "notes" && props.allTabs && (
          <button
            type="button"
            class={`ntabs-all${props.allTabs.on ? " on" : ""}`}
            role="switch"
            aria-checked={props.allTabs.on}
            data-tip="Show this film's notes from every tab"
            onClick={() => props.allTabs!.onChange(!props.allTabs!.on)}
          >
            All tabs
          </button>
        )}
        {/* Design package, task N: the filter as an icon (its choice shows as a dot and in its tooltip), with Proxies in its
            menu as a view; then the fold, as N and \\ do. */}
        <NoteFilterMenu
          filter={noteFilter}
          onChange={(f) => {
            setNoteFilter(f);
            if (tab !== "notes") choose("notes", false);
          }}
          check={props.notes.filter(toCheck).length}
          proxies={proxies ? { open: tab === "proxies", onOpen: () => choose("proxies") } : undefined}
        />
        <button type="button" class="ibtn nfold" aria-label={FOLD} data-tip={FOLD} onClick={() => desk.setShown(false)}>
          <Icon name="side" />
        </button>
      </div>
      {agent && <AskCards {...agent} />}
      {/* Hidden, never unmounted, while Activity shows: a half-typed note stays where it was. */}
      <div class="ntabpanel" role="tabpanel" id="npanel-notes" aria-labelledby="ntab-notes" hidden={tab !== "notes"}>
        {desk.rules && <RuleOffers rules={desk.rules.list} toast={desk.rules.toast} onChanged={desk.rules.onChanged} />}
        <Notes {...props} filter={noteFilter} newSince={newSince} agent={{ status: agent?.status ?? null, onJump: activity.onJump, unfinished: desk.unfinished }} />
      </div>
      {tab === "picks" && picks && (
        <div class="ntabpanel" role="tabpanel" id="npanel-picks" aria-labelledby="ntab-picks">
          <PicksTab {...picks.view} />
        </div>
      )}
      {tab === "proxies" && proxies && (
        <div class="ntabpanel" role="tabpanel" id="npanel-proxies" aria-label="Proxies">
          <ProxiesTab {...proxies.view} />
        </div>
      )}
      {tab === "activity" && (
        <div class="ntabpanel" role="tabpanel" id="npanel-activity" aria-label="Activity">
          <ActivityList {...activity} log={log} live={<LiveStrip status={agent?.status ?? null} notes={props.notes} onNote={showNote} elsewhere={(id) => {
            const film = activity.film;
            const v = activity.notes.find((n) => n.id === id)?.video;
            return film !== null && activity.project.videos.length > 1 && !!v && v !== film;
          }} />} onEscape={() => activityTab.current?.focus()} />
        </div>
      )}
      {/* Design package, task N: the Send bar, one row: the agent (its menu holds the Send to AI switch and what Send does
          now) on the left, Send on the right. Send again, when there is something to send again, takes the line above. */}
      {(sendShown || agent || again) && (
        <div class={`nfoot${agent ? " agentfoot" : ""}`}>
          {again && (
            <div class={`sendagain ${again.tone}`} role="status">
              <p class="sendagain-why" dir="auto">{revealText(again.text)}</p>
              <button type="button" class={`btn${sendShown ? "" : " primary"} sendbtn`} aria-label={`Send again ${again.count}`} data-tip="Hand these notes to the agent again" onClick={again.onSendAgain}>
                Send again<span class="count">{again.count}</span>
              </button>
            </div>
          )}
          {agent && <AgentRow {...agent} />}
          {sendShown && (
            <button ref={sendRef} type="button" class="btn primary sendbtn" aria-label={send.count > 0 ? `Send ${send.count}` : "Send"} data-tip="Notes and edits on this film not sent yet, from every tab" onClick={send.onSend}>
              {sendWords(send.count, !!send.edits)}
            </button>
          )}
        </div>
      )}
    </aside>
    </>
  );
}
