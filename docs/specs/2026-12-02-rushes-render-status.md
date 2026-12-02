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
  projects, `tools/html-render/live-mirror.mjs` and the house rules cover it. The ChatT project also links sound files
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
- The HyperFrames CLI and Blender scripts get the same through a small wrapper, which can come later. Until then the
  agent reports start, failure and the cut, so the row shows "rendering · N min".
- RULE 171's text and the ChatT and Cloud One house rules mention `rushes_render`.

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
