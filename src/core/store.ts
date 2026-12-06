import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { renameRetry } from "./fsRetry.js";
import { join } from "node:path";
import { FILES, type FileData, type FileKey } from "./schema.js";
import { CorruptFileError, InvalidError, RevConflictError } from "./errors.js";

export const RUSHES_DIR = ".rushes";

const GITIGNORE = "proxies/\npeaks/\nframes/\nserver.json\nserver.log\nagent.json\nlog.json.bad*\n*.tmp\n*.bak\n";

function defaults(key: FileKey, name: string): FileData[FileKey] {
  switch (key) {
    case "project":
      return { schema: 1, rev: 0, name, fps: 30, videos: [], lanes: [], files: [], alwaysProxy: false, proxyPresets: ["1080l"] };
    case "script":
      return { schema: 1, rev: 0, wordsPerSecond: 2.6, sections: [] };
    case "notes":
      return { schema: 1, rev: 0, notes: [] };
    case "picks":
      return { schema: 1, rev: 0, lanes: {}, sections: {}, levels: {}, videos: {} };
    case "batches":
      return { schema: 1, rev: 0, batches: [] };
    case "found":
      return { schema: 1, rev: 0, dismissed: [], settled: [] };
    case "log":
      return { schema: 1, rev: 0, backfilled: false, undated: [], dropped: 0, entries: [] };
    case "brief":
    case "storyboard":
      return { schema: 1, rev: 0, baseline: "", seen: "" };
    case "visuals":
      return { schema: 1, rev: 0, visuals: [] };
    case "agent":
      return { schema: 1, rev: 0, on: false, agent: null, session: null };
    case "scriptVersions":
      return { schema: 1, rev: 0, films: {} };
    case "rules":
      return { schema: 1, rev: 0, rules: [] };
    case "brand":
      return { schema: 1, rev: 0, pack: null, style: null, setBy: null, setAt: null, offers: [] };
    case "references":
      return { schema: 1, rev: 0, refs: [] };
  }
}

/**
 * Files `init` doesn't write (found.json, log.json, brief.json, storyboard.json). Each is created by its first write, and reads
 * as its default until then, so a project made before the file existed needs nothing done to it.
 */
const CREATED_ON_WRITE: ReadonlySet<FileKey> = new Set<FileKey>(["found", "log", "brief", "storyboard", "visuals", "agent", "scriptVersions", "rules", "brand", "references"]);

export interface ChangeEvent {
  file: FileKey;
  rev: number;
}

/**
 * The only writer of a project's .rushes folder. Every write is validated,
 * serialised per file, written atomically (tmp + rename) and announced with
 * a "change" event.
 */
export class Store extends EventEmitter {
  readonly dir: string;
  private queues = new Map<FileKey, Promise<unknown>>();
  /** The last rev announced for each file, so a watcher can tell our writes from hand edits. */
  private announced = new Map<FileKey, number>();

  constructor(readonly root: string) {
    super();
    this.dir = join(root, RUSHES_DIR);
  }

  path(key: FileKey): string {
    return join(this.dir, FILES[key].name);
  }

  async init(name: string): Promise<void> {
    await mkdir(join(this.dir, "grabs"), { recursive: true });
    await ensureIgnoreLines(join(this.dir, ".gitignore"), GITIGNORE);
    for (const key of Object.keys(FILES) as FileKey[]) {
      if (CREATED_ON_WRITE.has(key)) continue;
      await writeIfMissing(this.path(key), serialise(defaults(key, name)));
    }
  }

  async read<K extends FileKey>(key: K): Promise<FileData[K]> {
    const file = FILES[key].name;
    let raw: string;
    try {
      raw = await readFile(this.path(key), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        if (CREATED_ON_WRITE.has(key)) return FILES[key].schema.parse(defaults(key, "")) as FileData[K];
        throw new CorruptFileError(file, "missing; run rushes init");
      }
      throw e;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      throw new CorruptFileError(file, `invalid JSON (${(e as Error).message})`);
    }
    // A file may be read more leniently than it's written (log.json, I3).
    const def = FILES[key];
    const parsed = ("read" in def ? def.read : def.schema).safeParse(json);
    if (!parsed.success) throw new CorruptFileError(file, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    return parsed.data as FileData[K];
  }

  /**
   * Read, change and write one file. `fn` mutates the draft and may return a
   * value, which update() passes back. Pass `expectedRev` to reject the write
   * if the file changed since the caller read it.
   */
  update<K extends FileKey, R>(key: K, fn: (draft: FileData[K]) => R, expectedRev?: number): Promise<{ data: FileData[K]; result: R }> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(async () => {
      const draft = await this.read(key);
      if (expectedRev !== undefined && expectedRev !== draft.rev) throw new RevConflictError(FILES[key].name, expectedRev, draft.rev);
      const result = fn(draft);
      draft.rev += 1;
      const checked = FILES[key].schema.safeParse(draft);
      if (!checked.success) throw new InvalidError(`Change to ${FILES[key].name} is invalid`, checked.error.issues);
      const data = checked.data as FileData[K];
      await atomicWrite(this.path(key), serialise(data));
      this.announce(key, data.rev);
      return { data, result };
    });
    this.queues.set(key, run);
    return run;
  }

  /** Emit a change for `key` at `rev` unless that rev was already announced. Returns whether it emitted. */
  announce(key: FileKey, rev: number): boolean {
    if (this.announced.get(key) === rev) return false;
    this.announced.set(key, rev);
    this.emit("change", { file: key, rev } satisfies ChangeEvent);
    return true;
  }

  /** Forget the last announced rev for `key`, so the next valid read announces even at the same rev it had before. */
  forget(key: FileKey): void {
    this.announced.delete(key);
  }

  /** Record `rev` as already announced for `key`, without emitting. Used to seed a freshly attached watcher with a file's starting state, so it isn't mistaken for a hand edit. */
  seed(key: FileKey, rev: number): void {
    this.announced.set(key, rev);
  }
}

export function serialise(data: unknown): string {
  return JSON.stringify(data, null, 2) + "\n";
}

// Counts every atomic write in this process. Two Store objects on one project don't see each other's
// writes, so pid + millisecond alone can repeat and send both to the same temp file.
let writes = 0;

async function atomicWrite(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++writes}.tmp`;
  await writeFile(tmp, text, "utf8");
  // §34: on Windows a reader holding the file for a moment makes the rename fail with EPERM; it is tried again.
  await renameRetry(tmp, path);
}

/** Write the ignore file, or append the lines an older one lacks. Other lines and their order are kept. */
async function ensureIgnoreLines(path: string, wanted: string): Promise<void> {
  let have: string;
  try {
    have = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await writeFile(path, wanted, "utf8");
    return;
  }
  const present = new Set(have.split(/\r?\n/).map((l) => l.trim()));
  const missing = wanted.split("\n").filter((l) => l && !present.has(l));
  if (!missing.length) return;
  await writeFile(path, (have === "" || have.endsWith("\n") ? have : have + "\n") + missing.join("\n") + "\n", "utf8");
}

async function writeIfMissing(path: string, text: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await writeFile(path, text, "utf8");
  }
}
