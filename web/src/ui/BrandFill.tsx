// §46.6 Fill it in with the agent. FillAsk sends (or copies) a prompt asking the user's agent to read a pack's
// guidelines and propose its colours, type and a first style (rushes_propose_brand). FillReview shows that proposal
// with every item ticked and editable; Save keeps what's ticked, as edited, and No thanks drops it. Nothing in the pack
// changes before Save. Rushes reads no brand's guidelines itself.
import { useState } from "preact/hooks";
import { fillWords, type BrandFill, type BrandFillKeep } from "../../../src/core/brand.js";
import { ApiError, api } from "../api.js";
import { AskAgent } from "./AskAgent.js";

export interface FillPack {
  slug: string;
  name: string;
  /** How many guidelines the pack has: with none, the agent is told to ask the user where they are. */
  guidelines: number;
}

export function fillPrompt(p: FillPack): string {
  const read =
    p.guidelines > 0
      ? `Read it with rushes_get_brand (pack "${p.slug}") and open its guidelines: they're files you can read.`
      : `Read it with rushes_get_brand (pack "${p.slug}"). It has no guidelines yet, so ask me where they are (a file, a folder or a web page) before proposing anything.`;
  return [
    `Fill in the ${p.name} brand pack in Rushes.`,
    read,
    "Then propose with rushes_propose_brand: its colours (each with a name and hex), its type (each role, such as Headings or Body, with its family) and a first style for one kind of film, with its rules and motion rules as short lines.",
    "Give each a short why: where in the guidelines it comes from. Propose only what the guidelines say or show; leave out anything you'd be guessing, and say in note what they don't cover.",
    "I'll keep what I want on the desk before anything is saved.",
  ].join(" ");
}

