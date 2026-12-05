// §44: the Booth's pure parts: where the prompter is, how a scroll notch moves it, and how a recording becomes a take
// that starts at 0:00 of the film (spec 2026-12-05-rushes-booth.md).

export interface Line {
  start: number;
  end: number;
  text: string;
  words: number;
}

/** Recording from a line starts this long before it, so the picture runs into the line. */
export const RUN_UP = 2;
export const SPLIT_MIN = 0.3;
export const SPLIT_MAX = 0.7;
export const PACE_MIN = 0.6;
export const PACE_MAX = 1.6;
/** A line is "well into" once this share of its words is read: the first notch up then goes to its start. */
const INTO = 0.2;
const WHEEL_PX = 40;
const WHEEL_GAP_MS = 180;
const WHEEL_RESET_MS = 400;

export function linesFrom(sections: readonly { start: number; end: number; current: string }[]): Line[] {
  return [...sections]
    .sort((a, b) => a.start - b.start)
    .map((s) => ({ start: s.start, end: Math.max(s.end, s.start + 0.1), text: s.current, words: Math.max(1, s.current.trim().split(/\s+/).filter(Boolean).length) }));
}

/** Following the cut: line i at its start, i + share of the way through it, held just short of the next. */
export function followPos(lines: readonly Line[], t: number): number {
  if (lines.length === 0 || t <= lines[0].start) return 0;
  let i = 0;
  while (i < lines.length - 1 && t >= lines[i + 1].start) i++;
  const l = lines[i];
  return i + Math.min(0.98, Math.max(0, (t - l.start) / (l.end - l.start)));
}

const cum = (lines: readonly Line[], i: number) => lines.slice(0, i).reduce((a, l) => a + l.words, 0);

/** At your own pace: where `wordsRead` words in puts the script. */
export function pacePos(lines: readonly Line[], wordsRead: number): number {
  if (lines.length === 0) return 0;
  let i = 0;
  let before = 0;
  while (i < lines.length - 1 && wordsRead >= before + lines[i].words) before += lines[i++].words;
  return Math.min(lines.length - 0.02, i + Math.max(0, (wordsRead - before) / lines[i].words));
}

/** The words read at a position: the inverse of pacePos. */
export function wordsAt(lines: readonly Line[], pos: number): number {
  if (lines.length === 0) return 0;
  const i = Math.min(lines.length - 1, Math.max(0, Math.floor(pos)));
  return cum(lines, i) + (pos - i) * lines[i].words;
}

/** One notch: the words read at the start of the line before (or, well into a line, of this one), or of the next. */
export function stepLine(lines: readonly Line[], wordsRead: number, dir: -1 | 1): number {
  if (lines.length === 0) return 0;
  const pos = pacePos(lines, wordsRead);
  const i = Math.floor(pos);
  const to = dir < 0 ? (pos - i > INTO ? i : i - 1) : i + 1;
  return cum(lines, Math.min(lines.length - 1, Math.max(0, to)));
}

/** Where recording starts for a chosen line (null: the whole film). */
export function startFor(lines: readonly Line[], line: number | null): number {
  if (line === null || !lines[line]) return 0;
  return Math.max(0, lines[line].start - RUN_UP);
}

/**
 * Turns wheel events into whole lines. A notched wheel sends one big delta per notch; a trackpad sends many small ones,
 * which add up to WHEEL_PX a line. At most one line every WHEEL_GAP_MS, so a flick doesn't race through the script.
 */
export function wheelStepper(): (deltaY: number, deltaMode: number, now: number) => -1 | 0 | 1 {
  let sum = 0;
  let lastEvent = -Infinity;
  let lastStep = -Infinity;
  return (deltaY, deltaMode, now) => {
    if (now - lastEvent > WHEEL_RESET_MS) sum = 0;
    lastEvent = now;
    sum += deltaMode === 1 ? deltaY * WHEEL_PX : deltaMode === 2 ? deltaY * WHEEL_PX * 10 : deltaY;
    if (Math.abs(sum) < WHEEL_PX || now - lastStep < WHEEL_GAP_MS) return 0;
    const dir = sum > 0 ? 1 : -1;
    sum = 0;
    lastStep = now;
    return dir;
  };
}

/** Mono 24-bit PCM WAV. */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const bytes = samples.length * 3;
  const out = new Uint8Array(44 + bytes);
  const dv = new DataView(out.buffer);
  const tag = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i);
  };
  tag(0, "RIFF");
  dv.setUint32(4, 36 + bytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 3, true);
  dv.setUint16(32, 3, true);
  dv.setUint16(34, 24, true);
  tag(36, "data");
  dv.setUint32(40, bytes, true);
  for (let i = 0, o = 44; i < samples.length; i++, o += 3) {
    const v = Math.round(Math.max(-1, Math.min(1, samples[i] || 0)) * 0x7fffff);
    out[o] = v & 0xff;
    out[o + 1] = (v >> 8) & 0xff;
    out[o + 2] = (v >> 16) & 0xff;
  }
  return out;
}

/** The take as saved: the recording from the sample heard with the first frame, after `from` seconds of silence. */
export function takeSamples(rec: Float32Array, rate: number, startSample: number, from: number): Float32Array {
  const pad = Math.round(from * rate);
  const body = rec.subarray(Math.min(rec.length, Math.max(0, startSample)));
  const out = new Float32Array(pad + body.length);
  out.set(body, pad);
  return out;
}

/**
 * The recorded sample of the sound made as the first frame of the picture showed. Sound made at a moment reaches the
 * page `latency` later, so the sample is at the frame's time on the audio clock plus the latency, counted from when the
 * recording's first sample reached the page.
 */
export function syncStartSample(o: { capturedAtCtx: number; frameCtx: number; latency: number; rate: number }): number {
  return Math.max(0, Math.round((o.frameCtx + o.latency - o.capturedAtCtx) * o.rate));
}

/** Bluetooth microphones add about 200 ms and sound like a phone call; browsers only say so in the name. */
export function isBluetooth(label: string): boolean {
  return /airpods|bluetooth|beats|hands-?free|\bbt\b|headset/i.test(label);
}

export const clampSplit = (v: number) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v));
export const bumpPace = (p: number, d: number) => Math.min(PACE_MAX, Math.max(PACE_MIN, Math.round((p + d) * 20) / 20));
