// §44: the Booth (spec 2026-12-05-rushes-booth.md, mockup 2026-12-04-rushes-booth-mockup.html, v5). Red records his own
// voiceover. The picture is on the left with the takes in a tray under it, the prompter on the right, and a divider
// between them he can move. Every control he needs while reading sits under the script, because that's where his eyes
// are. One switch says what Play runs: the picture and the script together (a take lined up with the cut, from 0:00 of
// the film), or the script on its own (a free read, re-timed later).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { boothTake, mediaUrl, projectId, setPick } from "../api.js";
import { BoothRecorder } from "../audio/boothRecorder.js";
import {
  RUN_UP, bumpPace, clampSplit, composeParts, encodeWav, followPos, isBluetooth, joinParts, linesFrom, markStep, pacePos, sameBlocks, sampleAt, sectionStep, syncStartSample,
  fromBoxes, timeAt, timeSections, wheelStepper, wordsAt, type Block, type Line, type Part,
} from "../booth.js";
import { filmLanes, filmPicks } from "../lib.js";
import type { State, Version, Video } from "../types.js";
import { Icon } from "./Icon.js";
import type { CutView } from "./desk/views.js";

/** What Play runs: the picture and the script together, or the script on its own. */
type Mode = "both" | "script";
type Run = null | "count" | "play" | "rec" | "take";
type Mic = "off" | "asking" | "on" | "denied" | "none" | "insecure" | "failed";

interface Prefs {
  split: number;
  pic: boolean;
  mode: Mode;
  pace: number;
  countIn: 0 | 2 | 3;
  deviceId: string;
}

const PREFS: Prefs = { split: 0.5, pic: true, mode: "both", pace: 1, countIn: 3, deviceId: "" };
const prefsKey = () => `rushes.booth.${projectId() ?? "project"}`;

function readPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey()) ?? "null") as Partial<Prefs> | null;
    if (!raw || typeof raw !== "object") return PREFS;
    return {
      split: typeof raw.split === "number" ? clampSplit(raw.split) : PREFS.split,
      pic: typeof raw.pic === "boolean" ? raw.pic : PREFS.pic,
      mode: raw.mode === "script" ? "script" : "both",
      pace: typeof raw.pace === "number" ? bumpPace(raw.pace, 0) : PREFS.pace,
      countIn: raw.countIn === 0 || raw.countIn === 2 ? raw.countIn : 3,
      deviceId: typeof raw.deviceId === "string" ? raw.deviceId : "",
    };
  } catch {
    return PREFS;
  }
}

function writePrefs(p: Prefs): void {
  try {
    localStorage.setItem(prefsKey(), JSON.stringify(p));
  } catch {
    // A private window may refuse storage: the Booth still works, it just doesn't remember.
  }
}

// ---- the Booth's own copy of the prompter text, per film (Red, 6 Dec 2026: the script in Plan stays as it is) ----

interface Copy {
  /** The film's script it was edited from, so the Booth can say when Plan's script has changed since. */
  base: string;
  blocks: Block[];
}

const copyKey = (film: string) => `rushes.booth.text.${projectId() ?? "project"}.${film}`;
const signature = (lines: readonly Block[]) => JSON.stringify(lines.map((l) => [l.dir, l.text]));

function readCopy(film: string): Copy | null {
  try {
    const raw = JSON.parse(localStorage.getItem(copyKey(film)) ?? "null") as Copy | null;
    if (!raw || typeof raw.base !== "string" || !Array.isArray(raw.blocks)) return null;
    const blocks = raw.blocks.filter((b) => b && typeof b.text === "string" && b.text.trim()).map((b) => ({ dir: typeof b.dir === "string" ? b.dir : "", text: b.text }));
    return blocks.length ? { base: raw.base, blocks } : null;
  } catch {
    return null;
  }
}

function writeCopy(film: string, copy: Copy | null): void {
  try {
    if (copy) localStorage.setItem(copyKey(film), JSON.stringify(copy));
    else localStorage.removeItem(copyKey(film));
  } catch {
    // As above: without storage the edit lasts until the page reloads.
  }
}

const fmt = (t: number) => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};

/** A take on the Booth lane for this film, as the tray lists it. */
interface Take {
  lane: string;
  id: string;
  name: string;
  file: string;
  from: number;
  length: number;
  line: number | null;
  /** Read with the script only: not lined up with the picture. */
  free: boolean;
  madeFor: string | null;
  at: string;
}

// Peaks of a saved take, once decoded: one bucket a tenth of a second, from 0:00 of the film.
const peaksCache = new Map<string, Float32Array>();
let decoder: AudioContext | null = null;

async function takePeaks(file: string): Promise<Float32Array | null> {
  const hit = peaksCache.get(file);
  if (hit) return hit;
  try {
    const res = await fetch(mediaUrl(file));
    if (!res.ok) return null;
    decoder ??= new AudioContext();
    const buf = await decoder.decodeAudioData(await res.arrayBuffer());
    const ch = buf.getChannelData(0);
    const per = Math.max(1, Math.round(buf.sampleRate / 10));
    const out = new Float32Array(Math.ceil(ch.length / per));
    for (let b = 0; b < out.length; b++) {
      let m = 0;
      for (let i = b * per, e = Math.min(ch.length, i + per); i < e; i++) {
        const a = Math.abs(ch[i]);
        if (a > m) m = a;
      }
      out[b] = m;
    }
    peaksCache.set(file, out);
    return out;
  } catch {
    return null;
  }
}

/** Bars for a waveform across the film, in a viewBox of `len` × 100. */
function wavePath(peaks: ArrayLike<number>, from: number, step: number, len: number): string {
  let d = "";
  const w = Math.max(step * 0.6, len / 2000);
  for (let i = 0; i < peaks.length; i++) {
    const x = from + i * step;
    if (x > len) break;
    if (peaks[i] < 0.004) continue;
    const h = Math.max(2, Math.min(1, peaks[i] * 1.6) * 92);
    d += `M${x.toFixed(2)} ${(50 - h / 2).toFixed(1)}h${w.toFixed(3)}v${h.toFixed(1)}h${(-w).toFixed(3)}z`;
  }
  return d;
}

