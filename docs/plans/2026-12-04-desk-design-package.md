# Desk design package: make the desk match the mockup

Red, 4 Dec 2026: "We need the design to match the mockup as closely as possible. Yes, there should be a light mode, but
it just follows whatever we do in the dark, which is a white background and some blue buttons."

The package page (https://claude.ai/artifact/WikFaLYaf7GFSJzYidQrSy, source
`~/Developer/rushes-site/docs/research/desk-package`) lists every difference with mockup and build crops side by side.
Red's answer covers all of it: **every look change and every layout change is "match the mockup"**.

## The reference

- **The target:** `~/Developer/rushes-site/docs/research/desk-views-tabs/index.html` (round 2).
- **Where round 2 shows nothing:** use `desk-views/index.html` (round 1).
- **Look C in `desk-looks`:** superseded wherever it differs. Blue timecodes on cards and flat note rows are look C's; they go.
- **Measured values:** `docs/plans/design-package/tokens.md` holds the mockup's tokens, `audit.json` the 121 measured
  differences (33 big), and `summary.md` the top 15.
- **The mockup's values win over the desk's current tokens.** This overrides the earlier "the desk's own CSS tokens win"
  rule in rounds 2 and 3.
- **Greys:** the cool graphite in the mockups replaces the neutral greys from 14 Nov.

To measure a build against the mockup:

```
cd docs/plans/design-package
BUILD=http://127.0.0.1:<port>/p/<id>/ OUT=<your scratch folder> NODE_PATH=../../../node_modules node measure.cjs
```

It writes `raw.json` and 2x crops of each part (`pairs/*-mk.png`, `*-bd.png`). Every task ends by measuring its own area
and listing anything still different, and why.

## Light mode

Light follows dark exactly. Everything stays the same except the surfaces, which turn light:

- Unchanged from dark: the type sizes, radii, spacing, the one blue `#3d7eff` with **white** text on it, the tinted clips,
  the track colours and the chosen states.
- Ground white `#ffffff`. Panels and bars a very light cool grey, about `#f6f7f9`. Lines about `#e4e6ea`. Ink
  `#111214`, with greys stepping down as the dark ladder does.
- Theatre stays dark glass over the picture in both themes. The picture is the ground there, so there is nothing to turn
  light. Its notes panel and chips keep the dark glass recipe.
- Choose light clip tints that keep the same hue family as the dark ones, with the waveform readable on them.

## Things the build has that the mockups don't

Red asked for the mockup "as closely as possible". Never drop a working feature without his word, so each of these
**stays but goes quiet**: restyled to the new tokens, smaller, or shown on hover. Each task lists what it did, so Red can
say Remove.

| Extra | Quiet version | Task |
|---|---|---|
| Status bar | Mockup ground, 11px dim mono. Drop the format/fps it repeats from the title bar; keep the version. | L |
| … menu | A 34px icon button in the toggles chip style | T (Theatre), L (others) |
| Done rings on cards | Shown on hover over the card, and always on a done note | N |
| Card sub-line (scope) | Joins the head line as dim 12px text after the time; its own line only when it doesn't fit | N |
| Proxies tab | Moves into the notes panel's ⋯/filter menu as a view; Notes, Activity and Picks stay as tabs | N |
| Track level sliders | The level shows as dim mono text, as in the mockup; the slider appears on hover over the track head | L |
| Preview tag in the cut chip | Dim text "· Preview" in the chip, as the mockup's "· from titles.html" | T (Theatre), L (others) |
| Volume slider and fullscreen | Volume becomes the mockup's speaker icon, with the slider on hover; fullscreen a small icon at the far right | T (Theatre), L (others) |

## Rules for every task

These are the same as round 3 (`docs/plans/2026-12-04-desk-views-round-3.md`), with this change: the mockup's values
win.

