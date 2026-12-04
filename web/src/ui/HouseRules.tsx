// §41: house rules on the desk. Plan › House rules lists every rule in the project, on or off, with where it came from,
// and adds the user's own. An offer from the agent shows at the top of the notes panel (and on this page) until the user
// keeps it, edits it first, or says no. Nothing here is the agent's to change: these requests carry the desk's header.
import { useState } from "preact/hooks";
import type { Rule } from "../../../src/core/schema.js";
import { api, ApiError } from "../api.js";
import { Icon } from "./Icon.js";

/** The longest rule, as the server keeps it (core/schema.ts RULE_TEXT_MAX). */
const RULE_MAX = 300;

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
const notesWord = (n: number) => `${n} ${n === 1 ? "note" : "notes"}`;

/** Runs a rule request; a refusal is said in a toast, in the server's words. */
async function ask(toast: (m: string) => void, run: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await run();
    if (done) toast(done);
    return true;
  } catch (e) {
    toast(e instanceof ApiError ? e.message : "Couldn't reach Rushes. Try again.");
    return false;
  }
}

/** A rule's words in a field: Enter saves, Escape cancels. */
function RuleField({ value, label, placeholder, onSave, onCancel, saveWord }: { value: string; label: string; placeholder?: string; onSave(text: string): Promise<boolean>; onCancel?(): void; saveWord: string }) {
  const [text, setText] = useState(value);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await onSave(text.trim());
    setBusy(false);
    if (ok && !onCancel) setText("");
  };
  return (
    <div class="hrfield">
      <textarea
        aria-label={label}
        placeholder={placeholder}
        rows={2}
        maxLength={RULE_MAX}
        value={text}
        autoFocus={!!onCancel}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape" && onCancel) {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <div class="hractions">
        {onCancel && (
          <button type="button" class="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="button" class="btn primary" disabled={!text.trim() || busy} onClick={() => void save()}>
          {saveWord}
        </button>
      </div>
    </div>
  );
}

/** One offer from the agent: Keep rule, Edit first, No thanks. */
export function RuleOffer({ rule, toast, onChanged }: { rule: Rule; toast(m: string): void; onChanged(): void }) {
  const [editing, setEditing] = useState(false);
  const keep = (text?: string) => ask(toast, () => api.post(`/api/rules/${encodeURIComponent(rule.id)}/keep`, text === undefined ? {} : { text }), "House rule kept").then((ok) => (ok && onChanged(), ok));
  const decline = () => void ask(toast, () => api.post(`/api/rules/${encodeURIComponent(rule.id)}/decline`, {})).then((ok) => ok && onChanged());
  return (
    <section class="hroffer" aria-label="Your agent suggests a house rule">
      <p class="hrkicker">
        <Icon name="rules" />
        Your agent suggests a house rule
      </p>
      {editing ? (
        <RuleField value={rule.text} label="The rule, in your words" saveWord="Keep rule" onSave={(t) => keep(t)} onCancel={() => setEditing(false)} />
      ) : (
        <>
          <p class="hrtext">{rule.text}</p>
          <p class="hrmeta">From {notesWord(rule.from.length)} of yours. Nothing changes until you keep it.</p>
          <div class="hractions">
            <button type="button" class="btn primary" onClick={() => void keep()}>
              Keep rule
            </button>
            <button type="button" class="btn" onClick={() => setEditing(true)}>
              Edit first
            </button>
            <button type="button" class="btn ghost" onClick={decline}>
              No thanks
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The offers waiting, for the top of the notes panel. Nothing when there are none. */
export function RuleOffers({ rules, toast, onChanged }: { rules: Rule[]; toast(m: string): void; onChanged(): void }) {
  const offers = rules.filter((r) => r.status === "offered");
  if (!offers.length) return null;
  return (
    <div class="hroffers">
      {offers.map((r) => (
        <RuleOffer key={r.id} rule={r} toast={toast} onChanged={onChanged} />
      ))}
    </div>
  );
}

/** Where a kept rule came from, in a few words. */
function ruleMeta(r: Rule): string {
  if (r.status === "off") return "Off";
  const from = r.from.length ? ` · from ${notesWord(r.from.length)}` : "";
  return r.by === "agent" ? `Kept ${day(r.keptAt)}${from}` : `Written by you · ${day(r.createdAt)}${from}`;
}

function RuleRow({ rule, toast, onChanged }: { rule: Rule; toast(m: string): void; onChanged(): void }) {
  const [editing, setEditing] = useState(false);
  const on = rule.status === "on";
  const path = `/api/rules/${encodeURIComponent(rule.id)}`;
  const change = (body: { text?: string; on?: boolean }) => ask(toast, () => api.patch(path, body)).then((ok) => (ok && onChanged(), ok));
  const remove = () => void ask(toast, () => api.del(path), "House rule removed").then((ok) => ok && onChanged());
  return (
    <li class={`hrrule${on ? "" : " off"}`}>
      {editing ? (
        <RuleField
          value={rule.text}
          label="Edit the rule"
          saveWord="Save"
          onSave={async (text) => {
            const ok = await change({ text });
            if (ok) setEditing(false);
            return ok;
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          {/* Red, 4 Dec 2026: the switch leads the row, the words beside it; Edit and Remove show on hover. */}
          <button type="button" class="aswitch" role="switch" aria-checked={on} aria-label="Rule on" data-tip={on ? "On: switch off to leave it out" : "Off: switch on"} onClick={() => void change({ on: !on })} />
          <div class="hrbody">
            <p class="hrtext">{rule.text}</p>
            <p class="hrmeta">{ruleMeta(rule)}</p>
          </div>
          <div class="hractions hrhover">
            <button type="button" class="btn ghost ib sm" aria-label="Edit the rule" data-tip="Edit" onClick={() => setEditing(true)}>
              <Icon name="pencil" />
            </button>
            <button type="button" class="btn ghost ib sm" aria-label="Remove the rule" data-tip="Remove" onClick={remove}>
              <Icon name="trash" />
            </button>
          </div>
        </>
      )}
    </li>
  );
}

/** Plan › House rules. */
export function HouseRules({ rules, toast, onChanged }: { rules: Rule[]; toast(m: string): void; onChanged(): void }) {
  const kept = rules.filter((r) => r.status !== "offered");
  const add = (text: string) => ask(toast, () => api.post("/api/rules", { text }), "House rule added").then((ok) => (ok && onChanged(), ok));
  return (
    <div class="col ppage hrpage">
      <div class="shead">
        <h2>House rules</h2>
      </div>
      <p class="hrlede">Your agent reads these before every round of fixes, on every film in this project. Switch one off to leave it out without losing it.</p>
      <RuleOffers rules={rules} toast={toast} onChanged={onChanged} />
      {kept.length > 0 ? (
        <ul class="hrlist" aria-label="House rules">
          {kept.map((r) => (
            <RuleRow key={r.id} rule={r} toast={toast} onChanged={onChanged} />
          ))}
        </ul>
      ) : (
        <p class="hrnone">No house rules yet. Add one below, make one from a note, or your agent will offer one when the same kind of note keeps coming.</p>
      )}
      <div class="hradd">
        <h3>Add a rule</h3>
        <RuleField value="" label="A new house rule" placeholder="Something your agent should always do here…" saveWord="Add" onSave={add} />
      </div>
    </div>
  );
}

/** On the selected note card: make the note a house rule, its words ready to edit. */
export function MakeRule({ noteId, text, toast, onChanged }: { noteId: string; text: string; toast(m: string): void; onChanged(): void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" class="btn ghost sm nmkrule" data-tip="Make this a standing instruction for every film" onClick={() => setOpen(true)}>
        <Icon name="rules" />
        Make a house rule
      </button>
    );
  }
  // The note's words on one line, cut to fit: the user edits them into an instruction.
  const start = text.replace(/\s+/g, " ").trim().slice(0, RULE_MAX);
  return (
    <div class="nmkrulebox">
      <RuleField
        value={start}
        label="The house rule"
        saveWord="Make rule"
        onSave={async (t) => {
          const ok = await ask(toast, () => api.post("/api/rules", { text: t, from: [noteId] }), "House rule added: your agent follows it from the next Send");
          if (ok) {
            setOpen(false);
            onChanged();
          }
          return ok;
        }}
        onCancel={() => setOpen(false)}
      />
    </div>
  );
}
