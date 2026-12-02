// §28: a cut the agent adds while the desk is open. When nothing holds the picture it switches to the cut and says
// "<v> is in"; when something does (playing, a note or mark in the making, a locked picture) it says so with a Show
// button and the Cut menu carries a dot until that cut is on screen. Never on first load: stepCuts (agent.ts) keeps what
// the desk has already seen.
import { useEffect, useRef, useState } from "preact/hooks";
import { cutAction, liveArrival, stepCuts, unseenCut, type CutMemory } from "../../agent.js";

/** How long a toast with Show waits for a press. */
const OFFER_MS = 8000;

export interface NewCut {
  /** The film on screen (its id), or null with none. */
  film: string | null;
  /** The film's version ids, oldest first. */
  versions: readonly string[];
  /** The cut on screen. */
  shown: string | null | undefined;
  /** Something holds the picture where it is: a new cut is offered, not shown. */
  busy: boolean;
  /** Shows a cut (the desk's own Cut menu pick). */
  select(id: string): void;
  toast(message: string, ms?: number, action?: { label: string; run(): void } | null): void;
}

/** The cut for the Cut menu's dot, or null. */
export function useNewCut({ film, versions, shown, busy, select, toast }: NewCut): string | null {
  const seen = useRef<CutMemory | null>(null);
  const [unseen, setUnseen] = useState<{ film: string | null; id: string } | null>(null);
  const latest = useRef({ shown, busy, select, toast });
  latest.current = { shown, busy, select, toast };
  const key = `${film}\n${versions.join("\n")}`;
  useEffect(() => {
    const step = stepCuts(seen.current, film, versions);
    seen.current = step.memory;
    const now = latest.current;
    const act = cutAction(step.arrived, now.shown, now.busy);
    if (!act || step.arrived === null) return;
    const id = step.arrived;
    if (act.show) now.select(id);
    if (act.dot) setUnseen({ film, id });
    now.toast(act.text, act.offer ? OFFER_MS : undefined, act.offer ? { label: "Show", run: () => latest.current.select(id) } : null);
  }, [key]);
  return unseenCut(unseen, film, shown, versions);
}

/** §43.1: what the desk says when the film's Live page has a newer edit. */
const LIVE_WORDS = "Live: the page's newest edit";

export interface NewLive {
  /** The film on screen (its id), or null with none. */
  film: string | null;
  /** When the film's Live page was last edited, or null with none. */
  at: string | null;
  /** The film's newest cut, which Live shows over. */
  newest: { id: string; addedAt: string } | null;
  shown: string | null | undefined;
  busy: boolean;
  select(id: string): void;
  toast: NewCut["toast"];
}

/**
 * §43.1: a Live edit newer than the newest cut, made while the desk is open, is told as a new cut is: Live shows on the
 * newest cut, so the desk goes there, or offers it with Show and a dot while the picture is held. Never on first load or on
 * a switch to another film. Gives the cut for the Cut menu's dot, or null.
 */
export function useNewLive({ film, at, newest, shown, busy, select, toast }: NewLive): string | null {
  const seen = useRef<{ film: string | null; at: string | null } | null>(null);
  const [unseen, setUnseen] = useState<{ film: string | null; id: string } | null>(null);
  const latest = useRef({ newest, shown, busy, select, toast });
  latest.current = { newest, shown, busy, select, toast };
  useEffect(() => {
    const prev = seen.current;
    seen.current = { film, at };
    const now = latest.current;
    if (!prev || prev.film !== film || !now.newest || !liveArrival(prev.at, at, now.newest.addedAt)) return;
    const id = now.newest.id;
    const act = cutAction(id, now.shown, now.busy, LIVE_WORDS)!;
    if (act.show) now.select(id);
    if (act.dot) setUnseen({ film, id });
    now.toast(act.text, act.offer ? OFFER_MS : undefined, act.offer ? { label: "Show", run: () => latest.current.select(id) } : null);
  }, [film, at]);
  return unseen && unseen.film === film && unseen.id !== shown && unseen.id === newest?.id ? unseen.id : null;
}

/**
 * True while the desk is playing: the picture's video in `player` is neither paused nor ended nor gone, or an audio tab's
 * engine plays (I2: those tabs unmount Picture, so its player can't say). The setter is for the audio tab to report with.
 */
export function usePlaying(player: { current: HTMLVideoElement | null }): [boolean, (playing: boolean) => void] {
  const [sound, setSound] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const look = (e: Event) => {
      const el = player.current;
      if (e.target === el || e.target instanceof HTMLVideoElement) setOn(!!el && !el.paused && !el.ended);
    };
    // Media events don't bubble; the capture phase sees them all.
    const names = ["play", "playing", "pause", "ended", "emptied"];
    for (const n of names) document.addEventListener(n, look, true);
    return () => names.forEach((n) => document.removeEventListener(n, look, true));
  }, []);
  const el = player.current;
  return [sound || (on && !!el && el.isConnected && !el.paused && !el.ended), setSound];
}
