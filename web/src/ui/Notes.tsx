import type { ComponentChildren, RefObject } from "preact";
import { createPortal, memo } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, mediaUrl } from "../api.js";
import { longNote, MARK_DB, type MarkKind, marksLabel, noteClock, placeNote, setMarkDb, shotLabel, toggleMark } from "../lib.js";
import type { Mark, Note } from "../types.js";
import { markTitle, noteState, toCheck } from "../desk.js";
import { groupNotes, isNewNote, markLabels, NOTE_GROUP_LABEL, noteAuthor } from "../noteCards.js";
import { recordUndo, removeNote, statusUndo } from "../undo.js";
import { NoteBadge, NoteThread, type NotesAgent } from "./agent/NoteThread.js";
import { FormatScope } from "./FormatScope.js";
import { MakeRule } from "./HouseRules.js";
import { Icon } from "./Icon.js";
import { useMenu } from "./desk/useMenu.js";

/** The list's All / To do / Done filter, and Check (the fix check: done notes the agent fixed, to Keep or Send back). */
export type Filter = "all" | "todo" | "done" | "check";

/** Whether a note shows under a filter. */
export const inFilter = (n: Note, f: Filter): boolean => (f === "all" ? true : f === "check" ? toCheck(n) : n.status === f);

/** The fix check's Keep: the user checked the agent's fix and keeps it. */
export async function keepFix(n: Note, toast: (message: string) => void, onChanged: () => void): Promise<void> {
  try {
    await api.post(`/api/notes/${n.id}/keep`, {});
  } catch (e) {
    toast(`Couldn't keep that fix: ${(e as Error).message}`);
  }
  onChanged();
}

/**
 * The fix check on a note the agent fixed: Keep, or Send back with one line of what's still wrong, which goes back
 * to To do and on to the agent with the next Send. The notes panel and the Visuals tab's own list both use it.
 */
export function FixCheck({ n, open, onOpen, onClose, keys = false, toast, onChanged }: {
  n: Note;
  /** The Send back line is open on this card. */
  open: boolean;
  onOpen(): void;
  onClose(): void;
  /** The page has K and X for these (the notes panel beside a player): the tooltips say so. */
  keys?: boolean;
  toast(message: string): void;
  onChanged(): void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText("");
    if (open) input.current?.focus();
  }, [open]);
  const submit = async () => {
    try {
      await api.post(`/api/notes/${n.id}/send-back`, { reply: text.trim() });
      onClose();
      toast("Sent back to To do");
    } catch (e) {
      toast(`Couldn't send that note back: ${(e as Error).message}`);
    }
    onChanged();
  };
  // A click, or Enter or Space on a button here, belongs to the check, never to the card it sits on (the Visuals
  // card opens its note on both). Other keys go on, so the page's own shortcuts still work.
  const stop = (e: Event) => e.stopPropagation();
  const stopPress = (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && e.stopPropagation();
  return open ? (
    <form
      class="nback"
      onClick={stop}
      onKeyDown={stopPress}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        ref={input}
        class="input nbackin"
        aria-label="What's still wrong?"
        placeholder="What's still wrong?"
        maxLength={4000}
        value={text}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      />
      <button type="submit" class="btn sm" data-tip="Back to To do with your line  ↵">Send back</button>
    </form>
  ) : (
    <div class="ncheck" role="group" aria-label="Check the fix" onClick={stop} onKeyDown={stopPress}>
      <button type="button" class="btn sm nkeep" data-tip={keys ? "Keep this fix · K" : "Keep this fix"} onClick={() => void keepFix(n, toast, onChanged)}>Keep</button>
      <button type="button" class="btn sm nsendback" data-tip={keys ? "Not fixed: back to To do · X" : "Not fixed: back to To do"} onClick={onOpen}>Send back</button>
    </div>
  );
}