- Never drop a feature.
- Don't invent data.
- House style: icons with `data-tip`, little text, sentence case.
- Typecheck, vitest and the build green.
- e2e runs only for specs you touch, and for any spec that reads a class or size you changed. Never run two e2e runs at
  once in one worktree.
- Commits with author and committer `iamredmh <17407420+iamredmh@users.noreply.github.com>`, ending
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never push.
- Screenshots of each view in both themes at 1440x900 from the demo project (`node dist/cli/index.js demo <dir>
  --no-browser`, then `serve <dir> --port <your port>`). Stop your server when done.
- Several tasks run at once in their own worktrees, so keep to your area. Change only the selectors you own; put new CSS
  in a block commented with the task's letter.

## Task A: tokens (first, alone, on desk-views)

`web/src/styles.css` and anything else that defines global tokens.

- **Type:**
  - `--t-ui` 13px; note text 13.5px.
  - Card timecodes 12px Geist Mono at the dim grey.
  - Chips 11.5px 600.
  - Section headings 12px.
  - The rest of the scale follows tokens.md §1.
  - Body 13px / 1.4, antialiased.
- **Dark surfaces (Cutting room and Tracks):**
  - ground `#121315`
  - bars `#17181a`
  - panels `#1b1c1f`
  - raised and inputs `#232428`, border `#34363c`
  - segment groups `#202124`
  - chosen segment `#33353b`
  - lines `#2a2b2f`, row lines `#26272b`
  - text ladder `#fff / #f0f0f2 / #e6e6e8 / #c9cbd0 / #a9abb1 / #8b8d93 / #7d7f86 / #6b6d73`
- **Accent:**
  - `--accent #3d7eff` with `--on-accent #fff`
  - light blue `#7fa8ff` (timecodes, focus)
  - `#8fb3ff` (tool on, In use)
  - tool on fill `rgba(61,126,255,.18)`
- **Marks and states:**
  - yours `#ffd257`; client `#ff8a5c`; new or range `#7fe0a8`
  - Fixed and Kept chips `rgba(127,224,168,.16)` with `#9ff0c0` text
  - To check card `rgba(255,210,87,.09)`, border `.32`
  - tab dot `#e7b23a`
  - avatars `#3d7eff` (you), `#e0703a` (guest), `#cc785c` (agent)
- **Track colours** in three sets, as tokens.md §4:
  - head bars `#5b82e8 / #2fa596 / #8b6fe0 / #e08a2c`
  - Theatre lanes `#47d6c1 / #9f86ff / #f2a53a`
  - Cutting room clips: background `#1b5f57 / #3f3470 / #6a4614`, wave `#5fe0cc / #a995ff / #ffbd5c`, top line
    `#2fbfa9 / #8b6fe0 / #e08a2c`
- **Radii scale:** 3, 4, 6, 8, 9, 11, 12, 14, 16, 20, 99 as tokens, as tokens.md §5.
- **Toast:** top centre (80px from the top in Theatre, 66px elsewhere), glass `rgba(14,14,16,.82)` blur 14 with a `.14`
  white edge, radius 12, 13px 500 white. The Undo button inside it is a small pill.
- **Light theme:** as "Light mode" above.
- Anything that used `--on-accent` navy, or a hard-coded grey or blue, moves to the tokens. Search the CSS for raw hex
  values in the desk's files.

When A is merged, T, N and L run at once, each in its own worktree off desk-views.

## Task T: Theatre (glass)

Owns everything under `.dv-theatre` except the notes panel's inside (that's N), plus the Theatre top bar.

