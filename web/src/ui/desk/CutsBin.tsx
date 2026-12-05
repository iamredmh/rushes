// Desk views, round 3 (Red, 4 Dec 2026, from look C and the three-views prototype): Cutting room's Cuts bin, a docked
// column between the tool strip and the picture with the film's cuts (a poster, the name, when it came in and where it
// stands), then what the cut on screen was made from and the take in use for each sound; and the title bar over the
// picture, the cut's name and Preview or Final on the left, its shape and frame rate on the right.
//
// Only what the data backs: there is no named approver (Final and Locked are the approvals the data keeps; guests on a
// share link leave notes, they don't approve), and no Fit menu (the picture always fits its box; there are no zoom levels).
// The bin opens from a top-bar button only: B is not bound until Red settles the key map.
import { useEffect, useRef, useState } from "preact/hooks";
import { mediaUrl } from "../../api.js";
import { cutChip, cutMadeFrom, cutSource, SOUND_TAB } from "../../assetStatus.js";
import type { TakeGroups } from "../../desk.js";
import { finalTag } from "../../final.js";
import type { LaneStage, Note, Version, Video } from "../../types.js";
import { ago, agoSpoken, notePoints, shortLabel } from "../../versions.js";
import { Icon } from "../Icon.js";

const binKey = (project: string) => `rushes.cutsBin.${project}`;

/** Whether the Cuts bin is open in this project: remembered per project in this browser, open on a first visit. */
export function useCutsBin(project: string): { shown: boolean; toggle(): void } {
  const read = () => {
    try {
      return localStorage.getItem(binKey(project)) !== "hidden";
    } catch {
      return true;
    }
  };
  const [shown, setShown] = useState(read);
  useEffect(() => setShown(read()), [project]);
  const toggle = () => {
    const next = !shown;
    setShown(next);
    try {
      localStorage.setItem(binKey(project), next ? "shown" : "hidden");
    } catch {
      // A private window may refuse storage: the bin still opens and closes, it just isn't remembered.
    }
  };
  return { shown, toggle };
}

/** The top bar's Cuts button, beside the view switch in Cutting room. */
export function CutsBinToggle({ shown, onToggle }: { shown: boolean; onToggle(): void }) {
  return (
    <button type="button" class="vsx" aria-pressed={shown} aria-label="Cuts" data-tip="Cuts · B" onClick={onToggle}>
      <Icon name="folder" />
    </button>
  );
}

/** The poster's size in the bin, drawn at twice that for a sharp picture. */
const THUMB_W = 64;
const THUMB_H = 36;

/**
 * A cut's poster frame, from the 0.5 s mark as Assets' posters are, drawn onto a canvas by a player that is never on the
 * page: the bin adds no <video> beside the one the desk plays. Loaded only once the row comes near the bin's view.
 */
function PosterFrame({ path, name }: { path: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    let done = false;
    const stop = () => {
      done = true;
      v.removeAttribute("src");
      v.load();
    };
    const draw = () => {
      if (done || !v.videoWidth || !v.videoHeight) return;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      c.width = THUMB_W * 2;
      c.height = THUMB_H * 2;
      // Fills the box, as object-fit: cover would.
      const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
      ctx.drawImage(v, (c.width - v.videoWidth * s) / 2, (c.height - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s);
      stop();
    };
    v.addEventListener("loadedmetadata", () => {
      v.currentTime = Math.min(0.5, Number.isFinite(v.duration) ? v.duration / 2 : 0.5);
    });
    v.addEventListener("seeked", draw);
    const load = () => {
      if (!done) v.src = mediaUrl(path);
    };
    if (typeof IntersectionObserver === "undefined") load();
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        io?.disconnect();
        load();
      }
    }, { rootMargin: "200px" });
    io?.observe(c);
    return () => {
      io?.disconnect();
      stop();
    };
  }, [path]);
  return <canvas ref={canvas} width={THUMB_W * 2} height={THUMB_H * 2} role="img" aria-label={`${name} poster frame`} />;
}

/** Each sound's colour on the desk, as its track. */
// Task L (4 Dec 2026): the bars take the track heads' solid colours, as the mockup's bin does.
const SOUND_HEAD: Record<LaneStage, string> = { voice: "var(--vo-head)", music: "var(--music-head)", sfx: "var(--sfx-head)" };
const SOUNDS: readonly LaneStage[] = ["voice", "music", "sfx"];

