# Rushes §47: References

Asked for by Red on 6 Dec 2026, after we looked at Scarlet's Learn (github.com/Forward-Future/scarlet, MIT). Red: "we use
that a lot of the time. For Claude: hey, this is a reference." He wants references uploaded into Rushes, in the planning
section, as their own page under Plan. The mockup is `docs/specs/2026-12-06-rushes-brand-refs-mockup.html`, published as the "Rushes brand mockup" page (https://claude.ai/artifact/B6N5DPhD7UUQUYyHzp2pKQ) (page
"References").

## Why

Most films start from a reference: another company's launch film, a creator's explainer short, an earlier film of the
user's own. Today the reference is a file in a chat or a path in a brief, the agent's reading of it is lost when the conversation ends,
and nobody can point at the exact moment they mean. A References page keeps them with the film, lets Red mark the
moments he likes, keeps the agent's study of each one, and lets him play the reference beside the cut.

## Goals

- **Plan › References**, between Storyboard and House rules: Brief · Script · Storyboard · References · House rules.
- Drop in a video, an image or a still sequence. Paste a link and Rushes keeps it, with the file when there is one.
- **Pins**: mark moments on a reference, with a word or two, as notes are marked on a cut ("this whip", "end card holds
  here"). The pins are what Red likes, and the agent gets them.
- **Measured by Rushes**: the things a computer can measure, done locally with the ffmpeg Rushes already has: length,
  shape, cuts per minute, average and shortest shot, loudness, a strip of one frame per shot.
- **The agent's study**: the agent writes a breakdown into the page (pace, type, motion, colour and light, sound, end
  card, what to take, what not to copy). It stays with the film for every later conversation.
- **Beside the cut**: in Review, play a reference next to the film's cut.
- **Save as style**: turn what the study found into a style in the project's brand pack (§46), through the agent's
  save offer, kept by the user.

## Non-goals

- Downloading from X, YouTube or Instagram inside Rushes. A link is kept; the file comes from a drop, or from the agent
  if it can fetch it on that computer (it adds it with `rushes_add_reference`).
- Using reference footage in the film. References are for study only; the desk says so once on the page.
- Rushes judging how close the cut is to the reference by itself (later, on request, through the agent).

## §47.1 On disk

- `.rushes/references.json` (`ReferencesFileSchema`, a store file like the others, so the desk hears of every change) and
  the files in `.rushes/references/<id>.<ext>`, with one JPEG a shot in `.rushes/references/<id>-shots/`.

```json
{ "schema": 1, "rev": 4, "refs": [
  { "id": "ref_8k2m", "title": "Launch film", "kind": "video", "file": ".rushes/references/ref_8k2m.mp4",
    "link": "https://x.com/…", "films": [], "addedBy": "user", "addedAt": "…",
    "measured": { "duration": 62.4, "width": 1920, "height": 1080, "cutsPerMin": 31, "avgShot": 1.9,
                  "shortestShot": 0.4, "lufs": -14.2, "shots": [0, 1.6, 3.1] },
    "pins": [{ "id": "p_1", "t": 12.4, "text": "the whip into the UI", "by": "user" }],
    "study": { "by": "agent", "at": "…", "sections": [{ "head": "Pace", "body": "…" }] } }
] }
```

- `films`: empty means every film in the project; otherwise the films it's for (§31). The page shows the selected
  film's references and the project-wide ones.
- Files are copied in, never linked (like Live mirrors, §42: no symlinks out of the project).
- At most 50 references a project and 2 GB of reference files; over that the drop says so.

## §47.2 The page

- **Left column**: reference cards (poster frame, title, length, "Studied" or "Not studied yet", a link chip when it has
  one) and a drop zone at the foot: "Drop a video or image, or paste a link".
- **Main area**, for the selected reference:
  - Its player, at its own shape, with the pins band under the ruler. `M` adds a pin at the playhead (the same key as a
    note on a cut); each pin is a word or two, edited in place, removed with ⌫.
  - **Measured**: one row of figures (62.4 s · 16:9 · 31 cuts a minute · 1.9 s average shot · −14.2 LUFS) and the shot
    strip, one frame per shot, each clickable to jump there.
  - **Study**: the agent's sections, or **Ask the agent to study it** when there's none. A study names the pins it used.
    **Study again** replaces it; the old one goes to the reference's history.
  - Actions: **Compare with the cut**, **Save as style…** (only when the project uses a brand pack), ⋯ (Rename, Films,
    Show in Finder, Remove).
