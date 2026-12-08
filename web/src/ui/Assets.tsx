import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BrandPage } from "./Brand.js";
import { localStore, recall, remember } from "../changelog.js";
import { api, mediaUrl } from "../api.js";
import { claim, release } from "../audio/bus.js";
import {
  FOLDERS, filmFilterOn, type FolderDef, type FolderId, folderItems, foundChip, foundTotal, groupByFilm, isPreviewable, PREVIEW_FOLDER_IDS,
} from "../lib.js";
import { safeMarkdownHtml } from "../markdown.js";
import { SOUND_STAGE, SOUND_TAB, soundFilm, soundInUse, soundReview } from "../assetStatus.js";
import type { JumpTarget } from "../changelog.js";
import type { Asset, FoundKind, Note, State, Video } from "../types.js";
import {
  AssetRow, AudioRow, type CutLinks, Lightbox, PosterTile, PreviewRow, ProxyRow, ShotTile,
} from "./AssetViews.js";
import { Found } from "./Found.js";
import { Icon } from "./Icon.js";

/**
 * A request to open Assets › Found, optionally filtered to one kind (the header chip; Task 6's
 * locked-tab links). `n` counts requests, so asking twice still lands. A request is used once:
 * `pending` goes false as Assets acts on it, so a later plain visit to Assets opens where it
 * always did, with no kind held over.
 */
export interface FoundRequest {
  n: number;
  kind?: FoundKind;
  pending: boolean;
}

export interface AssetsProps {
  assets: Asset[];
  /** To resolve a cut's film name and version note. */
  videos: Video[];
  /** §20.5: the project and what has been found in its folder, for the Found folder at the top of the sidebar. */
  state: State;
  /** §31.5: the film in the top bar. With several films, every folder opens on it ("All films" stays a choice). */
  film?: string | null;
  /** Opens on Found while `pending`, and again whenever `n` changes. */
  foundRequest: FoundRequest;
  /** Told once Assets has acted on a request, so it is not acted on again. */
  onFoundRequestUsed(): void;
  /** Reports what the server had found while Found was open (see Found's `onSeen`). */
  onFoundSeen(signature: string): void;
  /** §46.3: open on Brand (the toast's Change when the agent set the brand); told once it has. */
  brandRequest?: boolean;
  onBrandRequestUsed?(): void;
  /** Every film's notes (`state` holds only the film on screen's): a cut card's chip and what it was made from. */
  notes: readonly Note[];
  /** Red, 4 Dec 2026: Open in Review on a cut, Open in Voice / Music / Effects on a take. */
  onOpen(to: JumpTarget): void;
  toast(message: string, ms?: number): void;
  /** Called after an action (Export notes) writes a file the server's own change events won't
   *  otherwise announce quickly -- the same pattern Picture.tsx uses after a grab. */
  onChanged(): void;
}

type Sort = "newest" | "oldest" | "name";
type View = "grid" | "list";

// §46.5: Brand is the first folder, above Found: the project's brand pack and style.
type SelectedId = FolderId | "found" | "brand";
const AUDIO_FOLDERS = new Set<FolderId>(["voiceover", "music", "sfx"]);
const GRID_POSTER_FOLDERS = new Set<FolderId>(["cut", "delivery"]);
const MAX_PREVIEW_BYTES = 1024 * 1024;

function viewKey(id: FolderId): string {
  return `rushes.assets.view.${id}`;
}

/** The remembered grid/list choice for a folder (§16.1), wrapped in try/catch: a browser with
 *  localStorage disabled, or a private window that throws on read, must never break the tab. */
function loadView(id: FolderId): View | null {
  const v = recall(localStore(), viewKey(id));
  return v === "grid" || v === "list" ? v : null;
}

const saveView = (id: FolderId, view: View): void => remember(localStore(), viewKey(id), view);

/** The view a folder should render in: always "list" for a folder with no grid toggle (I5),
 *  whatever an older, stale localStorage value might still say -- otherwise the remembered
 *  choice, or the folder's own default. */
function viewFor(folder: FolderDef | null): View {
  if (!folder) return "grid";
  if (!folder.gridToggle) return "list";
  return loadView(folder.id) ?? folder.view;
}

