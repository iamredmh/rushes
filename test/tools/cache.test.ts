// §43.8: the cache machinery the connectors and the fetched tools share: build folders, the fetch lock, the ready mark.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { READY, buildFolder, finishBuild, isReady, sweepBuilds, withFetchLock } from "../../src/tools/cache.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rushes-cache-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));

/** A pid that belongs to no running process: one that was started and has ended. */
const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid!;

describe("sweepBuilds", () => {
  it("removes a build folder whose process is gone and keeps a live process's", async () => {
    const dir = join(root, "thing-1.0");
    const gone = `${dir}.tmp-${deadPid()}-${Date.now()}`;
    const live = `${dir}.tmp-${process.pid}-${Date.now()}`;
    for (const d of [gone, live, `${dir}.other`]) await mkdir(join(d, "x"), { recursive: true });
    expect(await sweepBuilds(root)).toEqual([gone.slice(root.length + 1)]);
    expect((await readdir(root)).sort()).toEqual([live, `${dir}.other`].map((p) => p.slice(root.length + 1)).sort());
  });

  it("a folder this process is building now is never swept, even when it looks abandoned", async () => {
    const tmp = buildFolder(join(root, "thing-1.0"));
    expect(tmp).toMatch(new RegExp(`thing-1\\.0\\.tmp-${process.pid}-\\d+$`));
    await mkdir(tmp);
    expect(await sweepBuilds(root, Date.now() + 24 * 60 * 60_000)).toEqual([]);
    finishBuild(tmp);
    expect(await sweepBuilds(root, Date.now() + 24 * 60 * 60_000)).toHaveLength(1);
  });

  it("a root that isn't there is quiet", async () => {
    expect(await sweepBuilds(join(root, "nowhere"))).toEqual([]);
  });
});

describe("isReady", () => {
  it("only a folder with its ready mark is ready", async () => {
    const dir = join(root, "thing");
    await mkdir(dir);
    expect(isReady(dir)).toBe(false);
    await writeFile(join(dir, READY), "x\n");
    expect(isReady(dir)).toBe(true);
  });
});

describe("withFetchLock", () => {
  it("takes over a lock whose owner is gone, and leaves no lock behind", async () => {
    const dir = join(root, "thing");
    await mkdir(`${dir}.lock`);
    await writeFile(join(`${dir}.lock`, "owner"), `${deadPid()} ${Date.now()}\n`);
    expect(await withFetchLock(dir, () => null, async () => "fetched")).toBe("fetched");
    expect(existsSync(`${dir}.lock`)).toBe(false);
  });

  it("a second caller waits for the first and gets its result through ready()", async () => {
    const dir = join(root, "thing");
    let done: string | null = null;
    let works = 0;
    const work = async () => {
      works++;
      await new Promise((r) => setTimeout(r, 80));
      done = "first's result";
      return done;
    };
    const [a, b] = await Promise.all([withFetchLock(dir, () => done, work), withFetchLock(dir, () => done, work)]);
    expect([a, b]).toEqual(["first's result", "first's result"]);
    expect(works).toBe(1);
  });

  it("a failed fetch releases the lock", async () => {
    const dir = join(root, "thing");
    await expect(withFetchLock(dir, () => null, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(existsSync(`${dir}.lock`)).toBe(false);
  });
});
