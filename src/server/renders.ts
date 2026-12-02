import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chooseFilm } from "../core/films.js";
import { renameRetry } from "../core/fsRetry.js";
import { newId } from "../core/ids.js";
import { renderEvent, type RenderPhase } from "../core/logEvents.js";
import { BROADCAST_MS, landCut, renderLook, reportRender, startRender, sweep, type RenderRecord, type RenderReport, type RendersFile } from "../core/renders.js";
import type { Store } from "../core/store.js";
import { logBookFor, type LogBook } from "./logbook.js";

/** Progress is written to disk at most this often; start, end, fail and sweep write at once. */
const SAVE_MS = 5000;
const SWEEP_EVERY_MS = 60_000;

/**
 * §43.2: the server's list of renders the agent is making. Held in memory, saved to renders.json beside
 * project.json (not a watched file: it sends no change event) and announced to the desk as a "renders" event.
 */
export class RenderBoard {
  private file: RendersFile = { renders: [] };
  private readonly ready: Promise<void>;
  private readonly path: string;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private lastSave = 0;
  private dirty = false;
  private writing: Promise<void> = Promise.resolve();
  private seq = 0;
  /** Per record: when progress last went out, and the trailing send waiting to carry the latest value. */
  private sent = new Map<string, { at: number; trailing?: NodeJS.Timeout }>();
  /** §43.9: where each render's one Activity line goes. */
  private readonly log: Pick<LogBook, "renderLine">;
  /** §43.9: running renders whose line says they went quiet. In memory only: a restart may say so again, which changes nothing. */
  private readonly quiet = new Set<string>();
  /** §43.9: the line writes, one after another. */
  private lines: Promise<boolean> = Promise.resolve(true);

