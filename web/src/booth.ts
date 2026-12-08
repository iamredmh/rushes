// §44: the Booth's pure parts: where the prompter is, how a scroll notch moves it, and how a recording becomes a take
// that starts at 0:00 of the film (spec 2026-12-05-rushes-booth.md).

export interface Line {
  start: number;
  end: number;
  text: string;
  words: number;
  /** A direction for the read, shown small above the section ("Warm, unhurried"). */
  dir: string;
}

const count = (text: string) => Math.max(1, text.trim().split(/\s+/).filter(Boolean).length);

/** Recording from a line starts this long before it, so the picture runs into the line. */
export const RUN_UP = 2;
export const SPLIT_MIN = 0.3;
export const SPLIT_MAX = 0.7;
export const PACE_MIN = 0.6;
export const PACE_MAX = 1.6;
/** A line is "well into" once this share of its words is read: the first notch up then goes to its start. */
const INTO = 0.2;
/** How far short of a section's start a seek may read back and still be at that section, in seconds. */
const SEEK_SLACK = 0.005;
const WHEEL_PX = 40;
const WHEEL_GAP_MS = 180;
const WHEEL_RESET_MS = 400;

export function linesFrom(sections: readonly { start: number; end: number; current: string; direction?: string }[]): Line[] {
  return [...sections]
    .sort((a, b) => a.start - b.start)
    .map((s) => ({ start: s.start, end: Math.max(s.end, s.start + 0.1), text: s.current, words: count(s.current), dir: s.direction ?? "" }));
}

// ---- the prompter text, edited as one block (Camera Hub style: a blank line starts a new section) ----

export interface Block {
  dir: string;
  text: string;
}

/** One block of text into sections: blank lines split it, and a first line in [brackets] is the section's direction. */
export function parseBlock(text: string): Block[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => {
      const m = b.match(/^\[([^\]\n]*)\][ \t]*(?:\n([\s\S]*))?$/);
      return { dir: m ? m[1].trim() : "", text: (m ? (m[2] ?? "") : b).replace(/\s*\n\s*/g, " ").trim() };
    })
    .filter((s) => s.text);
}

/** The sections back into one block, as the editor shows them. */
export function toBlock(lines: readonly Block[]): string {
  return lines.map((s) => (s.dir ? `[${s.dir}]\n` : "") + s.text).join("\n\n");
}

/**
 * The section editor's boxes as sections: a box whose text holds blank lines becomes several sections (the first keeps
 * the box's direction), line breaks inside a section become spaces, and empty boxes are dropped.
 */
export function fromBoxes(boxes: readonly Block[]): Block[] {
  return boxes.flatMap((b) =>
    parseBlock(b.text).map((s, i) => ({ dir: i === 0 ? b.dir.trim() || s.dir : s.dir, text: s.text })),
  );
}

/** Two lists say the same thing, section for section. */
export const sameBlocks = (a: readonly Block[], b: readonly Block[]) => a.length === b.length && a.every((s, i) => s.text === b[i].text && s.dir === b[i].dir);

/**
 * Times for edited sections. A section whose words match one of the film's script (in order) keeps that section's place
 * in the cut; new or changed ones share out the time between their neighbours by their words.
 */
export function timeSections(blocks: readonly Block[], film: readonly Line[], len: number): Line[] {
  const out = blocks.map((b) => ({ ...b, words: count(b.text), start: NaN, end: NaN }));
  let from = 0;
  for (const s of out) {
    const k = film.findIndex((f, i) => i >= from && f.text === s.text);
    if (k < 0) continue;
    s.start = film[k].start;
    s.end = film[k].end;
    from = k + 1;
  }
  for (let k = 0; k < out.length; ) {
    if (!Number.isNaN(out[k].start)) {
      k++;
      continue;
    }
    let j = k;
    while (j < out.length && Number.isNaN(out[j].start)) j++;
    const n = j - k;
    let lo = k > 0 ? out[k - 1].end : 0;
    const hi = j < out.length ? out[j].start : len;
    // No room between the neighbours: borrow it from the end of the section before (at most half of it), so the order holds.
    if (hi - lo < 0.8 * n && k > 0) {
      const prev = out[k - 1];
      prev.end -= Math.min(0.8 * n - (hi - lo), (prev.end - prev.start) / 2);
      lo = prev.end;
    }
    const pad = Math.min(0.4, Math.max(0, hi - lo) * 0.1);
    const a = lo + pad;
    const b = Math.max(a + 0.1 * n, hi - pad);
    const total = out.slice(k, j).reduce((x, s) => x + s.words, 0);
    let t = a;
    for (let q = k; q < j; q++) {
      const d = ((b - a) * out[q].words) / total;
      out[q].start = t;
      out[q].end = t + d - Math.min(0.4, d * 0.2);
      t += d;
    }
    k = j;
  }
  return out;
}