- The tab gets a dot while a study is being written. Key `4` opens it when Plan is showing.
  - "Being written" starts when the agent reads the reference with `study` (its id), which the study prompt asks for.
    The card says "Being studied…", the Study area says the agent is writing one, and it offers no second request.
  - It ends when the study is written, when the desk's own agent turn it came in ends without one, or after 15 minutes
    (an agent outside the desk that stopped leaves no other sign).

## §47.3 Measuring

- On drop: ffprobe for length and shape; ffmpeg scene detection (`select='gt(scene,0.3)'`, threshold tuned on the test
  set) for shot changes; the loudness tool Rushes already uses for the Mix (`src/server/loudness.ts`) for LUFS; thumbnails
  as Assets makes them (`src/server/thumbs.ts`).
- Runs in the background with a status chip on the card ("Measuring… 40%"). Images skip everything but shape.
- Figures are labelled "measured" so nobody mistakes them for the agent's opinion.

## §47.4 What the agent gets

- **Send** and Plan requests for a film with references: one line after the brand block (§46.4): "References for this
  film: Launch film (3 pins), Explainer short (studied). Read them with rushes_get_references before changing pace,
  type or motion."
- **`rushes_get_references`**: each reference with its absolute file path, link, measured figures, shot times, pins and
  study, plus a folder of one JPEG per shot (made on first ask, kept in the cache) so an agent without video input can
  still look.
- **`rushes_study_reference { id, sections }`**: writes the study. The agent's own; the user can edit any section.
- **`rushes_add_reference { path | url, title, films? }`**: the agent adds one it fetched or was given. Shows on the page
  with "Added by Claude".
- **Ask the agent to study it** sends a Plan request (`/api/agent/ask`) naming the reference and its pins, asking for the
  sections in §47.5.

## §47.5 The study's sections

Pace · Type · Motion · Colour and light · Sound · End card · What to take · What not to copy.
"What to take" is written as instructions the agent can follow on this film. "What not to copy" covers anything that
would make the film a copy (their characters, their exact layouts, their music).

## §47.6 Beside the cut

- In Review (all three views), the transport's ⋯ has **Show a reference**: pick one; it plays in a panel beside the
  picture (Theatre: right half; Cutting room: the source monitor; Tracks: a floating panel).
- Locked to the cut's playhead from a starting point the user sets ("line up here"), or free. Muted by default; a speaker
  button gives it the sound.
- A note left while it's showing records which reference and time were beside it, so the agent sees "compare with
  Launch film at 0:12".

## §47.7 Save as style

- **Save as style…** asks the agent to turn the study into parts of the project's style (§46.2): motion rules, caption
  settings, sound levels, a lower third or end card if it builds one. Each part comes back as a save offer (§46.4),
  kept or declined one by one on the desk. Nothing changes the pack without a Keep.

## §47.8 Routes and tools

- `GET /api/references?video=<film>`, `POST /api/references` (a link, or a file the desk is about to send: its name and
  size), `POST /api/references/:id/bytes` (the file in 8 MB pieces, base64 in JSON, so every write stays JSON),
  `POST /api/references/add-file` (the agent's file by path), `PATCH /api/references/:id`,
  `DELETE /api/references/:id`, pins under `/api/references/:id/pins`.
- MCP: `rushes_get_references`, `rushes_study_reference`, `rushes_add_reference`.
- CLI: `rushes refs [list|add <file|url>]`.

## §47.9 Tests

- Unit: schema (paths stay inside `.rushes/references`), film scoping, limits, prompt line.
- Measuring: fixtures with known cut counts (a 10-shot test clip gives 10 ± 1), an image, a silent clip.
- e2e: drop a file, pins with `M` and ⌫, a study arriving from a fake agent, Compare with the cut in Theatre, Save as
  style producing offers. Send is never pressed in the browser tests.

## §47.10 Order of work

1. The page, drops, pins, measuring.
2. `rushes_get_references` and the prompt line; Ask the agent to study it.
3. Beside the cut.
4. Save as style (needs §46 step 4).
