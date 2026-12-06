// §45.2, §46.6, §46.7: Settings, from the gear in the top bar. Machine-wide choices, not this project's: the brand packs on
// this computer, with kits (make one, import one after seeing every item, undo an import). Other computers (§45) joins it.
import { useEffect, useRef, useState } from "preact/hooks";
import { ApiError, api, projectId } from "../api.js";
import { Icon } from "./Icon.js";

interface PackSummary {
  slug: string;
  name: string;
  styles: { slug: string; name: string }[];
  colours: { name: string; hex: string }[];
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

export type SettingsPage = "brands";

export function Settings({ onClose, toast, hasRules }: { onClose(): void; toast(m: string, ms?: number): void; hasRules: boolean }) {
  const [page, setPage] = useState<SettingsPage>("brands");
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
          <button type="button" class={`setpage${page === "brands" ? " on" : ""}`} aria-current={page === "brands" ? "page" : undefined} onClick={() => setPage("brands")}>
            Brand packs
          </button>
        </nav>
        <div class="setbody">
          <button class="btn ghost ib sm setclose" aria-label="Close" data-tip="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
          {page === "brands" && <BrandPacks toast={toast} hasRules={hasRules} />}
        </div>
      </div>
    </div>
  );
}

function BrandPacks({ toast, hasRules }: { toast(m: string, ms?: number): void; hasRules: boolean }) {
  const [packs, setPacks] = useState<PackSummary[] | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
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
        <p class="sub">
          None on this computer yet. Make one from a brand folder with <code>rushes brand import &lt;folder&gt;</code>, or import a kit below.
        </p>
      ) : (
        <ul class="setpacks">
          {packs.map((p) => (
            <li key={p.slug}>
              <span class="sw">{p.colours.slice(0, 5).map((c) => <i key={c.hex} style={{ background: c.hex }} />)}</span>
              <b>{p.name}</b>
              <span class="sub">{p.styles.map((s) => s.name).join(" · ") || "No styles yet"}</span>
            </li>
          ))}
        </ul>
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