/** Following the cut: line i at its start, i + share of the way through it, held just short of the next. */
export function followPos(lines: readonly Line[], t: number): number {
  if (lines.length === 0 || t <= lines[0].start) return 0;
  let i = 0;
  // A seek to a section's start can read back a hair short of it (Chromium on Linux keeps media time in whole
  // microseconds: 1.4 comes back as 1.399999), which would put you at the end of the section before.
  while (i < lines.length - 1 && t >= lines[i + 1].start - SEEK_SLACK) i++;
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

/** The film time at a position (section i plus a share of it), the inverse of followPos. */
export function timeAt(lines: readonly Line[], pos: number): number {
  if (lines.length === 0) return 0;
  const i = Math.min(lines.length - 1, Math.max(0, Math.floor(pos)));
  return lines[i].start + Math.max(0, pos - i) * (lines[i].end - lines[i].start);
}

/** ← and →: back to the start of this section once you're past a fifth of it (else the one before), or on to the next. */
export function sectionStep(i: number, into: number, dir: -1 | 1, n: number): number {
  return Math.max(0, Math.min(n - 1, dir < 0 ? (into > INTO ? i : i - 1) : i + 1));
}

/**
 * One notch, or ↑ ↓: one line on screen. `marks` are where each line on screen begins, as positions (section plus a share
 * of it), in order; `end` is the position the script ends at. Partway into a line, the first step up goes to its start.
 */
export function markStep(marks: readonly number[], pos: number, dir: -1 | 1, end: number): number {
  if (marks.length === 0) return 0;
  let at = 0;
  while (at < marks.length - 1 && marks[at + 1] <= pos + 1e-4) at++;
  const next = at + 1 < marks.length ? marks[at + 1] : end;
  const into = (pos - marks[at]) / Math.max(1e-3, next - marks[at]);
  return marks[Math.max(0, Math.min(marks.length - 1, dir < 0 ? (into > INTO ? at : at - 1) : at + 1))];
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

/** A stretch of a take recorded with the picture rolling: from the frame `at` (film time), kept from `keepFrom` on. */
export interface Part {
  at: number;
  keepFrom: number;
  samples: Float32Array;
}

/**
 * A take recorded with the picture, put together from its parts: each from 0:00 of the film, silence where nothing was
 * read. A later part replaces an earlier one where they overlap, so going back a section re-records just that stretch.
 * A part's run-up (before `keepFrom`) is dropped, so it never cuts into the end of the section before.
 */
export function composeParts(parts: readonly Part[], rate: number): Float32Array {
  const placed = parts
    .map((p) => {
      const skip = Math.max(0, Math.round((p.keepFrom - p.at) * rate));
      return { start: Math.round(Math.max(p.at, p.keepFrom) * rate), body: p.samples.subarray(Math.min(p.samples.length, skip)) };
    })
    .filter((p) => p.body.length > 0);
  const out = new Float32Array(placed.reduce((m, p) => Math.max(m, p.start + p.body.length), 0));
  for (const p of placed) out.set(p.body, p.start);
  return out;
}

/** A take recorded with the script only: its stretches one after another, the pauses left out. */
export function joinParts(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The sample index of the sound made at audio-clock time `ctx`, in a recording whose first sample arrived at `capturedAtCtx`. */
export const sampleAt = (o: { capturedAtCtx: number; ctx: number; latency: number; rate: number }) => Math.max(0, Math.round((o.ctx + o.latency - o.capturedAtCtx) * o.rate));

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
