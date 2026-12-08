// §47.2: Plan › References. Films this one learns from, kept with the project: cards down the left with a drop zone at
// the foot (a file, or a pasted link), and for the selected one its player with the moments the user pinned, what Rushes
// measured (one row of figures and a strip of one frame a shot), and the agent's study, or a button that asks for one.
// References are for study only: nothing from them goes into the film, and the page says so.
import { useEffect, useRef, useState } from "preact/hooks";
import { PIN_TEXT_MAX, measuredLine, studyPrompt, studyingNow } from "../../../src/core/referenceText.js";
import { ApiError, api, projectId } from "../api.js";
import { clock, typing } from "../lib.js";
import type { Reference, Video } from "../types.js";
import { agentName } from "../agent.js";
import { AskAgent } from "./AskAgent.js";
import { Icon } from "./Icon.js";
import { useMenu } from "./desk/useMenu.js";

/** The server takes a file in pieces of this size or less (CHUNK_MAX_BYTES), base64 in JSON. */
const CHUNK = 8 * 1024 * 1024;
/** Shot frames the strip shows at most (the server keeps up to 120). */
const STRIP_MAX = 120;

/** A reference's file or one of its shot frames, as an <img> or <video> loads it. */
export function refUrl(id: string, tail: string): string {
  const pid = projectId();
  return `/api/references/${encodeURIComponent(id)}/${tail}${pid ? `?project=${pid}` : ""}`;
}

const why = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** A piece of a file as base64, without holding the whole file. */
function pieceBase64(blob: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => fail(reader.error ?? new Error("Couldn't read the file"));
    reader.readAsDataURL(blob);
  });
}

function cardState(r: Reference, sending: number | undefined): string {
  if (sending !== undefined) return `Adding… ${Math.round(sending * 100)}%`;
  if (r.upload) return "Not all here yet";
  if (r.measuring === "waiting" || r.measuring === "running") return "Measuring…";
  if (studyingNow(r)) return "Being studied…";
  return r.study ? "Studied" : "Not studied yet";
}

