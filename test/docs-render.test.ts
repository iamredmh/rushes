import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const readme = read("README.md");
const agents = read("AGENTS.md");
const skill = read("skills/rushes/SKILL.md");

describe("renders for everyone: the docs (§43.10)", () => {
  test("README, AGENTS.md and the skill carry rushes render, the Node step, and no Video Production tool", () => {
    for (const text of [readme, agents, skill]) {
      expect(text).toContain("rushes render");
      expect(text).not.toMatch(/render\.mjs|Video Production/);
    }
    expect(readme).toContain("node --version");
    expect(readme).toContain("winget install OpenJS.NodeJS.LTS");
    expect(readme).toContain("22.12");
    expect(readme).toMatch(/a render on another computer/);
    expect(readme).not.toMatch(/another Mac/);
    expect(readme).toMatch(/fetches its own copy/);
    expect(skill).toContain("rushes render --page");
  });

  test("the render line is the same in AGENTS.md and the skill, and names no required video tool", () => {
    const line = "Render with `rushes render` (it shows the render in Rushes and adds the cut). For a render you can't run through it, call rushes_render first and report as before.";
    expect(agents).toContain(line);
    expect(skill).toContain(line);
    for (const text of [agents, skill]) {
      expect(text).toContain("rushes render --page <film.html> --duration <s> --workers auto");
      expect(text).toMatch(/if you already use them/);
    }
  });

  test("the README has the report example, the fetched tools and the browser in doctor", () => {
    expect(readme).toContain(`curl -X POST <reportUrl> -H "x-rushes-project: <id>" -H "content-type: application/json" -d '{"progress":0.5}'`);
    expect(readme).toMatch(/Does it need ffmpeg\?\*\* No, but it helps\. Rushes uses yours when it is 5\.1 or newer with libx264/);
    expect(readme).toMatch(/headless Chromium/);
    expect(readme).toMatch(/ffmpeg and ffprobe are fetched when missing/);
  });

  test("the --out default and command mode without --out are told exactly, and Node comes from plain brew install node", () => {
    expect(readme).toContain("`<project>/renders/<film name>-<version>.mp4` unless you pass `--out`, and adds `-2`, `-3` and so on while that name is taken");
    expect(readme).toContain("without it, nothing is added, and `rushes render` prints a `rushes add version ... --render <id>` line for you to run");
    expect(readme).not.toMatch(/the cut is added when the file is made/);
    // C1: the documented --out never invites writing over an earlier cut.
    expect(readme).toContain("Each render needs a new file: cuts are added where they are, so `rushes render` refuses an `--out` that is already there rather than change an earlier cut.");
    expect(readme).not.toContain("--out renders/hero.mp4");
    expect(readme).toContain("`brew install node`");
    expect(readme).toContain("open a new terminal");
    for (const text of [readme, agents, skill]) expect(text).not.toContain("node@22");
    expect(agents).toMatch(/In page mode `rushes render` needs no setup/);
  });

  test("the README says Linux page renders need the browser's system libraries, and the one command that adds them", () => {
    expect(readme).toContain("On Linux, HTML page renders also need the browser's system libraries.");
    expect(readme).toContain("`sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell`");
    expect(readme).toMatch(/admin password/);
  });
});
