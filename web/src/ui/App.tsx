import { HouseRules } from "./HouseRules.js";
import { agentName } from "../agent.js";
import { finalPrompt } from "../final.js";
import { copyText } from "./AskAgent.js";
import type { ComponentChildren } from "preact";
import { typing } from "../lib.js";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, ApiError, projectId } from "../api.js";
import {
  LOCKED_BRIEF, LOCKED_STORYBOARD, LOCKED_TAB, testFlags, STAGE_NAMES, agentPrompt, briefPrompt, briefSendPrompt, currentFormat, defaultVersion, filmLanes, filmPicks, firstView, formatChips, formatPrompt, foundChip, foundSignature, foundTotal,
  filmAfterShelving, inPlay, isPlanPage, noteOnFilm, scopeState, ROOT_PLAN, filmFromSearch, withFilm, type PlanPaths, labelOfId, latest, lockedFound, neighbourFormat, neighbourVideo, planProgress, planTarget, previousVersion, proxiesKey, cutJobs, readyPrompt, storySendPrompt, storyboardPrompt, versionFormats, type PlanPage,
  copyShortcut,
} from "../lib.js";
import { onLabel } from "../../../src/core/notes.js";
import { rulesPreamble } from "../../../src/core/shared.js";
import { shotNoteLabel, shotOfNote } from "../../../src/core/shotNotes.js";
import type { Shape } from "../visuals.js";
import { deskPlace, deskView, noteTarget, sendAgainOffer, takeCount, takeGroups, unfinishedLines, unsentCount, unsentEdits, viewForKey, type DeskView } from "../desk.js";
import type { AgentId, AgentStatus, Batch, BriefView, FoundCounts, FoundKind, Note, SendHandOver, Stage, StoryboardView, Video } from "../types.js";
import { useRushes } from "../useRushes.js";
import { Assets, type FoundRequest } from "./Assets.js";
import { Brief } from "./Brief.js";
import { FormatToggle } from "./FormatToggle.js";
import { Icon, STAGE_ICONS } from "./Icon.js";
import { AskAgent } from "./AskAgent.js";
import { Picture } from "./Picture.js";
import { Storyboard } from "./Storyboard.js";
import { References } from "./References.js";
import { Settings } from "./Settings.js";
import { refsFor, studyingNow } from "../../../src/core/referenceText.js";
import { PLAN_PANEL_ID, PlanEmpty, PlanSwitch, planTabId, type PlanTabRow } from "./Planning.js";
import { Script } from "./Script.js";
import { VariantTab } from "./VariantTab.js";
import { Voice } from "./Voice.js";
import { Booth } from "./Booth.js";
import { Visuals } from "./Visuals.js";
import { focusRow, useChangeLog } from "./ChangeLog.js";
import { localStore, recall, remember, type JumpTarget } from "../changelog.js";
import { CutMenu } from "./desk/CutMenu.js";
import { NoCutTimeline } from "./desk/NoCut.js";
import { AllShelved, FilmSelect, ShelvedBanner } from "./desk/FilmSelect.js";
import { MoreMenu } from "./desk/MoreMenu.js";
import { ShareMenu } from "./desk/ShareMenu.js";
import { undoKeys } from "./desk/UndoButton.js";
import { setUndoHost } from "../undo.js";
import { NotesPanel, PanelContext, PanelToggle, usePanelPlace, type NotesPanelProps, type PanelShared } from "./desk/NotesPanel.js";
import { ReviewTabs, type ReviewTabRow } from "./desk/ReviewTabs.js";
import { StatusBar } from "./desk/StatusBar.js";
import { TopBar } from "./desk/TopBar.js";
import { CutViewContext, HiddenPill, notesOpenIn, useCutView, VIEWS, ViewSwitch, type CutView } from "./desk/views.js";
import { CutsBin, CutsBinToggle, MonitorBar, useCutsBin } from "./desk/CutsBin.js";
import { ActivityPill } from "./agent/ActivityPill.js";
import { useNewCut, useNewLive, usePlaying } from "./agent/useNewCut.js";
import { rendersForFilm } from "../renders.js";
import { actOnSend, askNotificationsOnce, planLead, useFirstSend, WhyLine } from "./agent/FirstSend.js";
import { useAskNotify } from "../notify.js";
import { Workspaces } from "./desk/Workspaces.js";
import type { ReviewClock } from "./desk/frame.js";
import type { MixView } from "./desk/useMix.js";

declare global {
  interface Window {
    /** Test-only (`?test=1`): opens Assets › Found, filtered to a kind when given. */
    __rushesOpenFound?: (kind?: FoundKind) => void;
  }
}

// §26: the tabs that look at a film, and so are view-only while it is shelved (the others are not about one film).
const SHELVED_VIEW_ONLY: ReadonlySet<string> = new Set(["picture", "voice", "music", "sfx", "mix"]);
// §27, 5.4: Review's tabs, in order, with their names on the desk. The mix plays on the timeline (5.6): it has no tab.
const REVIEW_TABS: { view: Exclude<Stage, "script" | "visuals" | "mix" | "storyboard">; label: string }[] = [
  { view: "picture", label: "Timeline" },
  { view: "voice", label: "Voice" },
  { view: "music", label: "Music" },
  { view: "sfx", label: "Effects" },
];
// Assets isn't a review stage (§15.3): it's a dashboard-only view, kept out of Stage and handled as its own case throughout this file.
type View = DeskView;
/** What Send shows: a batch, or (from the Brief page) a message that is not recorded anywhere. */
type Sent = Pick<Batch, "id" | "prompt"> & { title?: string; why?: string | null; lead?: string | null };

/**
 * First run: the empty Picture page's main action. "Bring in a video" scans the project's folder now (as opening the desk
 * does), so a video just put there comes in as the first cut.
 */
function FirstCut({ onReview, toast }: { onReview: (kind: FoundKind) => void; toast: (m: string) => void }) {
  const [looking, setLooking] = useState(false);
  const look = async () => {
    setLooking(true);
    try {
      const r = await api.post<{ added?: unknown[]; found?: Record<string, number> }>("/api/found/scan", { wait: true });
      let added = r.added?.length ?? 0;
      // Asked for on an empty Picture page, the videos the scan sees as cuts come in, up to five; more go to Found.
      if (!added && (r.found?.cut ?? 0) > 0) {
        const { files } = await api.get<{ files: { path: string; kind: string }[] }>("/api/found");
        const cuts = files.filter((f) => f.kind === "cut");
        if (cuts.length > 5) return onReview("cut");
        const b = await api.post<{ added?: unknown[] }>("/api/found/bring-in", { files: cuts.map((f) => ({ path: f.path, kind: "cut" })) });
        added = b.added?.length ?? 0;
      }
      if (added) toast(`Brought in ${added === 1 ? "your video" : `${added} videos`}`);
      else toast("No videos in this folder yet. Put one in, then try again.");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setLooking(false);
    }
  };
  return (
    <>
      <button type="button" class="btn primary firstcut" disabled={looking} onClick={() => void look()}>
        <Icon name="folder" />
        {looking ? "Looking…" : "Bring in a video"}
      </button>
      <p class="firstline">Looks in this project's folder and brings in what it finds as your first cut.</p>
    </>
  );
}