export function FillAsk({ pack, toast }: { pack: FillPack; toast(m: string): void }) {
  return (
    <section class="bpanel bfill" aria-label="Fill it in with your agent">
      <h4>Fill it in with your agent</h4>
      <p class="sub">
        {pack.guidelines > 0
          ? `Your agent reads ${pack.name}'s guidelines and proposes its colours, type and a first style. You keep what you want before anything is saved.`
          : `${pack.name} has no guidelines yet, so your agent will ask you where they are, then propose its colours, type and a first style. You keep what you want before anything is saved.`}
      </p>
      <AskAgent prompt={fillPrompt(pack)} label={`filling in the ${pack.name} brand pack`} toast={toast} small copyWords="Copy prompt for your agent" />
    </section>
  );
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

export function FillReview({ pack, fill, toast, onDone }: { pack: { slug: string; name: string }; fill: BrandFill; toast(m: string): void; /** styleSlug: the style kept, if one was. */ onDone(kept?: { styleSlug: string | null }): void }) {
  const [colours, setColours] = useState(fill.colours.map((c) => ({ ...c, keep: true })));
  const [type, setType] = useState(fill.type.map((t) => ({ ...t, keep: true })));
  const [style, setStyle] = useState(fill.style ? { name: fill.style.name, rules: fill.style.rules.join("\n"), motion: fill.style.motion.join("\n"), why: fill.style.why, keep: true } : null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const kept: BrandFillKeep = {
    colours: colours.filter((c) => c.keep).map((c) => ({ name: c.name.trim(), hex: c.hex.trim() })),
    type: type.filter((t) => t.keep).map((t) => ({ role: t.role.trim(), family: t.family.trim(), ...(t.file ? { file: t.file } : {}) })),
    style: style?.keep ? { name: style.name.trim(), rules: lines(style.rules), motion: lines(style.motion) } : null,
  };
  const invalid = kept.colours.some((c) => !c.name || !HEX.test(c.hex)) || kept.type.some((t) => !t.role || !t.family) || (kept.style && !kept.style.name);
  const nothing = !kept.colours.length && !kept.type.length && !kept.style;
  const what = fillWords(fill);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ styleSlug: string | null }>(`/api/brands/${encodeURIComponent(pack.slug)}/fill/keep`, kept);
      toast(`Saved to ${pack.name}: ${fillWords(kept)}`);
      onDone({ styleSlug: r.styleSlug ?? null });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't save it.");
      setBusy(false);
    }
  };
  const decline = async () => {
    setBusy(true);
    try {
      await api.post(`/api/brands/${encodeURIComponent(pack.slug)}/fill/decline`, {});
      toast("Not saved");
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't drop it.");
      setBusy(false);
    }
  };

  return (
    <section class="bpanel bfill breview" aria-label={`Your agent's proposal for ${pack.name}`}>
      <h4>Your agent proposes {what} for {pack.name}</h4>
      <p class="sub">Untick what you don't want and change anything before you save. Nothing in the pack changes until then.</p>
      {fill.note && <p class="bfillnote"><b>Not in the guidelines:</b> {fill.note}</p>}

      {colours.length > 0 && (
        <fieldset class="bfillset">
          <legend>Colours</legend>
          {colours.map((c, i) => {
            const set = (patch: Partial<typeof c>) => setColours((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <div class={`bfillrow${c.keep ? "" : " off"}`} key={i}>
                <input type="checkbox" checked={c.keep} aria-label={`Keep ${c.name}`} onChange={(e) => set({ keep: (e.target as HTMLInputElement).checked })} />
                <i class="bfillsw" style={{ background: HEX.test(c.hex) ? c.hex : "transparent" }} />
                <input class="input" value={c.name} aria-label="Colour name" disabled={!c.keep} onInput={(e) => set({ name: (e.target as HTMLInputElement).value })} />
                <input class={`input mono${HEX.test(c.hex.trim()) ? "" : " bad"}`} value={c.hex} aria-label={`${c.name} hex`} maxLength={7} disabled={!c.keep} onInput={(e) => set({ hex: (e.target as HTMLInputElement).value })} />
                {c.why && <span class="why">{c.why}</span>}
              </div>
            );
          })}
        </fieldset>
      )}

      {type.length > 0 && (
        <fieldset class="bfillset">
          <legend>Type</legend>
          {type.map((t, i) => {
            const set = (patch: Partial<typeof t>) => setType((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <div class={`bfillrow${t.keep ? "" : " off"}`} key={i}>
                <input type="checkbox" checked={t.keep} aria-label={`Keep ${t.role}`} onChange={(e) => set({ keep: (e.target as HTMLInputElement).checked })} />
                <input class="input" value={t.role} aria-label="Role" disabled={!t.keep} onInput={(e) => set({ role: (e.target as HTMLInputElement).value })} />
                <input class="input" value={t.family} aria-label={`${t.role} family`} disabled={!t.keep} onInput={(e) => set({ family: (e.target as HTMLInputElement).value })} />
                <span class="why">{[t.file ? "font in the pack" : "", t.why ?? ""].filter(Boolean).join(" · ")}</span>
              </div>
            );
          })}
        </fieldset>
      )}

      {style && (
        <fieldset class={`bfillset${style.keep ? "" : " off"}`}>
          <legend>First style</legend>
          <div class="bfillrow">
            <input type="checkbox" checked={style.keep} aria-label="Keep the style" onChange={(e) => setStyle({ ...style, keep: (e.target as HTMLInputElement).checked })} />
            <input class="input" value={style.name} aria-label="Style name" disabled={!style.keep} onInput={(e) => setStyle({ ...style, name: (e.target as HTMLInputElement).value })} />
            {style.why && <span class="why">{style.why}</span>}
          </div>
          <label class="bfilllines">
            <span>Rules, one a line</span>
            <textarea class="input" rows={Math.max(2, lines(style.rules).length + 1)} value={style.rules} disabled={!style.keep} onInput={(e) => setStyle({ ...style, rules: (e.target as HTMLTextAreaElement).value })} />
          </label>
          <label class="bfilllines">
            <span>Motion rules, one a line</span>
            <textarea class="input" rows={Math.max(2, lines(style.motion).length + 1)} value={style.motion} disabled={!style.keep} onInput={(e) => setStyle({ ...style, motion: (e.target as HTMLTextAreaElement).value })} />
          </label>
        </fieldset>
      )}

      {err && <p class="sub err" role="alert">{err}</p>}
      <div class="setactions">
        <button type="button" class="btn primary" disabled={busy || nothing || !!invalid} onClick={() => void save()}>
          {nothing ? "Nothing ticked" : "Save what's ticked"}
        </button>
        <button type="button" class="btn ghost" disabled={busy} onClick={() => void decline()}>
          No thanks
        </button>
      </div>
    </section>
  );
}