- **Top bar:** six separate glass chips with a 10px gap, starting 20px from the left and 18px from the top:
  - project (logo tile and name)
  - cut (name and "· source"/"· Preview" dim)
  - workspace switch
  - toggles
  - views
  - Share (a chip with an icon and "Share"; when sharing isn't set up it opens the set-up step it opens today)

  Chips are 40px tall, radius 12, padding 0 12. The … menu becomes its own 40px icon chip after Share. Film and the cut
  menu keep working.
- **Glass recipe:** fill `rgba(22,22,26,.52)`, `blur(22px) saturate(1.4)`, edge `1px rgba(255,255,255,.14)`, shadows as
  tokens.md §2. Panels have radius 20 and sit 20px from the edges; the tool strip has radius 16.
- **Chosen state:** a white pill `rgba(255,255,255,.92)` with `#111` text. It covers the Review tab, the current view,
  the picked tool, Before/After, Keep and the flyout tab. Toggles that are on: `rgba(255,255,255,.14)` with white.
  Hover: `.08`.
- **Text on glass:** translucent whites from the ladder in tokens.md §2, never opaque greys.
- **Tools:** 42px buttons, radius 11, gap 4, padding 6, icons at `.8` white.
- **Transport:**
  - Play is a 34px white circle with a `#111` icon; previous and next are 34px circles with no fill.
  - The timecode is 14px mono white, with "/ duration" at `.5`.
  - Volume is a speaker icon with its slider on hover.
- **Dock:**
  - Lanes use the Theatre lane colours.
  - Legend 12px at `.62`; Open tracks at `.8`, 500.
  - The playhead is white with a triangle head.
  - Shade over the picture as tokens.md §2.
- **Review flyout:** the recipe in tokens.md §2.
- Light theme: Theatre stays dark glass.

## Task N: the notes panel (every view)

Owns `.npanel` and everything inside it: tabs, groups, cards, the note field at the panel foot, and the Send bar. In
Theatre, T owns the panel's outer glass box and N owns everything inside it.

- **Tabs:**
  - Notes (with count), Activity and Picks as pills: 13px 500, on `rgba(255,255,255,.12)`, off `.6`, radius 8.
  - Proxies moves into the menu (see the extras table).
  - At the right, a filter icon that opens today's filter menu (replacing the "All ⌄" text, which shows as the icon's
    state; a dot when a filter is on), and a fold-the-panel icon that does what N does.
- **Group headings** 12px at `.55`.
- **Cards:**
  - Fill `.065`, edge `.1`, radius 14, padding 11/12, 8px between cards.
  - One head line: a 24px avatar (11px 700), the name 13px 600, the time in 12px mono at `.55` grey (not blue), the mark
    label ("· Box 1"), and the chip at the right.
  - The body is 13.5px white at line-height 1.4.
  - The reply line, the Before/After seg, Send back and Keep follow the mockup's To check card.
  - The cross for removing a note keeps its place at the top right and shows on hover.
  - Done rings and sub-lines: see the extras table.
  - To check cards use the amber tint.
  - Selected card: the mockup's selected look if it has one; if not, an edge in the light blue.
- **New chip:** a grey pill "New" (`rgba(255,255,255,.13)`, 11.5px 600) on notes written by someone else (guest or
  agent) since you last opened this project on this device. Record the last visit per project in localStorage, and say
  so in a code comment. Your own notes are never New.
- **Send bar:**
  - One row, padding 12/14: the agent ("✦ Claude Code ⌄") on the left, a "Send N notes" button on the right (`#3d7eff`,
    white 600, radius 12 in Theatre and 8 in Cutting room, padding 10/16, auto width).
  - The Send-to-AI switch and the "Auto: …" line move into the agent menu.
  - No line above it in Cutting room.
  - Nothing is lost: every state it shows today still shows (sending, sent, off).
- **Note field in the panel foot** (Cutting room and Tracks): one 64px box (`#232428`, edge `#34363c`, radius 11).
  - The placeholder "Note at 0:12.40…" is at the top.
  - Mic, pen and a ↵ key button run along the foot.
  - The target picker (This frame, timecode, shot) becomes a small chip at the left of that foot row, so it still works.
- **Light theme:** cards on white with a `#e4e6ea` edge and the same layout.

## Task L: Cutting room and Tracks (layout and timeline)