function TakeWave({ take, len }: { take: Take; len: number }) {
  const [peaks, setPeaks] = useState<Float32Array | null>(() => peaksCache.get(take.file) ?? null);
  useEffect(() => {
    let live = true;
    if (!peaks) void takePeaks(take.file).then((p) => live && setPeaks(p));
    return () => {
      live = false;
    };
  }, [take.file]);
  const from = Math.max(0, take.from);
  const body = peaks ? peaks.subarray(Math.floor(from * 10)) : null;
  return (
    <svg class="bwave" viewBox={`0 0 ${len} 100`} preserveAspectRatio="none" aria-hidden="true">
      <rect class="bspan" x={from} y="6" width={Math.max(0.1, Math.min(len, take.length) - from)} height="88" rx="0" />
      {body && <path d={wavePath(body, Math.floor(from * 10) / 10, 0.1, len)} />}
    </svg>
  );
}

/** The cut's file to play: a proxy when there is one (lighter), else the cut itself. */
function playable(version: Version): string {
  const p = (version as Version & { proxies?: Record<string, { file: string } | undefined> }).proxies ?? {};
  for (const q of ["1080h", "720h", "1080l", "720l"]) if (p[q]?.file) return p[q]!.file;
  return version.file;
}

/** A stretch of the take being recorded. With the picture: from the first frame shown (`at`, film time; `ctx`, the
 *  audio clock), kept from `keepFrom`, until the picture stood at `end`. With the script only: audio-clock times. */
interface Open {
  t0: number;
  at: number;
  ctx: number;
  keepFrom: number;
  end: number;
}

interface Box extends Block {
  id: number;
}
let boxIds = 0;
const box = (b: Block): Box => ({ id: ++boxIds, dir: b.dir, text: b.text });

/**
 * The prompter's editor (Red, 6 Dec 2026, as Camera Hub does it): a box for each section, with + to add a section below
 * and − to take one away. Pasting a block with blank lines into a box splits it into sections there. Every change is
 * kept: Done, Esc and the pencil all close it.
 */
function SectionEditor({ from, film, onDone }: { from: readonly Block[]; film: readonly Block[]; onDone(blocks: Block[]): void }) {
  const [boxes, setBoxes] = useState<Box[]>(() => from.map(box));
  const [focus, setFocus] = useState<{ id: number; at: number } | null>(() => (from.length ? { id: -1, at: 0 } : null));
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef(boxes);
  latest.current = boxes;
  const finish = () => onDone(fromBoxes(latest.current));
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // Focus a box after it is added or split: the first on opening, else the one named, with the cursor at `at`.
  useLayoutEffect(() => {
    if (!focus || !list.current) return;
    const el = focus.id === -1 ? list.current.querySelector<HTMLTextAreaElement>("textarea") : list.current.querySelector<HTMLTextAreaElement>(`[data-box="${focus.id}"] textarea`);
    if (!el) return;
    el.focus();
    el.setSelectionRange(focus.at, focus.at);
    el.closest(".bbox")?.scrollIntoView({ block: "nearest" });
    setFocus(null);
  }, [focus]);
  // Each box grows with its text, so a section reads whole.
  useLayoutEffect(() => {
    list.current?.querySelectorAll<HTMLTextAreaElement>("textarea").forEach((t) => {
      t.style.height = "auto";
      t.style.height = `${t.scrollHeight}px`;
    });
  });

  const set = (id: number, patch: Partial<Block>) => setBoxes((all) => all.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const addAfter = (i: number, blocks: Block[] = [{ dir: "", text: "" }]) => {
    const made = blocks.map(box);
    setBoxes((all) => [...all.slice(0, i + 1), ...made, ...all.slice(i + 1)]);
    setFocus({ id: made[0].id, at: 0 });
  };
  const remove = (i: number) => {
    const next = boxes.filter((_, k) => k !== i);
    setBoxes(next);
    const near = next[Math.min(i, next.length - 1)];
    if (near) setFocus({ id: near.id, at: near.text.length });
  };
  /** Replaces box i with sections: a pasted block or a split. The cursor goes to the start of the box after the first. */
  const replace = (i: number, blocks: Block[]) => {
    if (blocks.length === 0) return;
    const made = blocks.map(box);
    setBoxes((all) => [...all.slice(0, i), ...made, ...all.slice(i + 1)]);
    const to = made[Math.min(1, made.length - 1)];
    setFocus({ id: to.id, at: made.length > 1 ? 0 : to.text.length });
  };
  const n = fromBoxes(boxes).length;

  return (
    <div class="bped">
      <div
        class="bboxes"
        ref={list}
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            e.stopPropagation();
            finishRef.current();
          }
        }}
      >
        {boxes.map((b, i) => (
          <div key={b.id} class="bbox" data-box={b.id}>
            <div class="bboxh">
              <span class="bboxn mono">{i + 1}</span>
              <input
                class="bboxdir"
                value={b.dir}
                placeholder="Direction (optional)"
                aria-label={`Section ${i + 1} direction`}
                onInput={(e) => set(b.id, { dir: (e.currentTarget as HTMLInputElement).value })}
              />
              <button type="button" class="bboxb" onClick={() => addAfter(i)} aria-label={`Add a section after section ${i + 1}`} data-tip="Add a section below">
                +
              </button>
              <button type="button" class="bboxb" onClick={() => remove(i)} aria-label={`Remove section ${i + 1}`} data-tip="Remove this section">
                −
              </button>
            </div>
            <textarea
              value={b.text}
              rows={2}
              spellcheck
              aria-label={`Section ${i + 1} text`}
              placeholder="The words to read. Paste a whole script here and each blank line starts a new section."
              onInput={(e) => set(b.id, { text: (e.currentTarget as HTMLTextAreaElement).value })}
              onPaste={(e) => {
                const text = e.clipboardData?.getData("text/plain") ?? "";
                if (!/\n[ \t]*\n/.test(text.replace(/\r\n?/g, "\n"))) return;
                // A block with blank lines splits into sections where it lands.
                e.preventDefault();
                const ta = e.currentTarget as HTMLTextAreaElement;
                const whole = ta.value.slice(0, ta.selectionStart) + text + ta.value.slice(ta.selectionEnd);
                replace(i, fromBoxes([{ dir: b.dir, text: whole }]));
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !e.shiftKey) return;
                // Shift+Return splits the section where the cursor is.
                e.preventDefault();
                const ta = e.currentTarget as HTMLTextAreaElement;
                const before = ta.value.slice(0, ta.selectionStart).trim();
                const after = ta.value.slice(ta.selectionEnd).trim();
                replace(i, [{ dir: b.dir, text: before }, { dir: "", text: after }]);
              }}
            />
          </div>
        ))}
        <button type="button" class="baddend" onClick={() => addAfter(boxes.length - 1)}>
          + Add a section
        </button>
      </div>
      <div class="bpedf">
        <span class="bhint">
          <b>{n === 1 ? "1 section." : `${n} sections.`}</b> + adds a section below, − takes one away. Paste a block with blank lines and it splits into sections.
        </span>
        <button
          type="button"
          class="btb"
          disabled={film.length === 0}
          onClick={() => {
            setBoxes(film.map(box));
            setFocus({ id: -1, at: 0 });
          }}
        >
          Use the film's script
        </button>
        <button type="button" class="btb pri" onClick={finish}>
          Done
        </button>
      </div>
    </div>
  );
}

