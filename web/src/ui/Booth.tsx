// §44: the Booth (spec 2026-12-05-rushes-booth.md, mockup 2026-12-04-rushes-booth-mockup.html). Red records his own
// voiceover against the silent cut: the picture on the left with the takes in a tray under it, the prompter on the
// right, a divider between them he can move. Each take is saved as a voice read in the Booth round on Voice, padded so
// it starts at 0:00 of the film and plays in step on the Timeline.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { boothTake, mediaUrl, projectId, setPick } from "../api.js";
import { BoothRecorder } from "../audio/boothRecorder.js";
import {
  bumpPace, clampSplit, encodeWav, followPos, isBluetooth, linesFrom, pacePos, startFor, stepLine, syncStartSample, takeSamples, wheelStepper, wordsAt, type Line,
} from "../booth.js";
import { filmLanes, filmPicks } from "../lib.js";
import type { State, Version, Video } from "../types.js";
import { Icon } from "./Icon.js";
import type { CutView } from "./desk/views.js";

type Mode = "follow" | "pace";
type Run = null | "count" | "rec" | "reh" | "play";
type Mic = "off" | "asking" | "on" | "denied" | "none" | "insecure" | "failed";

interface Prefs {
  split: number;
  pic: boolean;
  mode: Mode;
  pace: number;
  countIn: 0 | 2 | 3;
  deviceId: string;
}

const PREFS: Prefs = { split: 0.5, pic: true, mode: "follow", pace: 1, countIn: 3, deviceId: "" };
const prefsKey = () => `rushes.booth.${projectId() ?? "project"}`;

function readPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey()) ?? "null") as Partial<Prefs> | null;
    if (!raw || typeof raw !== "object") return PREFS;
    return {
      split: typeof raw.split === "number" ? clampSplit(raw.split) : PREFS.split,
      pic: typeof raw.pic === "boolean" ? raw.pic : PREFS.pic,
      mode: raw.mode === "pace" ? "pace" : "follow",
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
  const lines = useMemo(() => linesFrom(state.script.sections), [state.script.sections]);
  const wps = (state.script as { wordsPerSecond?: number }).wordsPerSecond ?? 2.6;
  const [len, setLen] = useState(version.duration ?? Math.max(10, (lines.at(-1)?.end ?? 0) + 2));
  const [run, setRun] = useState<Run>(null);
  const [count, setCount] = useState(0);
  const [held, setHeld] = useState(false);
  const [mode, setModeNow] = useState<Mode>(prefs.mode);
  const [line, setLine] = useState<number | null>(null);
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
  const rec = useRef<BoothRecorder | null>(null);
  // What the frame loop reads: kept in a ref so it never waits for a render.
  const live = useRef({ run: null as Run, mode: prefs.mode, held: false, words: 0, last: 0, pace: prefs.pace, from: 0, line: null as number | null, frameCtx: NaN, frameMedia: NaN, wave: [] as number[], playEnd: Infinity });
  live.current.run = run;
  live.current.mode = mode;
  live.current.held = held;
  live.current.pace = prefs.pace;
  live.current.line = line;
  const wheel = useMemo(() => wheelStepper(), []);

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
      if (live.current.run === "rec") void stop(true, "The microphone went away, so the take stopped.");
      else toast("The microphone went away. Pick one in the mic menu.");
    };
    r.onClip = () => toast("Too loud: the microphone hit full level. Turn its input down a little.");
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
      // Leaving while recording keeps the take (Review Focus): it is saved, then the microphone closes.
      if (live.current.run === "rec") void stop(true, null).finally(() => rec.current?.close());
      else rec.current?.close();
      rec.current = null;
    };
  }, []);

  // ---- position ----
  const filmT = () => vid.current?.currentTime ?? live.current.from;
  const pos = () => (live.current.mode === "follow" ? followPos(lines, filmT()) : pacePos(lines, live.current.words));

  const setMode = (m: Mode, keepWords = false) => {
    if (m === "pace" && live.current.mode !== "pace" && !keepWords) live.current.words = wordsAt(lines, Math.floor(pos()));
    live.current.mode = m;
    setModeNow(m);
    setPrefs({ mode: m });
  };
  /** A click or a scroll while following the cut hands the pace to you, from where the script has got to. */
  const takeOver = () => {
    if (live.current.mode === "pace") return;
    live.current.words = wordsAt(lines, pos());
    setMode("pace", true);
  };
  const going = () => live.current.run === "rec" || live.current.run === "reh" || live.current.run === "play";
  const toggleHold = () => {
    if (!going()) return;
    if (live.current.mode === "follow") {
      takeOver();
      setHeld(true);
      return;
    }
    setHeld(!live.current.held);
  };
  const chooseLine = (i: number | null) => {
    if (run) return;
    const n = i === null || i < 0 || lines.length === 0 ? null : Math.min(lines.length - 1, i);
    setLine(n);
    const from = startFor(lines, n);
    live.current.from = from;
    live.current.words = n === null ? 0 : wordsAt(lines, n);
    if (vid.current) vid.current.currentTime = from;
  };
  const step = (dir: -1 | 1) => {
    if (!run) return chooseLine(line === null ? (dir > 0 ? 0 : null) : line + dir < 0 ? null : line + dir);
    if (!going()) return;
    takeOver();
    live.current.words = stepLine(lines, live.current.words, dir);
  };
  const redo = () => {
    if (!going()) return;
    const i = Math.max(0, Math.floor(pos()));
    // Seeking the picture mid-take would put the recording out of step with it, so while recording only the script goes
    // back; while rehearsing the picture goes back too, 2 s before the line.
    if (live.current.mode === "follow" && live.current.run === "reh" && vid.current && lines[i]) vid.current.currentTime = startFor(lines, i);
    else {
      takeOver();
      live.current.words = wordsAt(lines, i);
    }
  };

  // ---- run: rehearse, record, play a take ----
  const seekTo = (t: number) =>
    new Promise<void>((res) => {
      const v = vid.current;
      if (!v) return res();
      if (Math.abs(v.currentTime - t) < 0.01) return res();
      const done = () => {
        v.removeEventListener("seeked", done);
        res();
      };
      v.addEventListener("seeked", done);
      v.currentTime = t;
      window.setTimeout(done, 1500);
    });

  /** Plays the picture and notes, on the audio clock, when its first frame showed and at what film time. */
  const playPicture = async (): Promise<void> => {
    const v = vid.current;
    if (!v) return;
    live.current.frameCtx = NaN;
    live.current.frameMedia = NaN;
    const ctx = rec.current?.context ?? null;
    const stamp = (perf: number, media: number) => {
      if (!Number.isNaN(live.current.frameCtx)) return;
      live.current.frameMedia = media;
      // The audio clock at that moment: read it with the page's clock now, and step back by the difference.
      live.current.frameCtx = ctx ? ctx.currentTime + (perf - performance.now()) / 1000 : NaN;
    };
    const rv = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { expectedDisplayTime: number; mediaTime: number }) => void) => number };
    if (rv.requestVideoFrameCallback) rv.requestVideoFrameCallback((_now, meta) => stamp(meta.expectedDisplayTime, meta.mediaTime));
    else v.addEventListener("playing", () => stamp(performance.now(), v.currentTime), { once: true });
    v.muted = true;
    await v.play().catch(() => toast("The picture wouldn't play. Try pressing Record again."));
  };

  const begin = async (kind: "rec" | "reh") => {
    if (run) return void stop(true);
    rec.current?.wake();
    if (kind === "rec" && !(rec.current?.open || (await openMic()))) return;
    const from = startFor(lines, line);
    live.current.from = from;
    live.current.words = line === null ? 0 : wordsAt(lines, line);
    live.current.wave = [];
    live.current.playEnd = Infinity;
    setHeld(false);
    await seekTo(from);
    if (kind === "reh") {
      setRun("reh");
      live.current.run = "reh";
      await playPicture();
      return;
    }
    rec.current!.start();
    if (prefs.countIn > 0) {
      setRun("count");
      live.current.run = "count";
      setCount(prefs.countIn);
      const t0 = performance.now();
      await new Promise<void>((res) => {
        const tick = () => {
          if (live.current.run !== "count") return res();
          const left = prefs.countIn - (performance.now() - t0) / 1000;
          if (left <= 0) return res();
          setCount(Math.ceil(left));
          window.setTimeout(tick, 50);
        };
        tick();
      });
      if (live.current.run !== "count") return;
    }
    setRun("rec");
    live.current.run = "rec";
    await playPicture();
  };

  /** Stops whatever is running. A recording is kept (saved) when `keep` and it is over a second long. */
  const stop = async (keep: boolean, why: string | null = null): Promise<void> => {
    const was = live.current.run;
    if (!was) return;
    live.current.run = null;
    setRun(null);
    setHeld(false);
    setCount(0);
    vid.current?.pause();
    aud.current?.pause();
    if (was !== "rec" && was !== "count") return;
    const r = rec.current;
    if (!r) return;
    const samples = r.stop();
    if (was === "count" || !keep) return;
    const rate = r.rate;
    const frameCtx = live.current.frameCtx;
    const startSample = Number.isNaN(frameCtx) || Number.isNaN(r.capturedAt) ? 0 : syncStartSample({ capturedAtCtx: r.capturedAt, frameCtx, latency: r.latency, rate });
    const filmFrom = Number.isNaN(live.current.frameMedia) ? live.current.from : live.current.frameMedia;
    const voice = (samples.length - startSample) / rate;
    if (voice < 1) return toast(why ?? "That take was under a second, so it wasn't kept.");
    setSaving(true);
    try {
      const wav = encodeWav(takeSamples(samples, rate, startSample, filmFrom), rate);
      const { variant } = await boothTake(video.id, version.id, filmFrom, live.current.line, wav);
      toast(`${why ? `${why} ` : ""}${variant.name} is saved, in Voice under Booth.`);
      onChanged();
    } catch (e) {
      toast(`The take couldn't be saved: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const playTake = async (t: Take) => {
    if (run) return;
    const a = aud.current;
    if (!a) return;
    const start = Math.max(0, t.from - 1);
    a.src = mediaUrl(t.file);
    a.currentTime = start;
    await seekTo(start);
    live.current.from = start;
    live.current.playEnd = t.length || Infinity;
    live.current.words = t.line ? wordsAt(lines, t.line - 1) : 0;
    setRun("play");
    live.current.run = "play";
    await Promise.all([vid.current?.play().catch(() => {}), a.play().catch(() => toast("The take wouldn't play."))]);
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

  // ---- the frame loop: prompter, clock, playhead, meter, live lane ----
  useEffect(() => {
    let raf = 0;
    let lastDraw = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const L = live.current;
      const dt = Math.min(0.1, (now - (L.last || now)) / 1000);
      L.last = now;
      const going = L.run === "rec" || L.run === "reh" || L.run === "play";
      if (going && L.mode === "pace" && !L.held) L.words += dt * wps * L.pace;
      const t = filmT();
      if (going && (vid.current?.ended || t >= L.playEnd)) void stop(true);
      // Prompter: the reading line sits on the guide, a third of the way down.
      const p = L.mode === "follow" ? followPos(lines, t) : pacePos(lines, L.words);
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
      if (clockEl.current) clockEl.current.textContent = fmt(t);
      if (headEl.current) headEl.current.style.left = `${Math.min(100, (t / len) * 100)}%`;
      const lvl = rec.current?.level() ?? { rms: 0, peak: 0 };
      if (meterEl.current) {
        meterEl.current.style.setProperty("--lvl", Math.min(1, Math.sqrt(lvl.rms) * 1.4).toFixed(3));
        meterEl.current.classList.toggle("hot", lvl.peak >= 0.98);
      }
      if (L.run === "rec") {
        L.wave.push(t, lvl.peak);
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

  // ---- keys: the Booth's own, ahead of the desk's (capture), so [ ] and P are the Booth's here ----
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (k === "Enter") {
      // Return records from anywhere in the Booth, a button just clicked included; only the mic menu keeps it for itself.
      if (t?.closest(".bmenu")) return;
      take();
      if (!e.repeat) void (run ? stop(true) : begin("rec"));
    } else if (k === " ") {
      take();
      if (!e.repeat) toggleHold();
    } else if (k === "Escape" && run) {
      take();
      void stop(true);
    } else if ((k === "p" || k === "P") && !e.shiftKey) {
      take();
      setPrefs({ pic: !prefs.pic });
    } else if (k === "l" || k === "L") {
      take();
      redo();
    } else if (k === "-" || k === "_") {
      take();
      if (live.current.mode === "pace") setPrefs({ pace: bumpPace(prefs.pace, -0.05) });
    } else if (k === "=" || k === "+") {
      take();
      if (live.current.mode === "pace") setPrefs({ pace: bumpPace(prefs.pace, 0.05) });
    } else if (k === "[" || k === "]") {
      take();
      setPrefs({ split: clampSplit(prefs.split + (k === "]" ? 0.05 : -0.05)) });
    } else if (k === "ArrowUp" || k === "ArrowDown") {
      if (t?.classList.contains("bdiv")) return;
      take();
      step(k === "ArrowUp" ? -1 : 1);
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
  const pct = (t: number) => `${(Math.max(0, Math.min(len, t)) / len) * 100}%`;
  const fromLabel = line === null ? "Whole film" : `From line ${line + 1}`;
  const micLabel = rec.current?.label || "Microphone";
  const micMessage: Record<Exclude<Mic, "on" | "off" | "asking">, string> = {
    insecure: "The Booth can only use a microphone on a secure address. Open Rushes on this Mac (localhost), or through the tunnel, to record.",
    denied: "Rushes isn't allowed to use the microphone. Allow it in the browser's site settings (the icon left of the address), then press Record.",
    none: "No microphone was found. Plug one in, or check the Mac's Sound settings, then press Record.",
    failed: "The microphone wouldn't open. It may be in use by another app. Close that app, then press Record.",
  };
  const pctSplit = Math.round(prefs.split * 100);
  const divTip = prefs.pic ? `Picture ${pctSplit} · Prompter ${100 - pctSplit}` : `Tracks ${pctSplit} · Prompter ${100 - pctSplit}`;

  return (
    <div
      ref={root}
      class={`booth bv-${view}${prefs.pic ? "" : " nopic"}${recording ? " recording" : ""}${held ? " isheld" : ""}${dragging ? " dragging" : ""}`}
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
        </div>
        <div class="btray">
          <div class="btrans">
            <button type="button" class={`brec${recording ? " on" : ""}`} onClick={() => void (run ? stop(true) : begin("rec"))} disabled={saving || (!!run && !recording)} data-tip={recording ? "Stop and keep the take · Return" : "Record · Return"}>
              <span class="dotrec" aria-hidden="true" />
              {recording ? "Stop" : saving ? "Saving" : "Record"}
            </button>
            <button type="button" class="bib" aria-pressed={run === "reh"} disabled={!!run && run !== "reh"} onClick={() => void (run === "reh" ? stop(false) : begin("reh"))} aria-label="Rehearse" data-tip="Rehearse: run the picture and script without recording">
              <Icon name={run === "reh" ? "stop" : "play"} />
            </button>
            <button type="button" class="bib" disabled={!going()} onClick={redo} aria-label="Redo line" data-tip="Redo line · L">
              <Icon name="undo" />
            </button>
            <span class="bclock mono">
              <span ref={clockEl}>{fmt(startFor(lines, line))}</span>
              <span class="blen"> / {fmt(len)}</span>
            </span>
            <button type="button" class="bib" aria-pressed={prefs.pic} onClick={() => setPrefs({ pic: !prefs.pic })} aria-label="Picture" data-tip={prefs.pic ? "Picture on · P" : "Picture off · P"}>
              <Icon name="image" />
            </button>
            <span class="bfrom" data-tip="Scroll the script, or click a numbered line, to choose where to start">{fromLabel}</span>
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
                data-tip={mic === "on" ? micLabel : "Microphone"}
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
                    class={`bsec${line === i ? " from" : ""}`}
                    style={{ left: pct(l.start), width: `calc(${pct(l.end - l.start + 0)} - 2px)` }}
                    disabled={!!run}
                    onClick={() => chooseLine(line === i ? null : i)}
                    data-tip={`Line ${i + 1}: ${l.text.length > 90 ? `${l.text.slice(0, 88)}…` : l.text} Click to record from here, with a 2 s run-up.`}
                    aria-label={`Record from line ${i + 1}`}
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
                    <b>Recording</b>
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
                return (
                  <div key={t.id} class={`brow${on ? " inuse" : ""}`}>
                    <span class="blab" data-tip={`${t.name}${t.line ? ` · from line ${t.line}` : ""}${older ? ` · recorded against ${t.madeFor}` : ""}${t.at ? ` · ${new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`}>
                      <button type="button" class="buse" aria-pressed={on} onClick={() => void use(t)} aria-label={on ? `${t.name} is in use: click to stop using it` : `Use ${t.name} in Voice`} data-tip={on ? "In use in Voice" : "Use in Voice"} />
                      <button type="button" class="bplay" disabled={!!run} onClick={() => void playTake(t)} aria-label={`Play ${t.name} with the picture`}>
                        <Icon name="play" />
                      </button>
                      <b>{t.name}</b>
                      <small>{t.line ? `from ${t.line}` : older ? t.madeFor : ""}</small>
                    </span>
                    <div class="btrack">
                      <TakeWave take={t} len={len} />
                    </div>
                  </div>
                );
              })}
              {takes.length === 0 && !recording && <p class="bempty">Your takes land here, lined up with the cut, and in Voice under Booth.</p>}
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
          <span class="bpseg" role="group" aria-label="Who sets the pace">
            <button type="button" aria-pressed={mode === "follow"} onClick={() => setMode("follow")}>
              Follow the cut
            </button>
            <button type="button" aria-pressed={mode === "pace"} onClick={() => setMode("pace")}>
              My pace
            </button>
          </span>
          {mode === "pace" && (
            <span class="bpace">
              <button type="button" class="bib" onClick={() => setPrefs({ pace: bumpPace(prefs.pace, -0.05) })} aria-label="Slower" data-tip="Slower · −">
                −
              </button>
              <span class="mono" data-tip={`${Math.round(wps * 60 * prefs.pace)} words a minute`}>{prefs.pace.toFixed(2)}×</span>
              <button type="button" class="bib" onClick={() => setPrefs({ pace: bumpPace(prefs.pace, 0.05) })} aria-label="Faster" data-tip="Faster · =">
                +
              </button>
            </span>
          )}
          <span class="bpmode">{mode === "follow" ? `Following ${version.id}` : held ? "Paused · click or Space to carry on" : "Click to pause · scroll a line at a time"}</span>
        </div>
        <div
          class="bptx"
          ref={ptx}
          onClick={toggleHold}
          onWheel={(e) => {
            e.preventDefault();
            const d = wheel(e.deltaY, e.deltaMode, performance.now());
            if (d) step(d);
          }}
        >
          <div class="bguide" aria-hidden="true" />
          <span class="bheld">Paused</span>
          {lines.length === 0 ? (
            <p class="bnoscript">This film has no script yet. You can still record. Ask your agent for the voiceover script and it shows here.</p>
          ) : (
            <div class="blines" ref={linesEl}>
              {lines.map((l: Line, i) => {
                const dir = state.script.sections.find((s) => s.start === l.start)?.direction;
                return (
                  <div key={i} class="ln">
                    {dir && <span class="bdir">{dir}</span>}
                    {l.text}
                  </div>
                );
              })}
            </div>
          )}
          <div class="bfade t" aria-hidden="true" />
          <div class="bfade b" aria-hidden="true" />
        </div>
      </section>
      {run === "count" && (
        <div class="bcount" aria-live="assertive">
          <b>{count}</b>
          <small>Recording starts with the picture</small>
        </div>
      )}
      <audio ref={aud} preload="auto" />
    </div>
  );
}
