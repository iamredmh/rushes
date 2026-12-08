// §45.2, §46.6, §46.7: Settings, from the gear in the top bar. Machine-wide choices, not this project's: Other computers
// (the Tailscale add-on, one question per step), and the brand packs on this computer, with kits (make one, import one
// after seeing every item, undo an import).
import { useEffect, useRef, useState } from "preact/hooks";
import { ApiError, api, projectId } from "../api.js";
import { Icon } from "./Icon.js";
import { MakePack } from "./MakePack.js";
import { FillAsk, FillReview } from "./BrandFill.js";
import type { BrandFill } from "../../../src/core/brand.js";

interface PackSummary {
  slug: string;
  name: string;
  styles: { slug: string; name: string }[];
  colours: { name: string; hex: string }[];
  type?: number;
  guidelines?: number;
  /** §46.6: the agent's proposal waits for this pack (absent from an older server). */
  fill?: boolean;
}
type Status = "new" | "same" | "update" | "clash";
type Choice = "add" | "replace" | "skip";
interface PlanItem {
  key: string;
  type: "pack" | "rule";
  name: string;
  status: Status;
  why: string;
  choice: Choice;
  theirs?: string[];
  yours?: string[];
}
interface KitPlan {
  digest: string;
  name: string;
  createdAt: string;
  items: PlanItem[];
  missingFonts: { pack: string; family: string }[];
}
interface HistoryChange {
  id: string;
  type: "pack" | "rule";
  label: string;
  action: "added" | "replaced";
  undone: boolean;
}
interface HistoryEntry {
  id: string;
  at: string;
  kit: string;
  changes: HistoryChange[];
}

const CHUNK = 8 * 1024 * 1024;
const STATUS_WORD: Record<Status, string> = { new: "New", same: "Same", update: "Update", clash: "Clash" };
const why = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function pieceBase64(blob: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => fail(reader.error ?? new Error("Couldn't read the file"));
    reader.readAsDataURL(blob);
  });
}

export type SettingsPage = "computers" | "brands";

export function Settings({ onClose, toast, hasRules }: { onClose(): void; toast(m: string, ms?: number): void; hasRules: boolean }) {
  const [page, setPage] = useState<SettingsPage>("computers");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div class="setshade" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="pop settings" role="dialog" aria-label="Settings" tabIndex={-1} ref={box}>
        <nav class="setnav" aria-label="Settings pages">
          <h3>Settings</h3>
          <p class="sub">For this computer, every project.</p>
          <button type="button" class={`setpage${page === "computers" ? " on" : ""}`} aria-current={page === "computers" ? "page" : undefined} onClick={() => setPage("computers")}>
            Other computers
          </button>
          <button type="button" class={`setpage${page === "brands" ? " on" : ""}`} aria-current={page === "brands" ? "page" : undefined} onClick={() => setPage("brands")}>
            Brand packs
          </button>
        </nav>
        <div class="setbody">
          <button class="btn ghost ib sm setclose" aria-label="Close" data-tip="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
          {page === "computers" && <OtherComputers toast={toast} onClose={onClose} />}
          {page === "brands" && <BrandPacks toast={toast} hasRules={hasRules} />}
        </div>
      </div>
    </div>
  );
}

// ---- §45.2: Other computers ----

interface LinkState {
  on: boolean;
  service: boolean;
  helper: "missing" | "fetching" | "ready" | "unsupported";
  progress: { bytes: number; total: number | null } | null;
  error: string | null;
  running: boolean;
  state: string | null;
  authURL: string | null;
  self: { host: string; dns?: string; login?: string; user?: string } | null;
  computer: { name: string; kind: string };
}
interface LinkedComputer {
  id: string;
  name: string;
  kind: "laptop" | "desktop" | "unknown";
  online: boolean;
  lastSeen: string | null;
  desks: unknown[];
}

const MB = (n: number) => Math.max(1, Math.round(n / 1_000_000));
const thisMac = () => (/Mac/.test(navigator.platform) ? "Mac" : "computer");

