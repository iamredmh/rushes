import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chooseFilm } from "../core/films.js";
import { renameRetry } from "../core/fsRetry.js";
import { newId } from "../core/ids.js";
import { BROADCAST_MS, landCut, reportRender, startRender, sweep, type RenderRecord, type RenderReport, type RendersFile } from "../core/renders.js";
import type { Store } from "../core/store.js";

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

  constructor(private readonly store: Store, opts: { now?: () => number; sweepEveryMs?: number } = {}) {
    this.now = opts.now ?? Date.now;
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
    if (failed.length) {
      this.emit();
      await this.save();
    } else if (this.dirty) await this.save();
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
    sweep(this.file, this.date());
    this.emit();
    await this.persist();
    return { ...record };
  }

  async report(id: string, r: RenderReport): Promise<RenderRecord | null> {
    await this.ready;
    const out = reportRender(this.file, id, r, this.date());
    if (!out) return null;
    const { record, changed } = out;
    if (record.state !== "running") {
      // Failed by this very report (an ended render's late report changes nothing).
      if (changed) {
        this.clearSent(id);
        this.emit();
        await this.persist();
      }
      return { ...record };
    }
    this.dirty = true;
    if (changed) this.progressed(id);
    if (this.dirty && this.now() - this.lastSave >= SAVE_MS) await this.persist();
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

  async landed(film: { id: string; name: string }, version: string, renderId?: string): Promise<void> {
    await this.ready;
    const record = landCut(this.file, film, version, renderId, this.date());
    if (!record) return;
    this.clearSent(record.id);
    this.emit();
    await this.persist();
  }

  close(): void {
    clearInterval(this.timer);
    for (const s of this.sent.values()) if (s.trailing) clearTimeout(s.trailing);
    this.sent.clear();
    if (this.dirty) void this.save().catch(() => undefined);
  }
}
