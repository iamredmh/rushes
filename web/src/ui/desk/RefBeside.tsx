// §47.6: a reference beside the cut. Reference in the transport picks one of the film's references; it plays in a panel
// over the monitor's right side, muted until the speaker is pressed. Locked (the default) it follows the cut's playhead
// from where the two were lined up (Line up here sets that), playing and pausing with it; Free, it has its own controls.
// A note left while it shows records which reference and where it was (the note's `beside`).
import { useEffect, useRef, useState } from "preact/hooks";
import { clock } from "../../lib.js";
import type { Reference } from "../../types.js";
import { Icon } from "../Icon.js";
import { refUrl } from "../References.js";
import { useMenu } from "./useMenu.js";

/** The references that can play beside a cut: videos whose file has arrived. */
export const playableRefs = (refs: readonly Reference[]): Reference[] => refs.filter((r) => r.kind === "video" && !!r.file && !r.upload);

/** How far a locked reference may drift from where it should be before it's put back. */
const DRIFT = 0.25;

export function RefBeside({ r, cutT, playing, onTime, onClose }: { r: Reference; cutT: number; playing: boolean; onTime(t: number | null): void; onClose(): void }) {
  const el = useRef<HTMLVideoElement>(null);
  const [locked, setLocked] = useState(true);
  const [muted, setMuted] = useState(true);
  // Reference time minus cut time while locked: opened at the cut's playhead, the reference starts at its beginning.
  const [offset, setOffset] = useState(() => -cutT);
  const [refT, setRefT] = useState(0);

  useEffect(() => () => onTime(null), []);
  useEffect(() => {
    const v = el.current;
    if (!v || !locked) return;
    const want = Math.max(0, cutT + offset);
    if (Math.abs(v.currentTime - want) > DRIFT) v.currentTime = want;
    if (playing && v.paused && want < (v.duration || Infinity)) void v.play().catch(() => undefined);
    if (!playing && !v.paused) v.pause();
  }, [cutT, playing, offset, locked]);

  const lineUp = () => {
    const v = el.current;
    if (v) setOffset(v.currentTime - cutT);
    setLocked(true);
  };

  return (
    <div class="refbeside" role="region" aria-label={`Reference: ${r.title}`}>
      <div class="rbhd">
        <span class="rbtitle">{r.title}</span>
        <span class="rbt mono">{clock(refT)}</span>
        <span class="grow" />
        <button type="button" class="btn ghost ib sm" aria-label={muted ? "Hear the reference" : "Mute the reference"} data-tip={muted ? "Hear it" : "Mute it"} aria-pressed={!muted} onClick={() => setMuted((m) => !m)}>
          <Icon name={muted ? "mute" : "volume"} />
        </button>
        <button type="button" class="btn ghost ib sm" aria-label="Close the reference" data-tip="Close" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <video
        ref={el}
        src={refUrl(r.id, "file")}
        muted={muted}
        playsInline
        preload="auto"
        controls={!locked}
        onLoadedMetadata={(e) => {
          if (locked) (e.target as HTMLVideoElement).currentTime = Math.max(0, cutT + offset);
        }}
        onTimeUpdate={(e) => {
          const t = (e.target as HTMLVideoElement).currentTime;
          setRefT(t);
          onTime(t);
        }}
      />
      <div class="rbfoot">
        <div class="seg sm" role="group" aria-label="Follow the cut">
          <button type="button" aria-pressed={locked} onClick={() => setLocked(true)}>Locked</button>
          <button type="button" aria-pressed={!locked} onClick={() => setLocked(false)}>Free</button>
        </div>
        <button type="button" class="btn sm" onClick={lineUp} data-tip="Keep the two together from where they are now">
          Line up here
        </button>
      </div>
    </div>
  );
}

/** The transport's Reference button: the film's playable references, and None. */
export function RefPicker({ refs, current, onPick }: { refs: Reference[]; current: string | null; onPick(id: string | null): void }) {
  const menu = useMenu(refs.length + (current ? 1 : 0));
  if (!refs.length) return null;
  return (
    <span class="mwrap refpick" ref={menu.wrap}>
      <button
        ref={menu.button}
        type="button"
        class={`btn ghost ib${current ? " on" : ""}`}
        aria-label="Show a reference beside the cut"
        data-tip="Show a reference"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => (menu.open ? menu.close(true) : menu.show(0))}
      >
        <Icon name="eye" />
      </button>
      {menu.open && (
        <div class="dmenu up" role="menu" aria-label="References" onKeyDown={menu.onKeyDown}>
          <div class="hd">Show beside the cut</div>
          {refs.map((r, i) => (
            <button key={r.id} ref={menu.row(i)} type="button" role="menuitem" tabIndex={-1} class="mi" aria-current={r.id === current ? "true" : undefined} onClick={() => { menu.close(true); onPick(r.id); }}>
              <span class="k">{r.id === current ? <Icon name="check" /> : null}</span>
              <span class="nm">{r.title}</span>
              {r.measured?.duration ? <span class="c fn">{clock(r.measured.duration)}</span> : null}
            </button>
          ))}
          {current && (
            <button ref={menu.row(refs.length)} type="button" role="menuitem" tabIndex={-1} class="mi" onClick={() => { menu.close(true); onPick(null); }}>
              <span class="k" />
              <span class="nm">Hide the reference</span>
            </button>
          )}
        </div>
      )}
    </span>
  );
}