  constructor(private readonly store: Store, opts: { now?: () => number; sweepEveryMs?: number; log?: Pick<LogBook, "renderLine"> } = {}) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? logBookFor(store);
    this.path = join(store.dir, "renders.json");
    this.ready = this.load();
    this.timer = setInterval(() => void this.tick().catch((e: unknown) => console.error(`Rushes: render sweep failed: ${(e as Error).message}`)), opts.sweepEveryMs ?? SWEEP_EVERY_MS);
    this.timer.unref();
  }

  private async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Rushes: couldn't read renders.json, starting empty: ${(e as Error).message}`);
      return;
    }
    try {
      const parsed = JSON.parse(text) as RendersFile;
      if (!parsed || !Array.isArray(parsed.renders)) throw new Error("not a renders file");
      this.file = { renders: parsed.renders };
    } catch (e) {
      console.warn(`Rushes: couldn't read renders.json, starting empty: ${(e as Error).message}`);
    }
  }

  private date(): Date {
    return new Date(this.now());
  }

  private emit(): void {
    this.store.emit("renders", { renders: this.list() });
  }

  private async save(): Promise<void> {
    this.dirty = false;
    this.lastSave = this.now();
    const text = JSON.stringify(this.file, null, 2) + "\n";
    const tmp = `${this.path}.${process.pid}.${++this.seq}.tmp`;
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        await writeFile(tmp, text, "utf8");
        await renameRetry(tmp, this.path);
      });
    try {
      await this.writing;
    } catch (e) {
      // Still to be written: the next tick tries again.
      this.dirty = true;
      throw e;
    }
  }

  /**
   * Saves after a change that is already in memory and announced: a failed write is logged, never answered as a
   * failure (the record exists; a retried start would make a second one nobody ends), and the next tick retries it.
   */
  private async persist(): Promise<void> {
    try {
      await this.save();
    } catch (e) {
      console.error(`Rushes: couldn't save renders.json, retrying on the next tick: ${(e as Error).message}`);
    }
  }

  private async tick(): Promise<void> {
    await this.ready;
    const failed = sweep(this.file, this.date());
    try {
      if (failed.length) {
        this.emit();
        await this.save();
      } else if (this.dirty) await this.save();
    } finally {
      // §43.9, whether or not renders.json could be saved: the sweep's failures, and renders that went quiet.
      await this.sweepLines(failed);
    }
  }

  /** The lines a sweep writes: each render it failed, and, once, each running render that reported and then went 10 minutes without word. */
  private async sweepLines(failed: RenderRecord[]): Promise<void> {
    for (const r of failed) {
      this.quiet.delete(r.id);
      await this.line(r, "failed");
    }
    const now = this.now();
    for (const r of this.file.renders) {
      if (r.state !== "running") {
        this.quiet.delete(r.id);
        continue;
      }
      if (this.quiet.has(r.id) || renderLook(r, now).kind !== "stalled") continue;
      this.quiet.add(r.id);
      await this.line(r, "quiet");
    }
  }

  /**
   * §43.9: writes the render's one Activity line for `phase`. The film's name is project.json's once its id is known, else
   * the name the render was given. Resolves true when the line was written (or already said that), false when it couldn't
   * be. Never throws: a render report or a cut never fails because the log couldn't be written.
   */
  private line(record: RenderRecord, phase: RenderPhase, filmName?: string): Promise<boolean> {
    // The record as it is now, and written in the order asked: a report that wakes a quiet render can't be overtaken by
    // the sweep's "went quiet" that came just before it. An ended record always says how it ended, so a "Rendering" asked
    // for before it ended can never stand over its "Rendered".
    const r = { ...record };
    const said: RenderPhase = r.state === "running" ? phase : r.state;
    const write = async (): Promise<boolean> => {
      try {
        let name = filmName ?? r.film;
        if (filmName === undefined && r.filmId !== null) {
          const project = await this.store.read("project").catch(() => null);
          name = project?.videos.find((v) => v.id === r.filmId)?.name ?? r.film;
        }
        return (await this.log.renderLine(renderEvent(r, name, said), new Date(r.startedAt))) !== null;
      } catch (e) {
        console.error(`Rushes: couldn't write the render's line to the Change Log: ${(e as Error).message}`);
        return false;
      }
    };
    const out = this.lines.then(write);
    this.lines = out;
    return out;
  }

  list(): RenderRecord[] {
    return this.file.renders.map((r) => ({ ...r }));
  }

  /** The list once renders.json has loaded, so a request right after a restart doesn't answer an empty list. */
  async listReady(): Promise<RenderRecord[]> {
    await this.ready;
    return this.list();
  }

  async start(input: { film: string; label: string }): Promise<RenderRecord> {
    await this.ready;
    const project = await this.store.read("project");
    // An unknown film is a new film: its first cut has no id yet.
    let known: (typeof project.videos)[number] | null = null;
    try {
      known = chooseFilm(project, input.film);
    } catch {
      known = null;
    }
    const record = startRender(
      this.file,
      { id: newId("r"), film: input.film, filmId: known?.id ?? null, label: input.label, versions: known?.versions.map((v) => v.id) ?? [] },
      this.date(),
    );
    // Queued now, before anything can end the record: a cut landing during the save below writes after it.
    const written = this.line(record, "running", known?.name ?? input.film);
    sweep(this.file, this.date());
    this.emit();
    await this.persist();
    await written;
    return { ...record };
  }

  async report(id: string, r: RenderReport): Promise<RenderRecord | null> {
    await this.ready;
    const was = this.file.renders.find((x) => x.id === id);
    const wasStalled = was !== undefined && renderLook(was, this.now()).kind === "stalled";
    const out = reportRender(this.file, id, r, this.date());
    if (!out) return null;
    const { record, changed } = out;
    if (record.state !== "running") {
      // Failed by this very report (an ended render's late report changes nothing).
      if (changed) {
        this.clearSent(id);
        this.quiet.delete(id);
        this.emit();
        await this.persist();
        await this.line(record, "failed");
      }
      return { ...record };
    }
    this.dirty = true;
    if (changed) this.progressed(id);
    if (this.dirty && this.now() - this.lastSave >= SAVE_MS) await this.persist();
    // §43.9: any word (progress, an ETA, a bare heartbeat) from a render that looked stalled puts its line back to
    // "Rendering". Not only when this board wrote "went quiet": after a restart the set is empty, but the line may say so.
    if (wasStalled && renderLook(record, this.now()).kind !== "stalled") {
      this.quiet.delete(id);
      await this.line(record, "running");
    }
    return { ...record };
  }

  /** At most one progress broadcast per BROADCAST_MS per record, the last value always following. */
  private progressed(id: string): void {
    const s = this.sent.get(id);
    const t = this.now();
    if (!s || t - s.at >= BROADCAST_MS) {
      if (s?.trailing) clearTimeout(s.trailing);
      this.sent.set(id, { at: t });
      this.emit();
      return;
    }
    if (s.trailing) return;
    s.trailing = setTimeout(() => {
      this.sent.set(id, { at: this.now() });
      this.emit();
    }, Math.max(0, BROADCAST_MS - (t - s.at)));
    s.trailing.unref();
  }

  private clearSent(id: string): void {
    const s = this.sent.get(id);
    if (s?.trailing) clearTimeout(s.trailing);
    this.sent.delete(id);
  }

  /**
   * A cut landed: ends its render (landCut). `record` is the record it ended, else null; `written` is whether that render's
   * line now says "Rendered …" (false when there was no render or its line couldn't be written).
   */
  async landed(film: { id: string; name: string }, version: string, renderId?: string): Promise<{ record: RenderRecord | null; written: boolean }> {
    await this.ready;
    const record = landCut(this.file, film, version, renderId, this.date());
    if (!record) return { record: null, written: false };
    this.clearSent(record.id);
    this.quiet.delete(record.id);
    const written = this.line(record, "done", film.name);
    this.emit();
    await this.persist();
    return { record: { ...record }, written: await written };
  }

  close(): void {
    clearInterval(this.timer);
    for (const s of this.sent.values()) if (s.trailing) clearTimeout(s.trailing);
    this.sent.clear();
    if (this.dirty) void this.save().catch(() => undefined);
  }
}
