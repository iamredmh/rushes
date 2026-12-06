# Rushes §46: Brand packs, styles and kits

Asked for by Red on 6 Dec 2026, after we looked at Scarlet's Styles and Kits (github.com/Forward-Future/scarlet, MIT).
Red's calls: one brand pack per brand the user works with or represents, added by the user (Rushes ships with none and
names no brand anywhere); a project loads only its own brand, never all of them; shown visually, under Assets rather
than House rules; kits without LUTs or anything for grading, because Rushes makes and reviews video, it doesn't grade it. The mockup is
`docs/specs/2026-12-06-rushes-brand-refs-mockup.html`, published as the "Rushes brand mockup" page (https://claude.ai/artifact/B6N5DPhD7UUQUYyHzp2pKQ) (page "Brand").

## Why

Every demo video for one brand should use the same lower third, the same end card and the same sound effects at the
same levels. Today that lives in the user's own folders (brand guidelines, logos, fonts) and in house rules written one
line at a time, and the agent has to be told where to look on every project. A brand pack puts it in one place the desk can
show and the agent can read, and a project says which one it uses.

## Goals

- A **brand pack** per brand the user adds (none come with Rushes), kept on the user's computer, outside every project: colours, type, logos, fonts and the
  brand's written guidelines.
- **Styles** inside a pack, one per kind of film: Lumen › Demo video, Lumen › Announcement card. A style holds the
  pieces a film reuses: lower third, end card, captions, sound effects with their levels, motion rules, examples.
- A project **uses** one pack and one style. The agent gets that one only.
- The agent can set it: the user tells the agent "this is a Lumen demo video" and the project uses Lumen › Demo video.
- **Brand** in Assets shows it working: the lower third and end card playing over the film's own picture, swatches,
  type, logos, sound effects you can play, and the rules.
- Made from what you already have: point Rushes at a brand folder and it builds the pack.
- **Kits**: one file with brand packs (and, if you like, this project's house rules) to back up or hand to someone else,
  with a review of every change before it lands and undo afterwards.

## Non-goals

- LUTs, colour looks, transition packs, anything for grading (Red, 6 Dec 2026).
- Rushes building films from a style. The agent builds; Rushes shows, stores and hands over.
- More than one brand on a project at once. A co-branded film picks the lead brand; the partner's logo is an asset.
- Syncing packs between computers automatically (later, with §45).
- Checking cuts against the style by itself (later: a "Brand check" the agent runs on request).

## §46.1 Where packs live

- `<user config dir>/rushes/brands/<pack>/`, one folder per pack, made by Rushes:
  - `pack.json` (`BrandPackSchema`): name, slug, colours, type, logos, styles, guidelines, rev.
  - `files/`: logos, fonts, sound effects, template HTML, end card renders, example stills. Named in `pack.json` with
    size and SHA-256.
- Same file rules as the user's agent files (R10): outside every project, 0700 folders, atomic writes. Nothing inside a
  project can change a pack.
- A pack names no path outside its own folder, so it works on any computer (Rushes portability rule, 2 Dec 2026).

```json
{ "schema": 1, "slug": "lumen", "name": "Lumen", "rev": 7,
  "colours": [{ "name": "Canvas", "hex": "#FAFAF9" }, { "name": "Ink", "hex": "#1C1917" }, { "name": "Accent", "hex": "#2B69F6" }],
  "type": [{ "role": "Display", "family": "Source Serif 4", "file": "files/SourceSerif4.woff2" },
           { "role": "UI", "family": "Inter", "file": "files/Inter.woff2" }],
  "logos": [{ "name": "Wordmark, ink", "file": "files/lumen-wordmark-ink.svg", "on": "light" }],
  "guidelines": [{ "name": "brand.md", "file": "files/brand.md" }, { "name": "frame.md", "file": "files/frame.md" }],
  "styles": [{ "slug": "demo-video", "name": "Demo video", "...": "§46.2" }] }
```

## §46.2 What a style holds

Every part is optional. A style with only rules is fine.

| Part | Holds | The desk shows |
|---|---|---|
| Lower third | HTML template with `{{name}}` and `{{role}}` slots, its length in and out, where it sits | It playing over the film's picture with sample words |
| End card | HTML template or a rendered video, how long it holds, its sound | It playing |
| Captions | font, size, colours, box, position, words per line | A line of the film's script set in it |
| Sound effects | file, name, level in dB, when it plays ("lower third in") | Play buttons with the level |
| Motion rules | short lines ("one focal point", "type holds still while readable") | A list |
| Rules | lines that act like house rules for every project on this style | A list, with "from this style" |
| Examples | stills or short clips of films done right | A strip |

- Template HTML is shown only inside a sandboxed frame with an opaque origin and no network, as Live preview pages are
  (§42.3), because a kit from someone else can carry it.

## §46.3 A project uses one pack and style

- `.rushes/brand.json`: `{ "schema": 1, "pack": "lumen", "style": "demo-video", "setBy": "agent", "setAt": "…" }`.
  A name only: the pack itself stays in the user's library.
- **Who sets it:** the user from Assets › Brand ("Use a brand pack"), the CLI (`rushes brand use lumen/demo-video`),
  or the agent (`rushes_use_brand`). It isn't a permission, so the agent may set it straight away (Red, 6 Dec 2026:
  mention Lumen and the project should load Lumen). The desk shows a toast "Claude set this project's brand to
  Lumen · Demo video" with **Change**, and an Activity line (area Project, kind `brand`).
- A pack the project names but this computer doesn't have: Brand says "This project uses Lumen · Demo video, which
  isn't on this computer" with **Import a kit**. The agent gets nothing brand-related until it's there.
- The pack follows edits live: change the lower third and every project on that style gets the new one. Activity says
  "Brand pack Lumen changed: lower third" on each project that uses it, when its desk next opens.

## §46.4 What the agent gets

- **Send** and Plan requests: the style's Rules lines join the house rules, numbered after them and each marked
  "(Lumen · Demo video)", with "Where a house rule and a brand rule disagree, the house rule wins." when both are
  there. Then one line: "Brand: Lumen · Demo video. Use its lower third, end card, captions and sound effects. Read
  it with rushes_get_brand before changing anything visual or adding sound." (naming only the parts the style has).
- **`rushes_get_brand`**: the pack's colours, type, logo list, and the style's parts, each with an absolute path to its
  file in the user's library so the agent can copy a template into the film, plus the guidelines' paths.
- **`rushes_save_to_brand`**: the agent offers a piece it made ("save this end card to Lumen › Demo video"). Like a
  rule offer (§41), it waits on the desk with **Keep**, **Look first** and **No thanks**; nothing changes a pack until
  the user keeps it. At most three offers waiting.
- `rushes_get_batch` carries `brand: { pack, style, rules }`.

## §46.5 The desk: Assets › Brand

- **Brand** is the first folder in the Assets sidebar, above the film's folders, with the pack's name as its count
  label ("Lumen").
- Header: the pack's name and logo, a style switch (Demo video · Announcement card), and **Change** (pick another pack or
  style, or None).
