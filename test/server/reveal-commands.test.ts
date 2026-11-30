// Reveal and Open build a different command per OS. Every other test sets RUSHES_NO_REVEAL, so nothing else runs
// these: here spawn is replaced, the flag is lifted, and each OS's command is checked (audit 2026-11-30).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ cmd, args, opts });
    return { on: () => undefined, unref: () => undefined };
  },
}));
const { osOpener, osRevealer } = await import("../../src/server/reveal.js");

const realPlatform = process.platform;
const setPlatform = (p: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: p, configurable: true });
let saved: string | undefined;
beforeEach(() => {
  calls.length = 0;
  saved = process.env.RUSHES_NO_REVEAL;
  delete process.env.RUSHES_NO_REVEAL;
});
afterEach(() => {
  setPlatform(realPlatform);
  if (saved === undefined) delete process.env.RUSHES_NO_REVEAL;
  else process.env.RUSHES_NO_REVEAL = saved;
});

describe("reveal and open, per OS", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rushes-reveal-"));
  const file = join(dir, "cut v1.mp4");
  await writeFile(file, "x");

  it("reveals a file in its folder, and opens a folder itself", async () => {
    const expected: [NodeJS.Platform, [string, string[]], [string, string[]]][] = [
      ["darwin", ["open", ["-R", file]], ["open", [dir]]],
      ["win32", ["explorer.exe", ["/select," + file]], ["explorer.exe", [dir]]],
      ["linux", ["xdg-open", [dir]], ["xdg-open", [dir]]],
    ];
    for (const [platform, forFile, forDir] of expected) {
      setPlatform(platform);
      calls.length = 0;
      await osRevealer(file);
      await osRevealer(dir);
      expect(calls.map((c) => [c.cmd, c.args]), platform).toEqual([forFile, forDir]);
      // Never through a shell, and never tied to the desk's own process.
      for (const c of calls) expect(c.opts).toMatchObject({ detached: true, stdio: "ignore" });
      for (const c of calls) expect(c.opts.shell).toBeUndefined();
    }
  });

  it("opens a file in its default app, never with cmd /c start on Windows", async () => {
    for (const [platform, cmd] of [["darwin", "open"], ["win32", "explorer.exe"], ["linux", "xdg-open"]] as const) {
      setPlatform(platform);
      calls.length = 0;
      await osOpener(file);
      expect(calls.map((c) => [c.cmd, c.args]), platform).toEqual([[cmd, [file]]]);
    }
  });

  it("does nothing with RUSHES_NO_REVEAL=1", async () => {
    process.env.RUSHES_NO_REVEAL = "1";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await osRevealer(file);
    await osOpener(file);
    expect(calls).toEqual([]);
    log.mockRestore();
  });
});
