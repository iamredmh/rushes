// The Assets library's row/tile views and their shared bits (§16): actions, the lightbox, grid
// tiles for screenshots/images/cuts/delivery, list rows for everything else including the
// inline-audio and Markdown-preview rows. Split out of Assets.tsx so that file stays focused on
// layout, state and keyboard handling.
import { useEffect, useRef, useState } from "preact/hooks";
import { api, mediaUrl } from "../api.js";
import { extOf, formatBytes, fmt, metaLine, OPEN_SAFE_EXT, proxyMeta, VIDEO_EXT } from "../lib.js";
import { cutChip, cutMadeFromLine, cutReview, type CutChip } from "../assetStatus.js";
import type { JumpTarget } from "../changelog.js";
import type { Asset, Note, Video } from "../types.js";
import { ago, cutSubtitle } from "../versions.js";
import { useMenu } from "./desk/useMenu.js";
import { Icon } from "./Icon.js";

export const canSaveAs = typeof window !== "undefined" && "showSaveFilePicker" in window;

/** "Show in Finder" on a Mac, "Show in Explorer" on Windows, "Open folder" everywhere else. */
export function revealLabel(): string {
  const ua = navigator.userAgent;
  if (/Mac/.test(ua)) return "Show in Finder";
  if (/Windows/.test(ua)) return "Show in Explorer";
  return "Open folder";
}

export function shortDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** What a file's actions do (§15.3, §16.3): Save as…, Show in Finder/Explorer/Open folder, Copy path and Open. Shared by
 *  the row of icons (Actions) and the ⋯ menu (ActionsMenu), so both do exactly the same thing. */