- **The stage**: a 16:9 frame (or the film's own shape) showing a still from the film's latest cut, with the lower third
  playing in and out on a loop and the end card after it. Play, pause, and "Show on: latest cut / blank".
- Under the stage, tiles in a grid: Colours (swatches with hex, click copies), Type (each family set in itself), Logos
  (on light and dark), Captions, Sound effects, Motion rules, Rules, Examples, Guidelines.
- **Edit in place** for words (rules, motion rules, levels, hold times). Files are replaced by dropping a new one on its
  tile. Bigger changes: "Ask the agent" opens a Plan-style request to the agent with this style named.
- No pack yet: "Give this project a brand" with the user's packs as cards (logo, name, styles), and **Make a brand
  pack**.

## §46.6 Settings › Brand packs

- Every pack on this computer, with its styles and the projects using each. New pack, Rename, Duplicate, Delete (not
  while a project uses it: it says which).
- **Make from a folder**: pick a folder (any brand folder the user keeps). Rushes copies in what it
  recognises: logos (SVG and PNG with logo, mark or wordmark in the name), fonts (.ttf, .otf, .woff2), Markdown and PDF
  guidelines. Then **Fill it in with the agent**: the agent reads the guidelines and proposes colours, type and a first
  style; the user keeps or edits each before it's saved. No brand-specific parsing in Rushes.
- **Make a brand pack** (built 6 Dec, Red: "they should have the ability to add brands that they work with or
  represent"): in Settings › Brand packs and on Assets › Brand (where it also gives the pack to that project). One
  question a step: the brand's name; then "Have a folder with its logos, fonts or guidelines?" with **Choose folder…**
  (the browser's own folder picker, so no path is typed and only the files Rushes recognises are sent, 25 MB each at
  most; bigger ones are named and left for `rushes brand import`) or **Start it empty**. Nothing is made until the last
  step. User only (`POST /api/brands`, then `POST /api/brands/:pack/add` per file); the agent uses the folder import.
- **Fill it in with your agent** (built 6 Dec, Red asked for it): a card on Assets › Brand while the project's pack lacks
  colours, type or a style, and **Fill it in** on each pack in Settings › Brand packs. It sends the agent a prompt (or
  copies it, with Send to AI off): read the pack with `rushes_get_brand` and its `pack` (each guideline's absolute
  path), then propose with **`rushes_propose_brand`** colours (name, hex), type (role, family, and a font file only if
  it's one of the pack's), a first style (name, rules, motion rules), each with a short why, and a note of what the
  guidelines don't cover. With no guidelines, the agent asks the user where they are first. The proposal waits in the
  pack folder as `fill.json` (one at a time; a new one replaces it) and shows on the desk by itself: every item ticked
  and editable, then **Save what's ticked** or **No thanks**. Saving merges colours by hex and typefaces by font file
  or role, adds the style (a unique slug), and an Activity line says what was kept. From the Brand page, a style kept
  for a project that named no style becomes its style. Keep and No thanks are the user's alone.

## §46.7 Kits

A kit is one `.rushes-kit` file (a zip) for backing up or sharing how you work.

- Holds: brand packs (whole, with their files) and, optionally, the house rules of the project it's made from. Not
  permissions, agent rules, sign-ins or anything machine-specific. No LUTs, looks or transitions.
- `kit.json`: `{ format: 1, name, createdAt, packs: [...with files {name, size, sha256}], rules: [{ text }], missingFonts }`.
  Fonts a pack uses but doesn't carry (licensing) are listed so the receiver knows to install them.
- **Make a kit** (Settings › Brand packs, or ⋯ on a pack): tick packs, tick "this project's house rules", name it, save.
- **Import a kit** shows every item before anything changes: New, Same, Update (an earlier copy of the same pack,
  unchanged here since) or Clash (you've changed yours, or have another by that name), with yours and theirs side by side
  for text. Per item: Add (beside yours), Replace, Skip. House rules go into the project the kit is opened from.
- **Import history** in Settings lists each import's changes with Undo per change. An item you've edited since can't be
  undone that way: it says so.
- The import names its exact contents (a digest), so what lands is what was reviewed.

## §46.8 Routes and tools

- `GET /api/brand` (this project's pack and style, resolved), `PUT /api/brand { pack, style }` (user or agent),
  `GET /api/brands`, pack CRUD under `/api/brands/:pack` (user only, R8), `GET /api/brands/:pack/files/:name`.
- `POST /api/brand/offers`, `/api/brand/offers/:id/keep|decline`.
- `POST /api/kits/plan { path }` returns the review; `POST /api/kits/import { path, digest, choices }`;
  `GET /api/kits/history`; `POST /api/kits/undo { items }`; `POST /api/kits/make`.
- MCP: `rushes_get_brand`, `rushes_use_brand`, `rushes_save_to_brand`, `rushes_list_brands`.
- CLI: `rushes brand [list|use|show|import <folder>]`, `rushes kit make|import`.

## §46.9 Tests

- Unit: pack schema (paths can't leave the pack folder), kit plan statuses (new, same, update, clash), digest check,
  undo refusing edited items, prompt block order (house rules, then brand rules).
- Server: agent sets the brand (toast event + Activity), save offer kept and declined, missing pack.
- e2e: Brand page with a fixture pack (stage plays the lower third over a still, swatch copy, play a sound effect),
  pick a pack, import a kit with one clash.
- Template frames have no network and an opaque origin (a template that fetches is blocked).

## §46.10 Order of work

1. Packs on disk, `rushes_get_brand`, project's `brand.json`, the prompt block. (The agent benefits before any UI.)
2. Assets › Brand page and the pack picker.
3. Make from a folder + Fill it in with the agent.
4. Save offers.
5. Kits.
