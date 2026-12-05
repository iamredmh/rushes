# Desk views, round 3: what the mockups had that the build didn't

Red marked the gap page on 4 Dec 2026 (https://claude.ai/artifact/VVJLjuzcewdeuAf8SkdMXn, source
`~/Developer/rushes-site/docs/research/desk-views-gaps/index.html`, crops of mockup vs build in its `img/`). The three
mockups the gaps come from:

- `~/Developer/rushes-site/docs/research/desk-looks/index.html` (looks C Cutting room and D Theatre)
- `~/Developer/rushes-site/docs/research/desk-views/index.html` (the three-views prototype: tool strip, notes, bin, dock)
- `~/Developer/rushes-site/docs/research/desk-views-tabs/index.html` (round 2)

Read the mockup for the look; the desk's own CSS tokens and components win where they differ.

## Red's decisions (4 Dec 2026)

- **Dropped:** the inspector and volume keyframes in Tracks. Don't build them.
- **Point, redefined:** a pin is a mark on one note, like a box. Clicking a note card highlights it, moves the playhead to
  the note's time and shows that note's mark (box, pin or drawing) on the picture. Only the selected note's mark is ever
  drawn; Red often leaves 20 notes on a cut and 20 marks at once makes no sense. Today a selected note already shows its
  box alone (`web/src/ui/Picture.tsx` `shownBox`); keep that rule for every kind of mark.
- **The Theatre dock is slim; the sound tabs keep their detail.** Thin coloured lines with a legend and Open tracks in the
  dock; Voice, Music and Effects keep the waveforms.
- **Proxies stays in the tool strip** (the lightning button under the tools, as today). The mockups left it out; that was
  the mockups' gap, not a change.
- **Mark numbers:** `markNumbers()` in `web/src/desk.ts` (already on desk-views, tested) numbers a cut's marked notes in
  time order. The card's label ("Box 1", "Pin 2", "Drawing 3") and the number on the picture both use it.
- Talk (voice notes) is for later; the key map is settled (Task V) but builders D-T add no keys: Task V does them all.

## Rules for every task