export interface CutsBinProps {
  video: Video;
  /** The cut on screen. */
  shown: Version;
  /** Every film's (for the films list noteOnFilm reads). */
  videos: readonly Video[];
  /** Every note, for each cut's "N to check" and what the cut on screen was made from. */
  notes: readonly Note[];
  /** Each sound's takes on this film, for the take in use. */
  sounds: Record<LaneStage, TakeGroups>;
  onPick(id: string): void;
}

export function CutsBin({ video, shown, videos, notes, sounds, onPick }: CutsBinProps) {
  const now = new Date();
  const cuts = [...video.versions].reverse();
  const asset = (v: Version) => ({ kind: "cut" as const, video: video.id, version: v.id, format: undefined });
  const source = cutSource(shown);
  const answered = cutMadeFrom(asset(shown), videos, notes);
  const summary = notePoints(shown.note).lead;
  const inUse = SOUNDS.flatMap((s) => (sounds[s].inUse ? [{ stage: s, row: sounds[s].inUse! }] : []));
  return (
    <aside class="cbin" aria-label="Cuts">
      <h3 class="cbh">Cuts</h3>
      <div class="cblist" role="list">
        {cuts.map((v) => {
          const chip = cutChip(asset(v), videos, notes);
          const label = shortLabel(v);
          const on = v.id === shown.id;
          return (
            <div role="listitem" key={v.id}>
              <button
                type="button"
                class={`cbrow${on ? " on" : ""}`}
                data-version={v.id}
                aria-current={on ? "true" : undefined}
                aria-label={`${v.id}${label ? ` · ${label}` : ""}, ${agoSpoken(v.addedAt, now)}${chip ? `, ${chip.text}` : ""}`}
                onClick={() => onPick(v.id)}
              >
                <span class="cbthumb">
                  <PosterFrame path={v.file} name={`${video.name} ${v.id}`} />
                </span>
                <span class="cbtext">
                  <span class="cbname"><b>{v.id}</b>{label && <span dir="auto"> · {label}</span>}</span>
                  <small>
                    {ago(v.addedAt, now)}
                    {chip && <> · <span class={`cbstate ${chip.tone}`} data-tip={chip.tip}>{chip.text}</span></>}
                  </small>
                </span>
              </button>
            </div>
          );
        })}
      </div>
      {(source || answered) && (
        // What the cut on screen was made from, as far as the data says: the source the agent gave, the notes this cut
        // answered, and the agent's summary line from the cut's note. Nothing at all on a cut with neither.
        <div class="cbmade" aria-label={`What ${shown.id} was made from`}>
          <b>Made from</b>
          {source && <span class="cbsrc" data-tip={source.tip}>{source.text}</span>}
          {answered && <span>{answered}</span>}
          {summary && <q dir="auto">{summary}</q>}
        </div>
      )}
      {inUse.length > 0 && (
        <>
          <h3 class="cbh">Sound</h3>
          <div class="cbsound" role="list">
            {inUse.map(({ stage, row }) => (
              <div key={stage} role="listitem" class="cbsnd" data-stage={stage}>
                <span class="cbbar" style={{ background: SOUND_HEAD[stage] }} />
                <span class="cbtext">
                  <b>{SOUND_TAB[stage]}</b>
                  <small dir="auto">{row.round} · {row.variant.name}</small>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}

/**
 * The title bar over the picture in Cutting room: the cut's name and Preview or Final on the left, its shape and frame rate
 * on the right (the status bar keeps them too).
 */
export function MonitorBar({ shown, notes, format, fps }: { shown: Version; notes: readonly Note[]; format: string | null; fps: number }) {
  const label = shortLabel(shown);
  const tag = finalTag(shown, notes.filter((n) => n.version === shown.id));
  return (
    <div class="monbar">
      <span class="mbname"><b>Cut {shown.id}</b>{label && <span dir="auto"> · {label}</span>}</span>
      <span class={`mbtag ${tag.tone}`} data-tip={tag.tip}>{tag.text}</span>
      <span class="sp" />
      <span class="mbmeta mono">{[format, `${fps} fps`].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