/** §19.1: a locked tab's own page -- what it's for, what unlocks it, and a prompt to copy for your agent. */
function Locked({ tab, projectName, filmName, video = null, found, onReview, toast, paths = ROOT_PLAN }: { tab: Stage | "assets" | "brief" | "storyboard"; projectName: string; filmName: string | null; video?: string | null; found: FoundCounts | undefined; onReview: (kind: FoundKind) => void; toast: (m: string) => void; paths?: PlanPaths }) {
  const planning = tab === "brief" || tab === "storyboard";
  const { what, unlocks } = tab === "brief" ? LOCKED_BRIEF : tab === "storyboard" ? LOCKED_STORYBOARD : LOCKED_TAB[tab];
  const name = tab === "assets" ? "Assets" : tab === "brief" ? "Brief" : tab === "storyboard" ? "Storyboard" : STAGE_NAMES[tab];
  const icon = tab === "assets" ? "grid" : tab === "brief" ? "brief" : tab === "storyboard" ? "story" : STAGE_ICONS[tab];
  const prompt = tab === "brief" ? briefPrompt(projectName, filmName, paths) : tab === "storyboard" ? storyboardPrompt(projectName, filmName, paths) : agentPrompt(tab, projectName, filmName);
  // §20.5: when the folder holds files of this tab's kind, say so, and offer to look at them.
  const files = planning ? null : lockedFound(tab, found);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // First run: an empty Picture page leads with bringing in a video; the agent's prompt is the second way, and its text
  // only shows when the clipboard refuses it.
  const firstCut = !files && tab === "picture";
  const [showBox, setShowBox] = useState(!firstCut);
  return (
    <div class={`emptypage locked${firstCut ? " firstrun" : ""}`}>
      <Icon name={icon} />
      <h2>{name}</h2>
      <p>{what}</p>
      {firstCut ? <FirstCut onReview={onReview} toast={toast} /> : <p>{unlocks}</p>}
      {(showBox || !firstCut) && <textarea class="promptbox mono" readOnly rows={4} ref={boxRef} value={prompt} aria-label="Prompt for your agent" />}
      {/* §38.7: with Send to AI on, the prompt goes straight to the agent; Copy stays beside it. */}
      <AskAgent
        prompt={prompt}
        label={`${name.toLowerCase()}${filmName ? ` for ${filmName}` : ""}`}
        video={video}
        toast={toast}
        quiet={firstCut}
        copyWords={firstCut ? "Copy a prompt for your agent" : undefined}
        onCopyRefused={() => {
          // The clipboard was refused: the prompt is shown and selected instead, so say what to press.
          setShowBox(true);
          setTimeout(() => boxRef.current?.select());
          boxRef.current?.select();
          return `Prompt selected: press ${copyShortcut(navigator.platform)}`;
        }}
      />
      {firstCut && (
        <p class="firstline demo">
          Just looking? Run <code>npx -y rushes demo</code>.
        </p>
      )}
      {files && (
        <p class="foundline">
          <span>{files.text}</span>
          <button type="button" class="btn" aria-label={files.review} onClick={() => onReview(files.kind)}>
            Review
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * The Plan pages' notes panel. A half-typed note in it is pending, as in Review's views (final review I2): the desk refuses
 * a switch that would unmount it or aim it elsewhere, and lets go once the panel itself goes.
 */
function PlanNotesPanel({ onPendingChange, ...props }: NotesPanelProps & { onPendingChange(pending: boolean): void }) {
  useEffect(() => () => onPendingChange(false), []);
  return <NotesPanel {...props} onTextChange={onPendingChange} />;
}


/** §36.7: a remembered on/off for this browser, read safely (a private window refuses storage; then it is off). */
const readFlag = (key: string): boolean => recall(localStore(), key) === "1";
const writeFlag = (key: string, on: boolean): void => remember(localStore(), key, on ? "1" : null);

export function App() {
  const { state, assets, problem, wrongProject, refresh, proxyJobs, noteProxyJob, agent, noteAgent, renders } = useRushes();
  // §28: the agent menu's opener, which the Send to AI row puts here.
  const agentMenu = useRef<(() => void) | null>(null);
  const [stage, setStage] = useState<View | null>(null);
  // §31.5: the selected film is in the URL (?film=<id>), so a reload or a shared link keeps it.
  const [videoId, setVideoId] = useState<string | null>(() => filmFromSearch(location.search));
  const [versionId, setVersionId] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  // §26: a toast may carry one action (Undo after shelving a film).
  const [toastAction, setToastAction] = useState<{ label: string; run(): void } | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  // §24: the planning page you were last on, which Shift 1 returns to (Script, the old key 1, until you open Brief).
  const [planLast, setPlanLast] = useState<PlanPage>("script");
  // §27, 5.3: the Review tab you were last on, which the Review workspace opens on.
  const [reviewLast, setReviewLast] = useState<View>("picture");
  // The Brief and Storyboard pages register how to wait for their saves here, for Send.
  const planSettle = useRef<(() => Promise<unknown>) | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  // True while Rushes, not you, is holding the cut on screen because marks are pending.
  const [held, setHeld] = useState(false);
  // §27, 5.5 (final review I3): each film's one playhead across the Review tabs, keyed by video id ("" with no film). The
  // mounted Review tab hands over its live time (liveClock) and leaves it here when it goes; the next tab starts here.
  const reviewTimes = useRef(new Map<string, number>());
  const liveClock = useRef<{ film: string; read: () => number } | null>(null);
  const reviewClock = useRef<ReviewClock>({
    at: (film) => reviewTimes.current.get(film) ?? 0,
    attach: (film, read) => {
      const mine = { film, read };
      liveClock.current = mine;
      return () => {
        reviewTimes.current.set(film, read());
        if (liveClock.current === mine) liveClock.current = null;
      };
    },
  }).current;
  // The Timeline's mute and solo for the film on screen: kept across the Review tabs, let go by a film switch.
  const mixView = useRef<MixView | null>(null);
  // Each film's pending grab (a screenshot waiting to be attached to its next note), keyed by
  // video id. This is the single source of truth: Picture holds no copy of its own, so there's
  // nothing for a remount to get stale against, and a film's entry survives a switch away and
  // back, or a trip to another tab, without needing to be threaded through per-switch memory.
  const [grabs, setGrabs] = useState<Record<string, string | null>>({});
  const toastTimer = useRef<number | undefined>(undefined);
  // Per-film memory: version choice and hold state, so switching films and coming back doesn't
  // lose your place (the playhead is reviewTimes'). Keyed by video id.
  const memory = useRef(new Map<string, { versionId: string | null; held: boolean }>());
  // The playing <video> element, forwarded up from Picture, so a switch can pause it before it unmounts.
  const playerRef = useRef<HTMLVideoElement | null>(null);
  // Tells Picture whenever its pending grab changes, so App can remember it per film.
  const setGrabFor = (forVideo: string, grab: string | null) => setGrabs((g) => ({ ...g, [forVideo]: grab }));
  // §36.7: the toolbar's Proxies, on or off for this browser and project (each viewer's connection differs). Off by default.
  const [proxiesOn, setProxiesOnState] = useState(() => readFlag(proxiesKey(projectId() ?? "")));
  const setProxiesOn = (on: boolean) => {
    setProxiesOnState(on);
    writeFlag(proxiesKey(projectId() ?? ""), on);
  };
  // §36.7: the notes panel's Proxies tab is the one on show.
  const [proxiesTab, setProxiesTab] = useState(false);
  // Desk views, round 3, task N: the notes panel's Picks tab is on show.
  const [picksTab, setPicksTab] = useState(false);
  // §21.5: each film's chosen format, in memory only; a fresh load shows the primary.
  const [formatChoice, setFormatChoice] = useState<Record<string, string>>({});
  // R2: the primary's shape as the player measured it, for a cut stored with no size.
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  // R7: a drawn box belongs to the format on screen, so a switch waits for it.
  const [boxPending, setBoxPending] = useState(false);
  // m2: an In, a range or a box marked on the Timeline, which another cut would drop: the Cut menu waits for them.
  const [marksPending, setMarksPending] = useState(false);
  // Proxy jobs whose failure has already been toasted, so each is said once.
  const toastedFailures = useRef(new Set<string>());

  // `ms`: how long it stays, for a message that takes longer than a glance to read.
  const toast = (message: string, ms = 2400, action: { label: string; run(): void } | null = null) => {
    setToastText(message);
    setToastAction(action);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToastText(null);
      setToastAction(null);
    }, ms);
  };
  // Red, 4 Dec 2026: Undo of a note removed or added says what it did here, and reads the page again.
  setUndoHost({ toast, refresh: () => void refresh() });
  // I3: a batch handed over from the dialog's Set up closes the dialog (a toast says what became of it).
  const firstSend = useFirstSend(agent, noteAgent, toast, (f) => setSent((s) => s && (f && !f.dialog ? null : { ...s, why: f?.why ?? null })));
  useAskNotify(agent);
  // §20.5: a request to open Assets › Found (the header chip), and what the chip last said while Found was open.
  const [foundRequest, setFoundRequest] = useState<FoundRequest>({ n: 0, pending: false });
  const [foundSeen, setFoundSeen] = useState<string | null>(null);
  // §46.3: a request to open Assets › Brand (the toast's Change when the agent set the brand).
  const [brandRequest, setBrandRequest] = useState(false);
  // §45.2, §46.6: Settings, from the gear.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The agent may set the project's brand (Red, 6 Dec 2026); the desk says so, with Change. Not on the first state read.
  const lastBrandAt = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const b = state?.brand;
    if (!b) return;
    if (lastBrandAt.current === undefined) return void (lastBrandAt.current = b.setAt);
    if (b.setAt === lastBrandAt.current) return;
    lastBrandAt.current = b.setAt;
    if (b.setBy !== "agent") return;
    const who = agent?.agent ? agentName(agent.agent) : "Your agent";
    toast(b.label ? `${who} set this project's brand to ${b.label}` : b.pack ? `${who} set this project's brand to ${b.pack}, which isn't on this computer` : `${who} cleared this project's brand`, 6000, {
      label: "Change",
      run: () => { setBrandRequest(true); setStage("assets"); },
    });
  }, [state?.brand?.setAt]);
  // §46.4: a save offer arriving says so, with Look first (Assets › Brand, where it waits with Keep and No thanks).
  const seenOffers = useRef<Set<string> | null>(null);
  useEffect(() => {
    const offers = state?.brand?.offers;
    if (!offers) return;
    const fresh = seenOffers.current ? offers.filter((o) => !seenOffers.current!.has(o.id)) : [];
    seenOffers.current = new Set(offers.map((o) => o.id));
    if (!fresh.length) return;
    const who = agent?.agent ? agentName(agent.agent) : "Your agent";
    toast(fresh.length === 1 ? `${who} offers to save ${fresh[0].label}` : `${who} offers ${fresh.length} pieces for the brand pack`, 6000, {
      label: "Look first",
      run: () => { setBrandRequest(true); setStage("assets"); },
    });
  }, [state?.brand?.offers?.map((o) => o.id).join(",")]);
  // §27, 5.7: the notes panel, in Review and Plan: its width and whether it is shown, and its Activity tab (the Change Log),
  // whose dot says lines arrived since it was last on screen.
  const panel = usePanelPlace();
  // Red, 3 Dec 2026: the cut's three views (Theatre, Cutting room, Tracks), remembered per project. Cutting room is the
  // desk as it was, so a project opens there until someone picks another view.
  // Task V (Red, 4 Dec 2026): a switch names the view for a moment; Tracks on the Timeline says how to get the small picture.
  const pipHint = useRef(false);
  const cutView = useCutView(projectId() ?? "", "cutting", (v) => toast(`${VIEWS.find((x) => x.id === v)!.label}${v === "tracks" && pipHint.current ? " · P shows a small picture" : ""}`, 1600));
  // The notes panel as the view in force has it (task V: each view keeps its own), for what reads it before that is known.
  const notesNow = useRef({ open: panel.shown, set: (_open: boolean) => undefined as void, toggle: () => undefined as void });
  /** Whether the film on screen has a cut, and Cutting room's bin toggle, for the keys (set once both are known). */
  const hasCutNow = useRef(false);
  const binToggle = useRef(() => undefined as void);
  // Desk views round 3: Cutting room's Cuts bin, open or closed per project.
  const cutsBin = useCutsBin(projectId() ?? "");
  /** The view in force, or null where there is none (no cut on screen, another tab, a narrow window). Read by the keys. */
  const dvRef = useRef<CutView | null>(null);
  // House rules has no notes panel (Red, 4 Dec 2026): it is full width.
  // §44: nor has the Booth: its notes are written on its takes in Voice.
  const panelHere = !!stage && stage !== "rules" && stage !== "references" && stage !== "booth" && (deskPlace(stage).workspace === "review" || deskPlace(stage).workspace === "plan");
  // §31.5: the "new" dot is the film's: its newest line among those its Activity shows, seen per film.
  const filmOnScreen = state?.project.videos.find((v) => v.id === videoId) ?? state?.project.videos.find(inPlay);
  const filmHead = filmOnScreen && state?.films?.[filmOnScreen.id] ? state.films[filmOnScreen.id].log : state?.log;
  const changeLog = useChangeLog(projectId() ?? "", filmHead, (open) => open && panelHere && notesNow.current.open, (state?.project.videos.length ?? 0) > 1 ? filmOnScreen?.id ?? null : null);
  // Send is to be brought into view and focused once the notes panel it opened is on screen (the status bar's Send).
  const [reveal, setReveal] = useState(false);
  const panelToggle = useRef<HTMLButtonElement>(null);
  // A note box to focus once the panel that holds it is on screen (revealNotes).
  const afterReveal = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const then = afterReveal.current;
    if (!then) return;
    afterReveal.current = null;
    then();
  });
  // §27, 5.8: the script line a note on a Plan page is about, picked by working in its row.
  const [planLine, setPlanLine] = useState<{ id: string; label: string } | null>(null);
  // §38.4: the Storyboard page's shot in the frame (by film), the region or point drawn on it, and the note picked.
  const [sbAt, setSbAt] = useState<Record<string, number>>({});
  const [sbShape, setSbShape] = useState<Shape | null>(null);
  const [sbSel, setSbSel] = useState<string | null>(null);

  // §19.5: a proxy that fails says why, in whichever tab is open; the bar returns to the offer.
  useEffect(() => {
    for (const p of Object.values(proxyJobs)) {
      if (p.state !== "failed" || toastedFailures.current.has(p.job)) continue;
      toastedFailures.current.add(p.job);
      toast(p.reason ?? "Couldn't make the proxy");
    }
  }, [proxyJobs]);

  // First load: pick a tab and a video.
  useEffect(() => {
    if (!state) return;
    if (stage === null) {
      const first = deskView(firstView(state.tabs, state.brief)) as Stage | "brief";
      setStage(first);
      // Opened on a planning page, so Shift 1 comes back to it rather than to Script.
      if (isPlanPage(first)) setPlanLast(first);
    }
    // §26: open on a film in play. With every film shelved nothing is open until one is picked from the Shelved list.
    const first = state.project.videos.find(inPlay);
    if (videoId === null && first) setVideoId(first.id);
  }, [state]);

  // §31.5: the film on screen goes in the URL (?film=<id>), replacing the entry rather than adding one, so a reload or a
  // shared link opens on it. With one film the URL stays as it was (§31.7), unless it already names one.
  const urlFilm = state?.project.videos.find((v) => v.id === videoId) ?? state?.project.videos.find(inPlay);
  useEffect(() => {
    if (!state || !urlFilm) return;
    const named = filmFromSearch(location.search);
    if (state.project.videos.length < 2 && named === null) return;
    const search = withFilm(location.search, urlFilm.id);
    if (search !== location.search) history.replaceState(history.state, "", `${location.pathname}${search}${location.hash}`);
  }, [urlFilm?.id, state?.project.videos.length]);

  // The tab's title follows the project's name as soon as it's known.
  useEffect(() => {
    if (state?.project.name) document.title = `${state.project.name} · Rushes`;
  }, [state?.project.name]);

  // Follow the locked version if there is one, otherwise the newest, unless you've chosen another.
  // §26: a shelved film is the current one only when it was opened from the Shelved list; otherwise the first film in play.
  const video = state?.project.videos.find((v) => v.id === videoId) ?? state?.project.videos.find(inPlay);
  const newest = latest(video);
  const target = defaultVersion(video);
  const version = video?.versions.find((v) => v.id === versionId) ?? target;
  const locked = !!video?.lockedVersion;
  const fps = version?.fps ?? state?.project.fps ?? 30;
  // §21: this cut's formats, the chips and the one on screen.
  const filmNotes = state?.notes.notes.filter((n) => n.stage === "picture" && noteOnFilm(n, video?.id, state.project.videos)) ?? [];
  const views = version ? versionFormats(version, measured[version.file]) : [];
  const before = video && version ? previousVersion(video, version.id) : undefined;
  const format = currentFormat(views, video ? formatChoice[video.id] : undefined);
  const missingFiles = new Set(assets.filter((a) => a.kind === "cut" && a.missing).map((a) => a.path));
  const chips = version
    ? formatChips({ views, previous: before ? versionFormats(before) : [], current: format, versionDuration: version.duration, notes: filmNotes, missing: missingFiles })
    : [];
  /** Switches the format on screen; false when it's refused (a drawn box waits), so focus can stay put. */
  const switchFormat = (id: string): boolean => {
    if (!video || id === format) return false;
    if (boxPending) {
      toast(`Add or clear your box on ${format ? labelOfId(format) : "this format"} first`);
      return false;
    }
    setFormatChoice((c) => ({ ...c, [video.id]: id }));
    return true;
  };

  const [playing, onSoundPlaying] = usePlaying(playerRef);
  // A new cut arriving mid-review mustn't rewind the player or drop pending marks. So the
  // moment something's pending, hold the cut on screen; a newer one then waits behind a chip.
  // Holding before the cut arrives means the player never renders the new cut, even once.
  useEffect(() => {
    if ((pending || playing) && versionId === null && target) {
      setVersionId(target.id);
      setHeld(true);
    } else if (!pending && !playing && held && versionId === target?.id) {
      setVersionId(null);
      setHeld(false);
    }
  }, [pending, playing, versionId, target?.id]);
  // A version pin that now matches where the film would follow anyway — e.g. one left over
  // from peeking at a newer cut via the "vN ready" chip, now that an unlock has made that
  // cut the default — is cleared. Otherwise it would keep overriding "follow" even once it's
  // redundant, silently stopping the film from auto-following the next cut that arrives.
  useEffect(() => {
    if (!held && versionId !== null && versionId === target?.id) setVersionId(null);
  }, [target?.id, held, versionId]);
  // §27, 5.2: the Cut button carries a dot whenever a newer cut than the one on screen exists, and either the video is
  // locked (so nothing would otherwise tell you a newer one arrived) or the cut is held.
  const readyVersionId = newest && version && newest.id !== version.id && (locked || held) ? newest.id : null;
  // m2: another cut would drop a marked In, range or box on the Timeline: it waits for them, as the Film menu does. A
  // half-typed note is kept across a cut, so it does not hold the menu. Picking the version the film would follow anyway
  // collapses back to "follow" (null); anything else pins it, including the newest on a locked film (what you asked for).
  const pickCut = (id: string) => (marksPending ? toast("Add or clear your note first") : (setVersionId(id === target?.id ? null : id), setHeld(false)));
  // §28: a new cut from the agent switches, or waits behind a Show and a dot while the picture is held.
  const unseenCut = useNewCut({ film: video?.id ?? null, versions: video?.versions.map((v) => v.id) ?? [], shown: version?.id, busy: playing || pending || marksPending || locked, select: pickCut, toast });
  // §43.1: a newer edit of the film's Live page is told as a new cut is: Live shows on the newest cut.
  const unseenLive = useNewLive({ film: video?.id ?? null, at: video?.live?.at ?? null, newest: newest ?? null, shown: version?.id, busy: playing || pending || marksPending || locked, select: pickCut, toast });

  /** Switches to another film, remembering this one's place and restoring the other's. Refused while marks are pending. */
  const switchFilm = (newId: string) => {
    if (newId === video?.id) return;
    if (video && pending) return toast(`Add or clear your note on ${video.name} first`);
    // Read the mounted Review tab's live time directly, and pause the picture before it unmounts: React state for the
    // playhead can lag behind what's actually on screen (e.g. mid-play, or a burst of seeks), so this is the only way
    // to be sure what's saved matches what was really showing. The other film's tabs start at its own playhead.
    if (video) {
      playerRef.current?.pause();
      const live = liveClock.current;
      if (live && live.film === video.id) reviewTimes.current.set(video.id, live.read());
      memory.current.set(video.id, { versionId, held });
    }
    const saved = memory.current.get(newId);
    mixView.current = null;
    setVideoId(newId);
    setVersionId(saved?.versionId ?? null);
    setHeld(saved?.held ?? false);
  };

  /**
   * §43.4: a done render's Open. Goes to the film and shows that cut, normalised against that film's own default (not the
   * film you were on), so the row's cut shows even when its film is locked or already has a newer cut. Refused while a
   * note is half typed, as switching films is, or while marks wait on the Timeline, as picking a cut is.
   */
  const openCut = (filmId: string, versionId: string) => {
    if (video && pending) return toast(`Add or clear your note on ${video.name} first`);
    if (marksPending) return toast("Add or clear your note first");
    const film = state?.project.videos.find((v) => v.id === filmId);
    if (!film) return;
    switchFilm(film.id);
    setVersionId(versionId === defaultVersion(film)?.id ? null : versionId);
    setHeld(false);
  };

  const toggleLock = async () => {
    if (!video || !version) return;
    try {
      await api.put<{ video: Video }>(`/api/videos/${video.id}/lock`, { version: video.lockedVersion ? null : version.id });
      void refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  // §42.4: Final render. Locks the cut on screen (unless the film is already locked) and sends the agent the final job;
  // with Send to AI off, the job is copied to paste to an agent.
  const requestFinal = async () => {
    if (!video || !version) return;
    try {
      let cut = version;
      if (video.lockedVersion) cut = video.versions.find((v) => v.id === video.lockedVersion) ?? version;
      else await api.put<{ video: Video }>(`/api/videos/${video.id}/lock`, { version: version.id });
      const prompt = finalPrompt(video, cut);
      const r = await api.post<{ agent: { handedTo: AgentId | null; why?: string; starting?: boolean } }>("/api/agent/ask", { prompt, label: `the final render of ${video.name}`, video: video.id });
      if (r.agent.handedTo) toast(`Final render of ${cut.id} sent to ${agentName(r.agent.handedTo)}`);
      else await copyText(prompt, toast, `${r.agent.why ?? "It couldn't be sent"}, so the final-render job is copied instead`);
      void refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  // §26: shelve a film, or restore it. The Film menu acts on the film you are in; the Shelved list can restore any.
  const [shelvedRequest, setShelvedRequest] = useState(0);
  // m6: a request to open the Cut menu on its lock row (the status bar's "lock picture").
  // The latest switchFilm, for the Undo on a toast made a render ago (its own closure would still see the old film).
  const switchFilmRef = useRef(switchFilm);
  switchFilmRef.current = switchFilm;
  /** True when the change was made: Undo goes back to the film only then. */
  const setShelved = async (film: Video, shelved: boolean): Promise<boolean> => {
    if (!state) return false;
    // Shelving the film you are in moves you to another film, so it waits for a half-typed note, as switching films does.
    if (shelved && film.id === video?.id && pending) return toast(`Add or clear your note on ${film.name} first`), false;
    try {
      await api.put<{ video: Video }>(`/api/videos/${film.id}/shelve`, { shelved });
      if (shelved && film.id === video?.id) {
        const next = filmAfterShelving(state.project.videos, film.id);
        if (next) switchFilm(next);
        else setVideoId(null);
      }
      void refresh();
      if (shelved) {
        toast(`“${film.name}” shelved`, 6000, { label: "Undo", run: () => void setShelved(film, false).then((ok) => ok && switchFilmRef.current(film.id)) });
      } else {
        toast(`“${film.name}” restored`);
      }
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  };
  const toggleShelved = () => {
    if (video) void setShelved(video, !video.shelved);
  };

  /** §22.8 (R18): a Change Log row opens what it's about: a cut on Picture at its version, a variant on its tab. */
  const jump = (to: JumpTarget) => {
    if (pending) return toast("Add or clear your note first");
    if (to.tab === "assets") return showAssets();
    if (to.video && to.video !== video?.id) switchFilm(to.video);
    if (to.version) {
      const film = state?.project.videos.find((v) => v.id === (to.video ?? video?.id));
      setVersionId(to.version === defaultVersion(film)?.id ? null : to.version);
      setHeld(false);
    }
    // Assets › Cuts: a format row's Open in Review shows that format.
    if (to.format) {
      const film = to.video ?? video?.id;
      if (film) setFormatChoice((c) => ({ ...c, [film]: to.format! }));
    }
    const view = deskView(to.tab);
    setStage(view);
    if (deskPlace(view).workspace === "review") setReviewLast(view);
    setSent(null);
    if (to.row) focusRow(to.row);
  };

  // §31.5: the Review tabs' counts, to-do dots and unlocking, and the Plan switch's, are the film's.
  const tabs = (video && state?.films?.[video.id]?.tabs) || state?.tabs || [];
  const filmPlan = video ? state?.films?.[video.id] : undefined;
  const tab = (s: Stage) => tabs.find((t) => t.stage === s);
  const chip = foundChip(state?.found);
  // Found files are worth opening Assets for even before anything is registered: More's Bring in leads there.
  const assetsUnlocked = assets.length > 0 || chip !== null;
  // Leaving a view unmounts it, so a note in the making there (the same `pending` that holds the
  // film and New take) would be lost: refuse the switch instead, by click or by number key. A locked
  // tab always opens (§19.1): it shows its own page rather than a toast.
  const show = (asked: Stage | "brief" | "storyboard" | "references" | "rules" | "booth") => {
    const s = deskView(asked) as Stage | "brief" | "storyboard" | "references" | "rules" | "booth";
    if (pending && s !== stage) return toast("Add or clear your note first");
    setStage(s);
    setSent(null);
    if (isPlanPage(s)) setPlanLast(s);
    if (deskPlace(s).workspace === "review") setReviewLast(s);
  };
  /** Shift 1: the planning page last used if it has something in it, else the first that does. */
  const planKey = () => {
    // §41: House rules is never the fallback: Shift 1 opens it only when it was the last Plan page used.
    const open = { brief: !!(filmPlan ?? state)?.brief.exists, script: !!tab("script")?.unlocked, storyboard: !!(filmPlan ?? state)?.storyboard.exists, rules: planLast === "rules", references: planLast === "references" };
    show(planTarget(planLast, open));
  };
  const showAssets = () => {
    if (pending && stage !== "assets") return toast("Add or clear your note first");
    setStage("assets");
    setSent(null);
  };
  /** Opens Assets › Found, filtered to one kind when given (the header chip; a locked tab's Review). */
  const openFound = (kind?: FoundKind) => {
    if (pending && stage !== "assets") return toast("Add or clear your note first");
    setFoundRequest((r) => ({ n: r.n + 1, kind, pending: true }));
    setStage("assets");
    setSent(null);
  };

  // Test-only (`?test=1`): what a locked tab's Review button does, which has no way in from the page yet.
  const openFoundRef = useRef(openFound);
  openFoundRef.current = openFound;
  useEffect(() => {
    if (testFlags(location.search).test) window.__rushesOpenFound = (kind) => openFoundRef.current(kind);
  }, []);

  // A layout effect, not a plain one: a plain effect's re-registration is deferred past the next
  // paint, so a key pressed right after a DOM update that this same closure needs (e.g. `]` then
  // `[` again, both switching films) could still hit the previous render's stale closure. The
  // layout effect re-binds synchronously with the commit instead.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // §21.5 (R1): Alt+← and Alt+→ step through the formats; [ and ] stay with films (§14.2).
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        if (stage !== "picture" || typing(e.target)) return;
        e.preventDefault();
        const next = neighbourFormat(chips, format, e.key === "ArrowRight" ? 1 : -1);
        if (next) switchFormat(next);
        return;
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      // Red, 4 Dec 2026 (round 3, the mockup's keys): by key position (e.code), so any layout. 1 to 3 pick a view; Shift with
      // 1 to 8 the places the number keys had (§27, 5.3): 1 Plan (the page last used), 2 and 6 the timeline, 3 to 5 the
      // sounds, 7 Visuals, 8 Assets.
      const dv = dvRef.current;
      const digit = /^Digit([1-8])$/.exec(e.code)?.[1] ?? null;
      if (digit && e.shiftKey) {
        e.preventDefault();
        const to = viewForKey(digit, planLast);
        if (digit === "1") planKey();
        else if (to === "assets") showAssets();
        else if (to) show(to);
        return;
      }
      const k = e.key.toLowerCase();
      if (!e.shiftKey && !e.repeat && (digit === "1" || digit === "2" || digit === "3")) {
        const v = VIEWS[Number(digit) - 1].id;
        // Elsewhere (a Plan page, Assets, Visuals) the key takes you to the review tab you were on, in that view.
        if (!dv && deskPlace(stage ?? "picture").workspace !== "review" && hasCutNow.current) show(reviewLast as Stage);
        if (dv || hasCutNow.current) {
          e.preventDefault();
          cutView.setView(v);
        }
        return;
      }
      // §47.2: 4 opens References when Plan is showing. Plain 1 to 3 leave Plan for the cut's views; 4 has nothing else.
      if (!e.shiftKey && !e.repeat && digit === "4" && isPlanPage(stage) && state?.references !== undefined) {
        e.preventDefault();
        show("references");
        return;
      }
      if (dv && !e.repeat && e.key === "`") {
        e.preventDefault();
        cutView.flip();
        return;
      }
      // H hides the panels in every view (Red, 4 Dec 2026), not only Theatre.
      if (dv && !e.repeat && !e.shiftKey && k === "h") {
        e.preventDefault();
        cutView.setHidden(!cutView.hidden);
        return;
      }
      // N folds the notes away and brings them back, as \ does; the note tool is M now.
      if (!e.shiftKey && !e.repeat && k === "n" && panelHere) {
        e.preventDefault();
        notesNow.current.toggle();
        return;
      }
      // B: Cutting room's Cuts bin; anywhere else a cut is, a toast says where it lives.
      if (!e.shiftKey && !e.repeat && k === "b" && hasCutNow.current) {
        e.preventDefault();
        if (dv === "cutting" && stage === "picture") binToggle.current();
        else toast("The Cuts bin lives in Cutting room · 2");
        return;
      }
      // P: Tracks' small picture on the Timeline; elsewhere a toast. Proxies moved to Shift P.
      if (!e.shiftKey && !e.repeat && k === "p" && hasCutNow.current) {
        e.preventDefault();
        if (dv === "tracks" && stage === "picture") cutView.setPip(!cutView.pip);
        else toast(dv === "tracks" ? "The small picture is on the Timeline" : "P shows a small picture in Tracks · 3");
        return;
      }
      // Not on key repeat: a held key would shelve the next film too, and the next.
      if (e.key === "S" && e.shiftKey && !e.repeat) toggleShelved();
      if ((e.key === "[" || e.key === "]") && state) {
        const nxt = neighbourVideo(state.project.videos, videoId, e.key === "]" ? 1 : -1);
        if (nxt) switchFilm(nxt);
      }
      if (e.key === "?") setKeysOpen((o) => !o);
      // §27, 5.7: \ hides and shows the notes panel (the drawer, under 1100 px), where there is one.
      if (e.key === "\\" && panelHere && !e.repeat) {
        e.preventDefault();
        notesNow.current.toggle();
      }
      if (e.key === "Escape") {
        setKeysOpen(false);
        setSent(null);
        if (cutView.hidden) cutView.setHidden(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const headRef = useRef<HTMLElement>(null);
  // §27, 5.1: the room inside the work area, as --work-h on it, so Picture can cap its player at it (the timeline and the
  // note box stay on screen with a tall cut) and Visuals can fill it. It follows the work area's own size: a banner, a
  // taller top bar or a resized window all change it without a render.
  const bodyRef = useRef<HTMLElement>(null);
  const shellUp = !!state && !!stage;
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const place = () => {
      const cs = getComputedStyle(el);
      const h = `${Math.max(0, Math.round(el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)))}px`;
      if (el.style.getPropertyValue("--work-h") !== h) el.style.setProperty("--work-h", h);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shellUp]);

  // Send sends the whole project from whichever tab it is pressed on: every tab's open notes
  // on every film in play and the changed script lines (one batch), plus what changed in the brief and
  // the storyboard. Those two have no batch: their files are the record, so they are only lines to paste.
  const send = async ({ asked = agent?.asked !== false, status = agent }: { asked?: boolean; status?: AgentStatus | null } = {}) => {
    if (!state || !stage) return;
    setKeysOpen(false);
    if (!asked && unsent > 0) return firstSend.open();
    if (status?.on) askNotificationsOnce();
    // The Brief or Storyboard page waits for what you just typed to be saved, and is read as the server then has it.
    const settled = stage === "brief" || stage === "storyboard" ? await planSettle.current?.() : undefined;
    // §31.2.2: Send sends the selected film's brief, storyboard, script and notes alone.
    const plan = filmPlan ?? state;
    const brief = (stage === "brief" ? (settled as BriefView | undefined) : undefined) ?? plan.brief;
    const board = (stage === "storyboard" ? (settled as StoryboardView | undefined) : undefined) ?? plan.storyboard;
    const where = filmPlan?.paths ?? ROOT_PLAN;
    // On its own page, the brief's or storyboard's line always goes; elsewhere, only when something in it changed.
    const planning = [
      brief.exists && (stage === "brief" || brief.changed > 0) ? briefSendPrompt(state.project.name, video?.name ?? null, brief, where) : null,
      board.exists && (stage === "storyboard" || board.changed > 0) ? storySendPrompt(state.project.name, video?.name ?? null, board, where) : null,
    ].filter((line): line is string => line !== null);
    let batch: Batch | null = null;
    let handOver: SendHandOver | undefined;
    try {
      ({ batch, agent: handOver } = await api.post<{ batch: Batch; agent?: SendHandOver }>("/api/batches", video ? { video: video.id } : {}));
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "empty_batch")) return toast((e as Error).message);
    }
    // §28: the agent has the batch, or Stop or a failed start took it back: no dialog, only planning lines left to paste.
    const follow = batch ? actOnSend(handOver, status, toast) : null;
    if (follow && !follow.dialog) {
      void refresh();
      if (planning.length === 0) return;
      batch = null;
    }
    if (!batch && planning.length === 0) {
      if (stage === "brief" && !brief.exists) return toast("There's no brief yet: copy the prompt on this page for your agent");
      if (stage === "storyboard" && !board.exists) return toast("There's no storyboard yet: copy the prompt on this page for your agent");
      return toast(video && state.project.videos.length > 1 ? `Nothing open to send on ${video.name}` : "Nothing open to send on any tab");
    }
    // §41: a batch's prompt starts with the house rules already; a message of plan edits alone gets them here.
    const lead = batch ? "" : rulesPreamble({ rules: state.rules ?? [] });
    setSent(batch ? { id: batch.id, prompt: [batch.prompt, ...planning].join("\n\n"), why: follow?.why } : { id: "plan", title: "Message for your agent", prompt: [lead, ...planning].filter(Boolean).join("\n\n"), lead: planLead(follow, status) });
    setCopied(false);
    if (batch) void refresh();
  };
  // I3, Send again: each batch whose hand-over was refused (Send to AI on, agent not signed in…) goes to the agent again,
  // oldest first. Refused again, the copy dialog opens for that batch with why, as after Send.
  const sendAgain = async (waiting: Batch[], status: AgentStatus | null = agent) => {
    setKeysOpen(false);
    for (const b of waiting) {
      let handOver: SendHandOver | undefined;
      try {
        ({ agent: handOver } = await api.post<{ batch: Batch; agent: SendHandOver }>(`/api/batches/${encodeURIComponent(b.id)}/resend`, {}));
      } catch (e) {
        // Gone meanwhile (another tab sent it, or its notes were marked done): nothing to send for this one.
        if (e instanceof ApiError && (e.code === "batch_delivered" || e.code === "batch_not_waiting")) continue;
        void refresh();
        return toast((e as Error).message);
      }
      const follow = actOnSend(handOver, status, toast);
      if (follow.dialog) {
        setSent({ id: b.id, prompt: b.prompt, why: follow.why });
        setCopied(false);
        void refresh();
        return;
      }
    }
    void refresh();
  };
  const copy = async () => {
    if (!sent) return;
    try {
      await navigator.clipboard.writeText(sent.prompt);
      setCopied(true);
    } catch {
      toast("Couldn't reach the clipboard. Select the text and copy it.");
    }
  };

  if (!state || !stage) {
    return (
      <div class="shell">
        {problem ? <div class="banner"><Icon name="alert" />{problem}</div> : <div class="emptypage"><p>Loading…</p></div>}
      </div>
    );
  }

  // §31.5: everything below is the selected film's: its script, brief, storyboard and plan state, its tabs, its
  // Activity head and its notes (and the shared visuals'). `state` stays the whole project's, for what spans films
  // (the Film menu's counts, Activity's placing of older lines, the agent's run).
  const fstate = scopeState(state, video?.id);
  const paths = (video && state.films?.[video.id]?.paths) || ROOT_PLAN;
  // §27, 5.6: the Timeline tab lists the notes on the mix with the picture's.
  const pictureNotes = fstate.notes.notes.filter((n) => n.stage === "picture" || n.stage === "mix");
  /** A film's open notes on the tabs that look at it, for the Film menu and the status bar. */
  const openNotes = (vid: string) => state.notes.notes.filter((n) => n.status === "todo" && SHELVED_VIEW_ONLY.has(n.stage) && noteOnFilm(n, vid, state.project.videos)).length;
  // §27, 5.6: with no cut, the Timeline tab still opens when the film has a take in use or a note on the mix: the takes
  // play together there (what the Mix tab did), with the engine as the clock.
  const filmUse = filmPicks(state.picks, video?.id).use;
  const mixNotes = fstate.notes.notes.filter((n) => n.stage === "mix");
  const soundOnly = !version && (!!(filmUse?.voice || filmUse?.music || filmUse?.sfx) || mixNotes.length > 0) && (!!video || state.project.videos.length === 0);
  const timelineOpen = !!tab("picture")?.unlocked || soundOnly;
  const briefOpen = fstate.brief.exists || !!fstate.projectBrief?.exists;
  const unlocked = stage === "rules" || stage === "references" ? true : stage === "assets" ? assetsUnlocked : stage === "brief" ? briefOpen : stage === "storyboard" ? fstate.storyboard.exists : stage === "picture" ? timelineOpen : stage === "booth" ? timelineOpen && !!version : (tab(stage)?.unlocked ?? false);
  // §27: the Plan switch's pages, each with its tick and its dot, and the Plan workspace's tick (all three approved) and dot.
  const hasCut = !!tab("picture")?.unlocked;
  const progress = planProgress(fstate.brief, fstate.script.sections, fstate.storyboard);
  const approved = progress.brief === "ok" && progress.script === "ok" && progress.storyboard === "ok";
  // Ready to build shows while planning has begun (a brief or a storyboard) and no cut exists yet.
  const planning = fstate.build.started && !hasCut;
  const scriptTodo = tab("script")?.todo ?? 0;
  const rules = state.rules ?? [];
  // Red, 4 Dec 2026: each step on the Plan row says where it stands, in place of a lock.
  const lines = fstate.script.sections;
  const linesOk = lines.filter((x) => x.status === "approved").length;
  const sbView = fstate.storyboard;
  const planRows: PlanTabRow[] = [
    {
      page: "brief",
      name: "Brief",
      note: progress.brief === "ok" ? "Approved" : fstate.brief.exists ? "Draft" : briefOpen ? "Project brief" : "Not started",
      approved: progress.brief === "ok",
      open: fstate.brief.changed,
    },
    {
      page: "script",
      name: "Script",
      note: progress.script === "ok" ? "Approved" : lines.length > 0 ? `${linesOk} of ${lines.length} approved` : "Not started",
      approved: progress.script === "ok",
      open: scriptTodo,
    },
    {
      page: "storyboard",
      name: "Storyboard",
      note: progress.storyboard === "ok"
        ? "Approved"
        : sbView.exists
          ? sbView.total > 0 ? `${sbView.approved} of ${sbView.total} approved` : "Draft"
          : progress.script === "ok" ? "Ready to sketch" : "After the script",
      approved: progress.storyboard === "ok",
      open: sbView.changed,
    },
  ];
  // §41: the project's house rules: the count is the rules on; the dot is an offer waiting.
  const rulesButton = { on: rules.filter((r) => r.status === "on").length, offers: rules.filter((r) => r.status === "offered").length };
  // §47: the film's references and the project-wide ones (none from an older server).
  const filmRefs = refsFor(state.references ?? [], video?.id ?? null);
  const planOpen = fstate.brief.changed + fstate.storyboard.changed + scriptTodo;

  // §27: where the view sits on the desk, and each sound's takes on this film.
  const place = deskPlace(stage);
  const lanes = filmLanes(state.project.lanes, video?.id, state.project.videos);
  const use = filmUse;
  const sounds = {
    voice: takeGroups(lanes, "voice", use?.voice, video),
    music: takeGroups(lanes, "music", use?.music, video),
    sfx: takeGroups(lanes, "sfx", use?.sfx, video),
  };
  // What Send would send that has not been sent yet: Send's count.
  const inPlayIds = new Set(state.project.videos.filter(inPlay).map((v) => v.id));
  const unsentFrom = { notes: fstate.notes.notes, inPlay: inPlayIds, scriptTodo: tab("script")?.todo ?? 0, briefChanged: fstate.brief.changed, storyboardChanged: fstate.storyboard.changed };
  const unsent = unsentCount(unsentFrom);
  // I3: notes Send filed that never reached the agent (refused while Send to AI was on), and §35.7 notes the agent's turn
  // ended without answering (still sent): Send again offers them.
  // A batch copied while Send to AI was off is offered once it is on (30 Nov: turning it on after a Send stranded the notes).
  const offer = sendAgainOffer(state.batches.batches, state.notes.notes, { on: !!agent?.on, name: agentName(agent?.agent ?? null) });
  const again = offer === null ? null : { count: offer.count, text: offer.text, tone: offer.tone, onSendAgain: () => void sendAgain(offer.batches) };
  // Where Send is, for the status bar's Send on a page with no notes panel (Visuals, Assets): Plan when only the plan's
  // edits wait, else Review.
  const planOnly = fstate.notes.notes.every((n) => n.stage === "script" || n.status !== "todo" || n.batch !== null || (!!n.video && !inPlayIds.has(n.video)));
  const sendTo: View = planOnly && unsent > 0 && (fstate.brief.changed + fstate.storyboard.changed + (tab("script")?.todo ?? 0)) > 0
    ? (isPlanPage(stage) && stage !== "rules" && stage !== "references" ? stage : planLast !== "rules" && planLast !== "references" ? planLast : "script")
    : reviewLast;
  // Red, round 2: the status bar no longer says what is next. It keeps one thing: on a page with no notes panel, a way to
  // Send what waits, since Send lives in the panel.
  const statusSend = unsent > 0 && !panelHere ? { text: `Send ${unsent} ${unsentEdits(unsentFrom) > 0 ? (unsent === 1 ? "change" : "changes") : unsent === 1 ? "note" : "notes"}` } : null;
  const goSend = () => {
    if (pending) return toast("Add or clear your note first");
    show(sendTo as Stage);
    notesOpenAfter(sendTo !== stage);
    setProxiesTab(false);
    setPicksTab(false);
    changeLog.setOpen(false);
    setReveal(true);
  };
  const reviewRows: ReviewTabRow[] = REVIEW_TABS.map<ReviewTabRow>(({ view, label }) => ({
    view,
    label,
    icon: STAGE_ICONS[view],
    locked: view === "picture" ? !timelineOpen : !tab(view)?.unlocked,
    ask: LOCKED_TAB[view].ask,
    takes: view === "voice" || view === "music" || view === "sfx" ? takeCount(sounds[view]) : null,
    // The timeline holds the mix's notes too (§27, 5.6).
    todo: (tab(view)?.todo ?? 0) + (view === "picture" ? (tab("mix")?.todo ?? 0) : 0),
  }));
  // §44: the Booth, after Voice. It needs a cut to record against; its takes are counted on Voice, where they are reads.
  reviewRows.splice(2, 0, { view: "booth", label: "Booth", icon: "mic", locked: !timelineOpen || !version, ask: "a cut to record against", takes: null, todo: 0 });
  // §27, 5.3: before there is anything to review (no cut, no takes), Review is the page that asks for cut 1, with no tabs.
  const reviewTabsShown = place.workspace === "review" && reviewRows.some((r) => !r.locked);
  // Theatre and Tracks need a cut and room, on the Timeline tab or (round 2, Red 4 Dec 2026) a sound's tab: elsewhere the
  // desk is as it always was.
  const soundTab = stage === "voice" || stage === "music" || stage === "sfx";
  const dv: CutView | null = !!video && !!version && !panel.narrow && ((stage === "picture" && !soundOnly) || (soundTab && unlocked) || stage === "booth") ? cutView.view : null;
  dvRef.current = dv;
  hasCutNow.current = !!video && !!version;
  pipHint.current = stage === "picture" && !cutView.pip;
  // H in any view (task V): the picture alone, as Theatre shows it with its panels hidden.
  const dvHidden = dv !== null && cutView.hidden;
  const dvClass = dv ? (dvHidden ? " dv-theatre dv-hid" : ` dv-${dv}${dv === "tracks" && cutView.pip && stage === "picture" ? " dv-pip" : ""}`) : "";
  // Task V (Red, 4 Dec 2026): each view keeps its notes open or folded; Tracks starts with them closed. Elsewhere (a Plan
  // page, a narrow window) the notes panel is as it always was.
  const notesOpen = dv ? notesOpenIn(cutView.panels, dv, panel.shown) : panel.shown;
  const setNotesOpen = (open: boolean) => (dv ? cutView.setNotes(dv, open) : panel.setShown(open));
  notesNow.current = { open: notesOpen, set: setNotesOpen, toggle: () => setNotesOpen(!notesOpen) };
  /** Opens the notes, on this page or (`moved`) on the Review tab just shown, whose view keeps its own. */
  const notesOpenAfter = (moved: boolean) => {
    if (!moved) return setNotesOpen(true);
    panel.setShown(true);
    cutView.setNotes(cutView.view, true);
  };
  binToggle.current = () => {
    cutView.glide();
    cutsBin.toggle();
  };
  // The format on screen; with one format, that one.
  const formatLabel = (views.find((f) => f.id === format) ?? views.find((f) => f.primary) ?? views[0])?.label ?? null;
  const foundUnseen = chip !== null && foundSignature(state.found) !== foundSeen && foundTotal(state.found?.counts) > 0;

  // §27, 5.7: what every notes panel shares, wherever it is mounted.
  const panelShared: PanelShared = {
    log: changeLog,
    activity: {
      projectId: projectId() ?? "",
      head: fstate.log,
      // §43.9: a running render's line in Activity shows its percentage.
      renders,
      project: state.project,
      // §30: Activity on a film shows its own lines and the project's.
      film: video?.id ?? null,
      notes: state.notes.notes,
      // The Change Log has no Brief or Storyboard area: a line added from either goes under Script, its neighbour in Plan.
      // §44: and none for the Booth: its takes are voice reads.
      stage: stage === "brief" || stage === "storyboard" || stage === "references" || stage === "rules" ? "script" : stage === "booth" ? "voice" : stage,
      toast,
      onJump: (to) => {
        jump(to);
        // In the drawer the jump's destination is underneath: the drawer closes on it, and focus goes back to its button
        // (a lane row the jump opens takes it a frame later).
        if (panel.narrow) {
          setNotesOpen(false);
          panelToggle.current?.focus();
        }
      },
    },
    // On its own page Send always carries the brief's or storyboard's line (send()), so it shows there whenever that file exists.
    send: { count: unsent, edits: unsentEdits(unsentFrom) > 0, always: (stage === "brief" && fstate.brief.exists) || (stage === "storyboard" && fstate.storyboard.exists), onSend: () => void send(), again },
    // §41: an offer of a house rule waits at the top of the notes panel (on the House rules page it is on the page).
    rules: { list: stage === "rules" ? [] : rules, toast, onChanged: () => void refresh() },
    // §35.7: the status line of each batch the agent's turn ended without answering, for its notes' cards.
    unfinished: unfinishedLines(state.batches.batches),
    // §28: Set up Send to AI opens the first-Send sheet.
    agent: agent && { status: agent, onSetUp: firstSend.open, menu: agentMenu, onStatus: noteAgent, toast },
    proxies: {
      open: proxiesTab,
      setOpen: setProxiesTab,
      view: {
        project: state.project,
        ffmpeg: state.proxies?.ffmpeg ?? false,
        jobs: proxyJobs,
        noteProxyJob,
        current: video && version ? { video: video.id, version: version.id } : null,
        toast,
        onChanged: () => void refresh(),
      },
    },
    // Task N: what this film's cut uses, each sound's take in use, from the picks already loaded (sounds, above).
    picks: video ? {
      open: picksTab,
      setOpen: setPicksTab,
      view: {
        film: video.id,
        rows: (["voice", "music", "sfx"] as const).map((sound) => ({ sound, take: sounds[sound].inUse, count: takeCount(sounds[sound]).all })),
        onOpen: (to) => jump(to),
      },
    } : undefined,
    shown: notesOpen,
    narrow: panel.narrow,
    setShown: setNotesOpen,
    width: panel.width,
    setWidth: panel.setWidth,
    reveal,
    onRevealed: () => setReveal(false),
    revealNotes: (then) => {
      afterReveal.current = then;
      setNotesOpen(true);
      if (proxiesTab) setProxiesTab(false);
      if (picksTab) setPicksTab(false);
      if (changeLog.open) changeLog.setOpen(false, false);
      else if (notesOpen && !proxiesTab && !picksTab) {
        afterReveal.current = null;
        then();
      }
    },
  };
  /** A page with no notes of its own (a locked page, a Plan page): it sits beside a notes panel the desk mounts for it. */
  const withPanel = (page: ComponentChildren, side: ComponentChildren = <NotesPanel notes={[]} version={null} placeholder="" readOnly toast={toast} onAdd={async () => undefined} onChanged={() => void refresh()} />) => (
    <div class="split deskcols">
      {/* A Plan page is the Plan switch's tab panel. */}
      <div class="wsmain" {...(isPlanPage(stage) ? { role: "tabpanel", id: PLAN_PANEL_ID, "aria-labelledby": planTabId(stage) } : {})}>{page}</div>
      {side}
    </div>
  );
  // §27, 5.8: the Plan pages' notes are the script's: on a line picked in Script, or on the script as a whole.
  const scriptNotes = fstate.notes.notes.filter((n) => n.stage === "script");
  const planTargetNow = planLine && stage === "script" ? noteTarget({ kind: "line", ...planLine }, null) : { stage: "script" as const, on: null, scope: "whole" as const, t: null, tOut: null, label: "The script" };
  // §38.4 (replacing m7 for Storyboard): the Storyboard page takes notes on its shots; the Brief page takes none.
  const planBox = stage === "script";
  const board = fstate.storyboard;
  const sbKey = video?.id ?? "";
  const sbIndex = Math.min(Math.max(0, sbAt[sbKey] ?? 0), Math.max(0, board.shots.length - 1));
  const sbShot = board.shots[sbIndex];
  const boardNotes = fstate.notes.notes.filter((n) => n.stage === "storyboard");
  // The shot in the frame's notes first, then the other shots' in shot order, then those whose shot has gone.
  const sbOrder = (n: Note) => {
    const at = shotOfNote(board.shots, n);
    return at === sbIndex ? -1 : at === null ? board.shots.length : at;
  };
  const sbNotes = [...boardNotes].sort((a, b) => sbOrder(a) - sbOrder(b));
  const sbTarget = sbShot ? shotNoteLabel({ on: `shot/${sbShot.n}`, shot: { n: sbShot.n, name: sbShot.name }, box: sbShape && "box" in sbShape ? sbShape.box : null, pin: sbShape && "pin" in sbShape ? sbShape.pin : null }) : "";
  const goToShotOf = (n: Note) => {
    const at = shotOfNote(board.shots, n);
    setSbSel(n.id);
    if (at === null) return toast("That shot is no longer in the storyboard.");
    if (at !== sbIndex) {
      setSbShape(null);
      setSbAt((m) => ({ ...m, [sbKey]: at }));
    }
  };
  const boardPanel = (
    <PlanNotesPanel
      notes={sbNotes}
      version={null}
      placeholder={sbShot ? `Note on ${sbTarget}` : "No shot to note"}
      fixedTimes
      toast={toast}
      onLabel={(n: Note) => {
        const label = shotNoteLabel(n);
        if (shotOfNote(board.shots, n) === null) return `${label} (no longer in the storyboard)`;
        return sbShot && n.still !== null && (n.box || n.pin) && shotOfNote(board.shots, n) === sbIndex && n.still !== sbShot.still ? `${label} (on the earlier still)` : label;
      }}
      onPick={goToShotOf}
      selectedId={sbSel}
      target={sbShot ? { label: sbTarget, onClear: sbShape ? () => setSbShape(null) : undefined } : undefined}
      onAdd={async (text) => {
        if (!sbShot) return;
        await api.post("/api/notes", {
          stage: "storyboard", video: video?.id ?? null, version: null, on: `shot/${sbShot.n}`, scope: "whole", text,
          ...(sbShape && "box" in sbShape ? { box: sbShape.box } : {}),
          ...(sbShape && "pin" in sbShape ? { pin: sbShape.pin } : {}),
        });
        setSbShape(null);
        void refresh();
      }}
      onChanged={() => void refresh()}
      onPendingChange={setPending}
      readOnly={!sbShot}
    />
  );
  const planPanel = (
    <PlanNotesPanel
      notes={scriptNotes}
      version={null}
      placeholder={`Note on ${planTargetNow.label}`}
      fixedTimes
      toast={toast}
      // The line a note is about, in the words export and the CLI use; nothing when the section has gone.
      onLabel={(n: Note) => (n.on === null ? "The script" : onLabel(n, { project: state.project, script: fstate.script }))}
      target={{ label: planTargetNow.label, onClear: planLine && stage === "script" ? () => setPlanLine(null) : undefined }}
      onAdd={async (text) => {
        // §31.5: a note is always made on the selected film.
        await api.post("/api/notes", { stage: "script", video: video?.id ?? null, version: null, on: planTargetNow.on, scope: "whole", t: null, tOut: null, text });
        void refresh();
      }}
      onChanged={() => void refresh()}
      onPendingChange={setPending}
      readOnly={!planBox}
      instead={planBox ? undefined : "Notes on the plan are written on the Script or Storyboard page."}
    />
  );

  return (
    <PanelContext.Provider value={panelShared}>
    <CutViewContext.Provider value={{ view: dv, hidden: dvHidden }}>
    <div class={`shell${panelHere && !panel.narrow && !notesOpen ? " nhidden" : ""}${dvClass}`} style={{ "--notes-w": `${panel.width}px` }}>
      <TopBar
        barRef={headRef}
        project={state.project.name}
        projectId={state.project.id ?? null}
        film={
          state.project.videos.length > 0 ? (
            <FilmSelect
              films={state.project.videos}
              currentId={video?.id ?? null}
              openNotes={openNotes}
              onSwitch={switchFilm}
              onRestore={(id) => {
                const film = state.project.videos.find((v) => v.id === id);
                if (film) void setShelved(film, false);
              }}
              shelvedRequest={shelvedRequest}
            />
          ) : null
        }
        cut={
          video && version ? (
            <CutMenu
              video={video}
              shown={version}
              newer={readyVersionId ?? unseenCut ?? unseenLive}
              onPick={pickCut}
              onToggleLock={() => void toggleLock()}
              notes={pictureNotes}
              onFinal={() => void requestFinal()}
            />
          ) : null
        }
        workspaces={
          <Workspaces
            current={place.workspace}
            plan={{ approved, open: planOpen, locked: !briefOpen && !tab("script")?.unlocked && !fstate.storyboard.exists }}
            hasVisuals={!!tab("visuals")?.unlocked}
            assetsUnlocked={assetsUnlocked}
            found={foundUnseen ? { count: foundTotal(state.found?.counts), text: chip! } : null}
            // Red, 4 Dec 2026: Theatre hides the tab row; the Review tabs open from Review itself.
            reviewMenu={dv === "theatre" ? { rows: reviewRows, selected: stage, onPick: (v) => show(v as Stage) } : null}
            onPick={(ws) => (ws === "plan" ? planKey() : ws === "assets" ? showAssets() : ws === "visuals" ? show("visuals") : show(reviewLast as Stage))}
          />
        }
        agent={
          <ActivityPill
            status={agent}
            notes={state.notes.notes}
            renders={renders}
            films={state.project.videos}
            onOpen={openCut}
            onActivity={() => {
              // §28: the run's lines are in Activity, in the notes panel (Review's when this page has none).
              if (!panelHere) show(reviewLast as Stage);
              notesOpenAfter(!panelHere);
              setProxiesTab(false);
              changeLog.setOpen(true, false);
            }}
            onStop={() => void api.post("/api/agent/stop", {}).catch((e) => toast((e as Error).message))}
          />
        }
        view={dv ? (
          <ViewSwitch
            state={cutView}
            pip={stage === "picture"}
            bin={stage === "picture" ? <CutsBinToggle shown={cutsBin.shown} onToggle={() => binToggle.current()} /> : null}
            // Red, 4 Dec 2026 (round 3 fixes): in the desk views Notes sits with the other toggles, left of the views.
            notes={panelHere ? <PanelToggle shown={notesOpen} onToggle={() => setNotesOpen(!notesOpen)} buttonRef={panelToggle} inViews /> : null}
          />
        ) : null}
        // Design package, "Share in the top bar" (Red, 4-5 Dec 2026: match the mockup): the chip shows in every view; with no
        // Rushes Cloud it opens the set-up line.
        share={<ShareMenu video={video} toast={(m) => toast(m)} always={!!dv} />}
        notesToggle={panelHere && !dv ? <PanelToggle shown={notesOpen} onToggle={() => setNotesOpen(!notesOpen)} buttonRef={panelToggle} /> : null}
        settings={
          <button type="button" class="ibtn tgear" aria-label="Settings" data-tip="Settings" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
            <Icon name="gear" />
          </button>
        }
        more={
          <MoreMenu
            found={chip}
            onBringIn={() => openFound()}
            video={video}
            onToggleShelved={toggleShelved}
            onProxies={() => {
              if (!panelHere) show(reviewLast as Stage);
              notesOpenAfter(!panelHere);
              setProxiesTab(true);
            }}
            onKeys={() => {
              setSent(null);
              setKeysOpen(true);
            }}
            toast={toast}
            onChanged={() => void refresh()}
            onSettings={() => setSettingsOpen(true)}
          />
        }
      />

      {firstSend.sheet(unsent > 0, (s) => void send({ asked: true, status: s }))}
      {sent && !firstSend.shown && (
        <div class="pop" role="dialog" aria-label="Sent to agent">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <h3>{sent.title ?? `Batch ${sent.id} is ready`}</h3>
            <span class="sp" />
            <button class="btn ghost ib sm" aria-label="Close" data-tip="Close" onClick={() => setSent(null)}><Icon name="x" /></button>
          </div>
          {sent.why && <WhyLine why={sent.why} onSetUp={() => firstSend.open(sent.id)} />}
          {sent.lead && <p class="slead">{sent.lead}</p>}
          <pre>{sent.prompt}</pre>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button class="btn primary" onClick={() => void copy()}><Icon name="copy" />{copied ? "Copied" : "Copy prompt"}</button>
          </div>
        </div>
      )}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} toast={toast} hasRules={(state.rules ?? []).some((r) => r.status === "on")} />}
      {keysOpen && (
        <div class="pop" role="dialog" aria-label="Keyboard shortcuts" style={{ width: "680px" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <h3>Shortcuts</h3>
            <span class="sp" />
            <button class="btn ghost ib sm" aria-label="Close" data-tip="Close" onClick={() => setKeysOpen(false)}><Icon name="x" /></button>
          </div>
          {/* Task V: two columns, the views and the tools, then the places and the rest, so it fits a laptop's height. */}
          <div class="keycols">
          <div class="keys">
            <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></span><span>Theatre, Cutting room, Tracks</span>
            <span><kbd>`</kbd></span><span>Theatre, or back to your last view</span>
            <span><kbd>H</kbd></span><span>Hide the panels</span>
            <span><kbd>N</kbd></span><span>Fold the notes away or back</span>
            <span><kbd>B</kbd></span><span>Cuts bin (Cutting room)</span>
            <span><kbd>P</kbd></span><span>Small picture (Tracks)</span>
            <span><kbd>Space</kbd></span><span>Play or pause</span>
            <span><kbd>←</kbd> <kbd>→</kbd></span><span>Step one frame (Shift: ten)</span>
            <span><kbd>V</kbd></span><span>Select</span>
            <span><kbd>M</kbd></span><span>Note at the playhead</span>
            <span><kbd>I</kbd> <kbd>O</kbd></span><span>Set in and out</span>
            <span><kbd>R</kbd></span><span>Box on the picture</span>
            <span><kbd>T</kbd></span><span>Point on the picture</span>
            <span><kbd>D</kbd></span><span>Draw on the picture</span>
            <span><kbd>G</kbd></span><span>Grab frame</span>
            <span><kbd>F</kbd></span><span>Full screen</span>
            <span><kbd>=</kbd> <kbd>-</kbd></span><span>Zoom the timeline in or out</span>
          </div>
          <div class="keys">
            <span><kbd>A</kbd></span><span>Before or after, on a fixed note</span>
            <span><kbd>K</kbd> <kbd>X</kbd></span><span>Keep or send back a fix</span>
            <span><kbd>{undoKeys(navigator.platform)}</kbd></span><span>Undo the last stroke or mark, or your last change to notes</span>
            <span><kbd>Shift</kbd> <kbd>P</kbd></span><span>Proxies on or off</span>
            <span><kbd>Shift</kbd> <kbd>1</kbd></span><span>Plan</span>
            <span><kbd>4</kbd></span><span>References (on Plan)</span>
            <span><kbd>Shift</kbd> <kbd>2</kbd>–<kbd>6</kbd></span><span>Review: Timeline, Voice, Music, Effects, Booth</span>
            <span><kbd>Shift</kbd> <kbd>7</kbd> <kbd>8</kbd></span><span>Visuals, Assets</span>
            <span><kbd>[</kbd> <kbd>]</kbd></span><span>Previous or next film</span>
            <span><kbd>Shift</kbd> <kbd>S</kbd></span><span>Shelve or restore the film</span>
            <span><kbd>Alt</kbd> <kbd>←</kbd> <kbd>→</kbd></span><span>Previous or next format</span>
            <span><kbd>{"\\"}</kbd></span><span>Hide or show the notes panel</span>
            <span><kbd>?</kbd></span><span>Shortcuts</span>
            <span><kbd>Esc</kbd></span><span>Close</span>
          </div>
          </div>
        </div>
      )}
      {toastText && (
        <div class="toast" role="status">
          {toastText}
          {toastAction && (
            <button
              type="button"
              class="toastact"
              onClick={() => {
                setToastText(null);
                setToastAction(null);
                toastAction.run();
              }}
            >
              {toastAction.label}
            </button>
          )}
        </div>
      )}

      <div class="work">
        {wrongProject && (
          <div class="banner lost" role="alert">
            <Icon name="alert" />
            {`This tab is for ${state.project.name}, which isn't running here any more. Ask your agent to open it again.`}
          </div>
        )}
        {problem && !wrongProject && <div class="banner"><Icon name="alert" />{problem}</div>}

        {place.workspace === "plan" && (
          <div class="rtabrow planrow">
            <PlanSwitch rows={planRows} rules={rulesButton} refs={state.references === undefined ? null : { count: filmRefs.length, studying: filmRefs.some((r) => studyingNow(r)) }} selected={isPlanPage(stage) ? stage : null} onPick={(p) => show(p)}>
              {planning && fstate.build.ready && (
                <div class="planready">
                  <span class="rd">
                    <Icon name="check" />
                    Ready to build
                  </span>
                  <AskAgent prompt={readyPrompt(state.project.name, video?.name ?? null, paths)} label={`building ${video?.name ?? "the film"}`} video={video?.id ?? null} toast={toast} small />
                </div>
              )}
            </PlanSwitch>
          </div>
        )}
        {reviewTabsShown && (
          <div class="rtabrow">
            <ReviewTabs rows={reviewRows} selected={stage} onPick={(v) => show(v as Stage | "booth")} />
          </div>
        )}

        {video?.shelved && SHELVED_VIEW_ONLY.has(stage) && <ShelvedBanner video={video} onRestore={() => void setShelved(video, false)} />}

        <main class={`body${video?.shelved ? " fshelved" : ""}`} ref={bodyRef}>
          {stage === "rules" ? (
            // Red, 4 Dec 2026: House rules applies to every film and has no notes of its own, so it opens full width.
            <div class="wsmain hrwide">
              <HouseRules rules={rules} toast={toast} onChanged={() => void refresh()} />
            </div>
          ) : stage === "references" ? (
            <div class="wsmain hrwide">
              <References refs={filmRefs} film={video ?? null} films={state.project.videos} branded={!!state.brand?.pack} toast={toast} />
            </div>
          ) : stage === "assets" ? (
            unlocked ? (
              <Assets
                assets={assets}
                videos={state.project.videos}
                state={fstate}
                film={video?.id ?? null}
                foundRequest={foundRequest}
                onFoundRequestUsed={() => setFoundRequest((r) => (r.pending ? { n: r.n, pending: false } : r))}
                onFoundSeen={setFoundSeen}
                brandRequest={brandRequest}
                onBrandRequestUsed={() => setBrandRequest(false)}
                notes={state.notes.notes}
                onOpen={jump}
                toast={toast}
                onChanged={() => void refresh()}
              />
            ) : (
              <Locked tab="assets" projectName={state.project.name} filmName={video?.name ?? null} found={state.found?.counts} onReview={openFound} toast={toast} />
            )
          ) : !unlocked && (stage === "brief" || stage === "storyboard") ? (
            withPanel(
              <PlanEmpty
                page={stage}
                what={stage === "brief" ? LOCKED_BRIEF.what : LOCKED_STORYBOARD.what}
                wait={
                  stage === "brief"
                    ? "Best first: the script and the storyboard build on it."
                    : progress.script === "ok"
                      ? "The script is approved."
                      : lines.length > 0
                        ? `Best after the script: ${linesOk} of ${lines.length} ${lines.length === 1 ? "line" : "lines"} approved.`
                        : "Best after the script, which isn't written yet."
                }
                prompt={stage === "brief" ? briefPrompt(state.project.name, video?.name ?? null, paths) : storyboardPrompt(state.project.name, video?.name ?? null, paths)}
                label={`${stage}${video?.name ? ` for ${video.name}` : ""}`}
                video={video?.id ?? null}
                toast={toast}
              />,
            )
          ) : !unlocked && stage !== "booth" ? (
            withPanel(<Locked tab={stage} projectName={state.project.name} filmName={video?.name ?? null} video={video?.id ?? null} found={state.found?.counts} onReview={openFound} toast={toast} paths={paths} />)
          ) : stage === "picture" && soundOnly ? (
            <NoCutTimeline
              key={video?.id ?? "project"}
              state={fstate}
              assets={assets}
              video={video ?? null}
              notes={mixNotes}
              prompt={agentPrompt("picture", state.project.name, video?.name ?? null)}
              readOnly={!!video?.shelved}
              toast={toast}
              onChanged={() => void refresh()}
              onPendingChange={setPending}
              clock={reviewClock}
              mixView={mixView}
            />
          ) : stage === "picture" && !video ? (
            withPanel(<AllShelved onOpen={() => setShelvedRequest((n) => n + 1)} />)
          ) : stage === "picture" && video && version ? (
            <Picture
              key={video.id}
              readOnly={!!video.shelved}
              video={video}
              version={version}
              fps={fps}
              notes={pictureNotes}
              toast={toast}
              onChanged={() => void refresh()}
              onPendingChange={setPending}
              clock={reviewClock}
              mixView={mixView}
              grab={grabs[video.id] ?? null}
              onGrabChange={setGrabFor}
              playerRef={playerRef}
              ffmpeg={state.proxies?.ffmpeg ?? false}
              proxyJobs={cutJobs(proxyJobs, video.id, version.id)}
              noteProxyJob={noteProxyJob}
              proxiesOn={proxiesOn}
              onProxiesChange={setProxiesOn}
              proxyPresets={state.project.proxyPresets}
              formats={views}
              format={format}
              formatMissing={!!format && missingFiles.has(views.find((f) => f.id === format)?.file ?? "")}
              onPrimarySize={(file, width, height) => setMeasured((m) => (m[file] ? m : { ...m, [file]: { width, height } }))}
              onBoxPendingChange={setBoxPending}
              onMarksPendingChange={setMarksPending}
              onFormatChange={switchFormat}
              // §27, 5.4: on the monitor, and only when there is more than one shape to choose between or to explain.
              formatSwitch={chips.length > 1 ? (
                <FormatToggle chips={chips} versionId={version.id} prompt={formatPrompt(state.project.name, video.name, version.id)} onSelect={switchFormat} toast={toast} />
              ) : null}
              state={fstate}
              assets={assets}
              rendering={rendersForFilm(renders, video)}
              // Red, 4 Dec 2026 (round 3): Cutting room's Cuts bin and the title bar over the picture.
              bin={dv === "cutting" && !dvHidden && cutsBin.shown ? <CutsBin video={video} shown={version} videos={state.project.videos} notes={state.notes.notes} sounds={sounds} onPick={pickCut} /> : null}
              titleBar={dv === "cutting" && !dvHidden ? <MonitorBar shown={version} notes={pictureNotes} format={formatLabel} fps={fps} /> : null}
            />
          ) : stage === "brief" ? (
            withPanel(<Brief key={video?.id ?? ""} brief={fstate.brief} projectBrief={fstate.projectBrief ?? null} projectName={state.project.name} filmName={video?.name ?? null} briefPath={paths.brief} video={video?.id ?? null} toast={toast} onChanged={() => void refresh()} settle={planSettle} />, planPanel)
          ) : stage === "storyboard" ? (
            withPanel(
              <Storyboard
                key={video?.id ?? ""}
                board={fstate.storyboard}
                brief={fstate.brief}
                video={video?.id ?? null}
                projectId={state.project.id ?? state.project.name}
                notes={boardNotes}
                at={sbIndex}
                onAt={(i) => setSbAt((m) => ({ ...m, [sbKey]: i }))}
                shape={sbShape}
                onShape={(s) => {
                  setSbShape(s);
                  // A region or point is drawn: the note box takes the words for it.
                  if (s) panelShared.revealNotes(() => document.querySelector<HTMLTextAreaElement>(".deskcols textarea[aria-label='New note']")?.focus());
                }}
                selected={sbSel}
                onSelect={(id) => {
                  setSbSel(id);
                  document.querySelector(`.deskcols [data-note="${id}"]`)?.scrollIntoView({ block: "nearest" });
                }}
                toast={toast}
                onChanged={() => void refresh()}
                settle={planSettle}
              />,
              boardPanel,
            )
          ) : stage === "visuals" ? (
            <Visuals state={fstate} toast={toast} onChanged={() => void refresh()} onPendingChange={setPending} />
          ) : stage === "script" ? (
            withPanel(<Script key={video?.id ?? ""} script={fstate.script} versions={fstate.scriptVersions ?? []} video={video?.id ?? null} toast={toast} onChanged={() => void refresh()} onPickLine={setPlanLine} />, planPanel)
          ) : stage === "voice" ? (
            // Its own engine, disposed (and stopped) when you leave, like the other audio tabs.
            <Voice
              key="voice"
              state={fstate}
              assets={assets}
              video={video ?? null}
              toast={toast}
              onChanged={() => void refresh()}
              onPendingChange={setPending}
              onPlayingChange={onSoundPlaying}
              clock={reviewClock}
              version={version ?? null}
            />
          ) : stage === "booth" ? (
            video && version && !video.shelved ? (
              <Booth key={`booth-${video.id}`} state={fstate} video={video} version={version} view={dv ?? "cutting"} toast={toast} onChanged={() => void refresh()} />
            ) : (
              <div class="noslate">
                <Icon name="mic" />
                <h3>Booth</h3>
                <p>{video?.shelved ? "This film is shelved. Restore it to record for it." : "The Booth records your voiceover against a cut. It opens once the film has one."}</p>
              </div>
            )
          ) : stage === "music" || stage === "sfx" ? (
            // Keyed by stage: each audio tab gets its own engine, disposed (and stopped) when you leave.
            <VariantTab
              key={stage}
              stage={stage}
              state={fstate}
              assets={assets}
              video={video ?? null}
              toast={toast}
              onChanged={() => void refresh()}
              onPendingChange={setPending}
              onPlayingChange={onSoundPlaying}
              clock={reviewClock}
              version={version ?? null}
            />
          ) : null}
        </main>
      </div>
      <StatusBar
        send={statusSend ? { text: statusSend.text, onGo: goSend } : null}
        cut={video && version ? { format: formatLabel, fps, id: version.id, lockedAt: video.lockedVersion } : null}
        // §27, 5.9: with one shape and so no switch on the monitor, the status bar's shape offers the request for the others.
        shapes={stage === "picture" && video && version && chips.length === 1 ? { prompt: formatPrompt(state.project.name, video.name, version.id), toast } : null}
      />
      {state.version && <span class="ver" aria-label={`Rushes version ${state.version}`}>v{state.version}</span>}
      {dvHidden && <HiddenPill onShow={() => cutView.setHidden(false)} />}
    </div>
    </CutViewContext.Provider>
    </PanelContext.Provider>
  );
}