Owns `.dv-cutting` and `.dv-tracks` (top bar, tab row, tool strip, bin, monitor, transport, ruler, tracks, takes, status
bar) and the Voice/Music/Effects take rows in every view. In Theatre, the dock's look is T's; the take rows inside the
sound tabs are L's.

- **Top bar:**
  - 56px, `#17181a`, bottom line `#2a2b2f`.
  - Segment groups `#202124` with the chosen one `#33353b`.
  - The view button when chosen is `#3d7eff` with white text.
  - Share as an icon and text at the right; the … menu as an icon button.
- **Tab row:** 34px. The chosen tab is `#2a2b30` with white text; the rest at `.7`.
- **Tool strip:**
  - 52px wide, 42px buttons, radius 11.
  - Tool on: `rgba(61,126,255,.18)` with icon `#8fb3ff`.
  - **Tracks keeps the tool strip** (today it is gone there).
- **Monitor:**
  - The box is `#0f1012` with the picture inset 16px.
  - The title bar is 34px, 12px text.
  - The monitor runs down to where the mockup's does (the dock starts at about y600 at 1440x900), so the picture is
    bigger.
- **Transport (Cutting room and Tracks):**
  - Left-aligned in this order: previous, play, next, timecode (14px mono `#7fa8ff`, then "/ duration"), loudness
    (12px mono, values `#e6e6e8`, units `#8b8d93`), Balance (`#2a2c31`, radius 8), then the speaker icon (slider on
    hover).
  - Fullscreen is a small icon at the far right.
  - 38px tall.
- **Ruler:**
  - 26px, ticks 11px mono `#6b6d73`.
  - Note marks sit in the ruler as 12x16 drops (radius 2 2 6 6) in the mark colours, as the mockup does. The separate
    marker band goes.
  - The selected range shows as the mockup's light green bar in the ruler.
  - The playhead is red `#ff4d4d` with its pointed head.
- **Rows:**
  - **Picture first**, then Voice, Music, Effects.
  - Heights as the mockup: ruler 26, Picture 64, Voice 46, Music 46, Effects 34 in Cutting room; Tracks per tokens.md
    §3.
  - The zoom row becomes the mockup's look, or zoom moves to the ruler's right end. Keep zoom working.
- **Track heads:**
  - 168px wide, `#1d1e21`, right line `#2b2c30`.
  - A 4x18 colour bar.
  - The name 13px 600 `#c9cbd0`.
  - The level as 11px mono `#6b6d73` text; the slider appears on hover.
  - M and S 10px on `#2b2c30`.
- **Clips:**
  - Tinted in the track's colour, with a 2px inset top line in the track colour and the waveform in the bright tint.
  - Clip labels 11px 600.
  - Shots with a number chip (11px mono 600 on `rgba(0,0,0,.55)`, radius 4).
  - Radius 4.
- **Take rows** (Voice, Music, Effects tabs, every view): the same tinted clips. In Theatre use the Theatre take tints in
  tokens.md §4. A dimmed take is at `.5`.
- **Cuts bin:**
  - Rows per tokens.md §1: the name 13px 600, meta 11.5px `#8b8d93`; the chosen row `#2a2f3c`.
  - The Made from card `#242529` with edge `#303136`, radius 8. Check it shows on a version with a source; the demo has
    none, so add a source to a demo version through the API for the screenshot.
- **Proportions:**
  - Cutting room: notes 368 wide and full height from below the top bar; bin 232; tool strip 52.
  - Theatre panels 20px in (that's T).
- **Status bar:** see the extras table.
- **Light theme:** white ground, `#f6f7f9` panels, `#e4e6ea` lines, the same blue and the same clip hues (lighter tints).

## Done means

1. A, then T, N and L, merged on desk-views.
2. Typecheck, vitest, the build and a full e2e green, after one fix wave if needed.
3. `measure.cjs` run against the merged build. Every remaining difference has a reason: a build feature with no mockup,
   no data, or Red's call.
4. Screenshots of each view in dark and light, and the package page updated with the new build so Red can wipe across
   it again.
