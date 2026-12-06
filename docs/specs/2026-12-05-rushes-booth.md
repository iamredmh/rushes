# Rushes §44: the Booth

Asked for by Red on 4 Dec 2026, and approved for building on 5 Dec 2026. Reworked on 6 Dec 2026 (v5) after his first go:
the controls moved under the script, one switch picks what Play runs, takes can be stopped, and the text is edited as one
block. The mockup is `docs/specs/2026-12-04-rushes-booth-mockup.html` (published as the "Rushes Booth" page).

## Why

Red wants to record his own voiceover against the cut, in Rushes, rather than only using ElevenLabs reads. Today he
records somewhere else, then lines the file up by hand. The Booth is a tab where he reads the film's script off a
prompter, watches the latest cut with no music or effects, and records takes that land in Voice already lined up with
the picture.

## Goals

- A **Booth** tab after Voice in Review, in all three views (Theatre, Cutting room, Tracks).
- It plays the film's cut silently, with the picture switchable on and off.
- Take after take, each starting exactly in step with the picture.
- It uses whatever microphone the Mac has: built in, USB, or an interface, picked in the browser.
- It shows the script on a prompter. Every control he needs while reading sits under the script, because his eyes are on
  it: back a section, play and pause, stop, next section, and record (Red, 6 Dec 2026).
- One switch says what Play runs: **With picture** (the picture and the script together, the script following the cut)
  or **Script only** (the script at his own pace, set with − and +, while the picture waits). There is never a second set
  of controls.
- He can drive it with the mouse: a click plays and pauses, and each scroll notch moves one line on screen (Red, 5 Dec 2026).
- He edits the text as one block, as in Elgato Camera Hub: a blank line starts a new section, and he skips between them.
- Each take is a voice read in a **Booth** round on Voice, made for the cut it was recorded against. He picks it in Voice
  or in the Booth's tray with Use, and plays it back from the tray, where its button also stops it.

## Non-goals

- No editing of the audio inside the Booth: no trimming or comping (later, see Later). Going back a section mid-take
  re-records that stretch (below), and that is all.
- No recording from guest share links: browsers only open a microphone on a secure address (later).
- No notes in the Booth. Notes on a take are written in Voice, where the take is a read like any other.
- No music, effects or guide read in the ears for now. The silent picture is what he asked for.

## The calls

