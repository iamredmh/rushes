// §46.6 from the desk: Make a brand pack, one question at a time. The brand's name, then (if the user has one) a folder
// with its logos, fonts and guidelines, chosen with the browser's own folder picker: the desk keeps only what Rushes
// recognises (the same rule as `rushes brand import`) and sends those files one by one. Nothing is made until the last
// step, so Cancel or Back leaves nothing behind. Rushes ships with no brand: every pack is one the user adds.
import { useEffect, useRef, useState } from "preact/hooks";
import { BRAND_DESK_FILE_MAX, BRAND_FOLDER_MAX_FILES, brandFileKind, brandPathReached, type BrandFileKind } from "../../../src/core/brand.js";
import { ApiError, api } from "../api.js";

export interface MadePack {
  slug: string;
  name: string;
}

interface Picked {
  folder: string;
  files: { rel: string; file: File; kind: BrandFileKind }[];
  tooBig: string[];
}

const why = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** "2 logos, 1 font and 1 guideline" for what was found or added. */
export function countWords(kinds: BrandFileKind[]): string {
  const n = (k: BrandFileKind) => kinds.filter((x) => x === k).length;
  const parts = [n("logo") && plural(n("logo"), "logo", "logos"), n("font") && plural(n("font"), "font", "fonts"), n("doc") && plural(n("doc"), "guideline", "guidelines")].filter(Boolean) as string[];
  return andList(parts);
}

/** The files of a chosen folder that Rushes takes, by their path inside it. */
export function pickFrom(list: ArrayLike<File>): Picked {
  const all = Array.from(list);
  const folder = (all[0] as File & { webkitRelativePath?: string })?.webkitRelativePath?.split("/")[0] ?? "";
  const files: Picked["files"] = [];
  const tooBig: string[] = [];
  for (const file of all.sort((a, b) => rel(a).localeCompare(rel(b)))) {
    const r = rel(file);
    const kind = brandFileKind(r);
    if (!kind || !brandPathReached(r)) continue;
    if (file.size > BRAND_DESK_FILE_MAX) tooBig.push(r);
    else if (files.length < BRAND_FOLDER_MAX_FILES) files.push({ rel: r, file, kind });
  }
  return { folder, files, tooBig };
}
// Inside the chosen folder: "Lumen/logos/mark.svg" is "logos/mark.svg".
const rel = (f: File) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split("/").slice(1).join("/") || f.name;

const base64 = (file: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });

