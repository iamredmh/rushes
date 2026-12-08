import type { ComponentChildren } from "preact";
import { clock as clockText, noteClock, typing } from "../lib.js";
import { grabRefusal, liveFallbackText, type LiveFallback } from "../agent.js";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, mediaUrl, originalFrame, projectId } from "../api.js";
import { addStroke, dropStroke, markHint, markNumbers, noteTarget, type PenDrawing, penColorsUsed, PEN_NAME, rulerMarks, type Selection, simplifyStroke, strokePath, type StrokePoint, toCheck, type Tool, viewPct, viewTime, WAITING_UNDO, type WaitingMark, zoomView } from "../desk.js";
import {
  BOX_REASON, boxFrom, boxShowsOn, contentRect, fixPair, fixSideLabel, type FixSide, fmt, frameAt, noteFormatTag, noteTime, otherFormatNotes, placeNote, RESHAPE_MS, reshapeKeyframes, scopeHint, shotAt,
  shotLabel, shotSeek, snap, spacePressesButton, stepFrame, testFlags, versionFormats, visibleNotes, proxiesTip, stallsSayHint, STALL_MIN_MS, choosePlaying, stepDown, playingLabel, LADDER_TOP, type LadderState,
  type FormatView, type ProxyProgress,
} from "../lib.js";
import type { Asset, Note, PenColor, ProxyJob, State, Video, Version } from "../types.js";
import { setWaitingUndo } from "../undo.js";
import { FormatScope } from "./FormatScope.js";
import { Icon } from "./Icon.js";
import { inFilter, keepFix } from "./Notes.js";
import { escapeIsFree, NotesPanel, PanelContext, useNoteBox } from "./desk/NotesPanel.js";
import { CutViewContext, seeThrough } from "./desk/views.js";
import { takeNotesOf } from "./desk/useTakeSelection.js";
import { tabLabel, timelineNotes } from "../tabNotes.js";
import { OtherFormats } from "./OtherFormats.js";
import { ProxyBar } from "./ProxyBar.js";
import { DEFAULT_PROXY_PRESETS, PRESETS, readyRungs, type ProxyPreset } from "../../../src/core/proxyPresets.js";
import type { RenderRecord } from "../../../src/core/renders.js";
import { PictureTrack } from "./desk/PictureTrack.js";
import { Ruler, type RulerMarker } from "./desk/Ruler.js";
import { LoudnessReadout, SoundTracks } from "./desk/SoundTracks.js";
import { type MixView, useMix } from "./desk/useMix.js";
import { ToolStrip, usePenColor } from "./desk/ToolStrip.js";
import { Transport } from "./desk/Transport.js";
import { useTimeView, useTrackHeights } from "./desk/tracks.js";
import { RowSizer, timelineWheel, ZoomControls } from "./desk/ZoomBar.js";
import { CR_SPLIT, CR_SPLIT_CUT_SOUND, DEFAULT_SPLIT, type ReviewClock, SplitDivider, splitPanel, useReviewClock, useSplit, useVolume } from "./desk/frame.js";
import { shortLabel } from "../versions.js";
import { LiveFrame } from "./desk/LiveFrame.js";
import { DockLegend, useOpenTracks } from "./desk/dock.js";
import { noteJump } from "./desk/noteJump.js";
import { RefBeside, RefPicker, playableRefs } from "./desk/RefBeside.js";
import { refsFor } from "../../../src/core/referenceText.js";

/**
 * Before / After: the other cut's frame over the player, paused at the note's time there. Both sides stay loaded while
 * comparing, so the switch (and its key) flips at once rather than reloading a file.
 */
function CompareFrame({ src, t, shown, version }: { src: string; t: number; shown: boolean; version: string }) {
  const el = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = el.current;
    if (!v) return;
    const go = () => {
      v.pause();
      v.currentTime = Math.min(t, v.duration || t);
    };
    if (v.readyState >= 1) go();
    else v.addEventListener("loadedmetadata", go, { once: true });
    return () => v.removeEventListener("loadedmetadata", go);
  }, [src, t]);
  return <video ref={el} class="cmpvid" src={src} data-version={version} hidden={!shown} muted playsInline preload="auto" />;
}

/** Before | After, on the selected fixed note's card and over the picture while comparing. */
/**
 * A drawing's strokes on the picture, each in the colour it was drawn in (Red, 4 Dec 2026: "in the green circle do this, in
 * the blue one do that"). A drawing from before the pen had colours is in the desk's mark colour.
 */
function Strokes({ strokes, colors, class: cls }: { strokes: readonly (readonly StrokePoint[])[]; colors?: readonly PenColor[]; class?: string }) {
  return (
    <svg class={`mkdraw${cls ? ` ${cls}` : ""}`} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {strokes.map((st, i) => (
        <path key={i} class={colors?.[i] ? `pen-${colors[i]}` : undefined} d={strokePath([st])} />
      ))}
    </svg>
  );
}

function CompareSwitch({ side, onSide }: { side: FixSide | null; onSide(to: FixSide): void }) {
  return (
    <div class="seg cmpseg" role="group" aria-label="Before or after the fix">
      {(["before", "after"] as const).map((to) => (
        <button type="button" aria-pressed={side === to} data-tip={to === "before" ? "The cut this note was written on · A" : "The cut that fixed it · A"} onClick={() => onSide(to)}>
          {to === "before" ? "Before" : "After"}
        </button>
      ))}
    </div>
  );
}

declare global {
  interface Window {
    /** Test-only (`?test=1`): the last frame reshape (§21.5). */
    __rushesLastReshape?: { animated: boolean; ms: number };
  }
}

/** §36.7: the cuts whose stall hint has been shown this session (by "video/version"): it shows once per cut. */
const stallHinted = new Set<string>();
const NO_JOBS: readonly ProxyProgress[] = [];

type Box = { x: number; y: number; w: number; h: number };

export interface PictureProps {
  video: Video;
  version: Version;
  fps: number;
  notes: Note[];
  toast(message: string): void;
  onChanged(): void;
  /** Whether an In/Out, box or half-typed note is waiting to be submitted. A grab alone
   *  doesn't count: the file is already saved, so there's nothing left to lose. */
  onPendingChange?(pending: boolean): void;
  /** m2: whether an In, a range or a box is marked, which a new cut would drop (a half-typed note it keeps). */
  onMarksPendingChange?(pending: boolean): void;
  /** §27, 5.5 (final review I3): the film's one playhead across the Review tabs. The cut starts there once its metadata
   *  has loaded, and this tab's time is left there when it goes. */
  clock?: ReviewClock;
  /** Where the desk keeps the Timeline's mute and solo for the film (useMix). */
  mixView?: { current: MixView | null };
  /** This film's pending grab, owned by the caller: the single source of truth, so a remount
   *  (switching films, or leaving and returning to this tab) never has a stale copy to drift
   *  against. */
  grab: string | null;
  /** Tells the caller whenever the pending grab changes, so it can remember it per film. */
  onGrabChange(video: string, grab: string | null): void;
  /** Forwards the underlying <video> element up, so a caller can pause it directly. */
  playerRef?: { current: HTMLVideoElement | null };
  /** §19.5: the server has ffmpeg (proxies are offered, and Grab Frame takes stills from the original). */
  ffmpeg?: boolean;
  /** §37.4: this cut's proxy jobs (one per quality), as this tab last heard of them. */
  proxyJobs?: readonly ProxyProgress[];
  noteProxyJob?(job: ProxyJob): void;
  /** §36.7: the toolbar's Proxies, on or off in this browser for this project. A cut with a ready proxy plays it when on. */
  proxiesOn?: boolean;
  onProxiesChange?(on: boolean): void;
  /** §37.3: the ticked qualities, best first: the ladder the player plays from. */
  proxyPresets?: readonly ProxyPreset[];
  /** §21.5: this cut's shapes, the primary first (empty when its size isn't known yet). */
  formats?: FormatView[];
  /** §21.5: the format on screen; null on a one-format cut, which plays the version's own file. */
  format?: string | null;
  /** §21.6: the format on screen has gone from disk, so the frame says "File not found". */
  formatMissing?: boolean;
  /** R2: the primary's size as the player measured it, for a cut stored with no size. */
  onPrimarySize?(file: string, width: number, height: number): void;
  /** R7: whether a drawn box is waiting, so the caller can refuse a format switch meanwhile. */
  onBoxPendingChange?(has: boolean): void;
  /** §21.5: switch to a format ("Show on 9:16" in the Other formats row); the caller's switch, refused while a box waits. */
  onFormatChange?(id: string): void;
  /** §26: a shelved film is looked at and played, not marked: no In/Out, box or grab, and no note box. */
  readOnly?: boolean;
  /** §27, 5.4: the format switch, drawn at the top right of the monitor; the caller leaves it out for a one-format cut. */
  formatSwitch?: ComponentChildren;
  /** §27, 5.6: the project and its files, for the sound rows under the Picture track. */
  state: State;
  assets: Asset[];
  /** §43.1: the film's newest running render (rendersForFilm), named in the Live corner label and when Grab is refused. */
  rendering?: RenderRecord | null;
  /** Desk views round 3: Cutting room's Cuts bin, between the tool strip and the picture; left out elsewhere. */
  bin?: ComponentChildren;
  /** Desk views round 3: Cutting room's title bar over the picture; left out elsewhere. */
  titleBar?: ComponentChildren;
}