Same as round 2 (`docs/plans/2026-12-04-desk-views-round-2.md`, "Rules for every task"): never drop a feature that
exists; don't invent data (where the mockup shows something the data can't back, leave it out and list it in your
report); house style (icons with `data-tip`, little text, sentence case, plain words, code comments citing "Red, 4 Dec
2026" for his decisions); typecheck, vitest and build green; e2e for every behaviour you add, run only the specs you
touch, never two e2e runs at once in one worktree; commits with author and committer
`iamredmh <17407420+iamredmh@users.noreply.github.com>` ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
never push. Screenshots at 1440x900 of each changed state, from the demo project
(`node dist/cli/index.js demo <dir> --no-browser`, then `serve <dir> --port <your port>`), saved to the folder in your
brief. Stop your server when done.

Several tasks run at once in their own worktrees and get merged afterwards, so: keep changes inside your area, append new
CSS in its own block with a comment naming the task, and don't reformat or move code you don't need to change.

## Task D: Draw and Point (branch desk-draw)

1. **Draw:** a pen tool in the tool strip (icon `pen`, tip "Draw on the picture"), and the pen button in the note field
   becomes Draw (today it turns on Box; Box keeps its own tool). Drag on the picture to draw freehand strokes; several
   strokes make one drawing; the drawing waits on the note being written, as a box does today, then saves with it. One
   colour (the desk's mark colour), a fixed width that reads at any size.
2. **Store it:** a `drawing` field on a note: `{ strokes: [[x, y], ...][] }` in 0-1 picture coordinates, simplified so a
   stroke stays small, on cut (picture-stage) notes. A note has at most one of box, pin or drawing. Validate in
   `src/core/schema.ts` like `box`. Everything that reads notes for the agent (the MCP tools, the batch prompt, the marked
   frame of §42.2) must carry it: the agent gets the marked frame with the drawing on it, as it does a box.
3. **Point:** a pin tool (icon `pin`, as the Visuals pin), one click drops a pin on the picture for the note being written.
   Today the schema allows a pin only on visuals and storyboard notes; allow it on picture notes too, and give it a marked
   frame like a box.
4. **Showing marks:** only the selected note's mark is drawn, numbered with `markNumbers()`. Clicking a note card selects it,
   moves the playhead to its time (check whether it does today; make it so) and shows its mark. The see-through panels
   in Theatre (`views.tsx`) apply to Draw and Point as they do to Box.
5. Tools go back to Select after one mark, as Box does. Keys: leave Draw and Point without keys for now (the key map is
   still with Red); give them tooltips without a key.

## Task N: the notes panel (branch desk-notes)

1. **Groups:** headings in the notes list, as the mockup's `To send · 2 / To check · 1 / Done · 2`. Use the note states the
   desk already has (`src/core/noteState.ts`, `NOTE_STATE_LABEL`); if the data has a fourth state the mockup didn't show
   (sent and waiting on the agent), give it its own heading rather than hiding those notes. The filter menu stays and
   filters inside the groups. Empty groups don't show.
2. **Cards:** who wrote it (an initial in a circle, then "You", the guest's name, or the agent), the time, what the mark is
   ("Box 1", "Pin 2", "Drawing 3" from `markNumbers()`; Task D adds pin and drawing data, so read them defensively), and a
   chip where the data backs one: "Fixed in vN" (exists), "Kept · vN" on a kept fix. "New" only if the desk has data for
   what's new to you; if not, leave it out and say so.
3. **Picks tab:** beside Notes and Activity, a tab listing what this cut uses: each sound lane's take in use (as the Assets
   takes rows do), with Open in Voice / Music / Effects. Data from the picks the desk already loads.
4. **Edge tab:** when the notes panel is folded (today `\` hides it), a slim tab stays on the window's right edge with the
   notes count; clicking it opens the panel. In every view.
5. **Undo:** an Undo button at the foot of the tool strip and Cmd/Ctrl+Z undo the last change you made to notes in this
   session: a note added (removes it), edited (puts the text back), deleted (brings it back), marked done or kept or sent
   back (reverses it). Only what the server can reverse; list anything it can't. Tooltip says what it will undo.

## Task B: Cuts bin, title bar and the data behind them (branch desk-bin)

1. **Cuts bin** in Cutting room: a docked column between the tool strip and the picture (the mockup's look C left column,
   about 232 px), shown or hidden with a top-bar button (folder icon, tip "Cuts"), remembered per project. Each cut: a
   thumbnail (the posters Assets already shows), its name, when it was made, and where it stands (the Assets status
   chips: "N to check", Final, Locked, approved). Clicking a cut opens it. Under the cuts, the selected cut's **Made
   from** box, then **Sound**: each lane's take in use ("Voice · Read 3 · Eliza").
2. **Made from data:** add optional `source` (`{ file?: string, commit?: string }`) to a version in `src/core/schema.ts`,
   recorded by `rushes_add_version` and the CLI when the agent passes it (tool description says what it's for), shown in
   the bin and on Assets cut cards. The version's own note is the agent's summary line. Older versions have none: show
   nothing rather than a placeholder.
3. **Approved by:** if the desk records who approved a cut (a guest on a share link, or the user marking Final), show
   their name; if not, add the smallest record that does, in the same style as `guest` on notes, or leave it out and say
   why.
4. **Brief:** an approved brief shows its version and the day it was approved (round 2 left these out for want of data).
   Record `approvedAt` when a brief is approved, if it isn't already.
5. **Title bar over the picture** in Cutting room: the cut's name and Preview / Final on the left, `16:9 · 30 fps` on the
   right (from the status bar's data; the status bar keeps them too). A Fit menu only if the player has zoom levels; if
   not, leave it out.

## Task T: the timeline's look (branch desk-dock)

1. **Theatre dock:** thin coloured lines per sound (Voice, Music, Effects, in their track colours) with a legend under them
   and an Open tracks button that brings up today's full rows in the dock (and Close tracks to go back), remembered per
   project. Shot thumbnails run along the top of the dock. A soft dark shade at the top and bottom of the picture in
   Theatre so the glass panels read. The sound tabs in Theatre are unchanged.
2. **Shot thumbnails** on the Picture row (every view): a frame from each shot, the shot number over it, and "N shots" by
   the row's name. Frames come from the server (ffmpeg, cached under `.rushes/`, as grabs are); with no ffmpeg, today's
   numbered blocks.
3. **Playhead:** red with a pointed head in Cutting room and Tracks (mockup `.ph`), white in Theatre as now.
4. **Previous / next note:** the buttons either side of Play jump to the previous or next note on this cut (tips
   "Previous note" / "Next note"). The arrow keys keep stepping frames.

## Task V: views and the small touches (desk-views, after D, N, B and T are merged)

- H hides the panels in every view, not only Theatre.
- The view's name shows for a moment when you switch views, and a short hint when you pick a tool.
- Notes start closed in Tracks; each view remembers its own panels (notes open or folded, the bin, the small picture,
  Open tracks).
- Panels glide into place between views instead of fading (respect reduced motion).
- **The key map (Red picked the mockup's keys, 4 Dec 2026):** 1 / 2 / 3 switch to Theatre / Cutting room / Tracks; `
  goes back and forth; H hides panels; N folds the notes; B shows the bin (Cutting room; elsewhere a toast says where it
  lives); P shows the small picture (Tracks; elsewhere a toast); V Select; Esc as the mockup. What moves: the tabs
  (Plan, timeline, sounds, Visuals, Assets) go from 1-8 to Shift+1-8; the Note tool from N to M (a marker, as in
  Premiere); Box from B to R; Proxies from P to Shift+P. New: D Draw, T Point (a thumbtack). The keys sheet (?), every
  tooltip, the docs and the e2e that press the old keys follow. Space, arrows, A, K, X, F, =/-, I/O and G stay.
- Talk (voice notes): Red said later (4 Dec 2026). Not in round 3.
