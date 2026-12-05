import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { projectId } from "../../api.js";
import { fullView, type TimeView, viewPct } from "../../desk.js";
import { shotLabel } from "../../lib.js";
import type { Shot } from "../../types.js";
import { Icon } from "../Icon.js";

export interface PictureTrackProps {
  /** The cut's shots, those that start inside it. */
  shots: Shot[];
  duration: number;
  t: number;
  /** The shot under the playhead (its number), or null. */
  current: number | null;
  /** The block's name when the cut has no shots: the cut's label. */
  cutLabel: string;
  locked: boolean;
  /** Seek to a block's start; the player snaps it into the shot. */
  onSeek(start: number): void;
  /** The stretch of the cut on screen (the whole cut without one). */
  view?: TimeView;
  /** The row's height once the tracks have been sized (tracks.ts). */
  style?: Record<string, string>;
  /** The handle at the row's foot that sizes it. */
  sizer?: ComponentChildren;
  /** Round 3: the cut whose shots get a frame each (the server makes them with ffmpeg). Without, numbered blocks. */
  thumbs?: { video: string; version: string } | null;
}

/** Round 3: the URL of a shot's frame. The shot's start rides along so a moved shot is fetched again. */
export function shotThumbUrl(video: string, version: string, shot: Shot): string {
  const id = projectId();
  return `/api/videos/${encodeURIComponent(video)}/versions/${encodeURIComponent(version)}/shots/${shot.n}/thumb?at=${shot.start}${id ? `&project=${id}` : ""}`;
}

/**
 * §27, 5.6: the Picture row. One block per shot, from its start to the next shot's; a cut with no shots is one block. It
 * sits at the foot of the timeline (Red, 16 Nov: the shots were distracting beside the ruler) and each block shows only
 * its shot's number; the name is in its tooltip. A cut with no shots shows its label on its one block.
 *
 * Round 3 (Red, 4 Dec 2026, from the desk-views mockup): with `thumbs`, each block shows a frame from its shot, run along
 * the block, with the number over it; and the row's name says how many shots there are. A frame that won't load leaves its
 * block as it was.
 */
export function PictureTrack({ shots, duration, t, current, cutLabel, locked, onSeek, view: shown, style, sizer, thumbs }: PictureTrackProps) {
  const view = shown ?? fullView(duration);
  const pct = (s: number) => viewPct(s, view);
  // The frames that wouldn't load (no ffmpeg, a file gone): those blocks stay numbered blocks.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setFailed(new Set()), [thumbs?.video, thumbs?.version]);
  const blocks = shots.length > 0
    ? shots.map((s, i) => ({ key: String(s.n), start: s.start, end: shots[i + 1]?.start ?? duration, short: shotLabel(s.n), label: `${shotLabel(s.n)} ${s.name}`, tag: s.tag, current: current === s.n, thumb: thumbs ? shotThumbUrl(thumbs.video, thumbs.version, s) : null }))
    : [{ key: "cut", start: 0, end: duration, short: cutLabel, label: cutLabel, tag: "", current: true, thumb: null }];
  return (
    <div class={`trow ptrack${thumbs && shots.length > 0 ? " thumbed" : ""}`} role="group" aria-label="Picture track" data-row="picture" style={style}>
      <div class="thead">
        <span>Picture</span>
        {locked && <span class="tlock" role="img" aria-label="Picture locked" data-tip="Picture locked"><Icon name="lock" /></span>}
        {shots.length > 0 && <span class="pcount">{shots.length === 1 ? "1 shot" : `${shots.length} shots`}</span>}
      </div>
      <div class="tlane">
        {blocks.map((b) => {
          const thumb = b.thumb && !failed.has(b.thumb) ? b.thumb : null;
          return (
            <button
              key={b.key}
              type="button"
              class={`pblock${thumb ? " pthumb" : ""}`}
              aria-current={b.current ? "true" : undefined}
              aria-label={b.label}
              data-tip={b.tag ? `${b.label} · ${b.tag}` : b.label}
              style={{ left: `${pct(b.start)}%`, width: `${Math.max(0, pct(b.end) - pct(b.start))}%`, ...(thumb ? { backgroundImage: `url("${thumb}")` } : {}) }}
              onClick={(e) => {
                // A mouse click hands the keys back to the player; a key press keeps focus here.
                if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
                onSeek(b.start);
              }}
            >
              {/* Loads the same frame as the background, only to learn whether it came: one that fails drops back. */}
              {thumb && <img class="pload" src={thumb} alt="" aria-hidden="true" onError={() => setFailed((f) => new Set(f).add(thumb))} />}
              <span class="plbl">{b.short}</span>
            </button>
          );
        })}
        <span class="playhead" style={{ left: `${pct(t)}%` }} />
      </div>
      {sizer}
    </div>
  );
}
