# Rushes §43: render status, and Live without a button

Asked for by Red on 2 Dec 2026, after 0.23.2. Design only: nothing here is built yet.

## Why

Red asks for a change, often a small one such as a line of on-screen text, and then waits without knowing what is
happening. He can't tell whether the change needs a render, whether a render is running, or how long it has left. A
review render takes 2 to 3 minutes at 1x and a full one 5 to 15, so the wait is real. He is "left in the dark".

The Live button (§42.3) was meant to help, but it gave him a choice he never needed. Live already comes on by itself when
the page is newer than the newest cut and goes off when the next cut lands, so the button only adds a way to get it
wrong. In 0.23.2 we made the button's wording clearer. Red's verdict on that: drop the button, keep the automatic
behaviour, and show what is rendering instead.

He also asked us not to over-engineer this. An earlier idea, a new Assets list for files outside the project so that Live
could load them, was dropped for that reason (see Non-goals).

## Goals

- When the agent changes an HTML-built film, the picture shows the change in seconds, with nothing to press.
- At any moment, one glance at the top bar shows whether anything is rendering.
- One click shows each render's film, the version it will become, a 0 to 100% bar, and roughly how long it has left.
- When a render finishes, Red can see it finished and open the new cut. When one fails or goes quiet, he can see that too.

## Non-goals

- Rushes does not run renders itself, and does not stop or cancel them. They are the agent's work, in the agent's tools.
- No change to how the agent works through a batch. It still renders in the foreground of its turn (`AGENT_LINES`), and
  Red can keep writing notes meanwhile, as he can today.
- No support in Live for files outside the page's folder. The page's own folder rule stays (§42.3). For Red's symlinked
  projects, `tools/html-render/live-mirror.mjs` and the house rules cover it. One of Red's projects also links sound files
  that live in other projects (11 absolute paths); they are left as they are.
- No new settings.

## Anti-goals (it would fail even if it worked)

- It adds a choice or a button the user has to think about.
- The chip lingers or blinks when nothing is happening.
- A bar sits at a percentage that isn't true, or a dead render looks like it is still running.

## Approaches considered

1. **The agent and its render scripts report progress to Rushes (picked).** The agent says "rendering v13" when it starts
   a render, and the render script posts its own progress, so the bar moves without the agent having to keep checking.
   Rushes knows exactly which film and version the render is for. It only covers renders that report, but every render
   Red sees here is made by an agent working from Rushes, and we own the scripts.
2. **Rushes watches the output folders.** Nothing changes for the agent, but Rushes can't tell which film or version a
   growing file belongs to. It can't give a percentage either, because `render.mjs` writes frames first and the MP4
   only at the end. Rejected.
3. **Rushes runs the renders.** This gives full control (progress, cancel), but Rushes would have to know every renderer
   (HyperFrames, our engine pages, Blender, ffmpeg). It's a large change that goes against "the agent does the work".
   Rejected.

## §43.1 Live without a button

- Remove the Live toggle from the tool strip (`ToolStrip.tsx` `livetoggle`), along with its tip (`web/src/liveTip.ts`) and
  the on/off toast added in 0.23.2.
- The rule that decides when Live is on stays as it is: on while `live.at` is newer than the film's newest cut, off once
  a newer cut lands, on the newest cut only, and never while comparing.
- **A new `live.at` behaves like a new cut** (`useNewCut`). This is my call, so that the change shows with nothing to press
  even when Red is on an older cut of that film. When nothing holds the picture, the desk switches to the newest cut and
  Live shows: "Live: the page's newest edit". When something holds it (playing, a note or mark in progress, a locked
  picture), the desk offers it with a Show button, and the Cut menu carries a dot, as for a new cut. A different film
  in the top bar is left alone: the Rendering chip is how Red sees work on other films.
