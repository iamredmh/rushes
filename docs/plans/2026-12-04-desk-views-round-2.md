# Desk views, round 2: Review tabs per view, Plan and Assets

Red approved this on 4 Dec 2026 after reviewing the mockup, https://claude.ai/artifact/6DbMdt3bypXX34SxWdSjqx.
The mockup's source is `~/Developer/rushes-site/docs/research/desk-views-tabs/index.html`: plain HTML and JS, with the
desk drawn at 1440x900. Read it for the look and behaviour. Each pane is an absolutely placed `.el`, and `layout()`
places them. The CSS for each part is in the page's `<style>`. The CAP map has the one-line caption for each state.
Screenshots of today's real desk are in `img/today-*.jpg` beside it.

Already built on this branch (commit 96f5dc4):

- the three views, Theatre / Cutting room / Tracks (`web/src/ui/desk/views.tsx`)
- the Shift 1-3 and ` keys
- H hides Theatre's panels
- see-through panels in Theatre
- Balance and the loudness readout in Cutting room only

Rules for every task:

- **Never drop a feature that exists.** This includes Talk, Snapshot, the tool strip, notes grouping, Send to AI,
  formats, variants, Found, proxies and Live. Move things; don't remove them.
- **Don't invent data.** Where the mockup shows something the project data can't back (for example per-line script
  approval, a rule's source note, an on/off switch on a rule), leave it out and list it in your report. Don't add
  server or data-model changes unless the task says so.
- **The house style:**
  - icons with hover names (`data-tip`), as little text as possible, sentence case
  - plain words, which the desk's own copy already uses
  - code comments that cite "Red, 4 Dec 2026" where a decision came from him
- **Tests:** keep `npm run typecheck`, `npx vitest run` and `npm run build` green. Run the e2e specs your area touches
  with `npx playwright test <files>`, and add or update e2e for each behaviour you add. The e2e suite builds `dist`
  first, so never run two e2e runs at once in one worktree.
- **Commits:** commit on your branch with author and committer `iamredmh <17407420+iamredmh@users.noreply.github.com>`.
  End each message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.
- **Screenshots:** before you report, save screenshots at 1440x900 of each changed state to the folder named in your
  brief, taken from the demo project (`node dist/cli/index.js demo <dir>`, then `serve`).

## Task R1: Review tabs in Theatre, and where the note field sits (branch desk-views)

1. **Theatre's Review tabs open on hover.**
   - In Theatre the tab row stays hidden, as now.
   - Hovering or focusing Review in the top bar opens a small flyout under it with Timeline, Voice, Music and Effects.
     Each keeps its count, "N new" and open-notes dot, as in `ReviewTabs`.
   - The Review button names the tab you're on when it isn't the Timeline ("Review · Voice").
   - Clicking Review while you're in Review toggles the flyout. Escape closes it, and picking a tab closes it.
   - Use the keyboard and ARIA patterns of the existing menus (`useMenu`).
   - Cutting room and Tracks keep the tab row along the top and get no flyout.
2. **The note field.**
   - Cutting room already has the composer at the foot of the notes panel, above Send to AI / Send. Keep it there.
   - In Theatre the composer moves into the floating dock, above the tracks. It is one field, "Note at 0:12.40…",
     with the Talk (mic) and Draw (pen) buttons. Look at the mockup's `.nfield` in Theatre.
   - What a note is attached to (this frame, a range, a box) must still work from the dock, as it does from the panel.
     The format switch (This format / All formats) must too.
   - In Tracks the composer sits at the foot of the notes when the notes are open. If the notes are closed (in any
     view where they can be), the composer goes to the dock, so there is always somewhere to write.

## Task R2: Sound tabs per view (branch desk-views, after R1)

Voice, Music and Effects in each view. The mockup's `renderTakes()` and the `voice-*` / `music-*` / `fx-*` captions
describe them.

- **Theatre:** the takes float in the dock over the full picture. Each take is a row with its choose control, Use or
  In use, and its clips (dimmed when the take isn't in use). Above the rows is the ruler with the playhead; below them
  is the picture strip. The note field sits above the takes, as on the Timeline tab.
- **Cutting room:**
  - The picture stays in its box, the same size and place as on the Timeline tab, so it doesn't jump when you change
    tab. Red's open question was settled this way, as the mockup recommended.
  - The takes go below the picture, where the timeline is on the Timeline tab.
  - Blind and the loudness readout sit in the transport, in Cutting room only.
- **Tracks:** today's sound tab, unchanged (the takes get the height).
- Keep everything today's sound tabs do: Use, Blind, the loudness readout, the takes' details, the Films button and
  notes on a take. The note field says "Note on <take> at <time>…" on a sound tab.

## Task P: Plan (branch desk-plan, own worktree, in parallel)

The mockup's `renderTabs()` (plan branch), `renderPlan()`, `.step`, `.doc`, `.ln`, `.empty` and `.rule` CSS, and the
`plan-*` captions describe it.

1. **Steps, not locks.**
   - Brief, Script and Storyboard show in the row as numbered steps, with an arrow between each, and each says where
     it stands: Approved (with a tick in place of the number), "N of M approved" or Draft, or "After the script".
   - No lock icon on a page you can open. A page that really can't open yet says so in its note.
2. **House rules out of the row.** It becomes its own button at the right end of the row, with the count of rules. It
   opens full width, without the notes panel, because it applies to every film and has no notes of its own.
3. **Script reads like a script.**
   - One centred column, about 760 px wide.
   - Each line: its number and time at the left, the words, and its approve control at the right.
   - A direction shows under a line only when it has one. Otherwise "+ Direction" appears when you hover the line.
   - The header shows the version menu, progress ("N of M approved") and Approve all, where the data supports them.
4. **An empty page asks once.**
   - An empty Brief or Storyboard shows a short line on what the page is for and where things stand ("Best after the
     script…").
   - It has one button that asks the agent for it, using the existing ask action.
   - The agent prompt that today shows in a code box sits behind "See the prompt", with Copy.
5. An approved Brief reads as a document (headed sections, the version and the day it was approved). Keep the editing
   it has today.

## Task A: Assets (branch desk-assets, own worktree, in parallel)

The mockup's `renderAssets()`, the `.aside`, `.card`, `.hov`, `.menu` and `.arow` CSS, and the `assets` caption
describe it.

1. **The sidebar docks to the left edge**, full height, like the Cuts bin, rather than sitting in a floating box. The
   folders and their counts stay, and Project folder goes at the foot.
2. **Cuts say where they came from and where they stand.**
   - Each cut card shows what it was made from (the version's source or note, if the data has it).
   - It shows a status chip where the data backs one: notes to check on it, approved.
3. **One action; the rest on hover.**
   - Open in Review is the one button. It shows on hover or focus over the thumbnail, and it opens that cut in Review.
   - The other actions (Download, Save as…, Show in Finder, Copy path, Open) move from the row of icons into a ⋯ menu
     beside it.
   - Every action stays reachable by keyboard.
4. **Takes say which one is in use.** Voiceover, Music and Sound effects rows show "In use" on the take the cut uses.
   On hover they show "Open in Voice / Music / Effects", which opens that tab in Review.
5. Leave alone: the Found folder, Exports, search, sort, the preview panel, proxies and the lightbox.