From the first mockup (Red's "go ahead" on 5 Dec 2026 took its picks), as v5 changed them:

1. **Who sets the pace:** replaced in v5 by the With picture / Script only switch. − and + only show in Script only.
2. **Stopping on a line:** replaced in v5 by Pause (below), which waits with the picture and the mic together.
3. **In the ears:** nothing. A guide read in headphones is left for later.
4. **Which cut:** the cut showing in the Cut menu, which is the latest by default. Each take records the cut it was made
   for (`madeFor`).
5. **Who can record:** only whoever runs the desk, on localhost or the SSH tunnel.

From v5 (Red, 6 Dec 2026):

6. **Where edits to the prompter text go:** the Booth keeps its own copy for each film. The script in Plan stays as it is.
7. **Pausing mid-take with the picture on:** the picture and the mic pause together, and Play carries on in the same take,
   in step. Going back a section mid-take re-records that stretch of the same take.
8. **Script only takes:** Script only just records. It is how Red records most often. The take is a free read from 0:00,
   with no warning: a voiceover track he re-times against the picture later, or the picture against it.

## Layout (Red, 4 Dec 2026)

- The picture is on the left and the prompter on the right, half each to start. A divider between them moves from 30%
  to 70%: drag it, use the arrow keys while it's focused, or press [ and ]. A double-click puts it back to half. The
  split is remembered per project in this browser.
- The tracks sit in a small tray under the picture: a row with the clock, what's running, the picture switch and the
  mic, then a strip of numbered script sections, then the latest takes as lanes, all lined up with the cut.
- The prompter has a header (Prompter, "Section 2 of 6", the REC timer while recording, the pencil), the script with the
  section numbers in the margin, and the controls at its foot: back a section, play and pause, stop, next section, a gap,
  then record; under them the With picture / Script only switch and, in Script only, the pace.
- With the picture off, the tracks take the whole left side.
- **Theatre** runs the picture edge to edge on the left, and the prompter is a glass panel. **Cutting room** uses the
  graphite panels. **Tracks** gives the tray more height.
- Tucked away: the count-in and the microphone choice live in the mic menu next to the level meter. The picture switch
  is an icon in the tray's row (P).

## Driving the prompter

- **Play** (the button, Space, or a click on the script) runs what the switch says. **With picture:** the picture plays
  silently and each script section lights as the picture reaches its `start`, scrolling through to its `end`; starting
  on a section's start, the picture runs up from 2 s before it. **Script only:** the script rolls at
  `wordsPerSecond × pace` (pace 0.60 to 1.60, in steps of 0.05) and stops at the end of the script (a recording holds
  there until Stop, so a last word is never cut off); the picture stays where it is,
  dimmed, with "Script only · the picture waits".
- **Pause** (the same button, Space or a click) holds whatever is running: a read, a take being recorded, or a take
  playing back.
- **Stop** (the button or Esc) ends what's running, saving the take if recording, and goes back to where Play or Record
  was pressed, so pressing Play again is another run at the same bit.
- **← and →** (the buttons, or Page Up and Page Down) go back a section or on to the next. Past a fifth of a section, ←
  goes to its start first. With the picture rolling, a section start gets the 2 s run-up. The numbers in the margin jump
  to a section.
- **Scroll:** one notch moves one line on screen (the script's wrapped lines, measured in the page). Up goes back a line,
  down skips ahead; past a fifth of a line, the first notch up returns to its start. A trackpad's small steps add up to
  40 px a line, at most one line every 180 ms. **↑** and **↓** do the same.
- **The switch** can't change while recording or playing a take back. Changing it carries the place over: the script's
  position becomes the picture's time, or the words read.

## The text

- The prompter starts from the film's script: each script section is a section, with its direction shown small above it.
- **The pencil** (or E) opens the editor whenever no take is being recorded: a read or a take playing back stops
  first (Red, 6 Dec 2026, after E did nothing once a Script only read had reached the end). While recording, the pencil
  is greyed with "Stop recording to edit the text". It opens the editor as Camera Hub does it (Red, 6 Dec 2026, after the one-box editor didn't work
  for him): a box for each section, numbered, with a direction field and two buttons. **+** adds an empty section
  below and puts the cursor in it; **−** takes the section away. "+ Add a section" at the end adds one there (the only
  button when there's no script). Pasting a block with blank lines into a box splits it into sections where it lands.
  Shift+Return splits a section where the cursor is. To replace a section: + below it, paste, then − the old one.
- Every change is kept: Done, Esc, ⌘Return and the pencil all close the editor. "Use the film's script" refills the
  boxes with the script from Plan.
- The edited text is the Booth's own copy for that film, kept in this browser. Plan's script is never changed. When the
  text matches the film's script again, the copy is dropped. When the film's script changes after the copy was made,
  the header shows "Script changed in Plan", which opens the editor with the new script.
- Sections keep their place in the cut when their words match a section of the film's script (in order). New or changed
  sections share out the time between their neighbours by their words; with no room between, they borrow time from the
  end of the section before, so the order always holds.
- With no script at all, the prompter says so and the pencil starts one. Recording works without one.

## Keys

Shift+6 opens the Booth (the Review tab after Voice). Space plays and pauses. Return records or stops. Esc stops. ← and →
move a section, ↑ and ↓ a line. B switches With picture and Script only. E edits the text. P toggles the picture. − and =
set the pace. [ and ] move the divider. 1, 2 and 3 switch views as everywhere. In the Booth, [ and ] move the divider
rather than switching films, P toggles the picture rather than showing a toast, and ← and → move a section.

## Recording, and how it stays in step

- The microphone is opened with `getUserMedia({ audio: { deviceId, echoCancellation: false, noiseSuppression: false,
  autoGainControl: false, channelCount: 1 } })`. The list comes from `enumerateDevices` once access is given. The choice
  is remembered.
- An AudioWorklet copies the input samples to the page, and the take is saved as mono 24-bit WAV at the context's rate
  (48 kHz on a Mac).
- The microphone runs from before the count-in. The count-in (3 s, 2 s or off) is visual only.
- **With picture,** the picture is the clock. When the count-in ends, the cut plays from the start point, muted. The first frame shown
  (`requestVideoFrameCallback`'s `expectedDisplayTime`) is turned into the audio context's time. Sound made at that moment reaches the page an input latency later (`baseLatency` plus the track's
  reported `latency`), so the sample at the frame's time plus that latency is the take's start. Everything before it is
  trimmed.
- The saved file is padded with silence up to the start point, so it begins at 0:00 of the film and plays in step on
  the Timeline with no offset.
- **Pause and go back mid-take (with picture):** the take is made of stretches. Each one begins at the first frame shown
  after Play (or after a jump), and ends where the picture stood at Pause or the jump. On saving, each stretch is placed
  at its film time; a later stretch replaces an earlier one where they overlap, so going back a section re-records just
  that stretch. A stretch's run-up (before the section start it jumped to) is dropped, so it never cuts into the end of
  the section before.
- **Script only:** the take is the microphone alone, from the end of the count-in to Stop, with any pauses left out. It
  is saved as a free read from 0:00, not lined up with the picture.
- With the picture off, the cut still plays, hidden, so the clock is the same.
- **Bluetooth:** a microphone whose name says AirPods, Bluetooth, Beats or Hands-Free gets a warning that it adds about
  200 ms and sounds like a phone call.
- **Too loud:** a peak at full scale while recording gets a toast to turn the input down. Outside a take there is no
  toast, so it never covers the message that a take was saved.
- **No secure address:** a page that is not on a secure address shows why the Booth can't record, and how to fix it
  (open it on localhost or the tunnel).

## Saving a take

- `POST /api/booth/takes?video=<id>&version=<id>&from=<s>&line=<n>[&free=1]` with the WAV as the body (`audio/wav`), at
  most 256 MB. `line` is the section recording began on (0-based), left out from the top.
- The server checks the RIFF/WAVE header, writes `audio/voiceover/booth/<film>-take-<n>.wav` through a temp file and a
  rename (as `/api/grabs` does), and registers it as a voice read: lane "Booth", name "Take N", on that film,
  `madeFor` set to the version recorded against, and `meta` holding `from`, `line` (1-based) and a description such as
  "Recorded in the Booth from section 4, against v12". A free read (`free=1`) has `meta.free: 1` and `from: 0`, and says
  it was read with the script only.
- The reply is the lane and the variant, as `/api/variants` gives.

## Later

- Keeping the prompter text on the project, so it follows Red to another browser and agents can read it.
- Sending Booth edits back to the film's script, for approval in Plan.
- Building one read from the best line of each take.
- Recording from a guest link, once share links are on https.
- A clap test for unusual microphone setups.
- A guide read in headphones.