- **The page's own sound is muted.** Live's sound comes from the desk (the film's picked voice, music and effects), as
  §42.3 already says.
- The corner label still says "Live preview" while Live shows. When a render of that film is running, it adds the
  render's progress, for example "Live preview · v13 rendering 68%".
- **Fallback.** If the page can't be shown properly, the picture shows the newest render instead, with one line in the
  picture's message area. Fallback happens when:
  - the page reports an error (`live-error`): "Live hit an error, showing the last render";
  - the page can't be moved to a time (`seekable: false`): "Live can't follow the playhead on this page, showing the
    last render";
  - the page failed to load files, which is new. The bridge counts failed loads of images, video, audio, scripts, styles
    and fonts and posts `live-missing { count }` once the page has settled (§43.6). The line reads "Live couldn't load 3
    files, showing the last render".

  Fallback holds until `live.at` changes (the agent sets Live again) or a new cut lands.
- Grab on Live is still refused, with new words: "Grab works on renders: v13 is rendering" (or "...once the next cut
  lands" when nothing is rendering).
- Notes made on Live keep `live: true` and move to the next cut, unchanged from §42.3.

## §43.2 What a render is to Rushes

A new store, `renders.json`, holds a list of records shaped like this:

```
{ id, film, label, expected, startedAt, updatedAt, progress, etaSec, state, endedAt, error, version }
```

- `film`: the film's id. `label`: a few words on what changed ("title moved up"), up to `LABEL_MAX`.
- `expected`: the version this render should become, given as Rushes numbers it. When it starts, it takes the film's
  next version number, counting renders of that film already running in start order (so two at once become v13 and
  v14). It is a forecast. `version` is the real id once the cut lands.
- `progress`: from 0 to 1, or null when the renderer can't tell. `etaSec`: given by the reporter, or worked out by Rushes
  from progress over time once progress has moved for at least 20 seconds. Otherwise null.
- `state`: `running`, `done` or `failed`. "Stalled" is not stored. My call on the timers, so that a long render that
  can't report progress never looks dead:
  - **A render that has reported progress** shows as stalled after 10 minutes with no update ("no word for 12 min").
    After 2 hours with no update, Rushes ends it as failed: "No word from the render for 2 hours".
  - **A render that has never reported progress** shows "rendering · N min" and is never called stalled. After 6 hours
    Rushes ends it as failed: "No word from the render for 6 hours".
- **Cuts only.** A record is for a render that will become a new cut of a film. That is my call: exports in other
  sizes, sound mixes, stills and takes don't get records, and the agent line says so. Shapes registered with the cut
  (`formats` on `rushes_add_version`) are part of that render.
- **A film's first render.** A record holds the film's name as the agent gave it, and its id once known. When the first
  cut creates the film, the record is matched by that name and takes the film's id. `expected` is v1.
- Records that ended more than a day ago are dropped. At most 50 are kept.
- How a render ends:
  - `rushes_add_version` takes an optional `render` id. The cut it registers ends that record as `done`, with `version`
    set to the cut's id.
  - With no id, a new cut of a film ends that film's oldest running record.
  - A report with `state: failed` ends it as failed, with `error` shown.
- Updates reach the desk over the existing event stream (`/api/events`), the same way agent status does.

## §43.3 How renders are reported

- **New MCP tool `rushes_render`.** It takes `{ project, film, label, id?, progress?, etaSec?, state?, error? }`.
  Without an `id` it starts a record and returns `{ id, expected, reportUrl }`. With an `id` it updates that record.
- **`reportUrl`** is `http://127.0.0.1:<port>/api/renders/<id>`. A render script can POST
  `{ progress, etaSec?, state?, error? }` to it as JSON, with the `x-rushes-project: <project id>` header the rules routes
  use. That header's value is included in what the tool returns. This is how the bar moves while the agent waits on the
  command.
- Reports more than twice a second are accepted but not passed on to the desk.
- **The same machine only.** The report URL is the desk's own loopback address, so a render running on another Mac
  can't report. That is my call: the desks run on the Mac mini, and so do the renders handed to it. A render that is
  handed to another machine gets no record, and the agent line says so. Showing renders from other machines would mean
  opening the desk to the network, which is a much bigger change.
- **What the agent is told.** `AGENT_LINES` and the Rushes skill gain one line: "Before a render, call rushes_render with
  the film and a short label. Give the render tool reportUrl if it takes one. When the render fails, report it
  failed. Register the cut with its render id." The `rushes_set_live` and `rushes_add_version` descriptions mention it.

## §43.4 The Rendering chip

- The chip sits in the top bar, beside the agent's chip (`AgentChip`), and follows that chip's look and timing.
- It shows only when there is something to say:
  - **blue, with a spinner,** while any render is running: "Rendering" alone, or "Rendering 2" when there are several;
  - **green, with a tick,** for 10 minutes after the last render finishes: "Rendered";
  - **red** if a render failed: "Render failed". It stays until the drop-down is opened, then follows the 10-minute rule.
- **Click it and a drop-down opens with one row per render, newest first, for every film in the project:**
  ```
  1 v2 · App Store   v13  title moved up   ███████░░░  68%  about 1 min left
  3 · Video call     v27  call sound       ██░░░░░░░░  15%  about 6 min left
  1b · Android       v9   (no progress)    rendering · 3 min
  1 v2 · App Store   v12  ✓ ready · 2 min ago                [Open]
  ```
- What each row shows:
  - while it runs: the film, `expected` (or `version` once known), the label, and a bar with its percentage and time
    left. A render with no progress shows "rendering · N min";
  - once stalled: "no word for 12 min";
  - once failed: the error in one line;
  - once done: "✓ ready" and an Open button that switches the desk to that film and cut.
- Rushes' own proxy jobs are left out. That is my call: with "Always make proxies" on they start after every cut, and
  would make the chip blink. They keep their own bar under the picture.
- No Stop or Cancel (see Non-goals).
- The bars use `role="progressbar"` with values, as the proxy bar does.

## §43.5 Outside Rushes (Video Production)

- `tools/html-render/render.mjs` gets `--progress-url <url> --progress-header <value>`. Every 2 seconds it posts
  `{ progress: done/total }` (frames, then encoding as the last 5%), `{ state: "failed", error }` on failure, and
  nothing on success (the cut's registration ends the record).
- Superseded by the addendum (§43.7): the wrapper is built into Rushes as `rushes render`, and RULE 171 (Video
  Production's own rule) points at it once released. No house rules: the agent lines that ship with Rushes already
  reach every project.

## §43.6 The bridge's missing-file count

- The injected bridge listens in capture phase for `error` events on the things that draw the picture (`img`, `video`,
  a `source` inside a video, `script`, stylesheet `link`), and for failed `FontFace` loads, and keeps a count. Audio is
  not counted, because the page's sound is muted and Live's sound comes from the desk.
- It posts `live-missing { count }` once the page has settled: 1.5 seconds after `live-ready` with no new failures, and
  again if the count rises later.
- A count of 0 posts nothing.

## Tests (for the builder to plan)

- Units cover: the forecast of `expected`, ending a render by id and by oldest-of-film, stalled after 10 minutes and
  failed after 2 hours, ETA from progress, rate limiting, and dropping old records.
- The bridge counts failed loads.
- End-to-end tests (Chromium and WebKit) cover:
  - the chip's three states and the drop-down rows;
  - Open going to the cut;
  - no Live button, with Live coming on and off by itself;
  - the three fallbacks, with their message lines;
  - grab's new words;
  - a page with a missing image falling back.

## Release

Probably 0.24.0, since it is a new feature with a new tool. Docs to update: the README, the Rushes skill, the
`rushes_set_live` and `rushes_add_version` descriptions, and §42.3 (its Live toggle line points here).

## Calls made after the builder check

A reader who had to build this from the page alone asked seven questions on 2 Dec 2026. All seven were settled without
needing Red, and each is marked "my call" in the sections above:

- a new `live.at` behaves like a new cut, and the page's own sound is muted (§43.1);
- separate stall timers for renders that report progress and renders that don't;
- records are for cuts only;
- a film's first render is matched to the film by its name (all three in §43.2);
- the same machine only (§43.3);
- proxy jobs are left out of the chip (§43.4);
- audio is not counted as a missing file (§43.6).

## Left to the builder

The chip's exact copy where this document leaves it open, the store's file name and its migration, how the
drop-down is laid out within the look of the existing menus, and the wrapper for HyperFrames and Blender (§43.5).

---

# Addendum, 2 Dec 2026: renders for everyone (Red's notes after the build)

Red's rule, which this addendum serves: **everything in Rushes works for a stranger who installs it on a fresh computer,
exactly as it works for Red.** Someone who gives their agent the GitHub link or `npx rushes` must end up able to review
and render with no extra hunting. Nothing may depend on Video Production's tools (`render.mjs`), on Red's machines, or
on a competing video tool (HyperFrames, Remotion). Node stays: it is what Rushes runs on, and the setup steps make sure
it is there.

What a fresh install lacks today, found by reading every outside program Rushes runs: Node (needed to install Rushes at
all), ffmpeg and ffprobe (optional today, but proxies, full-quality grabs, loudness and the demo need them), anything to
render a film with, and progress for any renderer other than `render.mjs`. The user's own agent (Claude Code, Codex,
Cursor, Claude Desktop, Gemini CLI) and its sign-in stay theirs. Rushes does no transcription, so it needs no Whisper.

## §43.7 `rushes render`

One command an agent runs instead of its render command. It starts the record, reports progress, ends the record as
failed when the render fails or is stopped, and registers the cut when the file is made, so the chip, the Activity line
and the cut all follow from the one command. It needs a desk for the project: like the MCP server, it starts one when
none is running (`ensureServer`).

**HTML films** (a page that draws any moment on request, the same contract Live already has: `window.rushesSeek(t)`,
or a HyperFrames page's own seek hook, read the way Live reads it):

```
rushes render --film "Hero" --label "title up" --page film.html --duration 44.6 [--fps 30] [--size 1920x1080]
              [--scale 1|2] [--workers auto] [--ready <css selector>] [--out <file.mp4>]
```

- This is `render.mjs` moved into Rushes, with the same behaviour: parallel headless browsers, a seek per frame, wait
  for the page's images after each seek, frames to H.264 (BT.709, CRF 16) with ffmpeg, `--scale 2` for finals.
  Progress is frames done over total times 0.95, then 0.95 while ffmpeg stitches.
- `--out` defaults to `renders/<film slug>-v<expected>.mp4` in the project folder.
- On success it registers the cut with `--label` and the render id, and prints the version id.

**Any other renderer** (Remotion, the HyperFrames CLI, ffmpeg, Blender, a script of the user's):

```
rushes render --film "Hero" --label "final" [--out <file the command writes>] [--duration <s>] -- <command> <args...>
```

- The command runs as it is, its output passed straight through. Rushes reads progress from that output: a percentage
  (`68%`), a count (`120/300`), or ffmpeg's `time=` against its `Duration:` (or `--duration`). If it finds none, the row
  shows "rendering · N min", as today.
- A non-zero exit ends the record as failed with the last error line; Ctrl-C or a kill ends it as "The render was
  stopped", and `rushes render` exits with the command's code.
- With `--out`, the file is registered as the cut when the command succeeds. Without it, the agent registers the cut
  itself with the render id it prints, as today.

**What agents are told.** `AGENT_LINES` and the skill's render line become: "Render with `rushes render` (it shows the
render in Rushes and adds the cut). For a render you can't run through it, call rushes_render first and report as
before." The skill's line on fast preview renders leads with `rushes render --workers auto`; HyperFrames and Remotion
settings stay only as "if you already use them". The `rushes_render` tool and its `reportUrl` stay for renders started
some other way.

My call: no render through an MCP tool call. Every agent that can write a film's files can run a command, and a render
in a tool call would need a second waiting scheme. Cost if wrong: Claude Desktop users without a file or shell tool
can't render, which they can't build a film without anyway.

## §43.8 What Rushes fetches for the user

- **ffmpeg and ffprobe.** If the ones on the search path are missing, built without libx264, or older than 5.1, Rushes
  fetches its own copies, pinned, into its cache folder (`cacheDir()/tools/`), for macOS (Apple silicon and Intel),
  Windows x64 and Linux x64 and arm64, with no admin password. A good copy on the search path always wins. Every place
  Rushes runs ffmpeg or ffprobe (proxies, loudness, probes, grabs, the demo, doctor, `rushes render`) asks one resolver
  for the path.
- **A browser for HTML renders.** Rushes uses Chrome or Edge if one is installed. If not, it fetches a headless
  Chromium into its cache folder once. `playwright-core` becomes a runtime dependency (it ships no browser).
- **When.** `rushes setup` fetches whatever is missing and prints a line for each ("ffmpeg: fetched Rushes' own copy").
  A desk start fetches them in the background the way it fetches the agent connectors. `rushes render` fetches what it
  still needs before it starts, with one line saying so ("Getting the renderer ready, one time, about N MB").
- **`rushes doctor`** lists ffmpeg, ffprobe and the browser, each with where it comes from (on the search path, or
  Rushes' own copy) or what went wrong fetching it.
- **Node** is not fetched. The README's "For agents" steps gain a step 0: check `node --version`; if it is missing or
  older than 22.12, install Node 22 LTS (macOS: Homebrew if present, else the nodejs.org installer, which asks for the
  user's password; Windows: `winget install OpenJS.NodeJS.LTS`; Linux: the distribution's package or nodejs.org), and
  tell the user when their password is needed.

## §43.9 Renders in Activity

- **One line per render, updated in place for as long as the render runs, however long that is.** It is tied to its
  render id, not to the usual few-minute merge window, so a 20-minute render never leaves two lines.
- The line keeps the time the render started. Its text carries the rest:
  - started: "Rendering Hero v3: title up", and while it runs the row shows the live percentage from the render list
    (progress is never written to the log);
  - done: "Rendered Hero v3: title up · 10:00 to 10:05 (5 min)", opening the cut like a cut line;
  - failed: "Render failed: Hero v3 · 10:00 to 10:03 · <error>";
  - went quiet (a render that reported progress, after 10 minutes with no word): "Render went quiet: Hero v3 · no word
    since 10:04". It goes back to "Rendering" if the render reports again.
- A cut that ends a tracked render writes no separate "added" line: the render's line is its line. A cut with no
  render writes its line as today.
- Written as by the agent (`by: "agent"`), area Picture, on the film's line list (§30).
- The finish time and the duration use the desk's clock format, as the row's own time does.

## §43.10 Docs

- README: the Rendering chip paragraph names `rushes render` and the report address (with a short example for people
  with their own script) instead of Video Production's tool; "a render on another computer" instead of "another Mac";
  the FAQ's ffmpeg answer says Rushes fetches it; Get started and "For agents" carry the Node step.
- The skill, `AGENTS.md`, `AGENT_LINES`, and the `rushes_render` and `rushes_add_version` descriptions follow §43.7.

## §43.11 The fresh-device check

Before Red sees it, the packed release (`npm pack`) is installed and run where nothing is set up:

- a clean Linux container with Node 22 and no ffmpeg or browser;
- a fresh home folder on the Mac mini, with ffmpeg and Homebrew off the search path and an empty cache folder.

In both: `rushes setup`, `rushes doctor`, `rushes demo`, and `rushes render` of a small HTML page in the demo project,
checking that ffmpeg and the browser were fetched, the chip and the Activity line follow the render, and the cut lands.

## Non-goals of the addendum

- A way to run Rushes without Node.
- Rendering on another computer, and rendering through an MCP tool call (§43.7).
- Pause or cancel from the desk.
- Transcription.
- Installing or depending on HyperFrames, Remotion or any other video tool.