/** Fetches a previewable file's text via mediaUrl(), capped at 1 MB: reads the response stream
 *  and stops (cancelling it) once the cap is reached, rather than buffering the whole file only
 *  to throw most of it away. */
async function fetchPreview(path: string): Promise<{ text: string; truncated: boolean }> {
  const res = await fetch(mediaUrl(path));
  if (!res.ok) throw new Error(`Couldn't load ${path}`);
  if (!res.body) return { text: await res.text(), truncated: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_PREVIEW_BYTES) {
      const allowed = value.byteLength - (bytes - MAX_PREVIEW_BYTES);
      if (allowed > 0) text += decoder.decode(value.subarray(0, allowed), { stream: true });
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  // Flushes the decoder: with { stream: true } throughout, a multi-byte character split across
  // the last two chunks (or across the 1 MB cut itself) stays buffered inside the decoder and
  // would otherwise just vanish from the end of the text instead of decoding correctly.
  text += decoder.decode();
  return { text, truncated };
}

/** The Assets library (§16): a folder sidebar, search/sort/film/grid-list controls, and a
 *  folder-specific view -- thumbnail grids, poster-frame grids, inline-audio lists or
 *  list+preview splits -- over every registered or auto-discovered project file. */
export function Assets({ assets, videos, state, film: selectedFilm = null, foundRequest, onFoundRequestUsed, onFoundSeen, brandRequest = false, onBrandRequestUsed, notes, onOpen, toast, onChanged }: AssetsProps) {
  // §31.5: the film a folder opens on: the selected one, with several films; with one, every file (as it always was).
  const defaultFilm = videos.length > 1 ? selectedFilm : null;
  const visibleFolders = useMemo(
    () => FOLDERS.filter((f) => f.id === "export" || assets.some((a) => f.kinds.includes(a.kind))),
    [assets],
  );
  // Lazily seeded from the very first render's folders, so the first paint already shows the
  // right folder instead of a one-frame flash of "nothing selected" while an effect catches up.
  // Found (§20.5) is always there, first after Brand (§46.5): it is what opens when asked for, and when
  // nothing else is in Assets yet.
  // The folder a first look opens on: the first real one, else Found when it has something (Exports is
  // always listed, so it can't count), else whatever is first.
  const firstFolder = visibleFolders.find((f) => f.id !== "export")?.id;
  const foundHasSomething = foundChip(state.found) !== null;
  const [selectedId, setSelectedId] = useState<SelectedId | null>(() =>
    brandRequest ? "brand" : foundRequest.pending ? "found" : (firstFolder ?? (foundHasSomething ? "found" : (visibleFolders[0]?.id ?? "found"))),
  );
  // Whether selectedId was ever set by an explicit sidebar pick (click or arrow key), as opposed
  // to the default-following effect below. Until it has, the default must keep following
  // the first folder even as the list grows -- e.g. a screenshot grabbed just before switching
  // to Assets often isn't in `assets` yet on this component's first render (Picture's onChanged()
  // after a grab is fire-and-forget, racing the keypress that opens this tab), so Cuts can be the
  // only folder visible for a beat before Screenshots (which sorts first) joins it. Without this,
  // the effect below would see its previously-picked "cut" is still present and never promote
  // Screenshots to the front, leaving the folder stuck on the wrong one for the rest of the visit.
  const pickedByHand = useRef(foundRequest.pending || brandRequest);
  useEffect(() => {
    if (!brandRequest) return;
    pickedByHand.current = true;
    setSelectedId("brand");
    onBrandRequestUsed?.();
  }, [brandRequest]);
  useEffect(() => {
    // Found is never moved off: bringing files in adds folders (Voiceover, say) mid-visit, and it
    // must not whisk you away from the list you are working through.
    if (selectedId === "found" || selectedId === "brand") return;
    const valid = !!selectedId && visibleFolders.some((f) => f.id === selectedId);
    if (pickedByHand.current && valid) return;
    const next = firstFolder ?? (valid ? selectedId : (visibleFolders[0]?.id ?? "found"));
    if (next !== selectedId) setSelectedId(next);
  }, [visibleFolders, selectedId]);
  // Found's own view: remounted (a new key) with the kind a request asked for, which only that request sets.
  const [foundView, setFoundView] = useState<{ key: number; kind?: FoundKind }>(() => ({ key: 0, kind: foundRequest.pending ? foundRequest.kind : undefined }));
  const selectFolder = (id: SelectedId) => {
    pickedByHand.current = true;
    setSelectedId(id);
  };
  // The chip, or a locked tab's Review button, asked for Found: go there, whatever is open, and
  // say it has been done. (A request already waiting when this opens has set the folder above.)
  const handled = useRef(foundRequest.pending ? foundRequest.n : -1);
  useEffect(() => {
    if (!foundRequest.pending) return;
    if (handled.current !== foundRequest.n) {
      handled.current = foundRequest.n;
      selectFolder("found");
      setFoundView((v) => ({ key: v.key + 1, kind: foundRequest.kind }));
    }
    onFoundRequestUsed();
  }, [foundRequest.n, foundRequest.pending]);
  const isFound = selectedId === "found";
  const folder: FolderDef | null = isFound ? null : (visibleFolders.find((f) => f.id === selectedId) ?? null);

  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const [film, setFilm] = useState<string | null>(defaultFilm);
  // A switch of film in the top bar takes Assets with it.
  const lastDefault = useRef(defaultFilm);
  if (lastDefault.current !== defaultFilm) {
    lastDefault.current = defaultFilm;
    setFilm(defaultFilm);
  }
  // Lazily seeded the same way selectedId is above, so the first paint already shows the right
  // view instead of a flash of the "grid" fallback while an effect catches up.
  const [view, setView] = useState<View>(() => viewFor(folder));

  // A new folder gets a clean search/film/sort and its own remembered (or default) view -- a
  // search typed into Scripts & docs must never silently narrow Music too. This runs during
  // render (the "adjust state while rendering" pattern: react.dev/learn/you-might-not-need-an-effect),
  // not in a useEffect: an effect's flush is deferred past the next paint, and a keystroke landing
  // in that gap -- easy right after opening Assets, since a screenshot grabbed a beat earlier can
  // still be arriving and only then promoting Screenshots to front (see pickedByHand above) --
  // would have its setQuery("hero") silently overwritten by this reset's setQuery(""), because an
  // effect-based reset has no way to know query also changed in the meantime. Doing the reset
  // synchronously here means both updates land in the same commit, in call order, so nothing from
  // outside this render can land in between.
  const lastFolderId = useRef<FolderId | null>(folder?.id ?? null);
  if (folder && folder.id !== lastFolderId.current) {
    lastFolderId.current = folder.id;
    setQuery("");
    setFilm(defaultFilm);
    setSort("newest");
    setView(viewFor(folder));
  }

  const items = useMemo(
    () => (folder ? folderItems(assets, folder, { query, sort, film: folder && filmFilterOn(folder, videos.length) ? film : null, videos }) : []),
    [assets, folder, query, sort, film, videos],
  );

  const changeView = (v: View) => {
    if (!folder || !folder.gridToggle) return;
    setView(v);
    saveView(folder.id, v);
  };

  // ---- the lightbox, for Screenshots/Images tiles ----
  const [lightbox, setLightbox] = useState<Asset | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Focus returns to the thumbnail that opened it. That's the clicked button itself, not
  // document.activeElement: Safari never focuses a button on click, so activeElement is <body>.
  const openLightbox = (a: Asset, from: HTMLElement) => {
    opener.current = from;
    setLightbox(a);
  };
  const closeLightbox = () => {
    setLightbox(null);
    opener.current?.focus();
  };

  // ---- inline audio: one shared <audio>, owned here (§16.1) ----
  const audioRef = useRef<HTMLAudioElement>(null);
  const [audioState, setAudioState] = useState<{ path: string | null; paused: boolean }>({ path: null, paused: true });
  // This player's identity on the one-player bus: it and an audio tab never play together.
  const busOwner = useRef({});
  const stopAudio = () => {
    audioRef.current?.pause();
    release(busOwner.current);
    setAudioState({ path: null, paused: true });
  };
  const togglePath = (path: string, label: string) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audioState.path === path && !audioState.paused) {
      audio.pause();
      release(busOwner.current);
      setAudioState({ path, paused: true });
      return;
    }
    if (audioState.path !== path) audio.src = mediaUrl(path);
    // Another player (an audio tab's engine) stops; if one claims later, this one pauses in place.
    claim(busOwner.current, () => {
      audioRef.current?.pause();
      setAudioState((s) => ({ ...s, paused: true }));
    });
    setAudioState({ path, paused: false });
    audio.play().catch((err: unknown) => {
      // An AbortError means the play was interrupted by a pause (an audio tab claiming the bus,
      // or the user moving on), not that it failed: the interrupter has already set the state.
      if (err instanceof Error && err.name === "AbortError") return;
      // M4: a rejected play() (the browser blocking it, a bad file) must not leave the row
      // claiming to be playing when it isn't.
      release(busOwner.current);
      setAudioState({ path, paused: true });
      toast(`Couldn't play ${label}`);
    });
  };
  const toggleAudio = (asset: Asset) => togglePath(asset.path, asset.label ?? asset.name);
  // Stops on folder change and film-filter change; unmounting (a tab switch, since Assets is
  // only ever rendered while stage === "assets") drops the <audio> element itself, which stops
  // playback the same way.
  useEffect(() => stopAudio, [selectedId, film]);
  useEffect(() => stopAudio, []);

  // ---- I7: auto-discovered files (a *.md dropped in the project root, say) only show up on the
  // next SSE "change" event, and the watcher only watches .rushes/ -- so nothing ever tells the
  // dashboard a plain file arrived. Ask for a refresh wherever that's likely to matter: the tab
  // mounting, the folder selection changing (this fires on mount too, so it covers both at once),
  // and the tab regaining visibility after being hidden (e.g. the window was backgrounded while
  // an agent dropped a file). onChanged is a fresh function each render, same as elsewhere in
  // this file -- it's not meant to be depended on, only called.
  useEffect(() => {
    onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") onChanged();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- the Markdown/plain-text preview, for Scripts & docs, Captions, Exports and Edit files ----
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ loading: boolean; text: string; truncated: boolean; error?: string } | null>(null);
  const isPreviewFolder = !!folder && PREVIEW_FOLDER_IDS.has(folder.id);
  useEffect(() => {
    if (!isPreviewFolder) {
      setPreviewPath(null);
      return;
    }
    if (previewPath && items.some((a) => a.path === previewPath && isPreviewable(a))) return;
    setPreviewPath(items.find(isPreviewable)?.path ?? null);
    // previewPath is read, not written, as a dependency here on purpose: this only needs to
    // re-run when the folder or its items change, not every time the selection itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPreviewFolder, items]);
  useEffect(() => {
    if (!previewPath) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreview({ loading: true, text: "", truncated: false });
    fetchPreview(previewPath)
      .then((r) => { if (!cancelled) setPreview({ loading: false, text: r.text, truncated: r.truncated }); })
      .catch((e) => { if (!cancelled) setPreview({ loading: false, text: "", truncated: false, error: (e as Error).message }); });
    return () => { cancelled = true; };
  }, [previewPath]);

  // ---- sidebar keyboard: ↑/↓ move between folders (both focus and selection) ----
  const onSidebarKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const nav = e.currentTarget as HTMLElement;
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>(".afolder-btn"));
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i === -1) return;
    e.preventDefault();
    const next = buttons[i + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    next.focus();
    next.click();
  };

  const revealProject = async () => {
    try {
      await api.post("/api/reveal", { project: true });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const exportNotes = async () => {
    try {
      const { path } = await api.post<{ path: string }>("/api/exports/notes");
      toast(`Saved to ${path}`);
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  // §31.5: a folder's count is what it lists on the film chosen (the one in the top bar, unless All films is picked).
  // What a cut card or row says about its cut, and where its Open in Review goes.
  const links: CutLinks = { notes, onOpen };
  // §27.6: a take's "In use" is its film's: the film the folder is showing, else the one in the top bar.
  const soundOn = film ?? selectedFilm;
  const filmName = (id: string | null) => videos.find((v) => v.id === id)?.name ?? null;

  const countFor = (f: FolderDef) => folderItems(assets, f, { film: filmFilterOn(f, videos.length) ? film : null, videos }).length;

  const renderGrid = () => {
    if (!folder) return null;
    if (folder.id === "screenshot" && sort !== "name") {
      return groupByFilm(items, videos).map((g, gi) => (
        <section class="afilm-group" key={g.heading ?? `_${gi}`}>
          {g.heading && <h3 class="afilm-heading">{g.heading}</h3>}
          <div class="shots-grid">
            {g.items.map((a) => <ShotTile key={a.path} asset={a} videos={videos} toast={toast} onOpen={(from) => openLightbox(a, from)} />)}
          </div>
        </section>
      ));
    }
    if (GRID_POSTER_FOLDERS.has(folder.id)) {
      return (
        <div class="shots-grid">
          {items.map((a) => <PosterTile key={a.path} asset={a} videos={videos} toast={toast} links={links} />)}
        </div>
      );
    }
    return (
      <div class="shots-grid">
        {items.map((a) => <ShotTile key={a.path} asset={a} videos={videos} toast={toast} onOpen={(from) => openLightbox(a, from)} />)}
      </div>
    );
  };

  const renderList = () => {
    if (!folder) return null;
    if (AUDIO_FOLDERS.has(folder.id)) {
      return (
        <div class="arows">
          {items.map((a) => {
            const stage = SOUND_STAGE[a.kind] as keyof typeof SOUND_TAB | undefined;
            const on = soundFilm(a, soundOn);
            // With several films, the tip names whose take it is, since another film may use another.
            const named = videos.length > 1 ? filmName(on) : null;
            return (
              <AudioRow
                key={a.path}
                asset={a}
                playing={audioState.path === a.path}
                paused={audioState.paused}
                onToggle={toggleAudio}
                videos={videos}
                toast={toast}
                inUse={soundInUse(a, state.picks, soundOn)}
                inUseTip={named ? `The take ${named} uses` : "The take the cut uses"}
                review={soundReview(a, soundOn)}
                tab={stage ? SOUND_TAB[stage] : null}
                onOpen={onOpen}
              />
            );
          })}
        </div>
      );
    }
    if (folder.id === "proxy") {
      return (
        <div class="arows">
          {items.map((a) => <ProxyRow key={a.path} asset={a} toast={toast} onChanged={onChanged} />)}
        </div>
      );
    }
    if (isPreviewFolder) {
      return (
        <div class="arows">
          {items.map((a) => (
            <PreviewRow key={a.path} asset={a} selected={previewPath === a.path} onSelect={() => setPreviewPath(a.path)} videos={videos} toast={toast} />
          ))}
        </div>
      );
    }
    return (
      <div class="arows">
        {items.map((a) => <AssetRow key={a.path} asset={a} videos={videos} toast={toast} links={links} />)}
      </div>
    );
  };

  const previewExt = previewPath ? (previewPath.split(".").pop() ?? "").toLowerCase() : "";
  // Memoised on the text itself (I4): re-running the renderer on every keystroke in the search
  // box, say, would otherwise re-parse a large file for no reason, since nothing about its own
  // rendered HTML depends on anything else that re-renders Assets.
  const previewHtml = useMemo(() => safeMarkdownHtml(preview?.text ?? ""), [preview?.text]);
  const renderPreview = () => {
    if (!previewPath || !preview) return <p class="aempty">Select a file to preview it here.</p>;
    if (preview.loading) return <p class="aempty">Loading…</p>;
    if (preview.error) return <p class="aempty">{preview.error}</p>;
    return (
      <>
        {previewExt === "md" ? (
          <div class="markdown" dangerouslySetInnerHTML={{ __html: previewHtml }} />
        ) : (
          <pre class="plain">{preview.text}</pre>
        )}
        {preview.truncated && <p class="atrunc">Showing the first 1 MB</p>}
      </>
    );
  };

  return (
    <div class="assets-lib">
      <nav class="asidebar" aria-label="Folders" onKeyDown={onSidebarKeyDown}>
        {/* §46.5: the project's brand pack, named in place of a count. */}
        <button type="button" class="afolder-btn abrand" aria-current={selectedId === "brand" ? "true" : undefined} onClick={() => selectFolder("brand")}>
          <span>Brand</span>
          <span class="count bcount">{state.brand?.label ? state.brand.label.split(" · ")[0] : state.brand?.pack ? "Missing" : "None"}</span>
          {(state.brand?.offers?.length ?? 0) > 0 && <span class="dot" title={`${state.brand!.offers!.length} waiting to be kept`} />}
        </button>
        {/* §20.5: first, with how many files are left to look at, in the accent colour. */}
        <button type="button" class="afolder-btn afound" aria-current={isFound ? "true" : undefined} onClick={() => { if (!isFound) setFoundView((v) => ({ key: v.key + 1 })); selectFolder("found"); }}>
          <span>Found</span>
          <span class="count">{foundTotal(state.found?.counts)}</span>
        </button>
        {visibleFolders.map((f) => (
          <button
            type="button"
            class="afolder-btn"
            key={f.id}
            aria-current={f.id === selectedId ? "true" : undefined}
            onClick={() => selectFolder(f.id)}
          >
            <span>{f.title}</span>
            <span class="count">{countFor(f)}</span>
          </button>
        ))}
        <button type="button" class="afolder-root" onClick={() => void revealProject()}>
          <Icon name="folder" />
          Project folder
        </button>
      </nav>

      {selectedId === "brand" ? (
        <BrandPage brand={state.brand} videos={videos} film={selectedFilm} toast={toast} onChanged={onChanged} />
      ) : isFound ? (
        <Found
          key={foundView.key}
          state={state}
          initialKind={foundView.kind}
          playing={audioState}
          onPlay={togglePath}
          onStop={stopAudio}
          toast={toast}
          onChanged={onChanged}
          onSeen={onFoundSeen}
        />
      ) : folder ? (
        <div class="amain">
          <header class="aheader">
            <h2>{folder.title} <span class="count">{items.length}</span></h2>
            <div class="acontrols">
              <label class="search-wrap">
                <Icon name="search" />
                <input
                  class="search"
                  type="search"
                  aria-label="Search"
                  placeholder="Search"
                  value={query}
                  onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                />
              </label>
              {filmFilterOn(folder, videos.length) && (
                <select class="sel" aria-label="Film" value={film ?? ""} onChange={(e) => setFilm((e.target as HTMLSelectElement).value || null)}>
                  <option value="">All films</option>
                  {videos.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
              )}
              <select class="sel" aria-label="Sort" value={sort} onChange={(e) => setSort((e.target as HTMLSelectElement).value as Sort)}>
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="name">Name</option>
              </select>
              {folder.gridToggle && (
                <div class="seg" role="group" aria-label="View">
                  <button type="button" aria-pressed={view === "grid"} aria-label="Grid view" data-tip="Grid" onClick={() => changeView("grid")}>
                    <Icon name="grid" />
                  </button>
                  <button type="button" aria-pressed={view === "list"} aria-label="List view" data-tip="List" onClick={() => changeView("list")}>
                    <Icon name="list" />
                  </button>
                </div>
              )}
              {folder.id === "export" && (
                <button type="button" class="btn" onClick={() => void exportNotes()}>
                  <Icon name="script" />
                  Export notes
                </button>
              )}
            </div>
          </header>
          <div class={`abody${isPreviewFolder ? " split" : ""}`}>
            <div class="alist">
              {items.length === 0 ? <p class="aempty">Nothing here yet.</p> : view === "grid" ? renderGrid() : renderList()}
            </div>
            {isPreviewFolder && <aside class="apreview">{renderPreview()}</aside>}
          </div>
        </div>
      ) : (
        <div class="emptypage">
          <Icon name="grid" />
          <h2>Nothing to review in Assets yet</h2>
        </div>
      )}

      {/* The one shared player every Play/Pause button in Voiceover/Music/Sound effects drives. */}
      <audio
        ref={audioRef}
        onEnded={() => {
          release(busOwner.current);
          setAudioState((s) => ({ ...s, paused: true }));
        }}
      />
      {lightbox && <Lightbox asset={lightbox} toast={toast} onClose={closeLightbox} />}
    </div>
  );
}
