// Reads render progress (0..1) out of any renderer's console output. Pure and import-free: it is
// bundled into the web app.

export interface ProgressReader {
  push(chunk: string): number | null;
  latest(): number | null;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const DURATION = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;
const TIME = /time=\s*(-?)(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;
const PERCENT = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%/g;
const COUNT = /(?<![\d/.])(\d+)\/(\d+)(?![\d/])/g;
const MAX_PARTIAL = 4096;

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
const seconds = (h: string, m: string, s: string): number => Number(h) * 3600 + Number(m) * 60 + Number(s);

// One line's progress. `duration` is the known length in seconds (or null); a `Duration:` line
// sets it only when none is known. Within a line the first rule that matches wins: ffmpeg's
// time=, then a percentage, then a count.
export function lineProgress(line: string, duration: number | null): { progress: number | null; duration: number | null } {
  let dur = duration !== null && duration > 0 ? duration : null;
  if (dur === null) {
    const d = DURATION.exec(line);
    if (d) {
      const secs = seconds(d[1]!, d[2]!, d[3]!);
      if (secs > 0) dur = secs;
    }
  }
  const t = TIME.exec(line);
  if (t && t[1] === "" && dur !== null) return { progress: clamp(seconds(t[2]!, t[3]!, t[4]!) / dur), duration: dur };

  let percent: number | null = null;
  for (const m of line.matchAll(PERCENT)) {
    const v = Number(m[1]);
    if (v >= 0 && v <= 100) percent = v / 100;
  }
  if (percent !== null) return { progress: percent, duration: dur };

  let count: number | null = null;
  for (const m of line.matchAll(COUNT)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (b > 0 && a <= b) count = a / b;
  }
  return { progress: count, duration: dur };
}

export function progressReader(o: { duration?: number | null } = {}): ProgressReader {
  let duration: number | null = o.duration !== undefined && o.duration !== null && o.duration > 0 ? o.duration : null;
  let partial = "";
  let last: number | null = null;
  return {
    push(chunk: string): number | null {
      const parts = (partial + chunk).split(/[\r\n]/);
      partial = (parts.pop() ?? "").slice(-MAX_PARTIAL);
      let got: number | null = null;
      for (const raw of parts) {
        const r = lineProgress(raw.replace(ANSI, ""), duration);
        duration = r.duration;
        if (r.progress !== null) got = r.progress;
      }
      if (got !== null) last = got;
      return got;
    },
    latest: () => last,
  };
}
