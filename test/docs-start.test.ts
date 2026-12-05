import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BRIEF_FILE, BRIEF_SECTIONS } from "../src/cli/new.js";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("starting a film: what the agent docs promise (§24)", () => {
  it.each(["AGENTS.md", "skills/rushes/SKILL.md"])("%s says how to start a film, with --no-browser, a short interview, approvals by the user, and no build before them", (file) => {
    const text = read(file);
    expect(text).toContain("## Starting a film");
    expect(text).toContain("npx -y rushes new <folder> --no-browser");
    expect(text).toMatch(/--no-browser`?,? then `rushes_open`/);
    expect(text).toContain("at most three questions");
    expect(text).toContain("recommended answer");
    expect(text).toContain(BRIEF_FILE);
    expect(text).toContain("storyboard.md");
    expect(text).toContain("Status: approved");
    expect(text).toMatch(/never approve (it|either|them) yourself/i);
    expect(text).toContain("rushes_set_script");
    expect(text).toContain("rushes_set_shots");
    expect(text).toContain("name each scene after its planned shot");
  });

  it("AGENTS.md names every section of the brief template, in order, inside Starting a film", () => {
    const whole = read("AGENTS.md");
    const text = whole.slice(whole.indexOf("## Starting a film"), whole.indexOf("## Picking up a film"));
    expect(text.length).toBeGreaterThan(0);
    let at = -1;
    for (const section of BRIEF_SECTIONS) {
      const i = text.indexOf(section, at + 1);
      expect(i, `"${section}" should come after the previous section, inside Starting a film`).toBeGreaterThan(at);
      at = i;
    }
  });

  it("the skill's description makes an agent reach for Rushes when a user wants a new film", () => {
    const description = /^description: (.+)$/m.exec(read("skills/rushes/SKILL.md"))![1];
    expect(description).toMatch(/start(ing)? a new (film|video)/i);
    expect(description).toContain("review");
  });

  it.each(["AGENTS.md", "skills/rushes/SKILL.md"])("%s tells the agent how to pick up a film that is already underway, without guessing and without losing the user's work", (file) => {
    const text = read(file);
    const start = text.indexOf("## Picking up a film that's underway");
    expect(start).toBeGreaterThan(-1);
    const section = text.slice(start);
    expect(section).toContain("(inferred)");
    expect(section).toContain("Not discussed yet.");
    expect(section).toContain("Open questions");
    expect(section).toContain("Status: draft");
    expect(section).toMatch(/never approve it yourself/i);
    expect(section).toContain("rushes_set_script");
    expect(section).toContain("rushes_add_file");
    expect(section).toContain("rushes_scan");
    expect(section).toContain("storyboard/");
    // Copy, never move: the originals stay where the user's other tools expect them.
    expect(section).toMatch(/copy (them|each)[^.]*never move/i);
    // A chat it cannot see is said out loud, not reconstructed.
    expect(section).toMatch(/can't see/);
  });

  it("the skill's description also covers bringing a film started in the chat into Rushes", () => {
    const description = /^description: (.+)$/m.exec(read("skills/rushes/SKILL.md"))![1];
    expect(description).toMatch(/started in the chat/i);
  });

  it.each(["AGENTS.md", "skills/rushes/SKILL.md"])("%s says the user approves the brief on the Brief page, and the agent never touches the status line (§24 step 2)", (file) => {
    const text = read(file);
    expect(text).toContain("Plan › Brief");
    expect(text).toContain("**Approve brief**");
    expect(text).toContain("Rushes then sets `Status: approved` in the file itself");
    expect(text).toMatch(/never approve it yourself or change that line/i);
    expect(text).toContain("keep their wording");
    expect(text).toContain("Plan › Script");
    // The old instruction, to flip the line once the user says yes in chat, is gone for the brief.
    expect(text).not.toContain("When they say in chat that it's approved, change the line to `Status: approved`");
  });

  it.each(["AGENTS.md", "skills/rushes/SKILL.md"])("%s tells the agent the storyboard's shot format, that Rushes sets each shot's status, and how the gate and the first cut behave (§24.12)", (file) => {
    const text = read(file);
    expect(text).toContain("## Shot 02 · Drop a folder");
    for (const line of ["Tag: ACTION", "Length: 5", "Still: storyboard/shot-02.png", "Status: draft", "Direction:"]) expect(text).toContain(line);
    expect(text).toContain("Plan › Storyboard");
    expect(text).toContain("Rushes sets `Status: approved` itself: never set or change a shot's status yourself");
    expect(text).toContain("`rushes_status` reports `build`");
    expect(text).toContain("`planWarning`");
    expect(text).toContain("a nudge, not a refusal");
    expect(text).toContain("a film's first cut starts with the storyboard's shots by itself");
    expect(text).toContain("a cut brought in with `rushes_scan` or `rushes_bring_in` does not");
    expect(text).toContain("the script is only waited on when the film has one");
    // The old instruction, a table approved in chat, is gone.
    expect(text).not.toContain("then a table with one row per shot");
    expect(text).not.toContain("The user approves in chat; then set `Status: approved`");
  });

  it("README describes the Storyboard page and the Ready to build line (§24.12)", () => {
    const text = read("README.md");
    expect(text).toContain("**Storyboard** works the same way over `storyboard.md`");
    expect(text).toContain("**Ready to build**");
  });

  it("the MCP descriptions say what rushes_status now reports and what rushes_add_version warns (§24.12)", () => {
    const src = read("src/mcp/tools.ts");
    expect(src).toContain("`storyboard`: whether storyboard.md exists");
    expect(src).toContain("`waitingOn`");
    expect(src).toContain("`planWarning`");
    expect(src).toContain("A film's first cut also starts with the storyboard's shots.");
  });

  it("README describes the Plan workspace, its switch and its keys (§24 step 2, §27)", () => {
    const text = read("README.md");
    expect(text).toContain("the first, Plan, has a switch for Brief, Script, Storyboard and House rules");
    expect(text).toContain("### House rules");
    expect(text).toContain("### Plan: the brief, the script and the storyboard");
    expect(text).toContain("Rushes writes it into the file");
    expect(text).toContain("**Shift+1–8** switch place (1: Plan, which opens the page you used last; 2 and 6: Timeline; 3, 4, 5: Voice, Music, Effects; 7: Visuals; 8: Assets)");
  });

  it("rushes_status says what it now reports about the brief", () => {
    const src = read("src/mcp/tools.ts");
    expect(src).toContain("Also `brief`: whether brief.md exists");
  });

  it("AGENTS.md lists `rushes new` in the commands for agents without MCP", () => {
    expect(read("AGENTS.md")).toContain("npx -y rushes new my-film --no-browser");
  });

  // Final review: `open` with no folder starts a second project in whatever folder the shell is in.
  it("AGENTS.md opens the new folder by name, not the current one", () => {
    const text = read("AGENTS.md");
    const block = text.slice(text.indexOf("## Without MCP"));
    expect(block).toContain("npx -y rushes new my-film --no-browser\nnpx -y rushes open my-film\n");
  });
});

describe("README: starting a film (§24)", () => {
  const text = read("README.md");

  it("Get started leads with starting a film, and still offers the review-tool line for a film that exists", () => {
    const start = text.slice(text.indexOf("## Get started"), text.indexOf("## How it works"));
    expect(start).toMatch(/Use github\.com\/iamredmh\/rushes to start a new film/);
    expect(start).toMatch(/Already have a film\?/);
    expect(start).toMatch(/started it in the chat/i);
    expect(start).toContain("Use github.com/iamredmh/rushes as my review tool for video, voiceover and music.");
    // The first instruction is the new-film one.
    expect(start.indexOf("to start a new film")).toBeLessThan(start.indexOf("as my review tool"));
  });

  it("has a 'Start a film' section with the command, the refusals and the flags", () => {
    const section = text.slice(text.indexOf("### Start a film"), text.indexOf("### Try it first"));
    expect(section).toContain("npx -y rushes new my-film");
    expect(section).toContain("brief.md");
    expect(section).toMatch(/already a Rushes project/);
    expect(section).toMatch(/never overwritten/);
    expect(section).toContain("--name");
    expect(section).toContain("--no-browser");
  });

  it("the agent steps point at Starting a film in AGENTS.md", () => {
    const agents = text.slice(text.indexOf("## For agents: set yourself up"), text.indexOf("## Manual setup"));
    expect(agents).toContain("**Starting a film** in AGENTS.md");
  });
});