function OtherComputers({ toast, onClose }: { toast(m: string, ms?: number): void; onClose(): void }) {
  const [st, setSt] = useState<LinkState | null>(null);
  const [computers, setComputers] = useState<LinkedComputer[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const linked = !!st?.on && st.state === "Running";
  const load = () => api.get<LinkState>("/api/link").then(setSt, (e) => setErr(why(e, "Couldn't read Other computers.")));
  useEffect(() => void load(), []);
  // Until it's linked (fetching, starting, waiting for the sign-in in the browser) it's asked again every second, so
  // each step moves on by itself.
  useEffect(() => {
    if (!st?.on || linked || st.error) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [st?.on, linked, st?.error]);
  const loadComputers = () => api.get<{ computers?: LinkedComputer[] }>("/api/desks").then((r) => setComputers(r.computers ?? []), () => setComputers([]));
  useEffect(() => {
    if (linked) void loadComputers();
  }, [linked]);
  const act = async (what: string, path: string, body: unknown = {}, done?: string) => {
    setBusy(what);
    setErr(null);
    try {
      setSt(await api.post<LinkState>(path, body));
      if (done) toast(done);
    } catch (e) {
      setErr(why(e, "That didn't work. Try again."));
    } finally {
      setBusy(null);
    }
  };
  const mac = thisMac();
  const forget = async (c: LinkedComputer) => {
    setBusy(`forget-${c.id}`);
    try {
      await api.post(`/api/link/forget/${encodeURIComponent(c.id)}`);
      toast(`Forgot ${c.name}`);
      await loadComputers();
    } catch (e) {
      setErr(why(e, `Couldn't forget ${c.name}.`));
    } finally {
      setBusy(null);
    }
  };

  let step;
  if (!st) step = <p class="sub">Looking…</p>;
  else if (st.helper === "unsupported") step = <p class="sub">Rushes has no link helper for this {mac} yet.</p>;
  else if (!st.on)
    step = (
      <section class="setcard linkstep" aria-label="Turn on">
        <h3>Link this {mac} with your other computers?</h3>
        <p class="sub">
          Open a project on your Mac mini from your MacBook, and Send to AI runs on the computer that has the files. Uses your own Tailscale account.
        </p>
        <div class="setactions">
          <button type="button" class="btn primary" disabled={busy !== null} onClick={() => void act("on", "/api/link/on")}>
            Turn on
          </button>
          <button type="button" class="btn ghost" onClick={onClose}>
            Not now
          </button>
        </div>
      </section>
    );
  else if (st.error)
    step = (
      <section class="setcard linkstep" aria-label="Couldn't get the link helper">
        <h3>{st.error}</h3>
        <div class="setactions">
          <button type="button" class="btn primary" disabled={busy !== null} onClick={() => void act("on", "/api/link/on")}>
            Try again
          </button>
          <button type="button" class="btn ghost" disabled={busy !== null} onClick={() => void act("off", "/api/link/off")}>
            Turn off
          </button>
        </div>
      </section>
    );
  else if (st.helper === "fetching" || st.helper === "missing" || !st.running) {
    const p = st.progress;
    step = (
      <section class="setcard linkstep" aria-label="Getting the link helper">
        <h3>{st.helper === "ready" ? "Starting the link helper…" : `Getting the link helper…${p?.total ? ` ${MB(p.total)} MB` : ""}`}</h3>
        {st.helper !== "ready" && (
          <div class="linkbar" role="progressbar" aria-label="Getting the link helper" aria-valuemin={0} aria-valuemax={p?.total ?? 100} aria-valuenow={p?.bytes ?? 0}>
            <i style={{ width: p?.total ? `${Math.min(100, (p.bytes / p.total) * 100)}%` : "8%" }} />
          </div>
        )}
        <p class="sub">Only this once. It's kept in this {mac}'s cache, not in any project.</p>
      </section>
    );
  } else if (!linked)
    step = (
      <section class="setcard linkstep" aria-label="Sign in to Tailscale">
        <h3>{st.state === "NeedsLogin" ? "Sign in to Tailscale" : st.state === "NeedsMachineAuth" ? "Approve this computer in Tailscale" : "Waiting for Tailscale…"}</h3>
        <p class="sub">
          {st.state === "NeedsMachineAuth"
            ? "Your Tailscale account asks for new computers to be approved in its admin console. This step moves on by itself once it is."
            : "Sign in with the account your other computers use. This step moves on by itself once you have."}
        </p>
        <div class="setactions">
          <button type="button" class="btn primary" disabled={!st.authURL} onClick={() => st.authURL && window.open(st.authURL, "_blank", "noopener")}>
            Open sign-in
          </button>
          <button type="button" class="btn ghost" disabled={busy !== null} onClick={() => void act("off", "/api/link/off")}>
            Turn off
          </button>
        </div>
      </section>
    );
  else
    step = (
      <>
        <section class="setcard linkstep" aria-label="Linked">
          <h3>
            Linked as <b>{st.self?.host}</b>
          </h3>
          {st.self?.login && <p class="sub">Tailscale account: {st.self.login}</p>}
          <label class="setcheck">
            <input
              type="checkbox"
              checked={st.service}
              disabled={busy !== null}
              onChange={(e) => void act("service", "/api/link/service", { on: (e.target as HTMLInputElement).checked }, (e.target as HTMLInputElement).checked ? "The link helper now starts at login" : "The link helper no longer starts at login")}
            />
            <span>
              Keep it running at login
              <small>So your other computers can start desks here while you're away. macOS may ask once to let it reach your Documents folder: say yes.</small>
            </span>
          </label>
        </section>
        <section class="setcard" aria-label="Your other computers">
          <h3>Your other computers</h3>
          {computers === null ? (
            <p class="sub">Looking…</p>
          ) : computers.length === 0 ? (
            <p class="sub">None yet. Turn on Other computers in Rushes on another computer, signed in to the same Tailscale account.</p>
          ) : (
            <ul class="linkcomps">
              {computers.map((c) => (
                <li key={c.id}>
                  <Icon name={c.kind === "laptop" ? "laptop" : "desktop"} />
                  <b dir="auto">{c.name}</b>
                  <span class={`sub${c.online ? " on" : ""}`}>{c.online ? "Online" : c.lastSeen ? `Last seen ${new Date(c.lastSeen).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "Offline"}</span>
                  <span class="sub">{c.desks.length} {c.desks.length === 1 ? "project" : "projects"}</span>
                  <button type="button" class="btn ghost sm" disabled={busy !== null} aria-label={`Forget ${c.name}`} onClick={() => void forget(c)}>
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p class="sub">They're in the Desks menu too: click the project's name at the top left.</p>
        </section>
        <div class="setactions">
          <button type="button" class="btn" disabled={busy !== null} onClick={() => void act("off", "/api/link/off", {}, `Signed this ${mac} out of Tailscale`)}>
            Turn off
          </button>
          <button type="button" class="btn ghost" disabled={busy !== null} onClick={() => void act("remove", "/api/link/remove", {}, "Removed the link helper")}>
            Remove helper
          </button>
        </div>
      </>
    );

  return (
    <div class="setsec">
      <h2>Other computers</h2>
      {err && <p class="sub err" role="alert">{err}</p>}
      {step}
    </div>
  );
}

function BrandPacks({ toast, hasRules }: { toast(m: string, ms?: number): void; hasRules: boolean }) {
  const [packs, setPacks] = useState<PackSummary[] | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [making, setMaking] = useState(false);
  // §46.6: the pack being filled in, and the proposals read for review.
  const [filling, setFilling] = useState<string | null>(null);
  const [fills, setFills] = useState<Record<string, BrandFill | null>>({});
  const review = async (slug: string) => {
    if (filling === slug && fills[slug]) return setFilling(null);
    const r = await api.get<{ fill: BrandFill | null }>(`/api/brands/${encodeURIComponent(slug)}/fill`).catch(() => ({ fill: null }));
    setFills((f) => ({ ...f, [slug]: r.fill }));
    setFilling(slug);
  };
  // While the ask is open, look for the agent's proposal so it shows here when it arrives.
  useEffect(() => {
    if (!filling || fills[filling]) return;
    const t = setInterval(() => {
      api.get<{ fill: BrandFill | null }>(`/api/brands/${encodeURIComponent(filling)}/fill`).then((r) => {
        if (r.fill) {
          setFills((f) => ({ ...f, [filling]: r.fill }));
          load();
        }
      }, () => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [filling, fills]);
  const load = () => {
    api.get<{ packs: PackSummary[] }>("/api/brands").then((r) => setPacks(r.packs)).catch(() => setPacks([]));
    api.get<{ history: HistoryEntry[] }>("/api/kits/history").then((r) => setHistory(r.history)).catch(() => setHistory([]));
  };
  useEffect(load, []);
  return (
    <div class="setsec">
      <h2>Brand packs</h2>
      <p class="sub">Each brand's colours, type, logos and guidelines, with a style for each kind of film. A project uses one; Assets › Brand shows it.</p>
      {packs === null ? (
        <p class="sub">Looking…</p>
      ) : packs.length === 0 ? (
        <p class="sub">None on this computer yet. Make one for a brand you work with or represent, or import a kit below.</p>
      ) : (
        <ul class="setpacks">
          {packs.map((p) => (
            <li key={p.slug}>
              <div class="setpackrow">
                <span class="sw">{p.colours.slice(0, 5).map((c) => <i key={c.hex} style={{ background: c.hex }} />)}</span>
                <b>{p.name}</b>
                <span class="sub">{p.styles.map((s) => s.name).join(" · ") || "No styles yet"}</span>
                <span class="grow" />
                {p.fill ? (
                  <button type="button" class="btn" aria-expanded={filling === p.slug} onClick={() => void review(p.slug)}>Review proposal</button>
                ) : (
                  <button type="button" class="btn ghost" aria-expanded={filling === p.slug} onClick={() => setFilling(filling === p.slug ? null : p.slug)}>Fill it in</button>
                )}
              </div>
              {filling === p.slug && (fills[p.slug] ? (
                <FillReview key={fills[p.slug]!.at} pack={p} fill={fills[p.slug]!} toast={toast} onDone={() => { setFilling(null); setFills((f) => ({ ...f, [p.slug]: null })); load(); }} />
              ) : (
                <FillAsk pack={{ slug: p.slug, name: p.name, guidelines: p.guidelines ?? 0 }} toast={toast} />
              ))}
            </li>
          ))}
        </ul>
      )}
      {making ? (
        <MakePack toast={toast} onCancel={() => setMaking(false)} onMade={() => { setMaking(false); load(); }} />
      ) : (
        <button type="button" class={`btn bmake${packs?.length === 0 ? " primary" : ""}`} onClick={() => setMaking(true)}>
          Make a brand pack
        </button>
      )}
      <MakeKit packs={packs ?? []} hasRules={hasRules} toast={toast} />
      <ImportKit toast={toast} onDone={load} />
      <History history={history} toast={toast} onDone={load} />
    </div>
  );
}

function MakeKit({ packs, hasRules, toast }: { packs: PackSummary[]; hasRules: boolean; toast(m: string, ms?: number): void }) {
  const [name, setName] = useState("My kit");
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [rules, setRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosen = packs.filter((p) => picked[p.slug]).map((p) => p.slug);
  const make = async () => {
    setBusy(true);
    try {
      const id = projectId();
      const res = await fetch("/api/kits/make", { method: "POST", headers: { "content-type": "application/json", ...(id ? { "x-rushes-project": id } : {}) }, body: JSON.stringify({ name, packs: chosen, rules }) });
      if (!res.ok) throw new ApiError(res.status, "error", ((await res.json().catch(() => ({}))) as { message?: string }).message ?? "Couldn't make the kit");
      const file = res.headers.get("x-rushes-kit-file") ?? "kit.rushes-kit";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = file;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(`Saved ${file} to your downloads`);
    } catch (e) {
      toast(why(e, "Couldn't make the kit"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="setcard" aria-label="Make a kit">
      <h3>Make a kit</h3>
      <p class="sub">One file to back up or share how you work. No permissions, sign-ins or agent settings go in it.</p>
      <label class="setrow">
        <span>Name</span>
        <input class="input" value={name} aria-label="Kit name" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </label>
      <div class="setchecks">
        {packs.map((p) => (
          <label key={p.slug}>
            <input type="checkbox" checked={!!picked[p.slug]} onChange={(e) => setPicked((x) => ({ ...x, [p.slug]: (e.target as HTMLInputElement).checked }))} />
            {p.name}
          </label>
        ))}
        {hasRules && (
          <label>
            <input type="checkbox" checked={rules} onChange={(e) => setRules((e.target as HTMLInputElement).checked)} />
            This project's house rules
          </label>
        )}
      </div>
      <button type="button" class="btn primary" disabled={busy || !name.trim() || (!chosen.length && !rules)} onClick={() => void make()}>
        <Icon name="download" />
        Make kit
      </button>
    </section>
  );
}

function ImportKit({ toast, onDone }: { toast(m: string, ms?: number): void; onDone(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const [kit, setKit] = useState<{ id: string; plan: KitPlan } | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const open = async (file: File) => {
    setBusy("Reading the kit…");
    try {
      const up = await api.post<{ id: string; chunk: number }>("/api/kits/incoming", { size: file.size });
      for (let at = 0; at < file.size; at += Math.min(CHUNK, up.chunk || CHUNK)) {
        await api.post(`/api/kits/incoming/${up.id}/bytes`, { offset: at, data: await pieceBase64(file.slice(at, at + Math.min(CHUNK, up.chunk || CHUNK))) });
      }
      const { plan } = await api.post<{ plan: KitPlan }>("/api/kits/plan", { id: up.id });
      setKit({ id: up.id, plan });
      setChoices(Object.fromEntries(plan.items.map((i) => [i.key, i.choice])));
    } catch (e) {
      toast(why(e, "Couldn't read that kit"));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };
  const doImport = async () => {
    if (!kit) return;
    setBusy("Importing…");
    try {
      const r = await api.post<{ entry: { changes: unknown[] } }>("/api/kits/import", { id: kit.id, digest: kit.plan.digest, choices });
      const n = r.entry.changes.length;
      toast(n ? `Imported ${n} ${n === 1 ? "change" : "changes"}. Undo is in Import history.` : "Nothing imported");
      setKit(null);
      onDone();
    } catch (e) {
      toast(why(e, "Couldn't import the kit"));
    } finally {
      setBusy(null);
    }
  };
  const options = (i: PlanItem): Choice[] => (i.type === "rule" ? ["add", "skip"] : i.status === "new" ? ["add", "skip"] : ["add", "replace", "skip"]);
  const word: Record<Choice, string> = { add: "Add", replace: "Replace", skip: "Skip" };
  return (
    <section class="setcard" aria-label="Import a kit">
      <h3>Import a kit</h3>
      {!kit ? (
        <>
          <p class="sub">You see every item, and choose for each, before anything changes.</p>
          <button type="button" class="btn" disabled={!!busy} onClick={() => input.current?.click()}>
            <Icon name="open" />
            {busy ?? "Choose a kit…"}
          </button>
          <input ref={input} type="file" accept=".rushes-kit,application/zip" hidden aria-label="Kit file" onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void open(f); }} />
        </>
      ) : (
        <>
          <p class="sub">
            <b>{kit.plan.name}</b>, made {kit.plan.createdAt.slice(0, 10)}. Add puts a pack beside yours; Replace swaps yours for theirs (you can undo it).
          </p>
          <ul class="kititems">
            {kit.plan.items.map((i) => (
              <li key={i.key} class={`kititem k-${i.status}`}>
                <div class="kithd">
                  <span class={`kitst ${i.status}`}>{STATUS_WORD[i.status]}</span>
                  <span class="kitname">{i.type === "rule" ? `House rule: ${i.name}` : i.name}</span>
                  <span class="grow" />
                  <div class="seg" role="group" aria-label={`${i.name}: what to do`}>
                    {options(i).map((c) => (
                      <button type="button" key={c} aria-pressed={choices[i.key] === c} onClick={() => setChoices((x) => ({ ...x, [i.key]: c }))}>
                        {word[c]}
                      </button>
                    ))}
                  </div>
                </div>
                <p class="sub">{i.why}</p>
                {i.yours && i.theirs && (i.status === "clash" || i.status === "update") && (
                  <div class="kitdiff">
                    <div>
                      <h5>Yours</h5>
                      <ul>{i.yours.map((l, n) => <li key={n} class={i.theirs!.includes(l) ? "" : "chg"}>{l}</li>)}</ul>
                    </div>
                    <div>
                      <h5>Theirs</h5>
                      <ul>{i.theirs.map((l, n) => <li key={n} class={i.yours!.includes(l) ? "" : "chg"}>{l}</li>)}</ul>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {kit.plan.missingFonts.length > 0 && <p class="sub">Install these fonts yourself (kits don't carry them): {kit.plan.missingFonts.map((f) => `${f.family} (${f.pack})`).join(", ")}.</p>}
          <div class="setactions">
            <button type="button" class="btn primary" disabled={!!busy} onClick={() => void doImport()}>
              {busy ?? "Import"}
            </button>
            <button type="button" class="btn ghost" disabled={!!busy} onClick={() => setKit(null)}>
              Cancel
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function History({ history, toast, onDone }: { history: HistoryEntry[]; toast(m: string, ms?: number): void; onDone(): void }) {
  if (!history.length) return null;
  const undo = async (id: string) => {
    try {
      const r = await api.post<{ undone: string[]; refused: { id: string; why: string }[] }>("/api/kits/undo", { items: [id] });
      toast(r.undone.length ? "Undone" : (r.refused[0]?.why ?? "Couldn't undo it"));
      onDone();
    } catch (e) {
      toast(why(e, "Couldn't undo it"));
    }
  };
  return (
    <section class="setcard" aria-label="Import history">
      <h3>Import history</h3>
      <ul class="kithist">
        {history.map((h) => (
          <li key={h.id}>
            <div class="sub">
              {h.kit} · {new Date(h.at).toLocaleString()}
            </div>
            <ul>
              {h.changes.map((c) => (
                <li key={c.id}>
                  <span>
                    {c.action === "replaced" ? "Replaced" : "Added"} {c.type === "rule" ? `house rule "${c.label}"` : c.label}
                  </span>
                  {c.undone ? <span class="sub">Undone</span> : (
                    <button type="button" class="btn ghost sm" aria-label={`Undo ${c.label}`} onClick={() => void undo(c.id)}>
                      <Icon name="undo" />
                      Undo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
