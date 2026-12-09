// §46.5: Assets › Brand. The brand pack and style the project uses, shown working: the lower third and end card playing
// over a still of the film's latest cut, then the pack's colours, type and logos, the style's captions, sound effects,
// motion rules, rules and examples, and the guidelines the agent reads. Words are edited in place (the user's own pack,
// R8); files come with the pack. Templates are someone's HTML, so they only ever show in a sandboxed frame with an opaque
// origin, no script and no network (§46.2).
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { FillAsk, FillReview } from "./BrandFill.js";
import { MakePack } from "./MakePack.js";
import type { BrandPack, BrandStyle } from "../../../src/core/brand.js";
import { api, mediaUrl, projectId } from "../api.js";
import { latest } from "../lib.js";
import type { BrandOfferView, BrandState, Video } from "../types.js";
import { AskAgent } from "./AskAgent.js";
import { Icon } from "./Icon.js";
import { useMenu } from "./desk/useMenu.js";

interface PackSummary {
  slug: string;
  name: string;
  styles: { slug: string; name: string }[];
  colours: { name: string; hex: string }[];
}

/** A pack's file as the desk loads it (an <img>, an <audio>, a font). */
export function packFileUrl(pack: string, file: string): string {
  const id = projectId();
  return `/api/brands/${encodeURIComponent(pack)}/${file.split("/").map(encodeURIComponent).join("/")}${id ? `?project=${id}` : ""}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * A template made safe to show: its slots filled with sample words (escaped), and a policy that lets it load nothing at
 * all (no script, no network, no fonts from elsewhere). The frame it goes in is sandboxed with an opaque origin too.
 */
export function templateDoc(html: string, slots: Record<string, string>): string {
  const filled = html.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => esc(slots[k] ?? ""));
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
  return `<!doctype html><html><head>${policy}<style>html,body{margin:0;background:transparent;overflow:hidden}</style></head><body>${filled}</body></html>`;
}

const SAMPLE = { name: "Alex Rivera", role: "Head of Operations" };
const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;

function useTemplate(pack: string | null, file: string | undefined): string | null {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!pack || !file || VIDEO_EXT.test(file)) return;
    let live = true;
    fetch(packFileUrl(pack, file)).then((r) => (r.ok ? r.text() : "")).then((t) => live && setHtml(t)).catch(() => undefined);
    return () => { live = false; };
  }, [pack, file]);
  return html;
}

/** A sandboxed frame for a template: no allow-* tokens, so no script, an opaque origin, nothing it can reach. */
function TemplateFrame({ doc, title }: { doc: string; title: string }) {
  return <iframe class="btpl" title={title} sandbox="" srcdoc={doc} tabIndex={-1} aria-hidden="true" />;
}

/** An offered file as the desk loads it. */
const offerFileUrl = (id: string) => {
  const pid = projectId();
  return `/api/brand/offers/${encodeURIComponent(id)}/file${pid ? `?project=${pid}` : ""}`;
};
const IMAGE_EXT = /\.(svg|png|jpe?g|webp|gif)$/i;
const AUDIO_EXT = /\.(wav|mp3|m4a|aiff?)$/i;

/** What an offer would add, shown before it's kept: its words, or its file (a template only ever in a sandboxed frame). */
function OfferPreview({ o }: { o: BrandOfferView }) {
  const [html, setHtml] = useState<string | null>(null);
  const file = o.file ?? "";
  const isHtml = /\.html?$/i.test(file);
  useEffect(() => {
    if (!isHtml) return;
    let live = true;
    fetch(offerFileUrl(o.id)).then((r) => (r.ok ? r.text() : "")).then((t) => live && setHtml(t)).catch(() => undefined);
    return () => { live = false; };
  }, [o.id, isHtml]);
  if (!o.file) return <p class="boffer-words">“{o.text}”</p>;
  if (isHtml) return <div class="boffer-stage">{html !== null && <TemplateFrame doc={templateDoc(html, SAMPLE)} title={o.label} />}</div>;
  if (IMAGE_EXT.test(file)) return <div class="boffer-stage"><img src={offerFileUrl(o.id)} alt="" /></div>;
  if (AUDIO_EXT.test(file)) return <audio controls preload="none" src={offerFileUrl(o.id)} />;
  return <div class="boffer-stage"><video src={offerFileUrl(o.id)} muted loop autoPlay playsInline /></div>;
}

/** §46.4: the agent's save offers, each with Keep, Look first and No thanks. Nothing changes the pack until Keep. */
function Offers({ offers, toast }: { offers: BrandOfferView[]; toast(m: string): void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (!offers.length) return null;
  const act = async (o: BrandOfferView, what: "keep" | "decline") => {
    setBusy(o.id);
    try {
      await api.post(`/api/brand/offers/${encodeURIComponent(o.id)}/${what}`, {});
      toast(what === "keep" ? "Saved to the brand pack" : "Not saved");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section class="boffers" aria-label="Offered for the brand pack">
      <h4>Offered for the brand pack <small>Nothing changes until you keep it</small></h4>
      {offers.map((o) => (
        <div class="boffer" key={o.id}>
          <div class="boffer-hd">
            <span class="boffer-what">Save {o.label}?</span>
            <span class="grow" />
            <button type="button" class="btn primary" disabled={busy === o.id} onClick={() => void act(o, "keep")}>Keep</button>
            <button type="button" class="btn" aria-expanded={!!open[o.id]} onClick={() => setOpen((x) => ({ ...x, [o.id]: !x[o.id] }))}>Look first</button>
            <button type="button" class="btn ghost" disabled={busy === o.id} onClick={() => void act(o, "decline")}>No thanks</button>
          </div>
          {o.why && <p class="sub">{o.why}</p>}
          {open[o.id] && <OfferPreview o={o} />}
        </div>
      ))}
    </section>
  );
}

/** The stage: a still of the latest cut (or blank), the lower third in and out, then the end card, on a loop. */
function Stage({ pack, style, still }: { pack: string; style: BrandStyle; still: string | null }) {
  const lt = style.lowerThird;
  const end = style.endCard;
  const ltHtml = useTemplate(pack, lt?.file);
  const endHtml = useTemplate(pack, end?.file);
  const [playing, setPlaying] = useState(true);
  const [on, setOn] = useState<"still" | "blank">(still ? "still" : "blank");
  const [phase, setPhase] = useState<"lt" | "end" | "rest">(lt ? "lt" : end ? "end" : "rest");
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    if (!playing) return;
    const ltMs = lt ? (lt.inSec + lt.holdSec + lt.outSec) * 1000 : 0;
    const endMs = end ? end.holdSec * 1000 : 0;
    const steps: [typeof phase, number][] = [...(lt ? [["lt", ltMs] as [typeof phase, number]] : []), ...(end ? [["end", endMs] as [typeof phase, number]] : []), ["rest", 800]];
    let i = steps.findIndex(([p]) => p === phase);
    if (i < 0) i = 0;
    const t = window.setTimeout(() => {
      const next = steps[(i + 1) % steps.length][0];
      setPhase(next);
      if (next === steps[0][0]) setCycle((c) => c + 1);
    }, steps[i][1]);
    return () => clearTimeout(t);
  }, [playing, phase, lt, end]);
  const ltDoc = useMemo(() => (ltHtml ? templateDoc(ltHtml, SAMPLE) : null), [ltHtml]);
  const endDoc = useMemo(() => (endHtml ? templateDoc(endHtml, SAMPLE) : null), [endHtml]);
  // The lower third comes in over its in time, holds, and goes over its out time.
  const [ltOn, setLtOn] = useState(false);
  useEffect(() => {
    setLtOn(false);
    if (phase !== "lt" || !lt) return;
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setLtOn(true)));
    const out = playing ? window.setTimeout(() => setLtOn(false), (lt.inSec + lt.holdSec) * 1000) : 0;
    return () => { cancelAnimationFrame(raf); clearTimeout(out); };
  }, [phase, cycle, lt, playing]);
  const ltStyle = lt ? { transitionDuration: `${ltOn ? lt.inSec : lt.outSec}s` } : undefined;
  const parts = [lt && "Lower third", end && "end card"].filter(Boolean).join(", then ");
  return (
    <div class="bstagewrap">
      <div class={`bstage ${on}`} data-phase={phase}>
        {on === "still" && still && (
          <video class="bstill" src={still} muted preload="auto" playsInline onLoadedMetadata={(e) => { const v = e.currentTarget; v.currentTime = Math.min(1, (v.duration || 3) / 3); }} />
        )}
        {lt && phase === "lt" && ltDoc && (
          <div class={`blt${ltOn ? " on" : ""}`} key={`lt${cycle}`} style={ltStyle}>
            <TemplateFrame doc={ltDoc} title="Lower third" />
          </div>
        )}
        {end && phase === "end" && (
          <div class="bend" key={`end${cycle}`}>
            {VIDEO_EXT.test(end.file) ? <video src={packFileUrl(pack, end.file)} muted autoPlay playsInline /> : endDoc && <TemplateFrame doc={endDoc} title="End card" />}
          </div>
        )}
        {!lt && !end && <p class="bnone">This style has no lower third or end card yet.</p>}
      </div>
      <div class="bstagebar">
        <button type="button" class="btn ghost" aria-pressed={playing} onClick={() => setPlaying((p) => !p)}>
          <Icon name={playing ? "pause" : "play"} />
          {playing ? "Pause" : "Play"}
        </button>
        <span class="sub">{parts ? `${parts}${on === "still" ? ", over a still from the latest cut" : ""}` : ""}</span>
        <span class="grow" />
        <div class="seg" role="group" aria-label="Show on">
          <button type="button" aria-pressed={on === "still"} disabled={!still} onClick={() => setOn("still")}>Latest cut</button>
          <button type="button" aria-pressed={on === "blank"} onClick={() => setOn("blank")}>Blank</button>
        </div>
      </div>
    </div>
  );
}

/** A list of short lines edited in place: each saved on Enter or leaving it; an empty one is removed. */
function LineList({ lines, ordered, label, onSave }: { lines: string[]; ordered?: boolean; label: string; onSave(lines: string[]): void }) {
  const [draft, setDraft] = useState<string[]>(lines);
  useEffect(() => setDraft(lines), [lines.join("\n")]);
  const commit = (next: string[]) => {
    const clean = next.map((l) => l.trim()).filter(Boolean);
    if (clean.join("\n") !== lines.join("\n")) onSave(clean);
  };
  const Tag = ordered ? "ol" : "ul";
  return (
    <>
      <Tag class="brules">
        {draft.map((l, i) => (
          <li key={i}>
            <input
              class="bline"
              aria-label={`${label} ${i + 1}`}
              value={l}
              onInput={(e) => setDraft((d) => d.map((x, j) => (j === i ? (e.target as HTMLInputElement).value : x)))}
              onBlur={() => commit(draft)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
            />
          </li>
        ))}
      </Tag>
      <button type="button" class="btn ghost bsmall" onClick={() => setDraft((d) => [...d, ""])}>
        Add a line
      </button>
    </>
  );
}

function Seconds({ value, label, onSave }: { value: number; label: string; onSave(v: number): void }) {
  return (
    <input
      class="brnum"
      type="number"
      min={0.1}
      max={30}
      step={0.1}
      aria-label={label}
      value={value}
      onChange={(e) => { const v = Number((e.target as HTMLInputElement).value); if (v > 0 && v !== value) onSave(v); }}
    />
  );
}

function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "";
}

export function BrandPage({ brand, videos, film, toast, onChanged }: { brand: BrandState | null | undefined; videos: Video[]; film: string | null; toast(m: string): void; onChanged(): void }) {
  const [packs, setPacks] = useState<PackSummary[] | null>(null);
  const [pack, setPack] = useState<BrandPack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const slug = brand?.pack ?? null;
  useEffect(() => {
    api.get<{ packs: PackSummary[] }>("/api/brands").then((r) => setPacks(r.packs)).catch(() => setPacks([]));
  }, [brand?.rev, brand?.pack]);
  useEffect(() => {
    setPack(null);
    if (!slug || brand?.missing) return;
    api.get<{ pack: BrandPack }>(`/api/brands/${encodeURIComponent(slug)}`).then((r) => setPack(r.pack)).catch((e) => setError((e as Error).message));
  }, [slug, brand?.rev, brand?.missing]);
  // A pack with one style needs no style named (as the server reads it, §46.3).
  const style = pack?.styles.find((s) => s.slug === brand?.style) ?? (pack?.styles.length === 1 && !brand?.style ? pack.styles[0] : null);
  const filmVideo = videos.find((v) => v.id === film) ?? videos[0];
  const cut = latest(filmVideo);
  const still = cut ? mediaUrl(cut.file) : null;
  const typeFaces = useFonts(pack);
  const audio = useRef<HTMLAudioElement>(null);
  const [playingSound, setPlayingSound] = useState<string | null>(null);

  const use = async (p: string | null, s?: string | null) => {
    try {
      await api.put("/api/brand", { pack: p, ...(s !== undefined ? { style: s } : {}) });
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const save = async (change: Record<string, unknown>) => {
    if (!pack || !style) return;
    try {
      const r = await api.patch<{ pack: BrandPack }>(`/api/brands/${pack.slug}/styles/${style.slug}`, change);
      setPack(r.pack);
      toast("Saved to the brand pack");
      onChanged();
    } catch (e) {
      toast(`Couldn't save: ${(e as Error).message}`);
    }
  };
  const copy = (hex: string) => {
    void navigator.clipboard.writeText(hex).then(() => toast(`Copied ${hex}`), () => toast(hex));
  };
  const play = (file: string) => {
    const el = audio.current;
    if (!el || !pack) return;
    if (playingSound === file && !el.paused) {
      el.pause();
      setPlayingSound(null);
      return;
    }
    el.src = packFileUrl(pack.slug, file);
    void el.play().then(() => setPlayingSound(file), () => toast("Couldn't play it"));
  };

  const options = packs ?? [];
  const menu = useMenu(options.length + 1);
  const changeMenu = (
    <span class="mwrap" ref={menu.wrap}>
      <button ref={menu.button} type="button" class="btn" aria-haspopup="menu" aria-expanded={menu.open} onClick={() => (menu.open ? menu.close(true) : menu.show(0))}>
        Change
      </button>
      {menu.open && (
        <div class="dmenu brmenu" role="menu" aria-label="Brand packs" onKeyDown={menu.onKeyDown}>
          <div class="hd">Brand packs on this computer</div>
          {options.map((p, i) => (
            <button key={p.slug} ref={menu.row(i)} type="button" role="menuitem" tabIndex={-1} class="mi" aria-current={p.slug === slug ? "true" : undefined} onClick={() => { menu.close(true); void use(p.slug, p.styles[0]?.slug ?? null); }}>
              <span class="k">{p.slug === slug ? <Icon name="check" /> : null}</span>
              <span class="nm">{p.name}</span>
              <span class="c fn">{p.styles.length === 1 ? "1 style" : `${p.styles.length} styles`}</span>
            </button>
          ))}
          <button ref={menu.row(options.length)} type="button" role="menuitem" tabIndex={-1} class="mi" onClick={() => { menu.close(true); void use(null); }}>
            <span class="k" />
            <span class="nm">None</span>
          </button>
        </div>
      )}
    </span>
  );

  // No brand yet: the packs on this computer as cards, or how to make one.
  if (!slug) {
    return (
      <div class="amain brand">
        <header class="aheader"><h2>Brand</h2></header>
        <div class="bpick">
          <h3>Give this project a brand</h3>
          <p class="sub">Its lower third, end card, captions, sound effects and rules go to the agent with every request. Or tell your agent which brand this is.</p>
          {making ? (
            <MakePack forProject toast={toast} onCancel={() => setMaking(false)} onMade={(p) => { setMaking(false); void use(p.slug, null); }} />
          ) : packs === null ? <p class="sub">Looking…</p> : packs.length === 0 ? (
            <>
              <p class="bnopacks">No brand packs on this computer yet. Make one for a brand you work with or represent.</p>
              <button type="button" class="btn primary bmake" onClick={() => setMaking(true)}>Make a brand pack</button>
            </>
          ) : (
            <div class="bpacks">
              {packs.map((p) => (
                <div class="bpackcard" key={p.slug}>
                  <div class="bpackcard-sw">{p.colours.slice(0, 5).map((c) => <i key={c.hex} style={{ background: c.hex }} />)}</div>
                  <b>{p.name}</b>
                  <div class="bpackcard-styles">
                    {p.styles.length === 0 ? (
                      <button type="button" class="btn" onClick={() => void use(p.slug, null)}>Use it</button>
                    ) : p.styles.map((s) => (
                      <button type="button" class="btn" key={s.slug} onClick={() => void use(p.slug, s.slug)}>{s.name}</button>
                    ))}
                  </div>
                </div>
              ))}
              <button type="button" class="bpackcard bpacknew" onClick={() => setMaking(true)}>
                <b>Make a brand pack</b>
                <span class="sub">For another brand you work with</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const named = `${slug}${brand?.style ? ` · ${brand.style}` : ""}`;
  if (brand?.missing) {
    return (
      <div class="amain brand">
        <header class="aheader"><h2>Brand</h2>{changeMenu}</header>
        <div class="bpick">
          <h3>This project uses {named}, which isn't on this computer.</h3>
          <p class="sub">The agent gets nothing from it until it's here. Bring the pack over in a kit from the computer that has it, or pick another.</p>
        </div>
      </div>
    );
  }
  if (!pack) return <div class="amain brand"><p class="aempty">{error ?? "Loading…"}</p></div>;

  const by = brand?.setBy === "agent" ? "your agent" : "you";
  return (
    <div class="amain brand">
      <header class="aheader bhd">
        <div class="bname">
          <span>{pack.name}</span>
        </div>
        <h2>Brand</h2>
        {pack.styles.length > 1 && (
          <div class="seg" role="group" aria-label="Style">
            {pack.styles.map((s) => (
              <button type="button" key={s.slug} aria-pressed={s.slug === style?.slug} onClick={() => void use(pack.slug, s.slug)}>{s.name}</button>
            ))}
          </div>
        )}
        <span class="grow" />
        <span class="sub">Used by this project · set by {by}{brand?.setAt ? `, ${shortDate(brand.setAt)}` : ""}</span>
        {changeMenu}
      </header>

      <Offers offers={brand?.offers ?? []} toast={toast} />
      {brand?.fill ? (
        <FillReview key={brand.fill.at} pack={pack} fill={brand.fill} toast={toast} onDone={(k) => (k?.styleSlug && !style ? void use(pack.slug, k.styleSlug) : onChanged())} />
      ) : (pack.colours.length === 0 || pack.type.length === 0 || pack.styles.length === 0) ? (
        <FillAsk pack={{ slug: pack.slug, name: pack.name, guidelines: pack.guidelines.length }} toast={toast} />
      ) : null}

      {style ? (
        <div class="bstagerow">
          <Stage key={`${pack.slug}/${style.slug}/${pack.rev}`} pack={pack.slug} style={style} still={still} />
          <div class="bpanel">
            <h4>Lower third</h4>
            {style.lowerThird ? (
              <dl class="bkv">
                <dt>In</dt><dd>{style.lowerThird.inSec} s</dd>
                <dt>Holds</dt><dd><Seconds value={style.lowerThird.holdSec} label="Lower third holds, seconds" onSave={(v) => void save({ lowerThirdHoldSec: v })} /> s</dd>
                <dt>Out</dt><dd>{style.lowerThird.outSec} s</dd>
                <dt>Sits</dt><dd>{style.lowerThird.position}</dd>
              </dl>
            ) : <p class="sub">None in this style.</p>}
            <h4>End card</h4>
            {style.endCard ? (
              <dl class="bkv">
                <dt>Holds</dt><dd><Seconds value={style.endCard.holdSec} label="End card holds, seconds" onSave={(v) => void save({ endCardHoldSec: v })} /> s</dd>
                {style.endCard.sound && <><dt>Sound</dt><dd>{style.endCard.sound.split("/").pop()}</dd></>}
              </dl>
            ) : <p class="sub">None in this style.</p>}
          </div>
        </div>
      ) : (
        <p class="sub">This pack has no styles yet: its colours, type and guidelines still go to the agent.</p>
      )}

      <div class="btiles">
        {pack.colours.length > 0 && (
          <section class="bpanel">
            <h4>Colours</h4>
            <div class="bsw">
              {pack.colours.map((c) => (
                <button type="button" key={c.name} class="bswatch" onClick={() => copy(c.hex)} aria-label={`${c.name}, ${c.hex}. Copy`}>
                  <i style={{ background: c.hex }} />
                  <span>{c.name}</span>
                  <code>{c.hex}</code>
                </button>
              ))}
            </div>
          </section>
        )}
        {pack.type.length > 0 && (
          <section class="bpanel">
            <h4>Type</h4>
            {pack.type.map((t, i) => (
              <div class="btype" key={t.role}>
                <p style={{ fontFamily: typeFaces[i] ? `"${typeFaces[i]}", "${t.family}"` : `"${t.family}"` }}>{t.family}</p>
                <span class="sub">{t.role}{t.file ? "" : " · not in the pack"}</span>
              </div>
            ))}
          </section>
        )}
        {pack.logos.length > 0 && (
          <section class="bpanel">
            <h4>Logos</h4>
            <div class="blogos">
              {pack.logos.map((l) => (
                <figure key={l.file} class={`on-${l.on}`}>
                  <img src={packFileUrl(pack.slug, l.file)} alt={l.name} />
                  <figcaption>{l.name}</figcaption>
                </figure>
              ))}
            </div>
          </section>
        )}
        {style?.captions && (
          <section class="bpanel">
            <h4>Captions</h4>
            <div class="bcap"><span style={{ fontFamily: captionFont(pack, typeFaces, style.captions.font), color: style.captions.colour, background: style.captions.box ?? "transparent" }}>The rota took an afternoon to build.</span></div>
            <p class="sub">{style.captions.font} · {style.captions.size} px · {style.captions.wordsPerLine} words a line · {style.captions.position}</p>
          </section>
        )}
        {style && style.sounds.length > 0 && (
          <section class="bpanel">
            <h4>Sound effects</h4>
            <ul class="bsfx">
              {style.sounds.map((s) => (
                <li key={s.file}>
                  <button type="button" class="ibtn" aria-label={`${playingSound === s.file ? "Stop" : "Play"} ${s.name}`} onClick={() => play(s.file)}>
                    <Icon name={playingSound === s.file ? "stop" : "play"} />
                  </button>
                  <span class="nm">{s.name}{s.when ? <small>{s.when}</small> : null}</span>
                  <input
                    class="brnum"
                    type="number"
                    min={-60}
                    max={12}
                    step={0.5}
                    aria-label={`${s.name} level, dB`}
                    value={s.db}
                    onChange={(e) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v) && v !== s.db) void save({ sounds: [{ file: s.file, db: v }] }); }}
                  />
                  <span class="sub">dB</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {style && (
          <section class="bpanel">
            <h4>Motion rules</h4>
            <LineList lines={style.motion} label="Motion rule" onSave={(motion) => void save({ motion })} />
          </section>
        )}
        {style && (
          <section class="bpanel">
            <h4>Rules from this style</h4>
            <LineList lines={style.rules} ordered label="Rule" onSave={(rules) => void save({ rules })} />
            <p class="sub">They go to the agent after this project's house rules. A house rule wins where they disagree.</p>
          </section>
        )}
        {style && style.examples.length > 0 && (
          <section class="bpanel bwide">
            <h4>Examples</h4>
            <div class="bexamples">
              {style.examples.map((x) => (
                <figure key={x.file}>
                  {VIDEO_EXT.test(x.file) ? <video src={packFileUrl(pack.slug, x.file)} muted controls preload="metadata" /> : <img src={packFileUrl(pack.slug, x.file)} alt={x.caption ?? ""} />}
                  {x.caption && <figcaption>{x.caption}</figcaption>}
                </figure>
              ))}
            </div>
          </section>
        )}
        {pack.guidelines.length > 0 && (
          <section class="bpanel">
            <h4>Guidelines</h4>
            <ul class="bdocs">{pack.guidelines.map((g) => <li key={g.file}><Icon name="note" />{g.name}</li>)}</ul>
            <p class="sub">The agent reads these with rushes_get_brand.</p>
          </section>
        )}
        {style && (
          <section class="bpanel">
            <h4>Bigger changes</h4>
            <p class="sub">Ask your agent to build a new lower third or end card for this style. It offers the change; nothing changes the pack until you keep it.</p>
            <AskAgent small quiet prompt={`Look at this project's brand style, ${pack.name} · ${style.name}, with rushes_get_brand, and tell me what you'd improve in its lower third and end card. Don't change the pack's files.`} label={`the ${pack.name} · ${style.name} style`} toast={toast} />
          </section>
        )}
      </div>
      <audio ref={audio} onEnded={() => setPlayingSound(null)} />
    </div>
  );
}

/**
 * The caption sample's font: the face the pack carries for that family when there is one (it loads under its own name,
 * so the family's name alone would fall back to the browser's default serif), else the family, then the system sans.
 */
export function captionFont(pack: Pick<BrandPack, "type">, faces: (string | null)[], family: string): string {
  const i = pack.type.findIndex((t) => t.family.trim().toLowerCase() === family.trim().toLowerCase());
  const face = i >= 0 ? faces[i] : null;
  return [face && `"${face}"`, `"${family}"`, "system-ui", "sans-serif"].filter(Boolean).join(", ");
}

/** Loads the pack's font files so each family is set in itself; the name each loaded under, by type row. */
function useFonts(pack: BrandPack | null): (string | null)[] {
  const [names, setNames] = useState<(string | null)[]>([]);
  useEffect(() => {
    if (!pack) return setNames([]);
    let live = true;
    void Promise.all(
      pack.type.map(async (t, i) => {
        if (!t.file || typeof FontFace === "undefined") return null;
        const name = `rushes-brand-${pack.slug}-${i}-${pack.rev}`;
        try {
          const face = new FontFace(name, `url(${packFileUrl(pack.slug, t.file)})`);
          document.fonts.add(await face.load());
          return name;
        } catch {
          return null;
        }
      }),
    ).then((n) => live && setNames(n));
    return () => { live = false; };
  }, [pack?.slug, pack?.rev]);
  return names;
}