export interface BoothProps {
  state: State;
  video: Video;
  version: Version;
  view: CutView;
  toast(message: string): void;
  onChanged(): void;
}

export function Booth({ state, video, version, view, toast, onChanged }: BoothProps) {
  const [prefs, setPrefsNow] = useState<Prefs>(readPrefs);
  const setPrefs = (p: Partial<Prefs>) =>
    setPrefsNow((old) => {
      const next = { ...old, ...p };
      writePrefs(next);
      return next;
    });
  const filmLines = useMemo(() => linesFrom(state.script.sections), [state.script.sections]);
  const [copy, setCopy] = useState<Copy | null>(() => readCopy(video.id));
  useEffect(() => setCopy(readCopy(video.id)), [video.id]);
  const wps = (state.script as { wordsPerSecond?: number }).wordsPerSecond ?? 2.6;
  const [len, setLen] = useState(version.duration ?? Math.max(10, (filmLines.at(-1)?.end ?? 0) + 2));
  const lines: Line[] = useMemo(() => (copy ? timeSections(copy.blocks, filmLines, len) : filmLines), [copy, filmLines, len]);
  const stale = !!copy && copy.base !== signature(filmLines);

  const [run, setRunNow] = useState<Run>(null);
  const [paused, setPausedNow] = useState(false);
  const [count, setCount] = useState(0);
  const [mode, setModeNow] = useState<Mode>(prefs.mode);
  const [takeId, setTakeId] = useState<string | null>(null);
  const [atSec, setAtSec] = useState(0);
  /** The sections the editor opened with, while it's open. */
  const [editFrom, setEditFrom] = useState<Block[] | null>(null);
  const editing = editFrom !== null;
  const [mic, setMic] = useState<Mic>(() => (typeof window !== "undefined" && !window.isSecureContext ? "insecure" : "off"));
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [menu, setMenu] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const aud = useRef<HTMLAudioElement>(null);
  const linesEl = useRef<HTMLDivElement>(null);
  const ptx = useRef<HTMLDivElement>(null);
  const clockEl = useRef<HTMLSpanElement>(null);
  const meterEl = useRef<HTMLSpanElement>(null);
  const headEl = useRef<HTMLSpanElement>(null);
  const liveEl = useRef<SVGPathElement>(null);
  const recEl = useRef<HTMLSpanElement>(null);
  const rec = useRef<BoothRecorder | null>(null);
  // What the frame loop and the handlers read: kept in a ref so it never waits for a render.
  const live = useRef({
    run: null as Run,
    paused: false,
    mode: prefs.mode,
    pace: prefs.pace,
    words: 0,
    last: 0,
    /** Where Play or Record was pressed: Stop goes back there. */
    origin: null as { t: number; w: number } | null,
    /** Running up to this section's start (2 s before it): it counts as the section you're on. */
    runTo: null as number | null,
    /** The section recording began on (null: from the top). */
    line: null as number | null,
    take: null as Take | null,
    takeEnd: Infinity,
    open: null as Open | null,
    parts: [] as Open[],
    wave: [] as number[],
  });
  const L = live.current;
  L.pace = prefs.pace;
  const wheel = useMemo(() => wheelStepper(), []);
  const setRun = (r: Run) => {
    L.run = r;
    setRunNow(r);
  };
  const setPaused = (p: boolean) => {
    L.paused = p;
    setPausedNow(p);
  };

  // Takes on this film, newest first.
  const takes: Take[] = useMemo(() => {
    const lane = filmLanes(state.project.lanes, video.id, state.project.videos).find((l) => l.id === "booth" && l.stage === "voice");
    if (!lane) return [];
    return lane.variants
      .filter((v) => !v.putAway)
      .map((v) => ({
        lane: lane.id,
        id: v.id,
        name: v.name,
        file: v.file,
        from: Number(v.meta.from ?? 0) || 0,
        length: Number(v.meta.length ?? 0) || 0,
        line: typeof v.meta.line === "number" ? v.meta.line : null,
        free: v.meta.free === 1,
        madeFor: v.madeFor?.[video.id] ?? null,
        at: v.addedAt ?? "",
      }))
      .reverse();
  }, [state.project.lanes, video.id]);
  const inUse = filmPicks(state.picks, video.id).use?.voice;

  // ---- the microphone ----
  const openMic = async (deviceId = prefs.deviceId): Promise<boolean> => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setMic("insecure");
      return false;
    }
    rec.current ??= new BoothRecorder();
    const r = rec.current;
    r.onEnded = () => {
      setMic("off");
      if (L.run === "rec") void fns.current.stop(true, "The microphone went away, so the take stopped.");
      else toast("The microphone went away. Pick one in the mic menu.");
    };
    // Only a take can be spoilt by clipping, and outside one the warning would cover the "saved" message.
    r.onClip = () => {
      if (L.run === "rec" || L.run === "count") toast("Too loud: the microphone hit full level. Turn its input down a little.");
    };
    setMic("asking");
    try {
      await r.openMic(deviceId || undefined);
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) return openMic("");
      setMic(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "none" : "failed");
      return false;
    }
    setMic("on");
    setDevices(await r.devices());
    if (r.deviceId !== prefs.deviceId) setPrefs({ deviceId: r.deviceId });
    if (isBluetooth(r.label)) toast(`${r.label} is a Bluetooth microphone: it adds about a fifth of a second of delay and sounds like a phone call. A wired or built-in one is better for a take.`);
    return true;
  };

  useEffect(() => {
    // Asked for once the Booth opens, so the meter shows straight away; a refusal shows how to allow it.
    if (mic === "off") void openMic();
    const onDev = () => void rec.current?.devices().then(setDevices);
    navigator.mediaDevices?.addEventListener?.("devicechange", onDev);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDev);
      // Leaving while recording keeps the take: it is saved, then the microphone closes.
      if (L.run === "rec") void fns.current.stop(true, null).finally(() => rec.current?.close());
      else rec.current?.close();
      rec.current = null;
    };
  }, []);

  // ---- where the script is ----
  /** With the picture (or playing a take back) the script follows the cut; on its own, the words read. */
  const linked = () => L.mode === "both" || L.run === "take";
  const filmT = () => vid.current?.currentTime ?? 0;
  const pos = () => (lines.length === 0 ? 0 : linked() ? followPos(lines, filmT()) : pacePos(lines, L.words));
  /** The section you're on, counting a run-up into a section as that section. */
  const here = () => {
    if (lines.length === 0) return { i: 0, into: 0 };
    if (linked() && L.runTo !== null && filmT() < lines[L.runTo].start) return { i: L.runTo, into: 0 };
    const f = pos();
    const i = Math.min(lines.length - 1, Math.floor(f));
    return { i, into: f - i };
  };
  const atStart = (h: { i: number; into: number }) => lines.length > 0 && h.into < 0.01 && !(h.i === 0 && linked() && filmT() < lines[0].start - 0.01);

  // ---- the picture, and the stretches of a take recorded with it ----
  /** Notes, on the audio clock, when the first frame at about `t` showed (a frame from before a seek doesn't count). */
  const stamp = (part: Open, t: number) => {
    const v = vid.current as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { expectedDisplayTime: number; mediaTime: number }) => void) => number }) | null;
    if (!v) return;
    const ctx = rec.current?.context ?? null;
    const note = (perf: number, media: number) => {
      part.at = media;
      // The audio clock at that moment: read it with the page's clock now, and step back by the difference.
      part.ctx = ctx ? ctx.currentTime + (perf - performance.now()) / 1000 : NaN;
    };
    if (v.requestVideoFrameCallback) {
      let tries = 0;
      const wait = () =>
        v.requestVideoFrameCallback!((_now, meta) => {
          if (L.open !== part) return;
          if (Math.abs(meta.mediaTime - t) > 0.35 && tries++ < 30) return wait();
          note(meta.expectedDisplayTime, meta.mediaTime);
        });
      wait();
    } else v.addEventListener("playing", () => L.open === part && note(performance.now(), v.currentTime), { once: true });
  };
  const playVideo = async () => {
    const v = vid.current;
    if (!v) return;
    v.muted = true;
    await v.play().catch(() => toast("The picture wouldn't play. Press Play again."));
  };
  /** Opens a stretch of the take: with the picture from the frame showing now, kept from `keepFrom`; else from now. */
  const openPart = (keepFrom: number) => {
    const t = filmT();
    const part: Open = { t0: t, at: NaN, ctx: NaN, keepFrom, end: NaN };
    if (L.mode === "script") part.ctx = rec.current?.context?.currentTime ?? NaN;
    L.open = part;
    if (L.mode === "both") stamp(part, t);
  };
  const closePart = () => {
    const part = L.open;
    if (!part) return;
    L.open = null;
    part.end = L.mode === "script" ? (rec.current?.context?.currentTime ?? NaN) : filmT();
    L.parts.push(part);
  };
  const partLen = (p: Open, now = false) => {
    const end = now ? (L.mode === "script" ? (rec.current?.context?.currentTime ?? p.ctx) : filmT()) : p.end;
    return Math.max(0, end - (L.mode === "script" ? p.ctx : p.t0));
  };
  const recorded = () => L.parts.reduce((a, p) => a + partLen(p), 0) + (L.open ? partLen(L.open, true) : 0);

  /** Moves the picture. While recording with it rolling, the stretch so far is closed and a new one starts there. */
  const seek = (t: number, keepFrom = t) => {
    const v = vid.current;
    if (!v) return;
    const to = Math.max(0, Math.min(len, t));
    const cut = L.run === "rec" && L.mode === "both" && !L.paused && !!L.open;
    if (cut) closePart();
    v.currentTime = to;
    if (L.run === "take" && aud.current) aud.current.currentTime = to;
    if (cut) openPart(keepFrom);
  };
  /** Goes to a position (section plus a share of it); with the picture rolling, a section start gets a 2 s run-up. */
  const goTo = (f: number, runUp: boolean) => {
    if (lines.length === 0) return;
    const i = Math.min(lines.length - 1, Math.max(0, Math.floor(f)));
    const fr = Math.max(0, f - i);
    if (linked()) {
      if (runUp && fr < 0.001) {
        L.runTo = i;
        seek(Math.max(0, lines[i].start - RUN_UP), lines[i].start);
      } else {
        L.runTo = null;
        seek(timeAt(lines, i + fr));
      }
    } else L.words = wordsAt(lines, i + fr);
    setAtSec(i);
  };

  // ---- play, record, stop ----
  const begin = async (kind: "play" | "rec") => {
    if (L.run) await stop(true);
    if (editing) return;
    rec.current?.wake();
    if (kind === "rec" && !(rec.current?.open || (await openMic()))) return;
    const h = here();
    L.origin = { t: filmT(), w: L.words };
    L.line = h.i === 0 && h.into < 0.01 ? null : h.i;
    L.runTo = null;
    if (L.mode === "both" && atStart(h)) {
      L.runTo = h.i;
      seek(Math.max(0, lines[h.i].start - RUN_UP));
    }
    setPaused(false);
    if (kind === "play") {
      setRun("play");
      if (L.mode === "both") await playVideo();
      return;
    }
    L.parts = [];
    L.open = null;
    L.wave = [];
    rec.current!.start();
    if (prefs.countIn > 0) {
      setRun("count");
      setCount(prefs.countIn);
      const t0 = performance.now();
      await new Promise<void>((res) => {
        const tick = () => {
          if (L.run !== "count") return res();
          const left = prefs.countIn - (performance.now() - t0) / 1000;
          if (left <= 0) return res();
          setCount(Math.ceil(left));
          window.setTimeout(tick, 50);
        };
        tick();
      });
      if (L.run !== "count") return;
    }
    setRun("rec");
    openPart(filmT());
    if (L.mode === "both") await playVideo();
  };

  /** Play and pause: a read, a take you're recording (the picture and the mic wait together), or a take playing back. */
  const playPause = () => {
    if (editing || L.run === "count") return;
    if (!L.run) return void begin("play");
    const p = !L.paused;
    setPaused(p);
    if (L.run === "rec") {
      if (p) closePart();
      else openPart(L.mode === "both" && L.runTo !== null ? lines[L.runTo].start : filmT());
    }
    if (linked()) {
      if (p) vid.current?.pause();
      else void playVideo();
    }
    if (L.run === "take") {
      if (p) aud.current?.pause();
      else void aud.current?.play().catch(() => {});
    }
  };

  /** Stops whatever is running, keeping a take that's over a second, and goes back to where Play was pressed. */
  const stop = async (keep: boolean, why: string | null = null): Promise<void> => {
    const was = L.run;
    if (!was) return;
    if (was === "rec") closePart();
    setRun(null);
    setPaused(false);
    setCount(0);
    setTakeId(null);
    L.take = null;
    L.takeEnd = Infinity;
    vid.current?.pause();
    aud.current?.pause();
    const free = L.mode === "script";
    const origin = L.origin;
    L.origin = null;
    L.runTo = null;
    if (origin) {
      L.words = origin.w;
      if (vid.current && (was === "take" || !free)) vid.current.currentTime = origin.t;
    }
    if (was !== "rec" && was !== "count") return;
    const r = rec.current;
    if (!r) return;
    const samples = r.stop();
    const parts = L.parts;
    L.parts = [];
    if (was === "count" || !keep) return;
    const rate = r.rate;
    const cap = r.capturedAt;
    const voiced = parts.reduce((a, p) => a + partLen(p), 0);
    if (voiced < 1 || Number.isNaN(cap)) return toast(why ?? "That take was under a second, so it wasn't kept.");
    let body: Float32Array;
    let from = 0;
    if (free) {
      body = joinParts(parts.filter((p) => !Number.isNaN(p.ctx) && !Number.isNaN(p.end)).map((p) => samples.subarray(sampleAt({ capturedAtCtx: cap, ctx: p.ctx, latency: r.latency, rate }), sampleAt({ capturedAtCtx: cap, ctx: p.end, latency: r.latency, rate }))));
    } else {
      const placed: Part[] = parts
        .filter((p) => !Number.isNaN(p.ctx) && !Number.isNaN(p.at) && p.end > p.at)
        .map((p) => {
          const s = syncStartSample({ capturedAtCtx: cap, frameCtx: p.ctx, latency: r.latency, rate });
          return { at: p.at, keepFrom: p.keepFrom, samples: samples.subarray(s, s + Math.round((p.end - p.at) * rate)) };
        });
      if (placed.length === 0) return toast("The picture never started, so the take wasn't kept.");
      from = Math.min(...placed.map((p) => Math.max(p.at, p.keepFrom)));
      body = composeParts(placed, rate);
    }
    setSaving(true);
    try {
      const { variant } = await boothTake(video.id, version.id, from, L.line, encodeWav(body, rate), free);
      toast(`${why ? `${why} ` : ""}${variant.name} is saved, in Voice under Booth${free ? ", as a free read to line up later" : ""}.`);
      onChanged();
    } catch (e) {
      toast(`The take couldn't be saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const record = () => {
    if (editing || saving) return;
    void (L.run === "rec" || L.run === "count" ? stop(true) : begin("rec"));
  };

  /** Plays a take with the picture and the script, from where it begins; its own button, Stop or Space stop it. */
  const playTake = async (t: Take) => {
    if (L.run === "take" && L.take?.id === t.id) return void stop(true);
    if (L.run === "rec" || L.run === "count") return;
    if (L.run) await stop(true);
    const a = aud.current;
    const v = vid.current;
    if (!a || !v) return;
    const start = t.free ? 0 : Math.max(0, t.from - 0.5);
    L.origin = { t: filmT(), w: L.words };
    L.runTo = null;
    L.take = t;
    L.takeEnd = t.length || Infinity;
    a.src = mediaUrl(t.file);
    a.currentTime = start;
    v.currentTime = start;
    setTakeId(t.id);
    setPaused(false);
    setRun("take");
    await Promise.all([playVideo(), a.play().catch(() => toast("The take wouldn't play."))]);
  };

  const use = async (t: Take) => {
    const on = inUse?.lane === t.lane && inUse.variant === t.id;
    try {
      await setPick(video.id, t.lane, on ? null : t.id);
      toast(on ? `${t.name} is no longer the voice in use.` : `${t.name} is now the voice in use on the Timeline.`);
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  // ---- moving around ----
  const section = (dir: -1 | 1) => {
    if (editing || L.run === "count" || lines.length === 0) return;
    const h = here();
    goTo(sectionStep(h.i, h.into, dir, lines.length), !!L.run && !L.paused);
  };
  /** Where each line on screen begins, as positions (section plus a share of it). */
  const lineMarks = (): number[] => {
    const box = linesEl.current;
    if (!box) return lines.map((_, i) => i);
    const out: number[] = [];
    const rows = Array.from(box.children) as HTMLElement[];
    rows.forEach((el, i) => {
      out.push(i);
      const tx = el.querySelector(".btx");
      if (!tx) return;
      const a = el.offsetTop;
      const b = i + 1 < rows.length ? rows[i + 1].offsetTop : a + el.offsetHeight;
      const r = document.createRange();
      r.selectNodeContents(tx);
      const tops = Array.from(r.getClientRects())
        .map((q) => q.top)
        .sort((x, y) => x - y)
        .filter((y, k, all) => k === 0 || y - all[k - 1] > 6);
      for (const y of tops.slice(1)) out.push(i + Math.min(0.96, (y - tops[0]) / Math.max(1, b - a)));
    });
    return out;
  };
  const stepLine = (dir: -1 | 1) => {
    if (editing || L.run === "count" || lines.length === 0) return;
    goTo(markStep(lineMarks(), pos(), dir, lines.length - 0.02), false);
  };

  const setMode = (m: Mode) => {
    if (L.run === "rec" || L.run === "count" || L.run === "take" || m === L.mode) return;
    const f = pos();
    L.runTo = null;
    if (m === "script") {
      L.words = wordsAt(lines, f);
      if (L.run === "play") vid.current?.pause();
    } else if (vid.current) {
      vid.current.currentTime = timeAt(lines, f);
      if (L.run === "play" && !L.paused) void playVideo();
    }
    L.mode = m;
    setModeNow(m);
    setPrefs({ mode: m });
  };
  const bump = (d: number) => {
    if (L.mode === "script") setPrefs({ pace: bumpPace(prefs.pace, d) });
  };

  // ---- the editor: one block of text, a blank line between sections ----
  /** Opens the editor. Whatever is playing stops first; only a recording keeps it shut. */
  const edit = async (from?: readonly Block[]) => {
    if (L.run === "rec" || L.run === "count") return toast("Stop recording first, then edit the text.");
    if (L.run) await stop(true);
    setEditFrom((from ?? lines).map((l) => ({ dir: l.dir, text: l.text })));
  };
  const done = (blocks: Block[]) => {
    setEditFrom(null);
    const next = blocks.length === 0 || sameBlocks(blocks, filmLines) ? null : { base: signature(filmLines), blocks };
    writeCopy(video.id, next);
    setCopy(next);
    L.words = 0;
    L.runTo = null;
    if (vid.current) vid.current.currentTime = 0;
    setAtSec(0);
    root.current?.focus({ preventScroll: true });
  };

  // The latest handlers, for the frame loop and listeners set up once.
  const fns = useRef({ stop, here, pos });
  fns.current = { stop, here, pos };

  // ---- the frame loop: prompter, clock, playhead, meter, live lane ----
  useEffect(() => {
    let raf = 0;
    let lastDraw = 0;
    let lastSec = -1;
    const total = lines.reduce((a, l) => a + l.words, 0);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - (L.last || now)) / 1000);
      L.last = now;
      const going = (L.run === "play" || L.run === "rec" || L.run === "take") && !L.paused;
      const link = L.mode === "both" || L.run === "take";
      // The script on its own rolls at your pace. Read through to the end, it stops, as the picture does at the film's
      // end; a recording holds there until you stop it, so a last word is never cut off.
      if (going && !link) {
        L.words = Math.min(total, L.words + dt * wps * L.pace);
        if (L.run === "play" && L.words >= total) void fns.current.stop(true);
      }
      const t = filmT();
      if (going && link) {
        if (L.runTo !== null && lines[L.runTo] && t >= lines[L.runTo].start) L.runTo = null;
        if (vid.current?.ended || t >= L.takeEnd) void fns.current.stop(true);
      }
      const p = fns.current.pos();
      const box = linesEl.current;
      const pane = ptx.current;
      if (box && pane && box.children.length > 0) {
        const i = Math.min(box.children.length - 1, Math.floor(p));
        const el = box.children[i] as HTMLElement;
        const next = box.children[i + 1] as HTMLElement | undefined;
        const a = el.offsetTop;
        const b = next ? next.offsetTop : a + el.offsetHeight;
        const y = a + (b - a) * (p - i);
        box.style.transform = `translateY(${(pane.clientHeight * 0.34 - y).toFixed(1)}px)`;
        for (let k = 0; k < box.children.length; k++) {
          const c = box.children[k] as HTMLElement;
          const cls = k < i ? "ln past" : k === i ? "ln now" : "ln";
          if (c.className !== cls) c.className = cls;
        }
      }
      const sec = fns.current.here().i;
      if (sec !== lastSec) {
        lastSec = sec;
        setAtSec(sec);
      }
      if (clockEl.current) clockEl.current.textContent = fmt(t);
      if (headEl.current) headEl.current.style.left = `${Math.min(100, (t / len) * 100)}%`;
      const lvl = rec.current?.level() ?? { rms: 0, peak: 0 };
      if (meterEl.current) {
        meterEl.current.style.setProperty("--lvl", Math.min(1, Math.sqrt(lvl.rms) * 1.4).toFixed(3));
        meterEl.current.classList.toggle("hot", lvl.peak >= 0.98);
      }
      if (L.run === "rec") {
        const done = recorded();
        if (recEl.current) recEl.current.textContent = `${L.paused ? "PAUSED" : "REC"} ${fmt(done)}`;
        if (L.open) L.wave.push(link ? t : done, lvl.peak);
        if (liveEl.current && now - lastDraw > 90) {
          lastDraw = now;
          let d = "";
          for (let k = 0; k < L.wave.length; k += 2) {
            const h = Math.max(2, Math.min(1, L.wave[k + 1] * 1.6) * 92);
            d += `M${L.wave[k].toFixed(2)} ${(50 - h / 2).toFixed(1)}h${(len / 900).toFixed(3)}v${h.toFixed(1)}h${(-len / 900).toFixed(3)}z`;
          }
          liveEl.current.setAttribute("d", d);
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [lines, len, wps]);

  // ---- keys: the Booth's own, ahead of the desk's (capture), so [ ] P ← → are the Booth's here ----
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.metaKey || e.ctrlKey || e.altKey || editing) return;
    const k = e.key;
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (k === "Enter") {
      // Return records from anywhere in the Booth, a button just clicked included; only the mic menu keeps it for itself.
      if (t?.closest(".bmenu")) return;
      take();
      if (!e.repeat) record();
    } else if (k === " ") {
      take();
      if (!e.repeat) playPause();
    } else if (k === "Escape" && L.run) {
      take();
      void stop(true);
    } else if ((k === "p" || k === "P") && !e.shiftKey) {
      take();
      setPrefs({ pic: !prefs.pic });
    } else if ((k === "b" || k === "B") && !e.shiftKey) {
      take();
      setMode(L.mode === "both" ? "script" : "both");
    } else if ((k === "e" || k === "E") && !e.shiftKey) {
      take();
      void edit();
    } else if (k === "-" || k === "_") {
      take();
      bump(-0.05);
    } else if (k === "=" || k === "+") {
      take();
      bump(0.05);
    } else if (k === "[" || k === "]") {
      take();
      setPrefs({ split: clampSplit(prefs.split + (k === "]" ? 0.05 : -0.05)) });
    } else if (k === "ArrowUp" || k === "ArrowDown" || k === "ArrowLeft" || k === "ArrowRight" || k === "PageUp" || k === "PageDown") {
      if (t?.classList.contains("bdiv")) return;
      take();
      if (k === "ArrowUp" || k === "ArrowDown") stepLine(k === "ArrowUp" ? -1 : 1);
      else section(k === "ArrowLeft" || k === "PageUp" ? -1 : 1);
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);

  // ---- the divider ----
  const splitAt = (clientX: number) => {
    const r = root.current?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    setPrefs({ split: clampSplit((clientX - r.left) / r.width) });
  };
  useLayoutEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => splitAt(e.clientX);
    const up = () => setDragging(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging]);

  // ---- render ----
  const recording = run === "rec" || run === "count";
  const rolling = (run === "play" || run === "rec" || run === "take") && !paused;
  const scriptOnly = mode === "script" && (run === "play" || run === "rec");
  const pct = (t: number) => `${(Math.max(0, Math.min(len, t)) / len) * 100}%`;
  const micLabel = rec.current?.label || "Microphone";
  const micMessage: Record<Exclude<Mic, "on" | "off" | "asking">, string> = {
    insecure: "The Booth can only use a microphone on a secure address. Open Rushes on this Mac (localhost), or through the tunnel, to record.",
    denied: "Rushes isn't allowed to use the microphone. Allow it in the browser's site settings (the icon left of the address), then press Record.",
    none: "No microphone was found. Plug one in, or check the Mac's Sound settings, then press Record.",
    failed: "The microphone wouldn't open. It may be in use by another app. Close that app, then press Record.",
  };
  const pctSplit = Math.round(prefs.split * 100);
  const divTip = prefs.pic ? `Picture ${pctSplit} · Prompter ${100 - pctSplit}` : `Tracks ${pctSplit} · Prompter ${100 - pctSplit}`;
  const playing = takes.find((t) => t.id === takeId);
  const who = run === "take" && playing ? `Playing ${playing.name}` : recording ? (mode === "script" ? "Recording a free read" : "Recording with the picture") : atSec === 0 ? "From the top" : `From section ${atSec + 1}`;
  const badge = !run || run === "count" ? "" : paused ? (run === "rec" ? (mode === "both" ? "Paused · picture and mic wait" : "Paused · mic waits") : "Paused") : run === "take" && playing ? `Playing ${playing.name}` : "";

  return (
    <div
      ref={root}
      tabIndex={-1}
      class={`booth bv-${view}${prefs.pic ? "" : " nopic"}${recording ? " recording" : ""}${paused ? " ispaused" : ""}${dragging ? " dragging" : ""}${editing ? " editing" : ""}${scriptOnly ? " scriptonly" : ""}`}
      style={{ "--split": String(prefs.split) }}
    >
      <section class="bleft" aria-label="Picture and takes">
        <div class="bmon">
          <video
            ref={vid}
            class="bvid"
            src={mediaUrl(playable(version))}
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => {
              const d = (e.currentTarget as HTMLVideoElement).duration;
              if (Number.isFinite(d) && d > 0) setLen(d);
            }}
          />
          {view === "theatre" && prefs.pic && <span class="bbadge">Picture only · no sound</span>}
          <span class="bwaits">Script only · the picture waits</span>
        </div>
        <div class="btray">
          <div class="btrans">
            <span class="bclock mono">
              <span ref={clockEl}>{fmt(0)}</span>
              <span class="blen"> / {fmt(len)}</span>
            </span>
            <span class="bwho">{who}</span>
            <button type="button" class="bib" aria-pressed={prefs.pic} onClick={() => setPrefs({ pic: !prefs.pic })} aria-label="Picture" data-tip={prefs.pic ? "Picture on · P" : "Picture off · P"}>
              <Icon name="image" />
            </button>
            <span class="bmicwrap">
              <button
                type="button"
                class={`bmic${mic === "on" ? "" : " off"}`}
                aria-haspopup="menu"
                aria-expanded={menu}
                onClick={() => {
                  if (mic !== "on" && mic !== "asking") void openMic();
                  setMenu(!menu);
                }}
                data-tip={mic === "on" ? `${micLabel} · count-in ${prefs.countIn ? `${prefs.countIn} s` : "off"}` : "Microphone"}
                aria-label={`Microphone: ${micLabel}`}
              >
                <Icon name="mic" />
                <span class="bmeter" ref={meterEl} aria-hidden="true" />
                <Icon name="chev" class="bchev" />
              </button>
              {menu && (
                <div class="bmenu" role="menu" onPointerLeave={() => setMenu(false)}>
                  <div class="bmh">Microphone</div>
                  {devices.length === 0 && <div class="bmnone">{mic === "on" ? "Just the one in use" : "None yet: allow the microphone first"}</div>}
                  {devices.map((d, i) => (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      role="menuitemradio"
                      aria-checked={d.deviceId === (rec.current?.deviceId ?? prefs.deviceId)}
                      disabled={!!run}
                      onClick={() => {
                        setMenu(false);
                        setPrefs({ deviceId: d.deviceId });
                        void openMic(d.deviceId);
                      }}
                    >
                      {d.label || `Microphone ${i + 1}`}
                      {isBluetooth(d.label) && <small>Bluetooth: adds delay</small>}
                    </button>
                  ))}
                  <div class="bmh">Count-in</div>
                  <div class="bcin" role="group" aria-label="Count-in">
                    {([3, 2, 0] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={prefs.countIn === c}
                        onClick={() => {
                          setPrefs({ countIn: c });
                          setMenu(false);
                          root.current?.querySelector<HTMLButtonElement>(".bmic")?.focus();
                        }}
                      >
                        {c ? `${c} s` : "Off"}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </span>
          </div>
          {mic !== "on" && mic !== "off" && mic !== "asking" && <p class="bwarn">{micMessage[mic]}</p>}
          <div class="blanes">
            <div class="brow bstrip">
              <span class="blab">Script</span>
              <div class="btrack">
                {lines.map((l, i) => (
                  <button
                    key={i}
                    type="button"
                    class={`bsec${!run && atSec === i ? " from" : ""}`}
                    style={{ left: pct(l.start), width: `calc(${pct(l.end - l.start)} - 2px)` }}
                    disabled={run === "count" || editing}
                    onClick={() => goTo(i, !!run && !paused)}
                    data-tip={`Section ${i + 1}: ${l.text.length > 90 ? `${l.text.slice(0, 88)}…` : l.text} Click to start from here.`}
                    aria-label={`Start from section ${i + 1}`}
                  >
                    {i + 1}
                  </button>
                ))}
                <span class="bhead" ref={headEl} aria-hidden="true" />
              </div>
            </div>
            <div class="bscroll">
              {recording && (
                <div class="brow live">
                  <span class="blab">
                    <b>{paused ? "Paused" : "Recording"}</b>
                    <small>{mode === "script" ? "free read" : ""}</small>
                  </span>
                  <div class="btrack">
                    <svg class="bwave" viewBox={`0 0 ${len} 100`} preserveAspectRatio="none" aria-hidden="true">
                      <path ref={liveEl} />
                    </svg>
                  </div>
                </div>
              )}
              {takes.map((t) => {
                const on = inUse?.lane === t.lane && inUse.variant === t.id;
                const older = t.madeFor && t.madeFor !== version.id;
                const isPlaying = run === "take" && takeId === t.id;
                const where = t.free ? "free read" : t.line ? `from ${t.line}` : older ? t.madeFor : "";
                return (
                  <div key={t.id} class={`brow${on ? " inuse" : ""}${t.free ? " free" : ""}${isPlaying ? " playing" : ""}`}>
                    <span
                      class="blab"
                      data-tip={`${t.name}${t.free ? " · read with the script only, to line up with the picture later" : t.line ? ` · from section ${t.line}` : ""}${older ? ` · recorded against ${t.madeFor}` : ""}${t.at ? ` · ${new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`}
                    >
                      <button type="button" class="buse" aria-pressed={on} onClick={() => void use(t)} aria-label={on ? `${t.name} is in use: click to stop using it` : `Use ${t.name} in Voice`} data-tip={on ? "In use in Voice" : "Use in Voice"} />
                      <button type="button" class="bplay" aria-pressed={isPlaying} disabled={recording} onClick={() => void playTake(t)} aria-label={isPlaying ? `Stop ${t.name}` : `Play ${t.name}`}>
                        <Icon name={isPlaying ? "stop" : "play"} />
                      </button>
                      <b>{t.name}</b>
                      <small>{where}</small>
                    </span>
                    <div class="btrack">
                      <TakeWave take={t} len={len} />
                    </div>
                  </div>
                );
              })}
              {takes.length === 0 && !recording && <p class="bempty">Your takes land here, and in Voice under Booth.</p>}
            </div>
          </div>
        </div>
      </section>
      <div
        class="bdiv"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Move the line between the picture and the prompter"
        aria-valuemin={30}
        aria-valuemax={70}
        aria-valuenow={pctSplit}
        data-tip={divTip}
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDblClick={() => setPrefs({ split: 0.5 })}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            e.stopPropagation();
            setPrefs({ split: clampSplit(prefs.split + (e.key === "ArrowRight" ? 0.02 : -0.02)) });
          }
        }}
      >
        <i />
        {dragging && <span class="bdtip">{divTip}</span>}
      </div>
      <section class="bprompt" aria-label="Prompter">
        <div class="bphead">
          <b>Prompter</b>
          {lines.length > 0 && !editing && <span class="bsecpos mono">{`Section ${atSec + 1} of ${lines.length}`}</span>}
          {stale && !editing && (
            <button type="button" class="bstale" disabled={recording} onClick={() => void edit(filmLines)} data-tip="The film's script has changed since you edited this text. Open it in the editor to use it.">
              Script changed in Plan
            </button>
          )}
          <span class="bsp" />
          {run === "rec" && <span class={`brecst${paused ? " wait" : ""}`} ref={recEl}>REC 0:00.0</span>}
          <button
            type="button"
            class="bib"
            aria-pressed={editing}
            disabled={recording}
            onClick={() => (editing ? root.current?.querySelector<HTMLButtonElement>(".bpedf .pri")?.click() : void edit())}
            aria-label="Edit the text"
            data-tip={recording ? "Stop recording to edit the text" : "Edit the text · E"}
          >
            <Icon name="pen" />
          </button>
        </div>
        {editFrom ? (
          <SectionEditor from={editFrom} film={filmLines} onDone={done} />
        ) : (
          <>
            <div
              class="bptx"
              ref={ptx}
              onClick={(e) => {
                const n = (e.target as HTMLElement).closest<HTMLElement>(".bnum");
                if (n) return goTo(Number(n.dataset.sec), !!run && !paused);
                playPause();
              }}
              onWheel={(e) => {
                e.preventDefault();
                const d = wheel(e.deltaY, e.deltaMode, performance.now());
                if (d) stepLine(d);
              }}
            >
              <div class="bguide" aria-hidden="true" />
              {badge && <span class={`bpbadge${run === "take" && !paused ? " take" : ""}`}>{badge}</span>}
              {lines.length === 0 ? (
                <p class="bnoscript">
                  No script yet. Press the pencil (or E) and paste one: each blank line starts a new section. You can record without one too.
                </p>
              ) : (
                <div class="blines" ref={linesEl}>
                  {lines.map((l: Line, i) => (
                    <div key={`${i}:${l.text.slice(0, 24)}`} class="ln">
                      <button type="button" class="bnum mono" data-sec={i} aria-label={`Go to section ${i + 1}`} tabIndex={-1}>
                        {i + 1}
                      </button>
                      {l.dir && <span class="bdir">{l.dir}</span>}
                      <span class="btx">{l.text}</span>
                    </div>
                  ))}
                </div>
              )}
              <div class="bfade t" aria-hidden="true" />
              <div class="bfade b" aria-hidden="true" />
            </div>
            <div class="bpft">
              <div class="bptr">
                <button type="button" class="btbig" disabled={lines.length === 0 || run === "count"} onClick={() => section(-1)} aria-label="Back a section" data-tip="Back a section · ←">
                  <Icon name="prev" />
                </button>
                <button type="button" class="btbig bplaybig" disabled={run === "count"} onClick={playPause} aria-label={rolling ? "Pause" : "Play"} data-tip={rolling ? "Pause · Space" : "Play · Space"}>
                  <Icon name={rolling ? "pause" : "play"} />
                </button>
                <button type="button" class="btbig" disabled={!run} onClick={() => void stop(true)} aria-label="Stop" data-tip="Stop, and go back to where you began · Esc">
                  <Icon name="stop" />
                </button>
                <button type="button" class="btbig" disabled={lines.length === 0 || run === "count"} onClick={() => section(1)} aria-label="Next section" data-tip="Next section · →">
                  <Icon name="next" />
                </button>
                <span class="btgap" />
                <button
                  type="button"
                  class={`brecbig${recording ? " on" : ""}`}
                  disabled={saving}
                  onClick={record}
                  aria-label={recording ? "Stop and keep the take" : "Record a take"}
                  data-tip={recording ? "Stop and keep the take · Return" : saving ? "Saving the take" : mode === "script" ? "Record a free read · Return" : "Record with the picture · Return"}
                >
                  <i />
                </button>
              </div>
              <div class="bprow">
                <span class="bpseg" role="group" aria-label="What Play runs">
                  <button type="button" aria-pressed={mode === "both"} disabled={recording || run === "take"} onClick={() => setMode("both")} data-tip="Play runs the picture and the script together · B">
                    With picture
                  </button>
                  <button type="button" aria-pressed={mode === "script"} disabled={recording || run === "take"} onClick={() => setMode("script")} data-tip="Play runs the script on its own; the picture waits · B">
                    Script only
                  </button>
                </span>
                <span class="bsp" />
                {mode === "script" && (
                  <span class="bpace">
                    <button type="button" class="bib" onClick={() => bump(-0.05)} aria-label="Slower" data-tip="Slower · −">
                      −
                    </button>
                    <span class="mono" data-tip={`${Math.round(wps * 60 * prefs.pace)} words a minute`}>{prefs.pace.toFixed(2)}×</span>
                    <button type="button" class="bib" onClick={() => bump(0.05)} aria-label="Faster" data-tip="Faster · =">
                      +
                    </button>
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </section>
      {run === "count" && (
        <div class="bcount" aria-live="assertive">
          <b>{count}</b>
          <small>{mode === "script" ? "Recording starts with the script" : "Recording starts with the picture"}</small>
        </div>
      )}
      <audio ref={aud} preload="auto" />
    </div>
  );
}