function useFileActions(asset: Asset, toast: (message: string) => void) {
  const [saving, setSaving] = useState(false);
  // Extension read from path, not name (I2): a registered file's display name carries no
  // extension at all once it's shown under `label` instead.
  const canOpen = !asset.missing && OPEN_SAFE_EXT.has(extOf(asset.path));

  const saveAs = async () => {
    if (saving) return;
    setSaving(true);
    // Set once the writable's open, so a failure after that point can abort it rather than
    // leaving a half-written file with its handle never released.
    let writable: FileSystemWritableFileStream | undefined;
    try {
      // showSaveFilePicker() throws AbortError on a user cancel; that's silent, not a toast.
      const handle = await (window as unknown as { showSaveFilePicker(opts: { suggestedName: string }): Promise<FileSystemFileHandle> }).showSaveFilePicker({
        suggestedName: asset.name,
      });
      const res = await fetch(mediaUrl(asset.path));
      if (!res.ok || !res.body) throw new Error(`Couldn't read ${asset.name}`);
      // Streamed straight from the response into the file, rather than buffered whole into
      // memory first: a multi-gigabyte render would otherwise hold its entire contents as a
      // blob before a single byte reaches disk.
      writable = await handle.createWritable();
      await res.body.pipeTo(writable);
    } catch (e) {
      if (writable) await writable.abort().catch(() => undefined);
      if ((e as Error).name !== "AbortError") toast((e as Error).message || `Couldn't save ${asset.name}`);
    } finally {
      setSaving(false);
    }
  };

  const reveal = async () => {
    try {
      await api.post("/api/reveal", { path: asset.path });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(asset.abs);
      toast("Path copied");
    } catch {
      toast("Couldn't reach the clipboard");
    }
  };

  const openFile = async () => {
    try {
      await api.post("/api/open", { path: asset.path });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return { saving, canOpen, saveAs, reveal, copyPath, openFile, download: `${mediaUrl(asset.path)}&download=1` };
}

/** Download, Save as…, Show in Finder/Explorer/Open folder, Copy path and Open as a row of icons, for every row and tile
 *  that has no ⋯ menu (§15.3, extended by §16.3's Open). */
export function Actions({ asset, toast }: { asset: Asset; toast(message: string): void }) {
  const { saving, canOpen, saveAs, reveal, copyPath, openFile, download } = useFileActions(asset, toast);

  return (
    <div class="aact">
      {/* href always present, even when missing, so the element keeps the "link" role an <a>
          without one loses; aria-disabled plus the click guard make it inert instead. */}
      <a
        class="btn ghost ib"
        data-tip="Download"
        aria-label="Download"
        aria-disabled={asset.missing}
        tabIndex={asset.missing ? -1 : undefined}
        href={download}
        download={asset.name}
        onClick={(e) => { if (asset.missing) e.preventDefault(); }}
      >
        <Icon name="download" />
      </a>
      {/* aria-disabled, not the native attribute, on all three: a native `disabled` button
          never matches :hover in any browser, so it could never show a tooltip either way
          -- the click guard below does the blocking instead. */}
      {canSaveAs && (
        <button
          class="btn ghost ib"
          data-tip="Save as…"
          aria-label="Save as…"
          aria-disabled={asset.missing || saving}
          tabIndex={asset.missing ? -1 : undefined}
          onClick={() => { if (!asset.missing) void saveAs(); }}
        >
          <Icon name="save" />
        </button>
      )}
      {canOpen && (
        <button
          class="btn ghost ib"
          data-tip="Open"
          aria-label="Open"
          onClick={() => void openFile()}
        >
          <Icon name="open" />
        </button>
      )}
      <button
        class="btn ghost ib"
        data-tip={revealLabel()}
        aria-label={revealLabel()}
        aria-disabled={asset.missing}
        tabIndex={asset.missing ? -1 : undefined}
        onClick={() => { if (!asset.missing) void reveal(); }}
      >
        <Icon name="folder" />
      </button>
      <button
        class="btn ghost ib"
        data-tip="Copy path"
        aria-label="Copy path"
        aria-disabled={asset.missing}
        tabIndex={asset.missing ? -1 : undefined}
        onClick={() => { if (!asset.missing) void copyPath(); }}
      >
        <Icon name="copy" />
      </button>
    </div>
  );
}

/**
 * The same actions behind one ⋯ button, for cut cards and take rows (Red, 4 Dec 2026: one action on show, the rest on
 * hover). It is the top bar's menu pattern (useMenu): Enter or a click opens it on its first row, the arrows, Home and End
 * move, Escape or a click away closes it. The file's path heads the list, since the card no longer prints it.
 */
export function ActionsMenu({ asset, name, toast }: { asset: Asset; /** What the file is called on its card ("Hero · v2"). */ name: string; toast(message: string): void }) {
  const { saving, canOpen, saveAs, reveal, copyPath, openFile, download } = useFileActions(asset, toast);
  const gone = asset.missing;
  const rows: { key: string; label: string; icon: string; disabled: boolean; run?: () => void; href?: string }[] = [
    { key: "download", label: "Download", icon: "download", disabled: gone, href: download },
    ...(canSaveAs ? [{ key: "save", label: "Save as…", icon: "save", disabled: gone || saving, run: () => void saveAs() }] : []),
    { key: "reveal", label: revealLabel(), icon: "folder", disabled: gone, run: () => void reveal() },
    { key: "copy", label: "Copy path", icon: "copy", disabled: gone, run: () => void copyPath() },
    ...(canOpen ? [{ key: "open", label: "Open", icon: "open", disabled: false, run: () => void openFile() }] : []),
  ];
  const menu = useMenu(rows.length);
  const first = Math.max(0, rows.findIndex((r) => !r.disabled));
  return (
    <span class="mwrap amore" ref={menu.wrap}>
      <button
        ref={menu.button}
        type="button"
        class="amore-btn"
        aria-label={`Actions for ${name}`}
        data-tip="More"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.toggle(first)}
      >
        <Icon name="more" />
      </button>
      {menu.open && (
        <div class="dmenu afmenu" role="menu" aria-label={`Actions for ${name}`} onKeyDown={menu.onKeyDown}>
          <div class="hd mono apath" role="none" title={asset.path}>{asset.path}</div>
          {rows.map((r, i) =>
            r.href && !r.disabled ? (
              <a
                key={r.key}
                ref={menu.row(i)}
                role="menuitem"
                class="mi"
                tabIndex={-1}
                href={r.href}
                download={asset.name}
                onClick={() => menu.close(true)}
              >
                <Icon name={r.icon} />
                <span class="nm">{r.label}</span>
              </a>
            ) : (
              <button
                key={r.key}
                ref={menu.row(i)}
                type="button"
                role="menuitem"
                class="mi"
                tabIndex={-1}
                disabled={r.disabled}
                onClick={() => {
                  menu.close(true);
                  r.run?.();
                }}
              >
                <Icon name={r.icon} />
                <span class="nm">{r.label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </span>
  );
}

export function Missing({ tip = "Missing" }: { tip?: string }) {
  return <span class="amiss" data-tip={tip} aria-label={tip}>●</span>;
}

/** A cut or delivery's title and subtitle: "Film · vN" plus its short label (§22.4), when it has one
 *  and a version to find one on. */
export function cutLabel(asset: Asset, videos: Video[]): { title: string; subtitle: string | null } {
  const video = videos.find((v) => v.id === asset.video);
  const version = video?.versions.find((v) => v.id === asset.version);
  // label ?? name (I2): a registered delivery with no video match still shows its own display
  // name rather than its bare file name.
  const base = video && asset.version ? `${video.name} · ${asset.version}` : asset.label ?? asset.name;
  // §21.5: on a cut with formats each row says which shape it is ("Hero · v1 · 9:16").
  const title = asset.formatLabel ? `${base} · ${asset.formatLabel}` : base;
  // A format row sits under its cut, which already carries the version's short label.
  return { title, subtitle: isFormatRow(asset) ? null : cutSubtitle(version) };
}

/** §21.5: a cut's format, listed as a sub-row under it in Assets › Cuts. */
function isFormatRow(asset: Asset): boolean {
  return asset.kind === "cut" && asset.format !== undefined;
}

/** What a cut card or row needs to say where the cut stands and to open it in Review (Red, 4 Dec 2026). */
export interface CutLinks {
  /** Every film's notes, for the chip ("1 to check") and what the cut was made from. */
  notes: readonly Note[];
  /** Goes to Review: a cut on the Timeline, a take on its sound's tab. */
  onOpen(to: JumpTarget): void;
}

/** A cut's chip: notes to check on it (amber), or Final / Locked (green). */
function CutChipView({ chip }: { chip: CutChip }) {
  return <span class={`astate ${chip.tone}`} data-tip={chip.tip}>{chip.text}</span>;
}

/** "2 h ago · 31.0 s": when a cut came in and how long it runs. Null on a format row, which sits under its cut. */
function cutWhen(asset: Asset, videos: Video[]): string | null {
  if (isFormatRow(asset)) return null;
  const version = videos.find((v) => v.id === asset.video)?.versions.find((v) => v.id === asset.version);
  if (!version) return null;
  const parts = [ago(version.addedAt, new Date())];
  if (version.duration !== null) parts.push(`${version.duration.toFixed(1)} s`);
  return parts.filter(Boolean).join(" · ");
}

/** Open in Review on a cut. Its visible words lead its name, so speech input finds it by what it says. */
function OpenInReview({ to, title, onOpen }: { to: JumpTarget; title: string; onOpen(to: JumpTarget): void }) {
  return (
    <button type="button" class="aopen" aria-label={`Open in Review: ${title}`} onClick={() => onOpen(to)}>
      Open in Review
    </button>
  );
}

/** A plain list row: name, folder path, size/date, actions. Used for anything without its own
 *  richer row (voiceover/music/sfx get AudioRow, previewable folders get PreviewRow). A cut's row, like its card, says
 *  where it stands and keeps Open in Review and the ⋯ menu for hover and focus (Red, 4 Dec 2026). */
export function AssetRow({ asset, videos, toast, links }: { asset: Asset; videos: Video[]; toast(message: string): void; links?: CutLinks }) {
  const cut = asset.kind === "cut" || asset.kind === "delivery" ? cutLabel(asset, videos) : null;
  const linked = cut && links ? links : null;
  const chip = linked ? cutChip(asset, videos, linked.notes) : null;
  const made = linked ? cutMadeFromLine(asset, videos, linked.notes) : null;
  const review = linked ? cutReview(asset, videos) : null;
  // aria-disabled belongs on the controls inside (Actions), not here: a <div> isn't
  // interactive, so AT has nothing to disable at this level.
  return (
    <div class={`arow${asset.missing ? " missing" : ""}${isFormatRow(asset) ? " sub" : ""}${linked ? " acutrow" : ""}`}>
      <div class="ainfo">
        <div class="atitle">
          {cut ? cut.title : asset.label ?? asset.name}
          {asset.missing && <Missing />}
        </div>
        {cut?.subtitle && <div class="asub">{cut.subtitle}</div>}
        {made && <div class="amade"><b>Made from</b> {made}</div>}
        {asset.shared && videos.length > 1 && <Shared />}
        <div class="afolder mono">{asset.path}</div>
        {/* A missing file has no size or date to show -- just the mark above, no dangling "0 B · ". */}
        {!asset.missing && <div class="ameta">{formatBytes(asset.size ?? 0)} · {shortDate(asset.modified)}</div>}
      </div>
      {chip && <CutChipView chip={chip} />}
      {linked && cut ? (
        <div class="aact ahover">
          {review && <OpenInReview to={review} title={cut.title} onOpen={linked.onOpen} />}
          <ActionsMenu asset={asset} name={cut.title} toast={toast} />
        </div>
      ) : (
        <Actions asset={asset} toast={toast} />
      )}
    </div>
  );
}

/** A Proxies row (§19.5): the file's name, "size · W×H · from vN", the usual actions, and Delete
 *  proxy, which asks once more before removing the file and its record. The original is never touched. */
export function ProxyRow({ asset, toast, onChanged }: { asset: Asset; toast(message: string): void; onChanged(): void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirming) confirmRef.current?.focus(); }, [confirming]);
  const remove = async () => {
    if (busy || !asset.video || !asset.version) return;
    setBusy(true);
    try {
      // §37.4: just this file's quality, read off its name (…_proxy-720l.mp4; §19.5's …_proxy.mp4 is `legacy`).
      const slot = /_proxy-(1080h|1080l|720h|720l)\.mp4$/.exec(asset.path)?.[1] ?? "legacy";
      await api.del(`/api/videos/${encodeURIComponent(asset.video)}/versions/${encodeURIComponent(asset.version)}/proxy?preset=${slot}`);
      onChanged();
    } catch (e) {
      toast((e as Error).message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class={`arow${asset.missing ? " missing" : ""}`}>
      <div class="ainfo">
        <div class="atitle">{asset.name}{asset.missing && <Missing />}</div>
        <div class="afolder mono">{asset.path}</div>
        {!asset.missing && <div class="ameta">{proxyMeta(asset)}</div>}
      </div>
      <Actions asset={asset} toast={toast} />
      {confirming ? (
        <div class="aconfirm" role="group" aria-label="Delete this proxy?" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setConfirming(false); } }}>
          <button ref={confirmRef} type="button" class="btn danger" aria-disabled={busy} onClick={() => void remove()}>Delete</button>
          <button type="button" class="btn ghost" onClick={() => setConfirming(false)}>Keep</button>
        </div>
      ) : (
        <button type="button" class="btn ghost ib" data-tip="Delete proxy (the original is kept)" aria-label="Delete proxy" onClick={() => setConfirming(true)}>
          <Icon name="trash" />
        </button>
      )}
    </div>
  );
}

/** A Voiceover/Music/Sound effects row: the take's name and details, an inline Play/Pause button driven by the single
 *  shared <audio> element Assets.tsx owns (§16.1), "In use" on the take its film uses, and on hover or focus Open in
 *  Voice / Music / Effects and the ⋯ menu (Red, 4 Dec 2026). */
export function AudioRow({
  asset, playing, paused, onToggle, toast, inUse = false, inUseTip = "The take in use", review = null, tab = null, onOpen,
}: {
  asset: Asset; playing: boolean; paused: boolean; onToggle(asset: Asset): void; videos: Video[]; toast(message: string): void;
  /** §27.6: the take its film uses for this sound. */
  inUse?: boolean;
  inUseTip?: string;
  /** Where Open in <tab> goes, and the tab's name ("Voice"); none for a take the tabs don't list. */
  review?: JumpTarget | null;
  tab?: string | null;
  onOpen?(to: JumpTarget): void;
}) {
  const isPlaying = playing && !paused;
  // The take or variant's own name (e.g. "Deep house"), not the file name -- "name" stays the
  // file's basename for Download/Save-as, so the display title reads asset.label first.
  const title = asset.label ?? asset.name;
  const secondary = metaLine(asset.laneName, asset.meta);
  return (
    <div class={`arow atake${asset.missing ? " missing" : ""}${inUse ? " inuse" : ""}`}>
      <button
        type="button"
        class="btn ghost ib aplay"
        data-tip={isPlaying ? "Pause" : "Play"}
        // A stable name, not one that swaps with the state (M4): aria-pressed is what says
        // whether it's playing right now, same as any other toggle button. Swapping the label
        // too would mean a screen reader announces "Pause" for a control that, read on its own,
        // never actually says what it's a pause button *for*.
        aria-label={`Play ${title}`}
        aria-pressed={isPlaying}
        aria-disabled={asset.missing}
        tabIndex={asset.missing ? -1 : undefined}
        onClick={() => { if (!asset.missing) onToggle(asset); }}
      >
        <Icon name={isPlaying ? "pause" : "play"} />
      </button>
      <div class="ainfo">
        <div class="atitle">{title}{asset.missing && <Missing />}</div>
        {secondary && <div class="atrackmeta">{secondary}</div>}
        {!asset.missing && <div class="ameta">{formatBytes(asset.size ?? 0)} · {shortDate(asset.modified)}</div>}
      </div>
      {inUse && <span class="iu" data-tip={inUseTip}>In use</span>}
      <div class="aact ahover">
        {review && tab && onOpen && (
          <button type="button" class="aopen ghosted" aria-label={`Open in ${tab}: ${title}`} onClick={() => onOpen(review)}>
            Open in {tab}
          </button>
        )}
        <ActionsMenu asset={asset} name={title} toast={toast} />
      </div>
    </div>
  );
}

/** A row in a previewable folder (Scripts & docs, Captions, Exports, Edit files). The title
 *  itself is the select control (I3): the row is a plain, non-interactive wrapper, so Download,
 *  Save as…, Open and Copy path -- all plain buttons/links inside it -- keep their own normal
 *  keyboard and screen-reader behaviour instead of being nested inside another `role="button"`. */
export function PreviewRow({
  asset, selected, onSelect, videos, toast,
}: {
  asset: Asset; selected: boolean; onSelect(): void; videos: Video[]; toast(message: string): void;
}) {
  return (
    <div class={`arow previewable${asset.missing ? " missing" : ""}${selected ? " selected" : ""}`}>
      <div class="ainfo">
        <button type="button" class="aselect atitle" aria-pressed={selected} onClick={onSelect}>
          {asset.label ?? asset.name}{asset.missing && <Missing />}
        </button>
        {asset.note && <div class="asub">{asset.note}</div>}
        <div class="afolder mono">{asset.path}</div>
        {!asset.missing && <div class="ameta">{formatBytes(asset.size ?? 0)} · {shortDate(asset.modified)}</div>}
      </div>
      <Actions asset={asset} toast={toast} />
    </div>
  );
}

/** §31.2.3: a visual's picture belongs to every film: said, so it doesn't read as another film's file. */
function Shared() {
  return <div class="asub ashared" data-tip="Visuals belong to the project: they show on every film">Shared</div>;
}

/** A Screenshots/Images grid tile. */
export function ShotTile({ asset, videos, toast, onOpen }: { asset: Asset; videos: Video[]; toast(message: string): void; onOpen(from: HTMLElement): void }) {
  const video = videos.find((v) => v.id === asset.video);
  const when = asset.t !== undefined && asset.frame !== undefined ? `${fmt(asset.t)} · f${asset.frame}` : asset.label ?? asset.name;
  const film = video && asset.version ? `${video.name} · ${asset.version}` : null;
  // Same as AssetRow: the controls carry aria-disabled, not this wrapper.
  return (
    <div class={`shot-tile${asset.missing ? " missing" : ""}`}>
      <button type="button" class="shot-thumb" aria-label={`Open ${asset.name} full size`} onClick={(e) => onOpen(e.currentTarget as HTMLElement)}>
        <img src={mediaUrl(asset.path)} alt={asset.name} loading="lazy" />
      </button>
      <div class="shot-meta">
        <div class="mono">{when}{asset.missing && <Missing />}</div>
        {film && <div class="asub">{film}</div>}
        {asset.shared && videos.length > 1 && <Shared />}
      </div>
      <Actions asset={asset} toast={toast} />
    </div>
  );
}

/** A poster frame's `<video>`, lazy (I6): the element mounts straight away -- so a folder's tile
 *  count never depends on scroll position -- but `src` is set only once the tile comes within
 *  200px of the viewport, via IntersectionObserver. Without this, a Cuts or Delivery folder with
 *  hundreds of items would ask the browser to open and buffer metadata for every one of them at
 *  once, which §16.1 rules out and which can starve the browser's connection pool. */
function PosterVideo({ asset }: { asset: Asset }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true); // no observer available (e.g. an older test environment): just show it
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <video ref={ref} muted preload="metadata" src={inView ? `${mediaUrl(asset.path)}#t=0.5` : undefined} aria-label={`${asset.name} poster frame`} />
  );
}

/** A Cuts/Delivery grid tile: a muted, metadata-only poster frame at the 0.5s mark (§16.1),
 *  never autoplaying -- or, for a non-video file such as a PDF delivery, a plain file tile
 *  showing its extension instead of a black box holding a <video> that can't play it (I5). Only
 *  a video extension ever gets a poster (I6). */
export function PosterTile({ asset, videos, toast, links }: { asset: Asset; videos: Video[]; toast(message: string): void; links: CutLinks }) {
  const { title, subtitle } = cutLabel(asset, videos);
  const isVideo = VIDEO_EXT.has(extOf(asset.path));
  // Red, 4 Dec 2026: the card says where the cut stands (the chip) and what it was made from, and keeps one action on
  // show, Open in Review, with the rest behind ⋯, both over the picture on hover or focus.
  const chip = cutChip(asset, videos, links.notes);
  const made = cutMadeFromLine(asset, videos, links.notes);
  const review = cutReview(asset, videos);
  const when = cutWhen(asset, videos);
  return (
    <div class={`shot-tile acard${asset.missing ? " missing" : ""}${isFormatRow(asset) ? " sub" : ""}`}>
      <div class="acth">
        <div class="shot-thumb poster">
          {!asset.missing && (isVideo ? <PosterVideo asset={asset} /> : (
            <div class="file-tile"><span class="file-ext mono">{extOf(asset.path) || "file"}</span></div>
          ))}
        </div>
        {chip && <CutChipView chip={chip} />}
        <div class="ahov">
          {review ? <OpenInReview to={review} title={title} onOpen={links.onOpen} /> : <span />}
          <ActionsMenu asset={asset} name={title} toast={toast} />
        </div>
      </div>
      <div class="shot-meta">
        <div class="atitle">{title}{asset.missing && <Missing />}</div>
        {subtitle && <div class="asub">{subtitle}</div>}
        {when && <div class="ameta">{when}</div>}
        {made && <div class="amade"><b>Made from</b> {made}</div>}
      </div>
    </div>
  );
}

/** Every element inside `container` that's actually in the Tab order right now -- links and
 *  buttons, minus anything disabled or pulled out of the order with `tabIndex={-1}` (a missing
 *  asset's actions, say). */
function tabbable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("a[href], button, [tabindex]")).filter((el) => {
    if ((el as HTMLButtonElement).disabled) return false;
    const ti = el.getAttribute("tabindex");
    return ti === null || Number(ti) >= 0;
  });
}

/** A simple modal dialog over the full-size image. Esc and a click on the backdrop both close
 *  it; both handlers live on this dialog (not on `window`), so Esc never also reaches the
 *  header's own Escape handling (closing the shortcuts popup, say). Opening moves focus to the
 *  close button and traps Tab inside; closing is the caller's job to send it back to whatever
 *  opened this. */
export function Lightbox({ asset, onClose, toast }: { asset: Asset; onClose(): void; toast(message: string): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  return (
    <div
      class="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={asset.name}
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key !== "Tab" || !ref.current) return;
        const chain = tabbable(ref.current);
        if (chain.length === 0) return;
        const first = chain[0];
        const last = chain[chain.length - 1];
        // Only the two ends need handling: Tab and Shift+Tab between everything in the middle
        // already behaves the way the browser's own order would, untouched.
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div class="lbinner">
        <img src={mediaUrl(asset.path)} alt={asset.name} />
        <div class="lbactions">
          <Actions asset={asset} toast={toast} />
          <button ref={closeRef} class="btn ghost ib" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
      </div>
    </div>
  );
}
