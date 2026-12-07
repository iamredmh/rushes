// §24, §27: what the three Plan pages (Brief, Script, Storyboard) share. The switch at the top of the Plan workspace, the
// field every editable text sits in, the "Edited by you" mark with the baseline struck through beneath it, and the status
// line at each page's foot. One of each, used by all three pages.
import { Fragment, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { copyShortcut, wordDiff, type PlanPage } from "../lib.js";
import { useAskAgent } from "./AskAgent.js";
import { Icon } from "./Icon.js";

/** Run `fn` once input has paused for `ms`; flush() runs it now. A pending run is flushed, not dropped, on unmount. */
export function useDebounced(fn: () => void, ms: number) {
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(
    () => () => {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      latest.current();
    },
    [],
  );
  return {
    schedule() {
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        latest.current();
      }, ms);
    },
    flush() {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      timer.current = undefined;
      latest.current();
    },
  };
}

/** One step on the Plan row: Brief, Script or Storyboard. */
export interface PlanTabRow {
  page: Exclude<PlanPage, "rules" | "references">;
  name: string;
  /** Where the step stands, in a few words: "Approved", "2 of 4 approved", "Draft", "After the script". */
  note: string;
  /** Brief approved, every script line approved, or every shot approved: the tick takes the number's place. */
  approved: boolean;
  /** Edits on this page that have not been sent yet. */
  open: number;
}

/** The House rules button at the row's right end: how many rules are on, and how many offers wait. */
export interface RulesButton {
  on: number;
  offers: number;
}

/** §47: the References button beside House rules: how many the film has, and whether a study is being written. */
export interface RefsButton {
  count: number;
  studying: boolean;
}

/** The Plan page on show is the switch's tab panel: its id, and each tab's. */
export const PLAN_PANEL_ID = "plan-page";
export const planTabId = (page: PlanPage) => `ptab-${page}`;

/**
 * The Plan workspace's row. Red, 4 Dec 2026: Brief, Script and Storyboard are numbered steps with an arrow between each,
 * each saying where it stands, and no lock on a page you can open (an empty page says what it waits for). House rules is
 * not a step: it is its own button at the row's right end, with its count. Left and right (and Home, End) move along the
 * steps without opening anything, the way a tab list does; Enter or a click opens the page. The keys it handles stop here,
 * so nothing behind it hears them. `children` sit between the steps and House rules (Ready to build).
 */
export function PlanSwitch({ rows, rules, refs = null, selected, onPick, children }: { rows: PlanTabRow[]; rules: RulesButton; refs?: RefsButton | null; selected: PlanPage | null; onPick(page: PlanPage): void; children?: ComponentChildren }) {
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, rows.findIndex((r) => r.page === selected));
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const from = tabs.current.findIndex((t) => t === document.activeElement);
    if (from < 0) return;
    const to = e.key === "ArrowRight" ? Math.min(rows.length - 1, from + 1) : e.key === "ArrowLeft" ? Math.max(0, from - 1) : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    tabs.current[to]?.focus();
  };
  const rulesOn = selected === "rules";
  const rulesTip = `${rules.on} ${rules.on === 1 ? "rule" : "rules"} on, for every film${rules.offers > 0 ? ` · ${rules.offers} suggested` : ""}`;
  return (
    <>
      <nav class="rtabs ptabs" role="tablist" aria-label="Plan" onKeyDown={onKey}>
        {rows.map((r, i) => (
          <Fragment key={r.page}>
            {i > 0 && <Icon name="next" class="parr" />}
            <button
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              class={`tab pstep${r.approved ? " done" : ""}`}
              role="tab"
              id={planTabId(r.page)}
              aria-controls={PLAN_PANEL_ID}
              aria-selected={selected === r.page}
              tabIndex={i === at ? 0 : -1}
              onClick={() => onPick(r.page)}
            >
              <span class="sn" aria-hidden="true">
                {r.approved ? <Icon name="check" class="pready" /> : i + 1}
              </span>
              {r.name}
              <small class="pnote">{r.note}</small>
              {r.open > 0 && <span class="dot" title={`${r.open} not sent`} />}
            </button>
          </Fragment>
        ))}
      </nav>
      {children}
      {refs && (
        // §47.2: References sits between Storyboard and House rules. Like House rules it is not a step: the film's
        // references, with a dot while the agent is writing a study.
        <button
          type="button"
          class={`btn prules prefs${selected === "references" ? " on" : ""}`}
          id={planTabId("references")}
          aria-current={selected === "references" ? "page" : undefined}
          aria-label={`References, ${refs.count}`}
          data-tip={`${refs.count ? `${refs.count} ${refs.count === 1 ? "reference" : "references"} for this film` : "Films to learn from"} · 4`}
          onClick={() => onPick("references")}
        >
          <Icon name="eye" />
          References
          <b class="pcount" aria-hidden="true">{refs.count}</b>
          {refs.studying && <span class="dot" title="A study is being written" />}
        </button>
      )}
      <button
        type="button"
        class={`btn prules${rulesOn ? " on" : ""}`}
        id={planTabId("rules")}
        aria-current={rulesOn ? "page" : undefined}
        aria-label={`House rules, ${rules.on} on`}
        data-tip={rulesTip}
        onClick={() => onPick("rules")}
      >
        <Icon name="rules" />
        House rules
        <b class="pcount" aria-hidden="true">{rules.on}</b>
        {rules.offers > 0 && <span class="dot" title={`${rules.offers} suggested`} />}
      </button>
    </>
  );
}

/**
 * An empty Brief or Storyboard. Red, 4 Dec 2026: it asks once. A line on what the page is for, one on where things stand,
 * and one button that asks the agent for it (the ask action: Send with Send to AI on, Copy with it off). The prompt
 * itself sits behind See the prompt, with Copy.
 */