export interface NotesProps {
  /** This tab's notes (already narrowed to the video being watched, where that applies). */
  notes: Note[];
  /**
   * §35.3: the to-do count the panel's Notes tab shows, when the list holds more than the tab's own notes (the Timeline
   * lists every tab's; the count stays what it was). Defaults to the list's to-do notes.
   */
  todoCount?: number;
  /** §35.3: the sound tabs' "All tabs" switch, beside the filter: the list shows the film's notes from every tab. */
  allTabs?: { on: boolean; onChange(on: boolean): void };
  /** The version being watched, so notes from older cuts can be placed. */
  version: string | null;
  placeholder: string;
  /** Chips shown above the note box (a box or a frame grab waiting to be attached). */
  attachments?: ComponentChildren;
  inputRef?: RefObject<HTMLTextAreaElement>;
  /** Tell the user something went wrong (a failed save, say). */
  toast(message: string): void;
  onAdd(text: string): Promise<void>;
  onSeek?(t: number, note: Note): void;
  /** §38.4: a note with no time (a storyboard shot's) is picked by its label: the page goes to what it is on. */
  onPick?(note: Note): void;
  onChanged(): void;
  /** Whether the note box has anything typed in it, so the player knows a note is pending. */
  onTextChange?(hasText: boolean): void;
  /** §27, 5.7: the target line above the box, from the selection (noteTarget). */
  target?: NoteTargetLine;
  /** Quick marks, offered while the target is a range on a take. */
  marks?: { value: Mark[]; onChange(marks: Mark[]): void };
  /** What a listed note is on ("B · Warm keys", "Cue · Swipe"), shown beside its time. */
  onLabel?(note: Note): string | null;
  /** Times are shown as saved, never placed on another cut, and with no "from vN" (audio tabs). */
  fixedTimes?: boolean;
  /** The note last clicked (R6): its card is marked current. */
  selectedId?: string | null;
  // §21 formats. All optional: the audio tabs, and a one-format cut, pass none of them (R4, R15).
  /** §21.5: a listed note's ratio tag ("9:16", or "All"), or null for none. */
  formatTag?(n: Note): string | null;
  /** §21.5: shown under the selected card (its This format | All formats switch). */
  cardExtra?(n: Note): ComponentChildren;
  /** §21.2 (4): the composer's This format | All formats switch and its hint line. */
  formatScope?: ComposerFormat;
  /** §21.5: at the bottom of the list (the "Other formats (N)" row), for the filter in use (review M6);
   *  null when there's nothing to show. */
  listFooter?(filter: Filter): ComponentChildren;
  /** §26: a shelved film is looked at, not marked: the note box is hidden. */
  readOnly?: boolean;
  /** One line where the hidden note box would be, saying where notes are written instead (the Brief and Storyboard pages). */
  instead?: string;
  /** The filter, when it is shown elsewhere (the notes panel's tab row, Red round 2): no filter row of its own then. */
  filter?: Filter;
  /** §28.5: from the notes panel, each card's badge and reply box (its thread shows without). */
  agent?: NotesAgent;
  /** Before / After: shown under the selected card when it is a fixed note (the Timeline's switch). */
  cardCompare?(n: Note): ComponentChildren;
  /** The fix check: the card whose Send back line is open, when the page holds it (its X key); the list's own otherwise. */
  sendBack?: { id: string | null; set(id: string | null): void };
  /**
   * Desk views, round 2 (Red, 4 Dec 2026): the note box goes to the dock under the picture (Theatre always; Cutting room
   * and Tracks while the notes are closed), drawn there as one field. Null or left out: at the foot of the list.
   */
  dockAt?: HTMLElement | null;
  /** Buttons inside the docked field, before Add (the Timeline's Draw). Design package, task N: also along the foot of the
   *  note field at the panel's foot. */
  dockTools?: ComponentChildren;
  /** Task N: this project's last visit on this device (noteCards.ts lastVisit), for the New chip; null or left out: none. */
  newSince?: number | null;
}

const FILTERS: readonly Filter[] = ["all", "todo", "done", "check"];
const isFilter = (v: string): v is Filter => (FILTERS as readonly string[]).includes(v);

const FILTER_WORDS: Readonly<Record<Filter, string>> = { all: "All", todo: "To do", done: "Done", check: "Check" };

/**
 * All, To do and Done as one menu, for the notes panel's tab row (Red, round 2), where the Notes tab already counts to-dos.
 * Check, with its count, while any note waits for the user's check (or while it is the filter in use). Design package,
 * task N (Red, 4 Dec 2026, the mockup's filter icon): drawn as an icon; the filter in use is its tooltip, and a dot on the
 * icon while it isn't All. Red, 8 Dec 2026: the desk's own menu, not the browser's, so it opens inside the window (the
 * browser's list was drawn by the system and could run off the screen's edge), and To send / To check read To do / Check.
 */