/** §27, 5.7: with nothing selected, the note is on this frame or on the whole mix. */
const AIM_OPTIONS = [{ value: "frame", label: "This frame" }, { value: "mix", label: "The whole mix" }];


/**
 * §27, 5.4 to 5.6: the Timeline tab. The monitor (the tool strip and the cut), the transport, the ruler and the Picture
 * track, with notes down the right: frame stepping, In/Out ranges, a box on the frame and frame grabs.
 */
export function Picture({
  video, version, fps, notes, toast, onChanged, onPendingChange, onMarksPendingChange, clock, mixView, grab, onGrabChange, playerRef,
  ffmpeg = false, proxyJobs = NO_JOBS, noteProxyJob, proxiesOn = false, onProxiesChange, proxyPresets = DEFAULT_PROXY_PRESETS,
  formats = [], format = null, formatMissing = false, onPrimarySize, onBoxPendingChange, onFormatChange, readOnly = false, formatSwitch,
  state, assets, rendering = null, bin, titleBar,
}: PictureProps) {
  const ref = useRef<HTMLVideoElement>(null);
  // §42.3, §43.1: the film's Live preview, on the newest cut only, with no button: it shows while the page's edit is newer
  // than that cut (its render is on the way) and goes once a newer cut lands. A page that can't be shown falls back to the
  // last render with one line, until the page or the newest cut changes.
  const liveDraft = video.live ?? null;
  const newest = video.versions[video.versions.length - 1] ?? null;
  const liveAhead = !!liveDraft && (!newest || liveDraft.at > newest.addedAt);
  const liveOffered = !!liveDraft && !!newest && version.id === newest.id;
  const [fallback, setFallback] = useState<LiveFallback | null>(null);
  useEffect(() => setFallback(null), [liveDraft?.at, newest?.id]);
  // The film's playhead, read once as the tab mounts (after the tab it replaces has left its time), for applyMetadata.
  const startAt = useRef(0);
  useLayoutEffect(() => {
    startAt.current = clock?.at(video.id) ?? 0;
  }, []);
  // Until the cut has loaded and been sent there, the playhead is still where the film's was.
  useReviewClock(clock, video.id, () => (ref.current && startApplied.current ? snap(ref.current.currentTime, fps) : startAt.current));
  const frameRef = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [t, setT] = useState(0);
  // §47.6: the reference beside the cut, and where it is (a note left now records both).
  const [besideId, setBesideId] = useState<string | null>(null);
  const besideTime = useRef<number | null>(null);
  const [duration, setDuration] = useState(version.duration ?? 0);
  // The frame's shape: the video's own aspect ratio once metadata loads, 16:9 before then.
  // §21.5: the format on screen. The primary is the version's own file; any other plays its own
  // render. Proxies belong to the primary only (§21.3), so the switch and the offer go with it.
  const view = format ? formats.find((f) => f.id === format) ?? null : null;
  const onPrimary = !view || view.primary;
  // The shape on screen as stored, when it's known (review M1): the frame takes it at once, even
  // for a file that never loads (a missing one), and the player's own reading refines it.
  const shape = view ?? formats.find((f) => f.primary) ?? null;
  const shapeAspect = shape ? shape.width / shape.height : null;
  // §21.2 (5): the notes for the format on screen; the others wait one row away. On a one-format
  // cut `format` is null, so every note shows and nothing new appears (R4, R15).
  const many = format !== null && formats.length >= 2;
  const primaryId = formats.find((f) => f.primary)?.id ?? null;
  const visible = visibleNotes(notes, format);
  const others = otherFormatNotes(notes, format);
  // §21.2 (4): a new note starts on This format, every time; a box fixes it there (§21.2 (6)).
  const [noteScope, setNoteScope] = useState<"this" | "all">("this");
  const [aspect, setAspect] = useState(shapeAspect ?? 16 / 9);
  const [playing, setPlaying] = useState(false);
  // The file found unplayable, if any (review M5): `broken` is true only while that same file is
  // on screen, so leaving it never shows its message on the next file, not even for a frame.
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const [range, setRange] = useState<{ in: number | null; out: number | null }>({ in: null, out: null });
  // The marking tool that's on, if any: Box drags a box; Red, 4 Dec 2026: Point drops a pin and Draw draws strokes.
  const [markMode, setMarkMode] = useState<"box" | "pin" | "pen" | null>(null);
  const toggleMark = (m: "box" | "pin" | "pen") => setMarkMode((cur) => (cur === m ? null : m));
  // Task V (Red, 4 Dec 2026): picking a marking tool says in a few words what to do with it.
  const pickMark = (m: "box" | "pin" | "pen") => {
    if (markMode !== m) toast(markHint(m, cutView.view === "theatre"));
    toggleMark(m);
  };
  // Theatre's covered-corner fix: while a marking tool is on (Box, Point or Draw), a floating panel under the pointer turns
  // to a ghost and lets the mark through to the picture. A box or a pin turns the tool off (up, below), and the panels
  // come back; Draw stays on for the next stroke until you write the note or pick another tool.
  const cutView = useContext(CutViewContext);
  useEffect(() => (cutView.view === "theatre" && markMode !== null ? seeThrough() : undefined), [cutView.view, markMode]);
  // Red, 4 Dec 2026: the note box sits in the dock in Theatre, and in Cutting room and Tracks while the notes are closed,
  // so there is always somewhere to write; else at the foot of the notes. `dockSlot` is the dock's place for it.
  const [dockSlot, setDockSlot] = useState<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number; w: number; h: number } | null>(null);
  // The overlay's size, kept only so the picture's rect (below) follows a resized window.
  const [overlaySize, setOverlaySize] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState<Box | null>(null);
  // Red, 4 Dec 2026: a pin, or a drawing's strokes, waiting on the note being written as a box does. A note has one mark.
  const [pin, setPin] = useState<{ x: number; y: number } | null>(null);
  // Red, 4 Dec 2026 (pen colours): each stroke keeps the colour it was drawn in.
  const [drawing, setDrawing] = useState<PenDrawing | null>(null);
  const [penColor, setPenColor] = usePenColor(projectId() ?? "");
  // The stroke being drawn now, as fractions of the picture.
  const [stroke, setStroke] = useState<StrokePoint[] | null>(null);
  const marked = box !== null || pin !== null || drawing !== null;
  const clearMarks = () => {
    setBox(null);
    setPin(null);
    setDrawing(null);
  };
  // Red, 4 Dec 2026 ("there should be a way to undo if I've just drawn on screen with the pen tool"): while a mark waits on
  // the note being written, Undo (the strip's button, or Cmd/Ctrl+Z outside a field) takes it back before any change to
  // notes: a drawing's last stroke, then the drawing; a box or a pin.
  useEffect(() => {
    const kind: WaitingMark | null = readOnly ? null : drawing ? "stroke" : box ? "box" : pin ? "pin" : null;
    if (!kind) return;
    return setWaitingUndo({
      project: projectId(),
      label: WAITING_UNDO[kind],
      run: async () => {
        if (kind === "stroke") setDrawing((d) => dropStroke(d));
        else if (kind === "box") setBox(null);
        else setPin(null);
      },
    });
  }, [drawing, box, pin, readOnly]);
  // R6: the note last clicked in the list. Its box shows on the frame, and it stays selected
  // across a format switch (the frame shows its box only on the cut it was drawn on).
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Before / After on the selected fixed note: the side on screen while comparing, null otherwise. Playing, stepping or
  // seeking, Esc, or another note ends it.
  const [compare, setCompare] = useState<{ id: string; side: FixSide } | null>(null);
  // The fix check: the card whose Send back line is open (X opens it on the selected note).
  const [backId, setBackId] = useState<string | null>(null);
  const [noteHasText, setNoteHasText] = useState(false);
  // §27, 5.4: whether the note box has focus, so the Note tool shows as the one in use.
  const [noteFocused, setNoteFocused] = useState(false);
  // §27, 5.7: what the next note is about: "This frame" or "The whole mix" as the target line's menu says; a range marked
  // narrows either to the range. A take is noted on its own tab (Red, round 2), never picked here.
  const [aim, setAim] = useState<"frame" | "mix">("frame");
  // Lets go of the menu's choice; a marked range stays (it has its own control).
  const clearSelection = () => setAim("frame");
  const openNoteBox = useNoteBox(input);
  const desk = useContext(PanelContext);
  const docked = cutView.view === "theatre" || (cutView.view !== null && !!desk && !desk.shown);
  // Round 3 (Red, 4 Dec 2026): Theatre's dock is slim, thin lines under the shots, until Open tracks brings the full rows.
  const [tracksOpen, setTracksOpen] = useOpenTracks(projectId() ?? "");
  const slim = cutView.view === "theatre" && !tracksOpen;
  // §27, 5.5: the level and mute, remembered per browser; §27, 5.4: the timeline's share of the column, once dragged.
  const [sound, setSound] = useVolume();
  const split = useSplit();
  // Red, 16 Nov: the tracks' heights (dragged at each one's foot, or fitted to the panel) and the stretch of the cut the
  // lanes show (the zoom bar under them), paging to follow the playhead.
  const tracks = useTrackHeights();
  const tv = useTimeView(duration, t, version.id);
  const monitorRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  // The click that ends a box drag shouldn't also start playback.
  const justDrew = useRef(false);
  // startAt restores the film's playhead, but only once: the first metadata load after this
  // component mounts (a film switch, since Picture is keyed by video id, or coming back from
  // another Review tab). A later cut within the same film — a new version picked, or a new
  // render arriving — must start at 0, as in Plan 2, not reuse the old restore point forever.
  const startApplied = useRef(false);
  // True until this Picture instance unmounts (a film switch: Picture is keyed by video id,
  // so each film gets its own instance). Guards a grab whose POST is still in flight when you
  // switch films: the response must never attach to whatever film is now on screen.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  // The version on screen right now, read by a grab whose POST is still in flight when the
  // version changes under it (a new cut arriving, or picking another one by hand) -- without
  // unmounting, since that only happens on a film switch. A grab started against v1 must never
  // attach to v2's note box.
  const versionRef = useRef(version.id);
  useEffect(() => { versionRef.current = version.id; }, [version.id]);

  // Tell the parent whether there's anything here it would be wrong to discard by
  // jumping to a newer cut: an In/Out, a box or a half-typed note. A grab alone is excluded:
  // the frame is already saved to screenshots/, so nothing is lost if a newer cut arrives.
  useEffect(() => {
    // A shelved film is view-only: its note box is hidden, so a draft left in it holds nothing (and comes back if the film is restored).
    const pending = !readOnly && (range.in !== null || marked || noteHasText);
    onPendingChange?.(pending);
    return () => onPendingChange?.(false);
  }, [range.in, marked, noteHasText, readOnly]);
  // m2: the marks alone, for the Cut menu; a layout effect, so a click straight after I finds the hold in place.
  useLayoutEffect(() => {
    onMarksPendingChange?.(!readOnly && (range.in !== null || marked));
    return () => onMarksPendingChange?.(false);
  }, [range.in, marked, readOnly]);
  // R7: tell the caller while a drawn box waits, so a format switch can wait for it.
  useEffect(() => {
    // As in the mockup, drawing a box puts the note back on This format, and it stays there.
    // Red, 4 Dec 2026: a pin or a drawing is on one frame too.
    if (marked) setNoteScope("this");
    onBoxPendingChange?.(marked);
    return () => onBoxPendingChange?.(false);
  }, [marked]);

  // A new cut: start again from the top, with nothing pending. A file the browser
  // can't decode can fail before any handler is attached, so check the element too.
  // The grab is the exception: on this component's first run (a fresh mount, e.g. after
  // switching films) it keeps whatever the caller is holding for this film, rather than being
  // wiped by this same effect running on mount. Only a genuinely new cut arriving on an
  // already-mounted film clears it.
  const mountedFile = useRef<string | undefined>(undefined);
  useEffect(() => {
    setBrokenSrc(null);
    setT(0);
    setAspect(shapeAspect ?? 16 / 9);
    setRange({ in: null, out: null });
    clearMarks();
    setStroke(null);
    if (mountedFile.current !== undefined) onGrabChange(video.id, null);
    mountedFile.current = version.file;
    setSelectedId(null);
    setNoteScope("this");
  }, [version.file]);

  const scopeNow: "this" | "all" = marked ? "this" : noteScope;
  // A note's own cut's shapes (it may be from an older version), for the Other formats row (R17).
  const ownViews = (n: Note) => versionFormats(video.versions.find((v) => v.id === n.version) ?? version);
  // §21.5: widen a note to every format, or narrow it to the one on screen. The server checks it
  // (a box can't be widened, a format must be one of the note's cut), and says why in plain words.
  // Review M5: a change asked for shows at once, until the server's copy of the note agrees, so a
  // second key press works from it and never sends the same request again.
  const [askedFormat, setAskedFormat] = useState<Record<string, string | null>>({});
  const formatOf = (n: Note) => (n.id in askedFormat ? askedFormat[n.id] : n.format);
  const forget = (id: string) => setAskedFormat((a) => {
    if (!(id in a)) return a;
    const { [id]: _, ...rest } = a;
    return rest;
  });
  useEffect(() => {
    setAskedFormat((a) => {
      const keep = Object.keys(a).filter((id) => notes.some((n) => n.id === id && n.format !== a[id]));
      return keep.length === Object.keys(a).length ? a : Object.fromEntries(keep.map((id) => [id, a[id]]));
    });
  }, [notes]);
  const setNoteFormat = async (n: Note, to: string | null) => {
    if (formatOf(n) === to) return;
    setAskedFormat((a) => ({ ...a, [n.id]: to }));
    try {
      await api.patch(`/api/notes/${n.id}`, { format: to });
    } catch (e) {
      forget(n.id);
      if (focusNote.current?.id === n.id) focusNote.current = null;
      toast(`Couldn't change that note: ${(e as Error).message}`);
    }
    onChanged();
  };
  // Before / After belongs to the note it was opened on: another note, or none, ends it.
  useEffect(() => {
    if (compare && compare.id !== selectedId) setCompare(null);
  }, [selectedId]);
  // A note no longer fixed in another cut (sent back, say) ends it too.
  useEffect(() => {
    const n = compare ? notes.find((x) => x.id === compare.id) : undefined;
    if (compare && (!n || !fixPair(n, video.versions))) setCompare(null);
  }, [notes]);

  // R6, review M4: a selected note that no longer shows (another format on screen, or the note
  // narrowed away by an agent) lets go of the selection.
  // The list holds the takes' notes too, so a selected one of those stays selected (audit 2026-11-30).
  useEffect(() => {
    if (selectedId && !listed.some((n) => n.id === selectedId)) setSelectedId(null);
  }, [format, notes]);

  // Review M3: when a note moves between the list and the Other formats row, focus goes with it rather
  // than dropping to the page: to its time in the list, or to the row it now waits in. `fallback`
  // allows the row; it's set when a format switch starts from the note's own card (Alt+arrows).
  const focusNote = useRef<{ id: string; fallback: boolean } | null>(null);
  const formatShown = useRef(format);
  if (formatShown.current !== format) {
    formatShown.current = format;
    const active = document.activeElement;
    const card = active instanceof HTMLElement && active.closest(".nfmt") ? active.closest<HTMLElement>(".list > .note[data-note]") : null;
    if (card && !focusNote.current) focusNote.current = { id: card.dataset.note!, fallback: true };
  }
  useLayoutEffect(() => {
    const want = focusNote.current;
    if (!want) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    const time = document.querySelector<HTMLElement>(`.list > .note[data-note="${CSS.escape(want.id)}"] .t`);
    if (time) {
      focusNote.current = null;
      if (lost) time.focus();
    } else if (want.fallback) {
      focusNote.current = null;
      if (lost) document.querySelector<HTMLElement>(".otherrow")?.focus();
    }
  }, [format, notes]);

  // §37.5: with the toolbar's Proxies on, the cut plays the best ticked quality that's ready, under the ladder's cap
  // after a step down, or what was picked from the quality menu. It never changes the cut, so notes, timecodes and
  // frame numbers are the same on every one.
  const cutKey = `${video.id}/${version.id}`;
  const [ladder, setLadder] = useState<{ cut: string; state: LadderState }>({ cut: cutKey, state: LADDER_TOP });
  // A new cut starts at the top of the ladder, with no pick.
  const ladderNow = ladder.cut === cutKey ? ladder.state : LADDER_TOP;
  const ready = readyRungs(version.proxies, proxyPresets);
  const quality = choosePlaying(onPrimary && proxiesOn, ready, ladderNow);
  const playsProxy = onPrimary && quality.preset !== null;
  const src = mediaUrl(playsProxy ? version.proxies[quality.preset!]!.file : onPrimary ? version.file : view!.file);
  const setLadderNow = (state: LadderState) => setLadder({ cut: cutKey, state });
  const [qmenu, setQmenu] = useState(false);
  useEffect(() => setQmenu(false), [cutKey, proxiesOn]);
  const broken = brokenSrc === src;

  // When the file changes under the same cut (the switch, or a proxy arriving), the new one picks
  // up where the old one was: its time, and whether it was playing. That's read off the element
  // here, during render, before the new src resets it, and applied once the new file's metadata
  // loads. A file the browser can't play never loads, so the restore point waits, and switching
  // back still lands in the same place. A new cut starts from the top instead.
  const resume = useRef<{ t: number; play: boolean } | null>(null);
  const shownSrc = useRef<{ cut: string; src: string } | null>(null);
  if (shownSrc.current && shownSrc.current.src !== src) {
    const v = ref.current;
    if (shownSrc.current.cut !== version.file) resume.current = null;
    else if (!resume.current && v) resume.current = { t: v.error ? t : v.currentTime, play: !v.paused && !v.error };
  }
  shownSrc.current = { cut: version.file, src };

  // §21.5: the frame takes the new format's shape straight away (its size is known), animated over
  // 160 ms from the old one -- not under reduced motion. The player's src swap does the rest.
  const reshapeFrom = useRef<{ width: number; height: number } | null>(null);
  // The reshape still running, if any: a quick second switch stops it, or it would hold the frame
  // at the first switch's size until it ends.
  const reshaping = useRef<Animation | null>(null);
  const shapeKey = view?.id ?? "primary";
  const firstShape = useRef(true);
  useLayoutEffect(() => {
    if (firstShape.current) {
      firstShape.current = false;
      return;
    }
    const el = frameRef.current;
    if (!shape || !el) return;
    const next = shape.width / shape.height;
    if (next === aspect) return;
    const r = el.getBoundingClientRect();
    reshapeFrom.current = { width: r.width, height: r.height };
    setAspect(next);
  }, [shapeKey]);
  useLayoutEffect(() => {
    const from = reshapeFrom.current;
    const el = frameRef.current;
    reshapeFrom.current = null;
    if (!from || !el) return;
    // `from` was read mid-animation, so a new reshape starts where the frame visibly is.
    reshaping.current?.cancel();
    reshaping.current = null;
    const r = el.getBoundingClientRect();
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frames = reshapeKeyframes(from, { width: r.width, height: r.height }, reduced);
    if (testFlags(location.search).test) window.__rushesLastReshape = { animated: frames !== null, ms: frames ? RESHAPE_MS : 0 };
    if (frames) reshaping.current = el.animate(frames, { duration: RESHAPE_MS, easing: "ease-out" });
  }, [aspect]);

  // A file the browser can't decode can fail before any handler is attached, so check the element too.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const fail = () => setBrokenSrc(src);
    if (v.error) fail();
    v.addEventListener("error", fail);
    return () => v.removeEventListener("error", fail);
  }, [src]);

  // Smooth playhead while playing.
  // R9 and review M6: the timeline is the cut's, so a format that runs longer stops at the cut's
  // end, as the cut itself would. Read through a ref, so a switch mid-play is seen at once.
  const cutEnd = useRef<number | null>(null);
  cutEnd.current = !onPrimary && duration > 0 ? duration : null;
  const holdAtCutEnd = (v: HTMLVideoElement) => {
    const end = cutEnd.current;
    if (end === null || v.paused || v.currentTime < end) return;
    v.pause();
    v.currentTime = end;
  };
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const loop = () => {
      if (ref.current) {
        holdAtCutEnd(ref.current);
        setT(ref.current.currentTime);
      }
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  // The element's time (or, while a switched file is still loading, the time it will resume at).
  // Key handlers can run before a re-render, so never trust `t` for this.
  const liveTime = () => resume.current?.t ?? ref.current?.currentTime ?? t;
  // The same, snapped to its frame.
  const now = () => snap(liveTime(), fps);

  const seek = (to: number) => {
    const v = ref.current;
    if (!v) return;
    const at = Math.min(Math.max(0, to), duration || v.duration || to);
    if (resume.current) {
      // The file isn't playable yet: move where it will resume instead.
      resume.current.t = at;
      setT(at);
      return;
    }
    v.currentTime = at;
    setT(v.currentTime);
  };
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    setCompare(null);
    if (v.paused) {
      // From the cut's end, play starts again from the top, as the cut does (review M6).
      if (cutEnd.current !== null && v.currentTime >= cutEnd.current - 1e-3) v.currentTime = 0;
      void v.play().catch(() => toast("Couldn't play this file"));
    }
    else v.pause();
  };
  const step = (n: number) => {
    setCompare(null);
    ref.current?.pause();
    seek(stepFrame(liveTime(), fps, n, duration));
  };
  const setIn = () => setRange({ in: now(), out: null });
  const setOut = () => {
    const at = now();
    const start = range.in ?? 0;
    if (at <= start) return toast("Out has to come after In");
    setRange({ in: start, out: at });
  };
  const clearRange = () => setRange({ in: null, out: null });

  // §27, 5.4: the tool strip. Note, Range and Box show as the tool in use while their own mode is on, and Select
  // otherwise; Grab is an action. Select ends box mode and an In still waiting for its Out.
  const marking = range.in !== null && range.out === null;
  const tool: Tool = noteFocused ? "note" : markMode ?? (marking ? "range" : "select");
  const selectTool = () => {
    setMarkMode(null);
    clearSelection();
    if (marking) clearRange();
    if (input.current && document.activeElement === input.current) input.current.blur();
  };
  // As I then O would: the first press sets In, the next sets Out, and one after that starts again.
  const rangeTool = () => (marking ? setOut() : setIn());
  useEffect(() => {
    const onIn = (e: FocusEvent) => {
      const inNote = !!input.current && e.target === input.current;
      setNoteFocused(inNote);
      // Red, 4 Dec 2026: writing the note ends a drawing; Draw goes back to Select.
      if (inNote) setMarkMode((m) => (m === "pen" ? null : m));
    };
    const onOut = (e: FocusEvent) => {
      if (e.target === input.current) setNoteFocused(false);
    };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);

  // §27, 5.4: full screen is the monitor's: the tool strip and the picture.
  const fullScreen = () => {
    const el = monitorRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => toast("Couldn't go full screen"));
  };

  // §27, 5.6: the takes in use, played in step with the picture, and the cut's own sound.
  const mix = useMix({ state, assets, video, version, player: ref, duration, monitor: sound, toast, onChanged, keep: mixView });
  // The notes on the takes in use are this tab's too: listed, and marked on their rows.
  const takeNotes = takeNotesOf(mix, state.notes.notes, video);
  // §35.3: the list also holds the film's other Voice, Music and Effects notes and the shared Visuals notes, labelled
  // with their tab. Only the tab's own count toward its Notes count, and only notes on a take in use are marked on a row.
  const own = [...visible, ...takeNotes];
  const listed = timelineNotes(own, state.notes.notes);
  const selectedListed = listed.find((n) => n.id === selectedId) ?? null;
  const ownTodo = own.filter((n) => n.status === "todo").length;
  const ownIds = new Set(own.map((n) => n.id));
  const labelOf = (n: Note) => tabLabel(n, state.project.lanes, (x) => mix.noteRow(x) !== null, mix.noteLabel);

  // §27, 5.5: the level and mute live on the element, and are remembered per browser. With a take in use the takes are
  // heard instead (through the engine, at the same level), and the cut's own sound only when its row says so.
  useEffect(() => {
    const v = ref.current;
    if (v) {
      v.volume = sound.level;
      v.muted = sound.muted || mix.videoMuted;
    }
  }, [sound, mix.videoMuted]);

  // Every grab is numbered, and only the latest one's result is shown and attached: an ffmpeg
  // grab can take a moment, so an earlier one finishing late must never replace a later one.
  const grabSeq = useRef(0);
  // How many ffmpeg grabs are still being made: the camera button shows it's busy meanwhile.
  const [grabbing, setGrabbing] = useState(0);

  const grabFrame = async () => {
    // §42.3: a grab is of the render; the Live page is still to be rendered.
    if (showLive) return toast(grabRefusal(rendering?.expected ?? null));
    const v = ref.current;
    const at = now();
    const forVideo = video.id;
    const forVersion = version.id;
    // §21.5: on a cut with formats every grab is named with the ratio on screen (the primary's too,
    // which the server names itself); a one-format cut's name is unchanged. Only a non-primary format
    // is sent: an older cut with formats but no stored size has no primary id (Task 2 review M4).
    const forFormat = onPrimary ? null : format;
    const n = ++grabSeq.current;
    let extracting = false;
    try {
      let frame = frameAt(at, fps);
      let png: string;
      if (ffmpeg) {
        // §19.5: the still always comes from the original, at full quality, whichever file is
        // playing: the server extracts that exact frame with ffmpeg.
        extracting = true;
        setGrabbing((g) => g + 1);
        const still = await originalFrame(forVideo, forVersion, at, forFormat);
        frame = still.frame ?? frame;
        png = still.png;
      } else {
        if (!v || !v.videoWidth) return toast("Nothing to grab yet");
        const canvas = document.createElement("canvas");
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        canvas.getContext("2d")!.drawImage(v, 0, 0);
        png = canvas.toDataURL("image/png");
      }
      const r = await api.post<{ grab: string }>("/api/grabs", { video: forVideo, version: forVersion, frame, png, ...(forFormat ? { format: forFormat } : {}) });
      if (n !== grabSeq.current) {
        // Superseded by a later grab: its file is saved all the same, so Assets still hears of it.
        onChanged();
        return;
      }
      toast(`Saved to ${r.grab}`);
      // The screenshot is a new asset on disk: refresh so the Assets tab unlocks and shows
      // it right away, without waiting for a server change event (grabs don't send one).
      onChanged();
      // The file is saved either way, but only offer it as a pending attachment if you're
      // still on the film and version it was taken on: a switch away while this request was
      // in flight must never have it land in another film's note box (or this film's, on a
      // later return -- by then nothing was watching to carry it across the switch), and nor
      // must it attach to a different cut of the same film that's since come on screen.
      if (mountedRef.current && forVersion === versionRef.current) onGrabChange(forVideo, r.grab);
    } catch (e) {
      if (n === grabSeq.current) toast((e as Error).message);
    } finally {
      if (extracting && mountedRef.current) setGrabbing((g) => g - 1);
    }
  };

  /** The selection now, read at the moment it is used: the playhead from the element, never a render behind. */
  const selectionAt = (at: number): Selection => {
    const marked = range.in !== null && range.out !== null ? { t: range.in, tOut: range.out } : null;
    if (aim === "mix") return marked ? { kind: "mix", ...marked } : { kind: "mix" };
    return marked ? { kind: "range", ...marked } : { kind: "frame", t: at };
  };
  const targetAt = (at: number) => {
    const sel = selectionAt(at);
    return noteTarget(sel, shotAt(shots, sel.kind === "frame" || sel.kind === "range" ? sel.t : at), fps);
  };

  const besideRefs = playableRefs(refsFor(state.references ?? [], video.id));
  const besideRef = besideRefs.find((r) => r.id === besideId) ?? null;

  const add = async (text: string) => {
    const target = targetAt(now());
    if (target.stage !== "picture") {
      // The whole mix (§27, 5.7): its stage and `on`.
      await api.post("/api/notes", {
        stage: target.stage, video: video.id, version: version.id, on: target.on, scope: target.scope, t: target.t, tOut: target.tOut, text,
      });
      clearRange();
      // m4: a note on the whole mix is not a setting: the next note is on this frame again.
      setAim("frame");
      // A box, a grabbed frame and the format scope belong to a picture note: this note used the box up, so none is left
      // waiting to land on the next picture note by surprise.
      setNoteScope("this");
      clearMarks();
      onGrabChange(video.id, null);
      onChanged();
      return;
    }
    await api.post("/api/notes", {
      stage: "picture",
      video: video.id,
      version: version.id,
      scope: target.scope,
      t: target.t,
      tOut: target.tOut,
      frame: frameAt(target.t!, fps),
      text,
      box,
      // Red, 4 Dec 2026: Point and Draw. Sent only when there is one, so a plain note reads as before.
      ...(pin ? { pin } : {}),
      ...(drawing ? { drawing: { strokes: drawing.strokes, colors: drawing.colors } } : {}),
      grab,
      // §47.6: the reference beside the cut, and where it was.
      ...(besideRef && besideTime.current !== null ? { beside: { ref: besideRef.id, t: Math.round(besideTime.current * 100) / 100 } } : {}),
      // §42.3: made on the Live page: it moves to the next cut when that lands.
      ...(showLive ? { live: true } : {}),
      // §21.2 (4): the format on screen, or every format. A one-format cut names none (R4; Task 2
      // review M4: a format in a request on an older cut with no stored size is refused).
      ...(many ? { format: scopeNow === "this" ? format : null } : {}),
    });
    clearRange();
    setNoteScope("this");
    clearMarks();
    setMarkMode(null);
    onGrabChange(video.id, null);
    onChanged();
  };

  // Keyboard: Space, ←/→, I, O, G, and the tools (Red, 4 Dec 2026): M note, R box, T point, D draw, unless you're typing. The handler is refreshed on
  // every render (so it never acts on a stale closure), but the listener is bound once: the
  // playhead re-renders this component every frame while playing.
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKeyRef.current = (e: KeyboardEvent) => {
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (e.key === " ") {
      // A focused button (Create proxy, say) is pressed by Space, not played over (§19.8).
      if (spacePressesButton(e.target)) return;
      e.preventDefault();
      toggle();
    }
    else if (e.key === "ArrowLeft") { e.preventDefault(); step(e.shiftKey ? -10 : -1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); step(e.shiftKey ? 10 : 1); }
    else if (k === "v") selectTool();
    // §36.7: Shift P turns proxies on and off, on a shelved film too (it changes nothing in the project). P alone is the
    // desk's: Tracks' small picture (Red, 4 Dec 2026).
    else if (k === "p" && e.shiftKey && ffmpeg && onProxiesChange && !e.repeat) onProxiesChange(!proxiesOn);
    else if (escapeIsFree(e)) {
      // One Escape does one thing: Before / After first, then the target's menu.
      if (compare) setCompare(null);
      else clearSelection();
    }
    // Before / After on the selected fixed note; Keep and Send back on a note to check. Not on a shelved film.
    else if (k === "a" && !e.repeat && selected && fixPair(selected, video.versions)) flipSide(selected);
    // K and X work on any note in the list, a take's included; A (Before / After) is the picture's own.
    else if (k === "k" && !readOnly && !e.repeat && selectedListed && toCheck(selectedListed)) void keepFix(selectedListed, toast, onChanged);
    else if (k === "x" && !readOnly && !e.repeat && selectedListed && toCheck(selectedListed)) {
      e.preventDefault();
      setBackId(selectedListed.id);
      // The line is in the notes panel: shown first when it is hidden, or showing Activity.
      if (desk && (!desk.shown || desk.log.open || desk.proxies?.open)) desk.revealNotes(() => document.querySelector<HTMLInputElement>(".nbackin")?.focus());
    }
    else if (k === "f") { e.preventDefault(); if (!e.repeat) fullScreen(); }
    // Premiere's keys for the timeline's zoom: = in, - out, \ the whole cut (\ alone is the notes panel's, on the desk).
    else if (e.key === "=" || e.key === "+") { e.preventDefault(); tv.set(zoomView(tv.view, duration, 0.5, t)); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); tv.set(zoomView(tv.view, duration, 2, t)); }
    // §26: a shelved film is view only: the marking keys do nothing.
    else if (readOnly && /^[iogmrtd]$/.test(k)) return;
    else if (k === "i") setIn();
    else if (k === "o") setOut();
    // Holding G repeats the key: each repeat would be another full decode and PNG round-trip.
    else if (k === "g" && !e.repeat) void grabFrame();
    // Red, 4 Dec 2026: B and N went to the Cuts bin and the notes; the marks have their own letters.
    else if (k === "r" && !e.shiftKey) pickMark("box");
    else if (k === "t" && !e.shiftKey) pickMark("pin");
    else if (k === "d" && !e.shiftKey) pickMark("pen");
    else if (k === "m" && !e.shiftKey) { e.preventDefault(); openNoteBox(); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Drawing a box on the frame. Boxes are measured against the picture itself -- where the
  // video's pixels actually are inside the element under object-fit: contain -- never the
  // element's own box, which is wider than a vertical cut whenever the frame hasn't shrunk to
  // fit it (§19.4: Safari kept it 16:9). The maths is ours (contentRect), so no browser's
  // layout of the frame can change what a box means.
  const picture = (w: number, h: number) => {
    const v = ref.current;
    return contentRect(v?.videoWidth ?? 0, v?.videoHeight ?? 0, w, h);
  };
  const point = (e: PointerEvent) => {
    const r = overlay.current!.getBoundingClientRect();
    const c = picture(r.width, r.height);
    return { x: e.clientX - r.left - c.x, y: e.clientY - r.top - c.y, w: c.w, h: c.h };
  };
  useEffect(() => {
    const el = overlay.current;
    if (!el) return;
    const measure = () => setOverlaySize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** Where the pointer is, as fractions of the picture (clamped to it). */
  const fracOf = (p: { x: number; y: number; w: number; h: number }): StrokePoint => [
    Math.min(1, Math.max(0, p.w > 0 ? p.x / p.w : 0)),
    Math.min(1, Math.max(0, p.h > 0 ? p.y / p.h : 0)),
  ];
  const down = (e: PointerEvent) => {
    if (markMode === null) return;
    const p = point(e);
    if (markMode === "pin") {
      // Red, 4 Dec 2026 (Point): one click drops the pin, in place of any other mark, and the tool goes back to Select.
      const [x, y] = fracOf(p);
      clearMarks();
      setPin({ x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 });
      setMarkMode(null);
      justDrew.current = true;
      return;
    }
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (markMode === "pen") setStroke([fracOf(p)]);
    else setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y, w: p.w, h: p.h });
  };
  const move = (e: PointerEvent) => {
    if (stroke) {
      const next = fracOf(point(e));
      setStroke((s) => (s ? [...s, next] : s));
      return;
    }
    if (!drag) return;
    const p = point(e);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  };
  const up = (e: PointerEvent) => {
    if (stroke) {
      // Red, 4 Dec 2026 (Draw): each stroke joins the drawing (it replaces a box or a pin); Draw stays on for the next.
      const done = simplifyStroke([...stroke, fracOf(point(e))]);
      setStroke(null);
      justDrew.current = true;
      setBox(null);
      setPin(null);
      setDrawing((d) => addStroke(d, done, penColor));
      return;
    }
    if (!drag) return;
    const p = point(e);
    const b = boxFrom(drag.x0, drag.y0, p.x, p.y, drag.w, drag.h);
    setDrag(null);
    setMarkMode(null);
    justDrew.current = true;
    if (b.w > 0.01 && b.h > 0.01) {
      clearMarks();
      setBox(b);
    }
  };
  const live: Box | null = drag ? boxFrom(drag.x0, drag.y0, drag.x1, drag.y1, drag.w, drag.h) : null;
  // Read at render: `aspect` and `overlaySize` change whenever the picture's size or the
  // overlay's does, so this is never stale for long.
  const pic = picture(overlaySize.w, overlaySize.h);
  const style = (b: Box) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });

  // Belt-and-braces: an inherited shot that runs past a shorter cut's duration is hidden here
  // too, even though the server already trims these on addVersion.
  const shots = duration ? version.shots.filter((s) => s.start < duration) : version.shots;
  // The snapped time, not the raw playhead: a note taken right now would be stamped from this
  // same snapped time, so the strip and the timecode must agree with it rather than with `t`.
  const current = shotAt(shots, snap(t, fps));

  // The ruler marks every note this tab lists that has a time: the picture's, the mix's and those on the takes in use.
  const placed = [...visible, ...takeNotes].map((n) => ({ n, at: placeNote(n, version.id) })).filter(({ at }) => at.t !== null);
  // The ruler's markers: each note placed on this cut, a ring for an all-format note on a cut with formats (§21.5).
  const placedById = new Map(placed.map(({ n }) => [n.id, n]));
  const marks: RulerMarker[] = rulerMarks(placed.map(({ n, at }) => ({ ...n, t: at.t, tOut: at.tOut })), duration, tv.view).map((m) => {
    const n = placedById.get(m.id)!;
    const tag = noteFormatTag(n, many);
    return { ...m, ring: many && n.format === null, title: tag ? `${tag} · ${n.text}` : n.text };
  });
  // Clamped to the timeline, whatever the file on screen reports (review M6), then placed on the stretch on screen.
  const pctOf = (s: number) => viewPct(Math.min(duration, Math.max(0, s)), tv.view);
  const liveRange = range.in !== null ? { left: pctOf(range.in), width: pctOf(range.out ?? range.in + 0.2) - pctOf(range.in) } : null;
  /** Seek to a note and select it, as clicking its time in the list does. */
  const showNote = (n: Note, to: number) => {
    setCompare(null);
    ref.current?.pause();
    seek(to);
    setSelectedId(n.id);
  };
  // Round 3: Previous and Next note go to the notes the ruler marks, each selected as a click on its marker does.
  const jump = noteJump(placed.map(({ n, at }) => ({ n, t: at.t! })), t, fps);
  /** A seek from the timeline (the ruler, a shot, a lane): it ends Before / After. */
  const seekHere = (to: number) => {
    setCompare(null);
    seek(to);
  };
  // R6: the selected note's box, on the cut and the format it was drawn on (R7).
  const selected = visible.find((n) => n.id === selectedId) ?? null;
  // Before / After: the selected note's two cuts, when it was fixed in another one.
  const pair = selected ? fixPair(selected, video.versions) : null;
  const comparing = compare && selected && compare.id === selected.id && pair ? { side: compare.side, ...pair[compare.side] } : null;
  const liveHere = liveAhead && liveOffered && !comparing;
  const showLive = liveHere && fallback === null;
  // §43.1: the corner label says Live is on screen, and how far its render has got.
  const liveLabel = !showLive ? "" : rendering ? ` · Live preview · ${rendering.expected} rendering${rendering.progress === null ? "" : ` ${Math.round(rendering.progress * 100)}%`}` : " · Live preview";
  /** Shows one side, paused at the note's time on that cut (the note's own place for a whole-cut note: the playhead). */
  const showSide = (n: Note, side: FixSide) => {
    const p = fixPair(n, video.versions);
    if (!p) return;
    ref.current?.pause();
    setCompare({ id: n.id, side });
    const at = p[side];
    if (at.version === version.id && at.t !== null) seek(at.t);
  };
  /** The A key and a second press: the side not on screen (Before first, unless Before's cut is the one playing). */
  const flipSide = (n: Note) => {
    const p = fixPair(n, video.versions);
    if (!p) return;
    const now: FixSide | null = compare?.id === n.id ? compare.side : version.id === p.before.version ? "before" : null;
    showSide(n, now === "before" ? "after" : "before");
  };
  // The time the compared side is paused at (a whole-cut note: where the playhead is).
  const cmpT = comparing ? comparing.t ?? t : null;
  // The other cut's file for a side, in the format on screen when it has one.
  const sideSrc = (id: string) => {
    const v = video.versions.find((x) => x.id === id);
    if (!v) return null;
    const f = format ? versionFormats(v).find((x) => x.id === format && !x.primary) : undefined;
    return mediaUrl(f ? f.file : v.file);
  };
  // While comparing, the note's box shows on both cuts: it marks the same place in the frame. Red, 4 Dec 2026: only the
  // selected note's mark is ever drawn, whichever kind it is (a box, a pin or a drawing), never every note's at once.
  const markHere = !!selected && (!!comparing || !selected.version || selected.version === version.id) && boxShowsOn(selected, format, primaryId);
  const shownBox = markHere && selected?.box ? selected.box : null;
  const shownPin = markHere && selected?.pin ? selected.pin : null;
  const shownDrawing = markHere && selected?.drawing ? selected.drawing : null;
  // Its number, as its card's "Box 1" / "Pin 2" / "Drawing 3": the cut's marked notes in time order (markNumbers),
  // set at the box's corner, on the pin, or where the drawing starts.
  const shownNo = ((): { n: number; at: StrokePoint } | null => {
    if (!selected || !markHere) return null;
    // The same set as the cards (markLabels): every picture note on that cut, whatever its format.
    const n = markNumbers(notes.filter((x) => x.stage === "picture" && x.version === selected.version)).get(selected.id);
    const at: StrokePoint | null = shownBox ? [shownBox.x, shownBox.y] : shownPin ? [shownPin.x, shownPin.y] : shownDrawing?.strokes[0]?.[0] ?? null;
    return n !== undefined && at ? { n, at } : null;
  })();
  const rangeLabel = range.in === null ? null : range.out === null ? `${fmt(range.in)} →` : noteTime(range.in, range.out);
  // §27, 5.7: the target line, from the selection, read at the snapped playhead as a note taken now would be.
  const target = targetAt(snap(t, fps));
  const placeholder = range.in !== null && range.out === null
    ? "Set an Out point"
    : target.stage === "picture" ? `Note at ${range.in !== null && range.out !== null ? noteClock(range.in, range.out) : clockText(t)}` : `Note on ${target.label}`;

  /** Duration, aspect and the once-only start seek, read off a <video> that's reached
   *  HAVE_METADATA. Shared between the element's own onLoadedMetadata handler and the ref
   *  callback below, which catches up on a video whose metadata was already available (a tiny
   *  local file can finish loading before this component's listener is even attached, especially
   *  under load -- loadedmetadata only ever fires once, so missing it would otherwise leave the
   *  frame letterboxed at the 16:9 default forever). */
  const applyMetadata = (v: HTMLVideoElement) => {
    // R9: the timeline is the cut's length, whatever format plays; nothing is rescaled.
    setDuration(onPrimary ? v.duration || version.duration || 0 : version.duration ?? view?.duration ?? (v.duration || 0));
    // R2: a cut stored without its size learns it from the player, for the single chip.
    // The proxy has the cut's shape (review M2), so a cut playing its proxy is measured too.
    if (onPrimary && version.width === null && v.videoWidth && v.videoHeight) onPrimarySize?.(version.file, v.videoWidth, v.videoHeight);
    // This file plays, so whatever was said about it before no longer holds.
    setBrokenSrc((b) => (b === src ? null : b));
    if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
    if (!startApplied.current) {
      startApplied.current = true;
      if (startAt.current) {
        v.currentTime = Math.min(startAt.current, v.duration || startAt.current);
        setT(v.currentTime);
      }
    }
    // A switched file picks up where the last one was (see `resume`).
    const r = resume.current;
    if (r) {
      resume.current = null;
      v.currentTime = Math.min(r.t, v.duration || r.t);
      setT(r.t);
      if (r.play) void v.play().catch(() => undefined);
    }
  };

  const onWheel = (e: WheelEvent) => timelineWheel(e, tv, duration);

  const withClass = <T extends { class: string }>(p: T, more: string): T => ({ ...p, class: `${p.class} ${more}` });

  // §36.7: the stall hint. With proxies off, a wait of STALL_MIN_MS or more counts as a stall; two within
  // STALL_WINDOW_MS show the hint, once per cut per session. Seeking's own waits don't count.
  // §37.5: with proxies on and a quality playing, the same count steps the ladder down one rung (stepDown).
  const [stalling, setStalling] = useState(false);
  const stalls = useRef<{ at: number; ms: number }[]>([]);
  const waitTimer = useRef<number | null>(null);
  const clearWait = () => {
    if (waitTimer.current !== null) clearTimeout(waitTimer.current);
    waitTimer.current = null;
  };
  useEffect(() => {
    stalls.current = [];
    setStalling(false);
    return clearWait;
  }, [cutKey, src]);
  // Read in the timer, which runs after renders that may have changed them.
  const ladderLive = useRef({ quality, ready, ladder: ladderNow });
  ladderLive.current = { quality, ready, ladder: ladderNow };
  const onWaiting = (v: HTMLVideoElement) => {
    if (!onPrimary || v.seeking || waitTimer.current !== null) return;
    const stepping = playsProxy;
    if (!stepping && (proxiesOn || stallHinted.has(cutKey))) return;
    waitTimer.current = window.setTimeout(() => {
      waitTimer.current = null;
      const now = performance.now();
      stalls.current = [...stalls.current, { at: now, ms: STALL_MIN_MS }];
      if (stepping) {
        const { quality: p, ready: r, ladder: l } = ladderLive.current;
        const next = stepDown(l, p, r, stalls.current, now);
        if (next) {
          stalls.current = [];
          setLadderNow(next);
        }
      } else if (stallsSayHint(stalls.current, now) && !stallHinted.has(cutKey)) {
        stallHinted.add(cutKey);
        setStalling(true);
      }
    }, STALL_MIN_MS);
  };

  const pictureRow = (
    <PictureTrack
      shots={shots}
      duration={duration}
      t={t}
      current={current?.n ?? null}
      cutLabel={shortLabel(version) || version.id}
      locked={video.lockedVersion === version.id}
      onSeek={(start) => {
        ref.current?.pause();
        seekHere(shotSeek(start, fps));
      }}
      view={tv.view}
      style={slim ? undefined : tracks.style("picture")}
      sizer={slim ? undefined : <RowSizer row="picture" name="Picture" tracks={tracks} />}
      thumbs={ffmpeg ? { video: video.id, version: version.id } : null}
    />
  );
  return (
    <div class="split deskcols">
      <div class="tl" ref={columnRef}>
        <div class="monitor" ref={monitorRef}>
          <ToolStrip
            active={tool}
            readOnly={readOnly}
            grabbing={grabbing > 0}
            onSelect={selectTool}
            onNote={openNoteBox}
            onRange={() => {
              // Task V: picking Range says how it goes on.
              if (!marking) toast("Range: this is the in. Move on and press O, or Range again, for the out.");
              rangeTool();
            }}
            onBox={() => pickMark("box")}
            onPin={() => pickMark("pin")}
            onPen={() => pickMark("pen")}
            pen={{
              color: penColor,
              onPick: (c) => {
                setPenColor(c);
                if (markMode !== "pen") pickMark("pen");
              },
            }}
            onGrab={() => void grabFrame()}
            proxies={ffmpeg && onProxiesChange ? { on: proxiesOn, tip: proxiesTip(proxiesOn, onPrimary ? quality : null), onToggle: () => onProxiesChange(!proxiesOn) } : undefined}
          />
          {bin}
          {/* The picture, centred on black, as large as the monitor allows in the cut's own shape. Its width is worked out
              from the box's size (container units): Safari doesn't narrow a width from a height through aspect-ratio. */}
          <div class="framebox">
            {titleBar}
            {/* §47.6: the reference beside the cut, over the frame box's foot (the box is what's positioned in every view). */}
            {besideRef && <RefBeside key={besideRef.id} r={besideRef} cutT={t} playing={playing} onTime={(x) => (besideTime.current = x)} onClose={() => setBesideId(null)} />}
            <div class="fitbox">
              <div class="frame" ref={frameRef} style={{ aspectRatio: String(aspect), "--ar": String(aspect) }}>
                {/* One message, never two: with ffmpeg, the proxy offer over the foot of the monitor speaks
                    for a file that won't play. Only the original, with a proxy to switch back to, says so here. */}
                {formatMissing && !onPrimary && <div class="msg">File not found</div>}
                {broken && !onPrimary && !formatMissing && <div class="msg">This file won't play in a browser. Ask your agent for an H.264 MP4 of this format.</div>}
                {broken && onPrimary && !ffmpeg && <div class="msg">This file won't play in a browser. Ask your agent for an H.264 MP4 of this cut.</div>}
                {broken && onPrimary && ffmpeg && ready.length > 0 && !playsProxy && <div class="msg">This file won't play in a browser.</div>}
                <video
                  hidden={broken || (formatMissing && !onPrimary)}
                  ref={(el) => {
                    ref.current = el;
                    if (playerRef) playerRef.current = el;
                    // Catches up a video that reached HAVE_METADATA (or further) before this ref ran
                    // -- see applyMetadata's comment. Harmless to repeat on every re-render once
                    // that's already happened: setDuration/setAspect bail out on an equal value, and
                    // startApplied guards the once-only seek.
                    if (el && el.readyState >= 1) applyMetadata(el);
                  }}
                  src={src}
                  preload="auto"
                  playsInline
                  onLoadedMetadata={(e) => applyMetadata(e.target as HTMLVideoElement)}
                  onTimeUpdate={(e) => {
                    const v = e.target as HTMLVideoElement;
                    // The playhead loop may not run (a background tab): the cut's end holds here too.
                    holdAtCutEnd(v);
                    if (!playing && !resume.current) setT(v.currentTime);
                  }}
                  onSeeked={(e) => !resume.current && setT((e.target as HTMLVideoElement).currentTime)}
                  onPlay={() => setPlaying(true)}
                  onWaiting={(e) => onWaiting(e.target as HTMLVideoElement)}
                  onPlaying={clearWait}
                  onSeeking={clearWait}
                  onPause={() => { clearWait(); setPlaying(false); }}
                  onEnded={() => setPlaying(false)}
                />
                {showLive && liveDraft && (
                  <LiveFrame video={video.id} at={liveDraft.at} player={ref} pic={pic} width={version.width ?? 1920} height={version.height ?? 1080} onFallback={setFallback} />
                )}
                {liveHere && fallback && <div class="msg liveback" aria-live="polite">{liveFallbackText(fallback)}</div>}
                {comparing && pair && (["before", "after"] as const).map((side) => {
                  // The cut on screen is shown by the player itself; the other cut(s) by a still frame over it.
                  const at = pair[side];
                  const src = at.version === version.id ? null : sideSrc(at.version);
                  return src && <CompareFrame key={side} src={src} t={at.t ?? cmpT ?? 0} shown={comparing.side === side} version={at.version} />;
                })}
                <div
                  ref={overlay}
                  class={`overlay${markMode !== null ? " drawing" : ""}`}
                  onPointerDown={down}
                  onPointerMove={move}
                  onPointerUp={up}
                  onClick={() => {
                    if (justDrew.current) justDrew.current = false;
                    else if (markMode === null) toggle();
                  }}
                >
                  <div class="pic" style={{ left: `${pic.x}px`, top: `${pic.y}px`, width: `${pic.w}px`, height: `${pic.h}px` }}>
                    {shownBox && <div class="bx saved" style={style(shownBox)} />}
                    {/* Red, 4 Dec 2026: the selected note's pin or drawing, as its box is, and its number from markNumbers. */}
                    {shownPin && <div class="mkpin saved" style={{ left: `${shownPin.x * 100}%`, top: `${shownPin.y * 100}%` }} />}
                    {shownDrawing && <Strokes class="saved" strokes={shownDrawing.strokes} colors={shownDrawing.colors} />}
                    {shownNo !== null && (
                      <span class="mkno" style={{ left: `${shownNo.at[0] * 100}%`, top: `${shownNo.at[1] * 100}%` }}>{shownNo.n}</span>
                    )}
                    {box && <div class="bx" style={style(box)} />}
                    {live && <div class="bx" style={style(live)} />}
                    {pin && <div class="mkpin" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} />}
                    {(drawing || stroke) && (
                      <Strokes
                        strokes={[...(drawing?.strokes ?? []), ...(stroke ? [stroke] : [])]}
                        colors={[...(drawing?.colors ?? []), ...(stroke ? [penColor] : [])]}
                      />
                    )}
                  </div>
                </div>
                <div class="tcover">f{frameAt(cmpT ?? t, fps)}{!comparing && current && ` · shot ${shotLabel(current.n)}`}{liveLabel}</div>
                {comparing && selected && pair && (
                  // Before / After, over the picture: which cut is on screen, and the switch. Its clicks stay its own.
                  <div class="cmpbar" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                    <span class={`cmplabel ${comparing.side}`} data-cmp-label="" aria-live="polite">{fixSideLabel(comparing.side, comparing.version)}</span>
                    <CompareSwitch side={comparing.side} onSide={(to) => showSide(selected, to)} />
                  </div>
                )}
                {ffmpeg && proxiesOn && onPrimary && !comparing && (
                  // §37.5: what's playing, always said while Proxies are on; it opens the quality menu.
                  <div class="qwrap" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      class={`qlabel${quality.stepped ? " stepped" : ""}`}
                      aria-haspopup="menu"
                      aria-expanded={qmenu}
                      aria-label={`Playing ${playingLabel(quality)}. Choose quality`}
                      onClick={() => setQmenu((o) => !o)}
                    >
                      {playingLabel(quality)}
                      <Icon name="chev" />
                    </button>
                    {qmenu && (
                      <div
                        class="qmenu"
                        role="menu"
                        aria-label="Playing quality"
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setQmenu(false);
                          }
                        }}
                      >
                        {ready.map((p) => (
                          <button key={p} type="button" role="menuitemradio" aria-checked={quality.preset === p} class="qitem" onClick={() => { setLadderNow({ ...ladderNow, pick: p }); setQmenu(false); }}>
                            {PRESETS[p].label}
                          </button>
                        ))}
                        <button type="button" role="menuitemradio" aria-checked={quality.preset === null} class="qitem" onClick={() => { setLadderNow({ ...ladderNow, pick: "original" }); setQmenu(false); }}>
                          Original
                        </button>
                        <button type="button" role="menuitem" class="qitem qbest" onClick={() => { setLadderNow(LADDER_TOP); setQmenu(false); }}>
                          Back to best
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
            {formatSwitch && <div class="monfmt">{formatSwitch}</div>}
            {noteProxyJob && (
              // Over the foot of the monitor. Hidden, never unmounted, on another format (review M4): it keeps "✓ Proxy
              // ready" and its place, so coming back to the primary doesn't lose it.
              <ProxyBar
                hidden={!onPrimary}
                key={version.id}
                video={video}
                version={version}
                ffmpeg={ffmpeg}
                jobs={proxyJobs}
                broken={broken && !playsProxy}
                duration={duration}
                toast={toast}
                onChanged={onChanged}
                noteProxyJob={noteProxyJob}
                presets={proxyPresets}
                proxiesOn={proxiesOn}
                onProxiesOn={onProxiesChange ? () => onProxiesChange(true) : undefined}
                stalling={stalling && !proxiesOn}
                onStallDismissed={() => setStalling(false)}
              />
            )}
          </div>
        </div>

        {/* Theatre floats these three as one glass dock; elsewhere the wrapper is display: contents and changes nothing. */}
        <div class={`dock${slim ? " slim" : ""}`}>
        <Transport
          t={t}
          duration={duration}
          playing={playing}
          onToggle={toggle}
          onStep={step}
          rangeLabel={rangeLabel}
          onClearRange={clearRange}
          volume={sound.level}
          muted={sound.muted}
          onVolume={(level) => setSound({ level, muted: level === 0 ? sound.muted : false })}
          onMute={() => setSound({ ...sound, muted: !sound.muted })}
          onFullScreen={fullScreen}
          // Red, 4 Dec 2026: loudness and Balance are Cutting room's tools; Theatre and Tracks leave them out.
          loudness={mix.inUse && (cutView.view === null || cutView.view === "cutting") ? <LoudnessReadout loudness={mix.loudness} balance={mix.balance} /> : null}
          note={docked ? <div class="dnote" ref={setDockSlot} /> : null}
          notes={{ prev: jump.prev && (() => showNote(jump.prev!.n, jump.prev!.t)), next: jump.next && (() => showNote(jump.next!.n, jump.next!.t)) }}
          reference={<RefPicker refs={besideRefs} current={besideRef?.id ?? null} onPick={setBesideId} />}
        />

        <SplitDivider column={columnRef} split={split} />

        {/* Design package, task L (Red, 4 Dec 2026): in Cutting room the panel starts at CR_SPLIT of the column (the mockup's
            rows, the monitor to about y600; a sound's tab the same, so the picture keeps its size); elsewhere DEFAULT_SPLIT. */}
        <div {...withClass(splitPanel(split.split ?? (cutView.view === "cutting" ? (mix.cut.shown ? CR_SPLIT_CUT_SOUND : CR_SPLIT) : DEFAULT_SPLIT)), `deskpanel${tv.zoomed ? " zoomed" : ""}`)} onWheel={onWheel}>
          <div class="trow rrow">
            <div class="thead">
              <button
                type="button"
                class="tbtn"
                data-tip="Fit the tracks to the panel"
                aria-label="Fit the tracks to the panel"
                aria-pressed={tracks.heights === null}
                onClick={(e) => { if (e.detail > 0) (e.currentTarget as HTMLElement).blur(); tracks.fit(); }}
              >
                <Icon name="fitrows" />
              </button>
              <ZoomControls tv={tv} duration={duration} t={t} />
            </div>
            <Ruler duration={duration} t={t} marks={marks} live={liveRange} view={tv.view} onSeek={seekHere} onMark={(id) => {
              const p = placed.find(({ n }) => n.id === id);
              if (p) showNote(p.n, p.at.t!);
            }} />
          </div>
          <div id="tltracks" class={`tracks${tracks.heights === null ? " fitted" : ""}`} ref={tracks.box}>
          {/* Task L: Picture first, then the sounds (the mockup's order); Theatre's dock keeps Picture at its foot. */}
          {cutView.view !== "theatre" && pictureRow}
          <SoundTracks
            mix={mix}
            duration={duration}
            t={t}
            onSeek={seekHere}
            notes={[...visible, ...takeNotes]}
            view={tv.view}
            rowStyle={slim ? undefined : tracks.style}
            sizer={slim ? undefined : (row) => <RowSizer row={row} name={row === "vo" ? "Voice" : row === "music" ? "Music" : row === "sfx" ? "Effects" : "Cut sound"} tracks={tracks} />}
          />
          {cutView.view === "theatre" && pictureRow}
          </div>
        </div>
        {cutView.view === "theatre" && (
          <DockLegend
            lanes={[
              ...mix.rows.map((r) => ({ name: r.lane === "vo" ? "Voice" : r.lane === "music" ? "Music" : "Effects", color: `var(--${r.lane})` })),
              ...(mix.cut.shown ? [{ name: "Cut sound", color: "var(--pic)" }] : []),
            ]}
            open={tracksOpen}
            onToggle={() => setTracksOpen(!tracksOpen)}
          />
        )}
        </div>
      </div>

      <NotesPanel
        dockAt={docked ? dockSlot : null}
        // Red, 4 Dec 2026: the pen beside the field in the dock is Draw (Box keeps its own tool on the strip).
        dockTools={
          <button
            type="button"
            class="btn ghost ib sm dtool"
            aria-label="Draw on the picture"
            data-tip="Draw on the picture · D"
            aria-pressed={markMode === "pen"}
            onClick={(e) => {
              if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
              pickMark("pen");
            }}
          >
            <Icon name="pen" />
          </button>
        }
        readOnly={readOnly}
        notes={listed}
        todoCount={ownTodo}
        version={version.id}
        selectedId={selectedId}
        placeholder={placeholder}
        inputRef={input}
        toast={toast}
        onAdd={add}
        onChanged={onChanged}
        onTextChange={setNoteHasText}
        onLabel={labelOf}
        target={{
          label: target.label,
          when: target.when,
          name: target.name,
          menu: { value: aim, options: AIM_OPTIONS, onChange: (v) => setAim(v === "mix" ? "mix" : "frame") },
          onClear: aim === "mix" ? clearSelection : undefined,
        }}
        // The other tabs' notes listed here (§35.3) are on no format of this cut: no tag, no scope.
        formatTag={(n) => (ownIds.has(n.id) ? noteFormatTag(n, many) : null)}
        cardExtra={many && view ? (n) => !ownIds.has(n.id) ? null : (
          <FormatScope
            name="Note applies to"
            label={view.label}
            width={view.width}
            height={view.height}
            value={formatOf(n) === null ? "all" : "this"}
            lockedReason={n.box || n.pin || n.drawing ? BOX_REASON : null}
            onChange={(to) => void setNoteFormat(n, to === "all" ? null : view.id)}
          />
        ) : undefined}
        formatScope={many && view ? {
          label: view.label, width: view.width, height: view.height, value: scopeNow, onChange: setNoteScope,
          lockedReason: marked ? BOX_REASON : null, hint: scopeHint(view.label, scopeNow, marked),
        } : undefined}
        listFooter={(filter) => {
          // Review M6: the row counts, and lists, what the filter in use would.
          const shown = others.filter((n) => inFilter(n, filter));
          return shown.length > 0 ? (
            <OtherFormats
              notes={shown}
              version={version.id}
              viewsHere={formats}
              ownViews={ownViews}
              onShow={(id, n) => {
                // A drawn box refuses the switch (R7), and then there's nowhere to take focus.
                if (!marked) focusNote.current = { id: n.id, fallback: false };
                onFormatChange?.(id);
              }}
              onRestore={(n) => {
                focusNote.current = { id: n.id, fallback: false };
                void setNoteFormat(n, null);
              }}
            />
          ) : null;
        }}
        onSeek={(to, n) => showNote(n, to)}
        cardCompare={(n) => {
          if (!fixPair(n, video.versions)) return null;
          // Off while not comparing: neither side is pressed until one is shown.
          const side = compare?.id === n.id ? compare.side : null;
          return <div class="ncmp"><CompareSwitch side={side} onSide={(to) => showSide(n, to)} /></div>;
        }}
        sendBack={{ id: backId, set: setBackId }}
        attachments={(marked || grab) && (
          <>
            {box && (
              <span class="chipx"><Icon name="box" />Box<button aria-label="Remove box" onClick={() => setBox(null)}><Icon name="x" /></button></span>
            )}
            {pin && (
              <span class="chipx"><Icon name="pin" />Point<button aria-label="Remove point" onClick={() => setPin(null)}><Icon name="x" /></button></span>
            )}
            {drawing && (
              <span class="chipx">
                <Icon name="pen" />Drawing
                {/* Red, 4 Dec 2026: the colours the drawing uses, so the words can name them. */}
                <span class="pendots" role="img" aria-label={penColorsUsed(drawing.colors).map((c) => PEN_NAME[c]).join(", ")}>
                  {penColorsUsed(drawing.colors).map((c) => <i key={c} class={`pendot pen-${c}`} />)}
                </span>
                <button aria-label="Remove drawing" onClick={() => setDrawing(null)}><Icon name="x" /></button>
              </span>
            )}
            {grab && (
              <span class="chipx"><Icon name="image" />Frame {grab.match(/_f(\d+)\.png$/)?.[1]}<button aria-label="Remove frame" onClick={() => onGrabChange(video.id, null)}><Icon name="x" /></button></span>
            )}
          </>
        )}
      />
    </div>
  );
}