export function PlanEmpty({ page, what, wait, prompt, label, video = null, toast }: { page: "brief" | "storyboard"; what: string; wait: string; prompt: string; label: string; video?: string | null; toast(m: string): void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [see, setSee] = useState(false);
  const ask = useAskAgent({
    prompt,
    label,
    video,
    toast,
    onCopyRefused: () => {
      // The clipboard was refused: the prompt is shown and selected instead, so say what to press.
      setSee(true);
      setTimeout(() => box.current?.select());
      return `Prompt selected: press ${copyShortcut(navigator.platform)}`;
    },
  });
  const name = page === "brief" ? "Brief" : "Storyboard";
  return (
    <div class={`emptypage pempty${see ? " open" : ""}`}>
      <span class="eic">
        <Icon name={page === "brief" ? "brief" : "story"} />
      </span>
      <h2>{name}</h2>
      <p>{what}</p>
      <p class="wait">{wait}</p>
      {ask.on ? (
        <button type="button" class="btn primary go" disabled={ask.sending} onClick={() => void ask.send()}>
          <Icon name="send" />
          {page === "brief" ? `Ask ${ask.agent} for a brief` : `Ask ${ask.agent} to sketch the shots`}
        </button>
      ) : (
        <button type="button" class="btn primary go" onClick={ask.copy}>
          <Icon name="copy" />
          Copy prompt for your agent
        </button>
      )}
      <div class="pseeline">
        <button type="button" class="see" aria-expanded={see} aria-controls="pempty-prompt" onClick={() => setSee(!see)}>
          {see ? "Hide the prompt" : "See the prompt"}
        </button>
        {!ask.on && ask.setUp && (
          <button type="button" class="see" onClick={ask.setUp}>
            Turn on Send to AI
          </button>
        )}
      </div>
      {see && (
        <div class="pprompt" id="pempty-prompt">
          <textarea class="promptbox mono" readOnly rows={4} ref={box} value={prompt} aria-label="Prompt for your agent" />
          <button type="button" class="btn ghost sm" onClick={ask.copy}>
            <Icon name="copy" />
            Copy
          </button>
        </div>
      )}
    </div>
  );
}

/** Sets a field's height to its text's: as many lines as the text takes at the field's width now. */
function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}

/**
 * A text you can edit on a Plan page: a field with a visible edge at rest, that grows with its text and never hides any.
 * It sizes again when its text changes and when its width does (a narrower window, the notes panel shown, the one-column
 * layout), since the same text then wraps onto a different number of lines.
 */
export function PlanField({ value, label, onInput, onBlur, autoFocus = false, onKeyDown }: { value: string; label: string; onInput(text: string): void; onBlur(): void; autoFocus?: boolean; onKeyDown?(e: KeyboardEvent): void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (area.current) fitHeight(area.current);
  }, [value]);
  // §38.3: a field opened with Edit takes focus, the caret at the end of its text.
  useLayoutEffect(() => {
    const el = area.current;
    if (!autoFocus || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = area.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // Only a change of width re-measures: setting the height is itself a resize, and must not start another.
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight(el);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <textarea
      ref={area}
      class="input pfield"
      rows={1}
      aria-label={label}
      value={value}
      onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    />
  );
}

/** One wording an edit replaced: the agent's text, what it is now, and what it is when the row has more than one ("Direction"). */
export interface Baseline {
  label?: string;
  text: string;
  after: string;
}

/** §38.6: two wordings as one, removed words struck through in red and added words in green. */
export function Diff({ before, after }: { before: string; after: string }) {
  const runs = wordDiff(before, after);
  if (runs.length === 0) return <span class="diff dsame" data-before="">(none)</span>;
  // data-before: the agent's wording whole, for whoever needs it without the markup (the tests).
  return (
    <span class="diff" data-before={before}>
      {runs.map((r, i) =>
        r.kind === "same" ? <span key={i} class="dsame">{r.text}</span> : r.kind === "del" ? <del key={i} class="ddel">{r.text}</del> : <ins key={i} class="dins">{r.text}</ins>,
      )}
    </span>
  );
}

/** Under a row whose wording differs from the agent's: "Edited by you", what changed marked word by word, and the way back. */
export function EditedMark({ baseline, revertLabel, onRevert }: { baseline: Baseline[]; revertLabel: string; onRevert(): void }) {
  return (
    <div class="edited">
      <div class="ehead">
        <span class="etag">Edited by you</span>
        {/* Pressing it must not first blur an open field: on the Brief that closes the field and moves this button away. */}
        <button class="btn ghost ib" data-tip={revertLabel} aria-label={revertLabel} onMouseDown={(e) => e.preventDefault()} onClick={onRevert}>
          <Icon name="undo" />
        </button>
      </div>
      {baseline.map((b) => (
        <p key={b.label ?? "text"} class="was">
          {b.label && <span class="wl">{b.label}: </span>}
          <Diff before={b.text} after={b.after} />
        </p>
      ))}
    </div>
  );
}

/**
 * The line at a page's foot that counts what is approved and what is edited ("1 of 3 lines approved · 2 edited"), with the
 * page's own action beside it. `counts` is null while the page has nothing to count yet.
 */
export function PlanStatus({ counts, children }: { counts: { approved: string; edited: number } | null; children?: ComponentChildren }) {
  if (!counts && !children) return null;
  return (
    <div class="pfoot">
      {counts && (
        <p class="pstatus">
          {counts.approved} · {counts.edited} edited
        </p>
      )}
      {children}
    </div>
  );
}

/** "1 of 3 lines approved": how many of a page's items are approved, in words. */
export const approvedOf = (approved: number, total: number, noun: string): string => `${approved} of ${total} ${noun}${total === 1 ? "" : "s"} approved`;
