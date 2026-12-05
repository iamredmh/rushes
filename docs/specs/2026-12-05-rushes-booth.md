# Rushes §44: the Booth

Asked for by Red on 4 Dec 2026, and approved for building on 5 Dec 2026. The mockup is
`docs/specs/2026-12-04-rushes-booth-mockup.html` (published as the "Rushes Booth" page).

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
- It shows the script on a prompter that either follows the cut or goes at his own pace, which he sets with − and +.
- He can drive it with the mouse: a click pauses the script, and each scroll notch moves one line (Red, 5 Dec 2026).
- Each take is a voice read in a **Booth** round on Voice, made for the cut it was recorded against. He picks it in Voice
  or in the Booth's tray with Use.

## Non-goals

- No editing inside the Booth: no trimming, comping or pick-up punch-ins (later, see Later).
- No recording from guest share links: browsers only open a microphone on a secure address (later).
- No notes in the Booth. Notes on a take are written in Voice, where the take is a read like any other.
- No music, effects or guide read in the ears for now. The silent picture is what he asked for.

## The five calls (Red's "go ahead" on 5 Dec 2026 took the mockup's picks)

1. **Who sets the pace:** start on Follow the cut; switch to My pace at any time. − and + only show in My pace.
2. **Stopping on a line:** a click (or Space) pauses the script, and the picture and the recording carry on. The extra is
   trimmed later. Redo line (L) jumps the picture back 2 s before the line when rehearsing. During a take it moves only
   the script back to the line's start: seeking the picture would put the recording out of step with it.
3. **In the ears:** nothing. A guide read in headphones is left for later.
4. **Which cut:** the cut showing in the Cut menu, which is the latest by default. Each take records the cut it was made
   for (`madeFor`).
5. **Who can record:** only whoever runs the desk, on localhost or the SSH tunnel.

## Layout (Red, 4 Dec 2026)

- The picture is on the left and the prompter on the right, half each to start. A divider between them moves from 30%
  to 70%: drag it, use the arrow keys while it's focused, or press [ and ]. A double-click puts it back to half. The
  split is remembered per project in this browser.
- The tracks sit in a small tray under the picture: the transport, then a strip of numbered script lines, then the
  latest takes as lanes, all lined up with the cut.
- With the picture off, the tracks take the whole left side.
- **Theatre** runs the picture edge to edge on the left, and the prompter is a glass panel. **Cutting room** uses the
  graphite panels. **Tracks** gives the tray more height.
- Tucked away: the count-in and the microphone choice live in the mic menu next to the level meter. Rehearse and Redo
  line are icon buttons. Pause has no button. The picture switch is a top-bar toggle (P).

## Driving the prompter

- **Follow the cut:** each script section lights as the picture reaches its `start`, and scrolls through to its `end`.
- **My pace:** the script rolls at `wordsPerSecond × pace` (pace 0.60 to 1.60, in steps of 0.05).
- **Click** on the script, or **Space**, pauses it; a second click carries on. While following the cut, a click hands
  the pace to you from the spot the script has reached, and pauses.
- **Scroll:** one notch moves one line. Up goes back a line, down skips ahead. Partway into a line (past 20% of its
  words), the first notch up returns to the start of that line. A trackpad's small steps add up to 40 px a line, at most
  one line every 180 ms. **↑** and **↓** do the same. While following the cut, a scroll hands the pace to you.
- **Before recording,** a scroll picks the line to start from, as a click on a numbered line in the tray does. Recording
  from a line starts 2 s before it.

## Keys

Shift+6 opens the Booth (the Review tab after Voice). Return records or stops. Space pauses and carries on. P toggles the picture. L redoes the line. − and = set the pace. [
and ] move the divider. ↑ and ↓ move a line. Esc stops and keeps the take. 1, 2 and 3 switch views as everywhere. In the
Booth, [ and ] move the divider rather than switching films, and P toggles the picture rather than showing a toast.

## Recording, and how it stays in step

- The microphone is opened with `getUserMedia({ audio: { deviceId, echoCancellation: false, noiseSuppression: false,
  autoGainControl: false, channelCount: 1 } })`. The list comes from `enumerateDevices` once access is given. The choice
  is remembered.
- An AudioWorklet copies the input samples to the page, and the take is saved as mono 24-bit WAV at the context's rate
  (48 kHz on a Mac).
- The microphone runs from before the count-in. The count-in (3 s, 2 s or off) is visual only.
- The picture is the clock. When the count-in ends, the cut plays from the start point, muted. The first frame shown
  (`requestVideoFrameCallback`'s `expectedDisplayTime`) is turned into the audio context's time. Sound made at that moment reaches the page an input latency later (`baseLatency` plus the track's
  reported `latency`), so the sample at the frame's time plus that latency is the take's start. Everything before it is
  trimmed.
- The saved file is padded with silence up to the start point, so it begins at 0:00 of the film and plays in step on
  the Timeline with no offset.
- With the picture off, the cut still plays, hidden, so the clock is the same.
- **Bluetooth:** a microphone whose name says AirPods, Bluetooth, Beats or Hands-Free gets a warning that it adds about
  200 ms and sounds like a phone call.
- **Too loud:** a peak at full scale gets a toast to turn the input down.
- **No secure address:** a page that is not on a secure address shows why the Booth can't record, and how to fix it
  (open it on localhost or the tunnel).

## Saving a take

- `POST /api/booth/takes?video=<id>&version=<id>&from=<s>&line=<n>` with the WAV as the body (`audio/wav`), at most
  256 MB.
- The server checks the RIFF/WAVE header, writes `audio/voiceover/booth/<film>-take-<n>.wav` through a temp file and a
  rename (as `/api/grabs` does), and registers it as a voice read: lane "Booth", name "Take N", on that film,
  `madeFor` set to the version recorded against, and `meta` holding `from`, `line` and a description such as "Booth take
  from line 4, against v12".
- The reply is the lane and the variant, as `/api/variants` gives.

## Later

- Pick-ups that drop one re-read line into a take.
- Building one read from the best line of each take.
- Recording from a guest link, once share links are on https.
- A clap test for unusual microphone setups.
- A guide read in headphones.