export function References({ refs, film, films, branded, toast }: { refs: Reference[]; film: Video | null; films: Video[]; branded: boolean; toast(m: string, ms?: number): void }) {
  const [sel, setSel] = useState<string | null>(refs[0]?.id ?? null);
  const [sending, setSending] = useState<Record<string, number>>({});
  const [link, setLink] = useState("");
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const r = refs.find((x) => x.id === sel) ?? refs[0] ?? null;

  // A reference removed (here or by the agent) leaves the first one selected. One just added isn't in the list until the
  // state arrives, so only a reference the page has already shown counts as removed.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (sel && !refs.some((x) => x.id === sel)) {
      if (seen.current.has(sel)) setSel(refs[0]?.id ?? null);
    } else if (!sel && refs[0]) setSel(refs[0].id);
    for (const x of refs) seen.current.add(x.id);
  }, [refs, sel]);

  const addFile = async (file: File) => {
    let id: string | null = null;
    try {
      const made = await api.post<{ ref: Reference; chunk: number }>("/api/references", { name: file.name, size: file.size });
      id = made.ref.id;
      setSel(id);
      const step = Math.min(CHUNK, made.chunk || CHUNK);
      for (let at = 0; at < file.size; at += step) {
        const data = await pieceBase64(file.slice(at, at + step));
        await api.post(`/api/references/${id}/bytes`, { offset: at, data });
        const done = Math.min(1, (at + step) / file.size);
        setSending((s) => ({ ...s, [id as string]: done }));
      }
    } catch (e) {
      toast(why(e, `Couldn't add ${file.name}`));
    } finally {
      if (id) setSending(({ [id as string]: _, ...rest }) => rest);
    }
  };
  const addFiles = (list: FileList | null) => {
    for (const f of Array.from(list ?? [])) void addFile(f);
  };
  const addLink = async () => {
    const text = link.trim();
    if (!text) return;
    try {
      const made = await api.post<{ ref: Reference }>("/api/references", { link: text });
      setLink("");
      setSel(made.ref.id);
    } catch (e) {
      toast(why(e, "Couldn't keep that link"));
    }
  };

  return (
    <div class="refs">
      <aside class="refcol" aria-label="References">
        <header class="refhd">
          <h2>References</h2>
          <span class="sub">{film ? `For ${film.name} and every film` : "For every film"}</span>
        </header>
        <ul class="reflist">
          {refs.map((x) => (
            <li key={x.id}>
              <button type="button" class={`refcard${x.id === r?.id ? " on" : ""}`} aria-current={x.id === r?.id ? "true" : undefined} onClick={() => setSel(x.id)}>
                <span class="rposter" aria-hidden="true">
                  {x.file && x.kind === "image" && !x.upload ? <img src={refUrl(x.id, "file")} alt="" loading="lazy" /> : x.file && x.measured?.shots.length && !x.upload ? <img src={refUrl(x.id, "shots/0")} alt="" loading="lazy" /> : <Icon name={x.kind === "link" ? "open" : x.kind === "image" ? "image" : "film"} />}
                </span>
                <span class="rmeta">
                  <span class="rtitle">{x.title}</span>
                  <span class="rline">
                    {x.measured?.duration ? `${clock(x.measured.duration)} · ` : ""}
                    <span class={x.study ? "ok" : ""}>{cardState(x, sending[x.id])}</span>
                  </span>
                  {x.link && <span class="rchip">{hostOf(x.link)}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div
          class={`refdrop${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            addFiles(e.dataTransfer?.files ?? null);
          }}
        >
          <button type="button" class="btn" onClick={() => fileInput.current?.click()}>
            <Icon name="new" />
            Add a video or image
          </button>
          <input ref={fileInput} type="file" accept="video/*,image/*" multiple hidden aria-label="Reference file" onChange={(e) => addFiles((e.target as HTMLInputElement).files)} />
          <span class="sub">or drop one here, or paste a link</span>
          <form
            class="reflink"
            onSubmit={(e) => {
              e.preventDefault();
              void addLink();
            }}
          >
            <input class="input" type="url" placeholder="https://" value={link} aria-label="Reference link" onInput={(e) => setLink((e.target as HTMLInputElement).value)} />
            <button type="submit" class="btn" disabled={!link.trim()}>
              Keep
            </button>
          </form>
        </div>
      </aside>

      {r ? (
        <RefMain key={r.id} r={r} film={film} films={films} branded={branded} sending={sending[r.id]} toast={toast} />
      ) : (
        <div class="refmain refempty">
          <h3>Films to learn from</h3>
          <p class="sub">Add a reference and pin the moments you like. Rushes measures its pace and loudness, and your agent writes a study of it that stays with the film.</p>
          <p class="refonly">References are for study only. Nothing from them goes into the film.</p>
        </div>
      )}
    </div>
  );
}

function hostOf(link: string): string {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return "link";
  }
}

function RefMain({ r, film, films, branded, sending, toast }: { r: Reference; film: Video | null; films: Video[]; branded: boolean; sending: number | undefined; toast(m: string, ms?: number): void }) {
  const player = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const pinRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const duration = r.measured?.duration ?? null;
  const playable = r.kind === "video" && !!r.file && !r.upload && sending === undefined;
  const base = `/api/references/${r.id}`;

  const addPin = async () => {
    const t = Math.round((player.current?.currentTime ?? 0) * 10) / 10;
    try {
      await api.post(`${base}/pins`, { t, text: "" });
      toast(`Pinned ${clock(t)}`);
    } catch (e) {
      toast(why(e, "Couldn't pin it"));
    }
  };
  const removePin = async (id: string) => {
    try {
      await api.del(`${base}/pins/${id}`);
    } catch (e) {
      toast(why(e, "Couldn't remove the pin"));
    }
  };

  // M pins the moment at the playhead (as M marks a note on a cut); Space plays and pauses.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (!playable) return;
      if (e.key.toLowerCase() === "m" && !e.shiftKey) {
        e.preventDefault();
        void addPin();
      } else if (e.key === " " && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        const v = player.current;
        if (v) void (v.paused ? v.play() : v.pause());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const seek = (t: number) => {
    const v = player.current;
    if (!v) return;
    v.currentTime = t;
    setNow(t);
  };
  const patch = async (b: Record<string, unknown>, done?: string) => {
    try {
      await api.patch(base, b);
      if (done) toast(done);
    } catch (e) {
      toast(why(e, "Couldn't change it"));
    }
  };
  const remove = async () => {
    try {
      await api.del(base);
      toast(`Removed ${r.title}`);
    } catch (e) {
      toast(why(e, "Couldn't remove it"));
    }
  };

  const shots = r.measured?.shots ?? [];
  const strip = shots.slice(0, STRIP_MAX);
  const figures = measuredLine(r.measured);
  const agent = agentName(null);
  const sameFilm = !!film && r.films.length === 1 && r.films[0] === film.id;
  const filmNames = r.films.map((id) => films.find((v) => v.id === id)?.name ?? id);

  return (
    <section class="refmain" aria-label={r.title}>
      <header class="refmhd">
        {renaming ? (
          <input
            class="refrename input"
            aria-label="Reference name"
            defaultValue={r.title}
            ref={(el) => el?.focus()}
            onBlur={(e) => {
              setRenaming(false);
              const v = (e.target as HTMLInputElement).value.trim();
              if (v && v !== r.title) void patch({ title: v });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRenaming(false);
            }}
          />
        ) : (
          <h3>{r.title}</h3>
        )}
        <span class="sub">
          {r.addedBy === "agent" ? `Added by ${agent}` : "Added by you"}
          {" · "}
          {r.films.length === 0 ? "every film" : filmNames.join(", ")}
        </span>
        {r.link && (
          <a class="rchip" href={r.link} target="_blank" rel="noopener noreferrer">
            {hostOf(r.link)}
          </a>
        )}
        <RefMenu
          film={film}
          sameFilm={sameFilm}
          onRename={() => setRenaming(true)}
          onFilms={() => void patch({ films: sameFilm || !film ? [] : [film.id] }, sameFilm || !film ? "Now for every film" : `Now only for ${film.name}`)}
          onRemove={() => void remove()}
        />
      </header>

      <div class="refplayer">
        {r.kind === "image" && r.file && !r.upload ? (
          <img src={refUrl(r.id, "file")} alt={r.title} />
        ) : playable ? (
          <video ref={player} src={refUrl(r.id, "file")} controls preload="metadata" onTimeUpdate={(e) => setNow((e.target as HTMLVideoElement).currentTime)} />
        ) : sending !== undefined || r.upload ? (
          <p class="sub">Adding the file… {sending !== undefined ? `${Math.round(sending * 100)}%` : ""}</p>
        ) : (
          <p class="sub">
            Only the link so far. Drop the file here too, or ask your agent to fetch it and add it with <code>rushes_add_reference</code>.
          </p>
        )}
      </div>

      {playable && (
        <div class="refpins" aria-label="Pins">
          <div class="pband" aria-hidden="true">
            {duration ? <span class="phead" style={{ left: `${Math.min(100, (now / duration) * 100)}%` }} /> : null}
            {r.pins.map((p) => (duration ? <span key={p.id} class="pmark" style={{ left: `${Math.min(100, (p.t / duration) * 100)}%` }} /> : null))}
          </div>
          {r.pins.length === 0 ? (
            <p class="sub">Press M to pin the moment at the playhead.</p>
          ) : (
            <ul class="plist">
              {r.pins.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    class="ptime"
                    ref={(el) => {
                      pinRefs.current[p.id] = el;
                    }}
                    aria-label={`Pin at ${clock(p.t)}. Backspace removes it`}
                    onClick={() => seek(p.t)}
                    onKeyDown={(e) => {
                      if (e.key === "Backspace" || e.key === "Delete") {
                        e.preventDefault();
                        e.stopPropagation();
                        void removePin(p.id);
                      }
                    }}
                  >
                    {clock(p.t)}
                  </button>
                  <input
                    class="ptext input"
                    aria-label={`Pin at ${clock(p.t)}, what it is`}
                    placeholder="A word or two"
                    maxLength={PIN_TEXT_MAX}
                    defaultValue={p.text}
                    onBlur={(e) => {
                      const v = (e.target as HTMLInputElement).value;
                      if (v !== p.text) void api.patch(`${base}/pins/${p.id}`, { text: v }).catch((err) => toast(why(err, "Couldn't save the pin")));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                  />
                  <button type="button" class="btn ghost icon" aria-label={`Remove the pin at ${clock(p.t)}`} onClick={() => void removePin(p.id)}>
                    <Icon name="x" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {r.kind !== "link" && (
        <div class="refmeasured">
          <h4>
            Measured <small>by Rushes</small>
          </h4>
          {r.measuring === "waiting" || r.measuring === "running" ? (
            <p class="sub">Measuring…</p>
          ) : r.measuring === "failed" ? (
            <p class="sub">Rushes couldn't measure this file.</p>
          ) : figures ? (
            <p class="figs">{figures}</p>
          ) : null}
          {playable && strip.length > 1 && (
            <div class="shotstrip" role="list" aria-label="One frame a shot">
              {strip.map((t, n) => (
                <button key={n} type="button" role="listitem" class="refshot" aria-label={`Shot ${n + 1}, at ${clock(t)}`} onClick={() => seek(t)}>
                  <img src={refUrl(r.id, `shots/${n}`)} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div class="refstudy">
        <h4>Study</h4>
        {/* §47.2: while the agent writes one, the page says so and offers no second request. */}
        {studyingNow(r) && (
          <p class="sub refstudying" role="status">
            <span class="dot" aria-hidden="true" />
            {`${agent.charAt(0).toUpperCase()}${agent.slice(1)} is writing ${r.study ? "a new study" : "a study"} of it now.`}
          </p>
        )}
        {r.study ? (
          <>
            <p class="sub">
              Written by {r.study.by === "agent" ? agent : "you"}
              {r.history.length ? ` · ${r.history.length} earlier ${r.history.length === 1 ? "study" : "studies"} kept` : ""}
            </p>
            <dl class="refsecs">
              {r.study.sections.map((s) => (
                <div key={s.head}>
                  <dt>{s.head}</dt>
                  <dd>{s.body}</dd>
                </div>
              ))}
            </dl>
            <div class="refask">
              {!studyingNow(r) && <AskAgent small quiet prompt={studyPrompt(r)} label={`a new study of ${r.title}`} video={film?.id ?? null} toast={toast} copyWords="Copy a Study again prompt" />}
              {branded && (
                <AskAgent
                  small
                  quiet
                  prompt={`Turn your study of the reference "${r.title}" (id ${r.id}) into parts of this project's brand style (§47.7): motion rules, rules, sound effects with their levels, and a lower third or end card if you build one. Offer each part with rushes_save_to_brand, one offer each, three at most at a time; I keep or decline them on the desk. Don't change the brand pack's files yourself.`}
                  label={`a style from ${r.title}`}
                  video={film?.id ?? null}
                  toast={toast}
                  copyWords="Copy a Save as style prompt"
                />
              )}
            </div>
          </>
        ) : (
          !studyingNow(r) && <>
            <p class="sub">
              {r.upload || sending !== undefined
                ? "Once the file is here, your agent can study it."
                : `${agent.charAt(0).toUpperCase()}${agent.slice(1)} reads the file, the figures above and one frame a shot, then writes what to take from it and what not to copy.${r.pins.length ? ` Your ${r.pins.length === 1 ? "pin goes" : `${r.pins.length} pins go`} with it.` : ""}`}
            </p>
            {!r.upload && sending === undefined && <AskAgent prompt={studyPrompt(r)} label={`a study of ${r.title}`} video={film?.id ?? null} toast={toast} copyWords="Copy the study prompt" />}
          </>
        )}
      </div>

      <p class="refonly">References are for study only. Nothing from them goes into the film.</p>
    </section>
  );
}

function RefMenu({ film, sameFilm, onRename, onFilms, onRemove }: { film: Video | null; sameFilm: boolean; onRename(): void; onFilms(): void; onRemove(): void }) {
  const items = [
    { k: "rename", label: "Rename", run: onRename },
    ...(film ? [{ k: "films", label: sameFilm ? "Use for every film" : `Use only for ${film.name}`, run: onFilms }] : []),
    { k: "remove", label: "Remove", run: onRemove },
  ];
  const menu = useMenu(items.length);
  return (
    <span class="mwrap refmore" ref={menu.wrap}>
      <button ref={menu.button} type="button" class="btn ghost icon" aria-label="More for this reference" aria-haspopup="menu" aria-expanded={menu.open} onClick={() => (menu.open ? menu.close(true) : menu.show(0))}>
        <Icon name="more" />
      </button>
      {menu.open && (
        <div class="dmenu" role="menu" aria-label="Reference" onKeyDown={menu.onKeyDown}>
          {items.map((it, i) => (
            <button
              key={it.k}
              ref={menu.row(i)}
              type="button"
              role="menuitem"
              tabIndex={-1}
              class="mi"
              onClick={() => {
                menu.close(true);
                it.run();
              }}
            >
              <span class="nm">{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