export function NoteFilterMenu({ filter, onChange, check = 0 }: {
  filter: Filter;
  onChange(f: Filter): void;
  check?: number;
}) {
  const shown = FILTERS.filter((f) => f !== "check" || check > 0 || filter === "check");
  const menu = useMenu(shown.length, (text) => {
    const i = shown.findIndex((f) => FILTER_WORDS[f].toLowerCase().startsWith(text));
    return i < 0 ? null : i;
  });
  return (
    <span class={`mwrap nfilter${filter !== "all" ? " on" : ""}`} ref={menu.wrap}>
      <button
        ref={menu.button}
        type="button"
        class="ibtn"
        aria-label="Filter notes"
        data-tip={menu.open ? undefined : `Filter: ${FILTER_WORDS[filter]}`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.toggle(Math.max(0, shown.indexOf(filter)))}
      >
        <Icon name="filter" />
      </button>
      {filter !== "all" && <i class="nfdot" aria-hidden="true" />}
      {menu.open && (
        <div class="dmenu nfmenu" role="menu" aria-label="Filter notes" onKeyDown={menu.onKeyDown}>
          {shown.map((f, i) => (
            <button
              ref={menu.row(i)}
              type="button"
              role="menuitemradio"
              aria-checked={filter === f}
              class="mi"
              tabIndex={-1}
              onClick={() => {
                menu.close(true);
                onChange(f);
              }}
            >
              <span class="nm">{FILTER_WORDS[f]}</span>
              {f === "check" && check > 0 && <span class="c">{check}</span>}
              {filter === f && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** All, To do (with its count), Done, and Check (with its count) while any note waits for the user's check. */
export function NoteFilter({ filter, onChange, todo, check = 0 }: { filter: Filter; onChange(f: Filter): void; todo: number; check?: number }) {
  const shown = FILTERS.filter((f) => f !== "check" || check > 0 || filter === "check");
  return (
    <div class="seg" role="group" aria-label="Filter notes">
      {shown.map((f) => (
        <button aria-pressed={filter === f} onClick={() => onChange(f)}>
          {FILTER_WORDS[f]}
          {f === "todo" && todo > 0 && <span class="n">{todo}</span>}
          {f === "check" && check > 0 && <span class="n">{check}</span>}
        </button>
      ))}
    </div>
  );
}

/** §27, 5.7: what the next note is about, named on the line above the box. */
export interface NoteTargetLine {
  label: string;
  /** The label in two parts (final review I6): the time, beside the menu on the first line, and the name, on a line of
   *  its own. Without them the whole label is the name. */
  when?: string | null;
  name?: string;
  /**
   * The other thing the note could be on, as a two-item menu: "This frame" or "The whole mix" with nothing selected on
   * the Timeline tab; "This moment" or "The whole read" with a take selected on its own tab. The line hides its label
   * while it only repeats the menu's choice.
   */
  menu?: { value: string; options: { value: string; label: string }[]; onChange(value: string): void };
  /** Lets go of the selection, back to the default target (also Esc in an empty note box). */
  onClear?(): void;
}

/** §21.2 (4), §21.5: the composer's switch, for the format on screen. */
export interface ComposerFormat {
  label: string;
  width: number;
  height: number;
  value: "this" | "all";
  onChange(v: "this" | "all"): void;
  /** Why All formats can't be chosen (a drawn box: §21.2 (6)), or null. */
  lockedReason: string | null;
  /** The line under the note box: where the note will show. */
  hint: string;
}

/** A note's dot: what pressing it does, after "With your agent · " while the agent has the note (final review I4, m12). */
const dotName = (n: Note): string => (n.status === "done" ? "Reopen" : markTitle(noteState(n), "Mark done"));

const MARK_KINDS: { kind: MarkKind; label: string }[] = [
  { kind: "rise", label: "Rise" },
  { kind: "fall", label: "Fall" },
  { kind: "louder", label: "Louder" },
  { kind: "quieter", label: "Quieter" },
];

interface CardCtx {
  toggle(n: Note): void;
  remove(n: Note): void;
  onSeek?: NotesProps["onSeek"];
  onPick?: NotesProps["onPick"];
  toggleOpen(id: string): void;
  setBackId(id: string | null): void;
  toast(message: string): void;
  onChanged(): void;
  keys: boolean;
  agent?: NotesAgent;
  cardCompare?: NotesProps["cardCompare"];
  cardExtra?: NotesProps["cardExtra"];
}

interface NoteCardProps {
  n: Note;
  /** Task N: the mark it carries on the picture, numbered ("Box 1"), or null. */
  mark: string | null;
  /** Design package, task N: written by someone else since your last visit (isNewNote). */
  isNew: boolean;
  atT: number | null;
  atTOut: number | null;
  atFrom: string | null;
  label: string | null;
  tag: string | null;
  selected: boolean;
  opened: boolean;
  backOpen: boolean;
  readOnly: boolean;
  version: string | null;
  agentStatus: unknown;
  agentUnfinished: unknown;
  ctx: RefObject<CardCtx>;
}

/** One card. It redraws only when what it shows changes; the selected card always does (its extra controls follow the page). */
const NoteCard = memo(function NoteCard({ n, mark, isNew, atT, atTOut, atFrom, label, tag, selected, opened, backOpen, readOnly, version, ctx }: NoteCardProps) {
  const c = ctx.current!;
  // Desk views, round 3 (Red, 4 Dec 2026): the card's head names who wrote it (an initial in a circle, then You, the guest
  // or the agent), its time, the mark it carries ("Box 1", as numbered on the picture) and, on the right, Fixed in <v> or
  // Kept · <v>. What it is on, its format and the cut it came from follow on a line of their own.
  const who = noteAuthor(n);
  const more = !!label || !!tag || !!atFrom;
  return (
    // Keyed (review M3): a card that shows on the next format keeps its node, and its focus.
    // Red, 4 Dec 2026: clicking the card (not one of its controls, nor to select its words) selects it as its time does.
    <div class={`note${noteState(n) === "todo" ? "" : ` ${noteState(n)}`}${toCheck(n) ? " tocheck" : ""}`} data-note={n.id} aria-current={selected ? "true" : undefined} onClick={(e) => atT !== null && n.stage !== "storyboard" && !(e.target as Element).closest("button, a, input, textarea, select, label, [role=group], [role=menu]") && !window.getSelection()?.toString() && ctx.current!.onSeek?.(atT, n)}>
      <button class="chk" aria-label={dotName(n)} data-tip={dotName(n)} onClick={() => ctx.current!.toggle(n)}>
        <Icon name="check" />
      </button>
      <div class="nt nhead">
        {/* Design package, task N: one head line, as the mockup's. Who, the time and the mark on the left, and what the note
            is on (its scope, format and the cut it came from) after them in dim text, wrapping to a line of its own only
            when it doesn't fit; New and Fixed in <v> or Kept · <v> stay on the right of the first line. */}
        <span class="nlead">
          <span class={`nav ${who.kind}`} aria-hidden="true">{who.initial}</span>
          {/* §39: a note a guest left on a share link names them. */}
          {who.kind === "guest"
            ? <span class="nby guest" data-tip="Left on a share link">{who.name} · guest</span>
            : <span class="nby">{who.name}</span>}
          {n.stage !== "storyboard" && <button class="t" onClick={() => atT !== null && ctx.current!.onSeek?.(atT, n)}>{noteClock(atT, atTOut)}</button>}
          {mark && <span class="nmk">{mark}</span>}
          {more && (
            <span class="nt non">
              {label && (c.onPick ? <button class="on onpick" onClick={() => ctx.current!.onPick?.(n)}>{label}</button> : <span class="on">{label}</span>)}
              {tag && <span class={`ftag${tag === "All" ? " all" : ""}`}>{tag}</span>}
              {atFrom && <span class="from">from {atFrom}</span>}
            </span>
          )}
        </span>
        {isNew && <span class="nnew" data-tip="New since you last opened this project">New</span>}
        {c.agent && <NoteBadge n={n} agent={c.agent} version={version} where="head" onSeek={(t, note) => ctx.current!.onSeek?.(t, note)} />}
      </div>
      {marksLabel(n.marks) && <div class="nmarks">{marksLabel(n.marks)}</div>}
      {n.shot && n.stage !== "storyboard" && <div class="shotref">Shot {shotLabel(n.shot.n)} · {n.shot.name}</div>}
      <div class={`nx${longNote(n.text) && !opened ? " folded" : ""}`}>{n.text}</div>
      {longNote(n.text) && (
        <button type="button" class="nmore" aria-expanded={opened} onClick={() => ctx.current!.toggleOpen(n.id)}>
          {opened ? "Show less" : "Show all"}
        </button>
      )}
      {n.grab && (
        <div class="att">
          <img class="thumb" src={mediaUrl(n.grab)} alt="Frame grab" />
        </div>
      )}
      {c.agent && <NoteBadge n={n} agent={c.agent} version={version} where="body" onSeek={(t, note) => ctx.current!.onSeek?.(t, note)} />}
      <NoteThread n={n} />
      {selected && c.cardCompare && c.cardCompare(n)}
      {toCheck(n) && !readOnly && (
        <FixCheck n={n} open={backOpen} onOpen={() => ctx.current!.setBackId(n.id)} onClose={() => ctx.current!.setBackId(null)} keys={c.keys} toast={(m) => ctx.current!.toast(m)} onChanged={() => ctx.current!.onChanged()} />
      )}
      {selected && c.cardExtra && <div class="nfmt">{c.cardExtra(n)}</div>}
      {/* §41: the selected note can become a house rule (not on a page that only looks). */}
      {selected && !readOnly && <MakeRule noteId={n.id} text={n.text} toast={(m) => ctx.current!.toast(m)} onChanged={() => ctx.current!.onChanged()} />}
      {/* Red, 4 Dec 2026 ("Add a little cross that removes it"): top right, on hover or focus and always on the selected
          card; one press removes the note, with Undo. Not on a page that only looks. */}
      {!readOnly && (
        <button type="button" class="nrm" aria-label="Remove note" data-tip="Remove note" onClick={() => ctx.current!.remove(n)}>
          <Icon name="x" />
        </button>
      )}
    </div>
  );
}, (a, b) => !b.selected && !a.selected && a.n === b.n && a.mark === b.mark && a.isNew === b.isNew && a.atT === b.atT && a.atTOut === b.atTOut && a.atFrom === b.atFrom && a.label === b.label
  && a.tag === b.tag && a.opened === b.opened && a.backOpen === b.backOpen && a.readOnly === b.readOnly && a.version === b.version
  && a.agentStatus === b.agentStatus && a.agentUnfinished === b.agentUnfinished && a.ctx === b.ctx);

/** The notes column used on every tab: list, filter, done circles and the note box. */
export function Notes({
  notes, version, placeholder, attachments, inputRef, toast, onAdd, onSeek, onPick, onChanged, onTextChange, target, marks, onLabel, fixedTimes, selectedId,
  formatTag, cardExtra, formatScope, listFooter, readOnly, instead, filter: shownFilter, agent, cardCompare, sendBack, dockAt, dockTools, newSince = null,
}: NotesProps) {
  const [ownFilter, setFilter] = useState<Filter>("all");
  const filter = shownFilter ?? ownFilter;
  const ownInput = useRef<HTMLTextAreaElement>(null);
  const box = inputRef ?? ownInput;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // A long note folds to six lines on its card until it's opened (guest notes can run long).
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const toggleOpen = (id: string) => setOpened((s) => { const next = new Set(s); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const todo = notes.filter((n) => n.status === "todo").length;
  const checks = notes.filter(toCheck).length;
  const footer = listFooter?.(filter) ?? null;
  const placed = notes
    .map((n) => ({ n, at: fixedTimes ? { t: n.t, tOut: n.tOut, from: null } : placeNote(n, version) }))
    .filter(({ n }) => inFilter(n, filter))
    .sort((a, b) => (a.at.t ?? -1) - (b.at.t ?? -1));
  // Task N: "Box 1" on a card is the 1 on the picture (markNumbers), among the notes on the cut being watched.
  const markNo = markLabels(notes, version);
  // The fix check's Send back line: one card at a time, held by the page when it has a key for it.
  const [ownBack, setOwnBack] = useState<string | null>(null);
  const backId = sendBack ? sendBack.id : ownBack;
  const setBackId = sendBack ? sendBack.set : setOwnBack;
  // A note no longer to check (kept, or sent back from another tab) closes its line.
  useEffect(() => {
    if (backId && !notes.some((n) => n.id === backId && toCheck(n))) setBackId(null);
  }, [notes, backId]);
  // The cards' handlers and the parts drawn only on the selected card, read when they are used, so a card can skip a
  // redraw (the Timeline redraws its notes list on every frame while it plays; audit 2026-11-30).
  const cardCtx = useRef<CardCtx>(null!);
  cardCtx.current = { toggle: (n) => void toggle(n), remove: (n) => void remove(n), onSeek, onPick, toggleOpen, setBackId, toast, onChanged, keys: !!sendBack, agent, cardCompare, cardExtra };

  const toggle = async (n: Note) => {
    try {
      await api.patch(`/api/notes/${n.id}`, { status: n.status === "done" ? "todo" : "done" });
      // Task N: Undo puts it back, where the server can put it back exactly (undo.ts).
      const undo = statusUndo(n, toast, onChanged);
      if (undo) recordUndo(undo);
    } catch (e) {
      toast(`Couldn't update that note: ${(e as Error).message}`);
    }
    onChanged();
  };

  // Red, 4 Dec 2026: the card's cross. No asking: the toast's Undo (and the tool strip's) puts it back.
  const remove = async (n: Note) => {
    try {
      await removeNote(n, onChanged);
    } catch (e) {
      toast(`Couldn't remove that note: ${(e as Error).message}`);
    }
    onChanged();
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      await onAdd(value);
      setText("");
      onTextChange?.(false);
    } catch (e) {
      // Keep what was typed so nothing is lost.
      toast(`Couldn't add the note: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  // The target menu, its line, the marks, the format switch and the box: at the foot of the list, or (docked) as one field
  // in the dock, its target menu and attachments inside the field and its marks and format switch beside it.
  const targetMenu = target?.menu ? (
    <span class="onwrap">
      <select
        class="sel ntsel"
        aria-label="Aim the note at"
        value={target.menu.value}
        onChange={(e) => {
          const el = e.target as HTMLSelectElement;
          target.menu!.onChange(el.value);
          // So the keys go back to the transport rather than the menu.
          el.blur();
        }}
      >
        {target.menu.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Icon name="chev" />
    </span>
  ) : null;
  const clearTarget = target?.onClear ? (
    <button type="button" class="btn ghost ib sm ntclear" aria-label="Clear the selection · Esc" data-tip="Clear the selection · Esc" onClick={target.onClear}>
      <Icon name="x" />
    </button>
  ) : null;
  const marksRow = marks ? (
    <div class="row" role="group" aria-label="Marks">
      {MARK_KINDS.map(({ kind, label }) => {
        const m = marks.value.find((x) => x.kind === kind);
        return (
          <span class="markc">
            <button type="button" class="chip" aria-pressed={!!m} onClick={() => marks.onChange(toggleMark(marks.value, kind))}>{label}</button>
            {m?.db !== undefined && (
              <span class="onwrap">
                <select
                  class="sel dbsel"
                  aria-label={`${label} by`}
                  value={String(m.db)}
                  onChange={(e) => {
                    const el = e.target as HTMLSelectElement;
                    marks.onChange(setMarkDb(marks.value, kind, Number(el.value)));
                    el.blur();
                  }}
                >
                  {MARK_DB.map((d) => <option value={String(d)}>{d} dB</option>)}
                </select>
                <Icon name="chev" />
              </span>
            )}
          </span>
        );
      })}
    </div>
  ) : null;
  const scope = formatScope ? (
    <FormatScope
      name="This note applies to"
      label={formatScope.label}
      width={formatScope.width}
      height={formatScope.height}
      value={formatScope.value}
      onChange={formatScope.onChange}
      lockedReason={formatScope.lockedReason}
    />
  ) : null;
  const textBox = (docked: boolean) => (
    <textarea
      ref={box}
      class="input"
      rows={docked ? 1 : 2}
      aria-label="New note"
      placeholder={docked ? `${placeholder}…` : placeholder}
      value={text}
      onInput={(e) => {
        const value = (e.target as HTMLTextAreaElement).value;
        setText(value);
        onTextChange?.(value.trim() !== "");
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          void submit();
        }
        if (e.key === "Escape") {
          // An empty box lets go of the selection too (§27, 5.7), so the next note is on this frame again.
          if (text.trim() === "") target?.onClear?.();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
    />
  );
  const addButton = (
    <button class="btn primary ib sm send" data-tip="Add note  ↵" aria-label="Add note" onClick={() => void submit()}>
      <Icon name="send" />
    </button>
  );
  // Task N: at the panel's foot, Add is the mockup's ↵ key, at the end of the field's foot row.
  const addKey = (
    <button type="button" class="ckey" data-tip="Add note  ↵" aria-label="Add note" onClick={() => void submit()}>↵</button>
  );
  const composer = (docked: boolean) =>
    docked ? (
      <div class="comp dcomp" hidden={readOnly}>
        <div class="dfield">
          {target && (targetMenu || clearTarget) && (
            <span class="dtarget" role="group" aria-label="Note target" data-tip={target.label}>
              {targetMenu}
              {clearTarget}
            </span>
          )}
          {attachments && <span class="datt">{attachments}</span>}
          {textBox(true)}
          {dockTools}
          {addButton}
        </div>
        {marksRow}
        {scope && <span class="dscope" data-tip={formatScope!.hint}>{scope}</span>}
      </div>
    ) : (
      // Design package, task N (the mockup's note field at the panel's foot): one box, the words at the top and along its
      // foot the target as a small chip (its menu, the time and what it is on, the whole label in its tooltip), the page's
      // tools (Draw on the Timeline) and the ↵ key that adds the note. Marks, the format switch and anything waiting to be
      // attached stay above the box; the format's hint under it.
      <div class="comp" hidden={readOnly}>
        {marksRow}
        {scope && <div class="row">{scope}</div>}
        {attachments && <div class="row">{attachments}</div>}
        <div class="cbox">
          {textBox(false)}
          <div class="cfoot">
            {target && (
              <span class="ntarget" role="group" aria-label="Note target">
                {targetMenu}
                {(() => {
                  // The menu's choice, then the time and the name (left out while it only repeats the menu's choice), cut
                  // short on the one line; the parts read as one label (with " · " between them) to anything that reads it.
                  const when = target.when ?? null;
                  const name = target.name ?? (when === null ? target.label : "");
                  const showName = name !== "" && name !== target.menu?.options.find((o) => o.value === target.menu!.value)?.label;
                  if (when === null && !showName) return null;
                  const whole = [when, showName ? name : null].filter((x) => x !== null).join(" · ");
                  return (
                    <span class="ntl" data-target="" data-tip={whole}>
                      {when !== null && <span class="ntwhen">{when}</span>}
                      {when !== null && showName && <span class="ntsep"> · </span>}
                      {showName && <span class="ntname" data-tip={name}><span class="ntclamp">{name}</span></span>}
                    </span>
                  );
                })()}
                {clearTarget}
              </span>
            )}
            {dockTools}
            {addKey}
          </div>
        </div>
        {formatScope && <p class="fhint">{formatScope.hint}</p>}
      </div>
    );

  return (
    <div class="panel side notes" role="region" aria-label="Notes">
      {shownFilter === undefined && (
        <div class="ph">
          <NoteFilter filter={filter} onChange={setFilter} todo={todo} check={checks} />
        </div>
      )}
      <div class="list">
        {placed.length === 0 && <div class="none">{filter === "check" ? "Nothing to check." : filter !== "all" ? "Nothing here." : footer ? "None on this format." : readOnly ? "No notes yet." : "No notes yet. Pause on a moment and write one below."}</div>}
        {/* Desk views, round 3 (Red, 4 Dec 2026): headed groups, To do, With your agent, To check and Done, each with its
            count; the filter works inside them and a group with nothing in it doesn't show. */}
        {groupNotes(placed, (p) => p.n).map(({ group, items }) => [
          <h3 key={`g-${group}`} class={`ngrp ${group}`}>{NOTE_GROUP_LABEL[group]}<span class="ngrpn"> · {items.length}</span></h3>,
          ...items.map(({ n, at }) => {
          const selected = selectedId === n.id;
          return (
            <NoteCard
              key={n.id}
              n={n}
              mark={markNo.get(n.id) ?? null}
              isNew={isNewNote(n, newSince)}
              atT={at.t}
              atTOut={at.tOut}
              atFrom={at.from}
              label={onLabel ? onLabel(n) : null}
              tag={formatTag?.(n) ?? null}
              selected={selected}
              opened={opened.has(n.id)}
              backOpen={backId === n.id}
              readOnly={!!readOnly}
              version={version}
              agentStatus={agent?.status ?? null}
              agentUnfinished={(n.batch !== null && agent?.unfinished?.[n.batch]) || null}
              ctx={cardCtx}
            />
          );
          }),
        ])}
        {footer}
      </div>
      {dockAt ? createPortal(composer(true), dockAt) : composer(false)}
      {readOnly && instead && <p class="ninstead">{instead}</p>}
    </div>
  );
}
