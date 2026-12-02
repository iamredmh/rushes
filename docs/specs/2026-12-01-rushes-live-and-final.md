# Rushes §42: fresh conversations, marked frames, Live preview, Preview and Final

Approved by Red on 1 Dec 2026 (design page: Rushes Live and Final), with one note: controls stay small and sit in the
bars and menus that are already there; anything automatic is quiet, its manual control tucked in a menu.

## §42.1 Fresh conversations

- The runner records the agent's `usage_update` reports (`used`, `size`) and counts Sends per conversation, kept on
  `agent.json`'s `session` (`sends`, `used`, `size`).
- A Send starts a fresh conversation when the kept one is at least 40% full, or (no size reported, e.g. Codex) has had
  12 Sends. A kept conversation already past the line isn't loaded at all. Activity: "Started a fresh conversation (the
  last one was 45% full)".
- A fresh conversation that replaced one opens with "Where things stand": each film in play with its latest cut and
  label, its lock and picks, then the last 10 Activity lines, then the batch as usual (house rules first, recent changes
  last).
- The agent menu's **Start a fresh conversation** shows how full the conversation is ("38% full", or "9 sends"). It
  goes through the runner, so the adapter goes too, and is refused (409) while a run is on.

## §42.2 Marked frames

- Every Picture note at a point (or a range: its in-point) on a cut gets `markedFrame`: the frame from the original
  (ffmpeg, the cut's own frame count), with its box drawn in orange (#ff8a3d, 3 px at 1080p). Saved after the note, never
  failing it, in `.rushes/frames/<note>.png` (git-ignored; not in Assets, not on the card). A note with the user's own
  grab is left alone; a box redrawn or a note moved gets its frame again.
- `GET /api/batches/:id` gives it as a full path; the Picture prompt and `rushes_get_batch` tell the agent to look first.

## §42.3 Live preview

- `video.live = { page, at, label }`, set by the agent with `rushes_set_live` (`POST /api/videos/:video/live`; DELETE
  clears). The page must be an HTML file in the project.
- `/live/:video/*` serves that page's folder, read-only: `Content-Security-Policy: sandbox allow-scripts` (an opaque
  origin: no desk API, no storage), `Access-Control-Allow-Origin: null` for its own font and module loads, links out
  of the folder not followed. The page gets a bridge that seeks `window.rushesSeek(t)`, else `window.__player.seek(t)` (the HyperFrames runtime in
  a bundled page). Nothing else is guessed (0.23.2: `__hf.seek` is not a function and raw GSAP timelines draw the wrong
  picture, since clips are shown and hidden by the runtime); a page with neither reports it can't be moved to a time. The guard's cross-site rule lets GETs under /live through; nothing else.
- Picture: (0.24.0: the toggle is gone, see §43.1; Live now comes on and falls back by itself.) A **Live** toggle in the tool strip under Proxies, on the newest cut only. On by itself while `live.at` is
  newer than that cut, off once a newer cut lands. The page is laid out at the cut's size and scaled onto the picture,
  under the overlay; the `<video>` stays the clock, so play, scrub, frame steps, notes, boxes and sound work as before.
  The corner timecode says "Live preview". The button's tip says "Live is on" or "Live is off", what is on screen and what a click does, and each switch shows a small "Live preview on / off" message (0.23.2: Red could not tell what the blue state meant). Grab is refused on Live (it would grab the render).
- Notes made on Live carry `live: true`. When the next cut lands, the unsent ones move to it and get their marked frame.

## §42.4 Preview and Final

- `version.final = { at, checks: [{ name, ok, detail }], delivery: { url, file } }`, set only by
  `rushes_add_version` with `final`. Final when every check passed; a failed check keeps it a preview.
- The Cut button carries a small tag, Preview or Final; the Cut list tags finals; its detail lists the checks and a
  Delivered link.
- **Final render** in the Cut menu, under Lock picture: locks the cut on screen (unless the film is already locked) and
  files the final job through `/api/agent/ask` (copied when Send to AI is off). The job: render fresh at full quality,
  mix the picks at the user's levels to about -16 LUFS / -1 dB, the checks, an H.264 BT.709 AAC file named
  "<film> vN - 1080p.mp4", delivered where the house rules say finals go (exports/ when they say nothing), registered
  with `final`.

## Outside Rushes

- `tools/html-render/render.mjs` in Video Production renders any page with a seek hook across several browsers.
  Measured on ChatT film 3: 1 browser at 2x 0.84 fps; 4 at 2x 1.39 fps; 4 at 1x 8.76 fps. RULE 171: review renders at
  1x in parallel, with a Live preview first; 2x only for Final render.