/** forProject: made from a project's Brand page, which gives the new pack to that project. */
export function MakePack({ onMade, onCancel, toast, forProject = false }: { onMade(p: MadePack): void; onCancel(): void; toast(m: string, ms?: number): void; forProject?: boolean }) {
  const [step, setStep] = useState<"name" | "folder" | "making">("name");
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [done, setDone] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (step === "name") input.current?.focus();
  }, [step]);
  // The folder picker is the browser's own. webkitdirectory isn't in Preact's types, so it's set as the input is made,
  // before anything can open it.
  const folderRef = (el: HTMLInputElement | null) => {
    folderInput.current = el;
    el?.setAttribute("webkitdirectory", "");
  };

  const make = async (files: Picked["files"]) => {
    setStep("making");
    setDone(0);
    let pack: MadePack;
    try {
      pack = (await api.post<{ pack: MadePack }>("/api/brands", { name: name.trim() })).pack;
    } catch (e) {
      setErr(why(e, "Couldn't make the brand pack."));
      setStep("name");
      return;
    }
    const added: BrandFileKind[] = [];
    const failed: string[] = [];
    for (const f of files) {
      try {
        await api.post(`/api/brands/${encodeURIComponent(pack.slug)}/add`, { path: f.rel, data: await base64(f.file) });
        added.push(f.kind);
      } catch {
        failed.push(f.rel);
      }
      setDone((d) => d + 1);
    }
    const what = countWords(added);
    const left = failed.length ? ` ${plural(failed.length, "file", "files")} couldn't be added: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "…" : ""}.` : "";
    const made = `Made ${pack.name}${what ? ` with ${what}` : ""}`;
    const next = forProject ? " This project uses it now." : what ? "" : " Use it on a project and your agent can save its lower third, end card and rules to it.";
    toast(`${made}.${next}${left}`, 6000);
    onMade(pack);
  };

  if (step === "name")
    return (
      <section class="setcard linkstep makepack" aria-label="Make a brand pack">
        <h3>What's the brand called?</h3>
        <p class="sub">A brand you work with or represent. Its pack keeps its logos, fonts, guidelines and a style for each kind of film.</p>
        <input
          ref={input}
          class="input"
          value={name}
          maxLength={120}
          aria-label="Brand name"
          placeholder="Brand name"
          onInput={(e) => {
            setName((e.target as HTMLInputElement).value);
            setErr(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) setStep("folder");
          }}
        />
        {err && <p class="sub err" role="alert">{err}</p>}
        <div class="setactions">
          <button type="button" class="btn primary" disabled={!name.trim()} onClick={() => setStep("folder")}>
            Next
          </button>
          <button type="button" class="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </section>
    );

  if (step === "making") {
    const total = picked?.files.length ?? 0;
    return (
      <section class="setcard linkstep makepack" aria-label="Making the brand pack">
        <h3>Making {name.trim()}…</h3>
        {total > 0 && (
          <>
            <div class="linkbar" role="progressbar" aria-label="Adding files" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
              <i style={{ width: `${(done / total) * 100}%` }} />
            </div>
            <p class="sub">Adding {Math.min(done + 1, total)} of {total}</p>
          </>
        )}
      </section>
    );
  }

  const found = picked?.files ?? [];
  return (
    <section class="setcard linkstep makepack" aria-label="Add a brand folder">
      <h3>Have a folder with {name.trim()}'s logos, fonts or guidelines?</h3>
      <p class="sub">Rushes copies in logos (SVG or PNG with logo, mark or wordmark in the name), fonts, and Markdown or PDF guidelines. It reads nothing else, and the files stay on this computer.</p>
      <input
        ref={folderRef}
        type="file"
        multiple
        hidden
        aria-label="Brand folder"
        onChange={(e) => {
          const el = e.target as HTMLInputElement;
          if (el.files?.length) setPicked(pickFrom(el.files));
          el.value = "";
        }}
      />
      {picked && (
        <p class="sub" role="status">
          {found.length ? `Found ${countWords(found.map((f) => f.kind))} in ${picked.folder || "that folder"}.` : `Nothing Rushes takes in ${picked.folder || "that folder"}.`}
          {picked.tooBig.length > 0 &&
            ` Left out ${plural(picked.tooBig.length, "file", "files")} over ${BRAND_DESK_FILE_MAX / 1024 / 1024} MB (${picked.tooBig.slice(0, 2).join(", ")}${picked.tooBig.length > 2 ? "…" : ""}): add ${picked.tooBig.length === 1 ? "it" : "them"} with rushes brand import.`}
        </p>
      )}
      <div class="setactions">
        {found.length > 0 ? (
          <>
            <button type="button" class="btn primary" onClick={() => void make(found)}>
              Make {name.trim()}
            </button>
            <button type="button" class="btn ghost" onClick={() => folderInput.current?.click()}>
              Choose another folder
            </button>
          </>
        ) : (
          <>
            <button type="button" class="btn primary" onClick={() => folderInput.current?.click()}>
              Choose folder…
            </button>
            <button type="button" class="btn ghost" onClick={() => void make([])}>
              Start it empty
            </button>
          </>
        )}
        <button type="button" class="btn ghost" onClick={() => { setPicked(null); setStep("name"); }}>
          Back
        </button>
      </div>
    </section>
  );
}
