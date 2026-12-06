// §45.1: the desks on this computer. Each project runs its own server and keeps its own lock (.rushes/server.json), so
// nothing knew which projects this computer has. Every server that starts records its project here, and the Desks menu,
// `rushes desks` and rushes_desks read it back.
//
//   <user config dir>/rushes/desks.json   { schema: 1, desks: [{ id, name, root, films, port, openedAt, changedAt }] }
//
// It is the user's own file, outside every project (R10), 0600 in a 0700 folder, written atomically. Whether a desk is
// running is never taken from the file: its project's lock must name a live process that answers as Rushes for that
// root. A project folder that has gone drops off after DESK_FORGET_DAYS unseen.
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { renameRetry } from "../core/fsRetry.js";
import { userConfigDir } from "./agent/rules.js";
import { isRushesFor, readLock } from "./lock.js";

export const DESK_FORGET_DAYS = 30;
export const DESKS_MAX = 500;

const DeskSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(300),
  root: z.string().min(1).max(4096),
  films: z.number().int().nonnegative().default(0),
  port: z.number().int().positive().nullable().default(null),
  openedAt: z.string(),
  changedAt: z.string(),
});
export type DeskEntry = z.infer<typeof DeskSchema>;

const DesksFileSchema = z.object({ schema: z.literal(1), desks: z.array(DeskSchema).default([]) });
type DesksFile = z.infer<typeof DesksFileSchema>;

/** A desk as the menu shows it: the entry, whether it runs now, and whether its folder is still there. */
export interface Desk extends DeskEntry {
  running: boolean;
  missing: boolean;
}

export function desksPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(userConfigDir(env), "rushes", "desks.json");
}

async function readFileOf(path: string): Promise<DesksFile> {
  try {
    const parsed = DesksFileSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : { schema: 1, desks: [] };
  } catch {
    return { schema: 1, desks: [] };
  }
}

// Writes from this process go one at a time; each re-reads the file first, so other processes' entries are kept.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

async function update(change: (desks: DeskEntry[]) => DeskEntry[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const path = desksPath(env);
  await serial(async () => {
    const file = await readFileOf(path);
    const desks = change(file.desks).slice(0, DESKS_MAX);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await chmod(dirname(path), 0o700).catch(() => undefined);
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ schema: 1, desks }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await renameRetry(tmp, path);
  });
}

/** A server started for `root`: put its desk first, with what it is now. */
export function recordDesk(d: { id: string; name: string; root: string; films: number; port: number }, env?: NodeJS.ProcessEnv, now = new Date()): Promise<void> {
  const at = now.toISOString();
  return update((desks) => {
    const old = desks.find((x) => x.root === d.root || x.id === d.id);
    const entry: DeskEntry = { ...d, openedAt: at, changedAt: old?.changedAt && old.changedAt > at ? old.changedAt : at };
    return [entry, ...desks.filter((x) => x !== old)];
  }, env);
}

/** Something changed in the project (a note, a cut): the menu says "Notes 2 h ago" from this. Name and films may move too. */
export function touchDesk(root: string, change: { name?: string; films?: number } = {}, env?: NodeJS.ProcessEnv, now = new Date()): Promise<void> {
  return update((desks) => desks.map((x) => (x.root === root ? { ...x, ...change, changedAt: now.toISOString() } : x)), env);
}

/** Take a desk off the list, by its project id. True when one was there. */
export async function forgetDesk(id: string, env?: NodeJS.ProcessEnv): Promise<boolean> {
  let found = false;
  await update((desks) => desks.filter((x) => (x.id === id ? ((found = true), false) : true)), env);
  return found;
}

/** Whether the desk for `root` runs now, judged from its lock and a health check, never from the register. */
export async function deskRunning(root: string): Promise<number | null> {
  const lock = await readLock(root);
  if (!lock) return null;
  return (await isRushesFor(lock.port, root)) ? lock.port : null;
}

export interface ListOptions {
  env?: NodeJS.ProcessEnv;
  now?: Date;
  /** Tests stand in for the lock and health check. */
  running?: (root: string) => Promise<number | null>;
  exists?: (root: string) => boolean;
}

/**
 * Every desk on this computer: running ones first, then the most recently changed. A folder that has gone shows as
 * missing, and goes from the file once it has been unseen for DESK_FORGET_DAYS.
 */
export async function listDesks(o: ListOptions = {}): Promise<Desk[]> {
  const now = o.now ?? new Date();
  const exists = o.exists ?? ((root: string) => existsSync(root));
  const running = o.running ?? deskRunning;
  const file = await readFileOf(desksPath(o.env));
  const cutoff = now.getTime() - DESK_FORGET_DAYS * 86_400_000;
  const stale = file.desks.filter((d) => !exists(d.root) && Date.parse(d.openedAt) < cutoff).map((d) => d.root);
  if (stale.length) await update((desks) => desks.filter((d) => !stale.includes(d.root)), o.env).catch(() => undefined);
  const desks = await Promise.all(
    file.desks
      .filter((d) => !stale.includes(d.root))
      .map(async (d): Promise<Desk> => {
        const missing = !exists(d.root);
        const port = missing ? null : await running(d.root);
        return { ...d, port: port ?? d.port, running: port !== null, missing };
      }),
  );
  return desks.sort((a, b) => Number(b.running) - Number(a.running) || b.changedAt.localeCompare(a.changedAt));
}
