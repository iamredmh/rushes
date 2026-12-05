/**
 * Round 3: the notes Previous and Next note go to from `t`. A note within half a frame of the playhead is the one you're
 * on, so a second press moves on from it rather than landing on it again.
 */
export function noteJump<T>(notes: readonly { n: T; t: number }[], t: number, fps: number): { prev: { n: T; t: number } | null; next: { n: T; t: number } | null } {
  const half = 0.5 / (fps > 0 ? fps : 30);
  let prev: { n: T; t: number } | null = null;
  let next: { n: T; t: number } | null = null;
  for (const x of notes) {
    if (x.t < t - half && (!prev || x.t > prev.t)) prev = x;
    if (x.t > t + half && (!next || x.t < next.t)) next = x;
  }
  return { prev, next };
}
