# Rushes desk: the mockups' design tokens

Source of truth, in order: `desk-views-tabs/index.html` (round 2, the latest approved), then `desk-views/index.html` (round 1, "love it, start building"), then `desk-looks/index.html` looks C and D (the first direction pick). Every value below was read from those pages' inline CSS and checked with `getComputedStyle` at 1440x900. Where the three pages disagree, see the last section.

The mockups only define a **dark** desk. The `light-dark()` tokens at the top of each page (`--bg #f6f6f4/#111214`, `--blue #2a63e6/#6d9bff` …) belong to the explanation page around the prototype, not to the desk. There is no light Theatre or light Cutting room to match, so the build's light theme is not covered here.

## 1. Type

| Role | Family | Size / weight | Colour (Theatre / Cutting room) |
|---|---|---|---|
| Desk base (everything unless noted) | Geist | **13px / 1.4**, 400 | `#fff` / `#fff` |
| Labels, buttons, tabs, names | Geist | 13px, 500 (tabs, segs) or 600 (names, chips, buttons) | |
| Note body | Geist | **13.5px**, 400 | `#fff` |
| Section headings in notes ("To send · 2") | Geist | 12px, 400 | `rgba(255,255,255,.55)` / same |
| Timecode on a note card | Geist Mono | 12px, 400 | `rgba(255,255,255,.55)` (both views) |
| Chips on cards (New, Fixed in v4, Kept · v3) | Geist | 11.5px, 600, pill `2px 8px`, radius 99 | |
| Cut chip suffix ("· from titles.html") | Geist | `small` = 10.83px, 400 | `rgba(255,255,255,.6)` |
| Transport timecode | Geist Mono | **14px**, 400 | `#fff` + `/ dur` at `.5` / **`#7fa8ff`** in Cutting room and Tracks |
| Ruler tick labels | Geist Mono | 10.5px (Theatre) / 11px (CR) | `rgba(255,255,255,.5)` / `#6b6d73` |
| Track name | Geist | 13px, 600 | `#c9cbd0` |
| Track level | Geist Mono | 11px, 400 | `#6b6d73` |
| M / S | Geist | 10px | `#a9abb1` on `#2b2c30` |
| Clip label | Geist | 11px, 600 | `#e5fffa` voice / `#f0ebff` music |
| Shot number | Geist Mono | 11px, 600, on `rgba(0,0,0,.55)` radius 4 | `#fff` |
| Meter (LUFS / dBTP) | Geist Mono | 12px; values 500 `#e6e6e8`, units `#8b8d93` | |
| Monitor title bar | Geist | 12px; title 600 `#e6e6e8`, rest `#8b8d93` | |
| Bin heading ("Cuts") | Geist | 11.5px, 600 | `#8b8d93` |
| Bin row | Geist | name 13px 600 `#f0f0f2`, meta 11.5px `#8b8d93` | |
| Legend (Theatre dock) | Geist | 12px | `rgba(255,255,255,.62)`; button `.8` 500 |
| Toast | Geist | 13px, 500 | `#fff` |
| Inspector values | Geist Mono | 18px, 500; labels 11.5px `#8b8d93` | |

Weights in use: 400, 500, 600, 700 (avatar letter, pin numbers). Smoothing: `-webkit-font-smoothing: antialiased`.

## 2. Theatre (D): the glass recipe

| Token | Value |
|---|---|
| Ground | `#0a0a0a` under a full-bleed `cover` picture |
| Shade over the picture | `linear-gradient(rgba(0,0,0,.45), transparent 16%, transparent 62%, rgba(0,0,0,.55))`; `.35` opacity when panels are hidden |
| Glass fill | `rgba(22,22,26,.52)` |
| Glass blur | `backdrop-filter: blur(22px) saturate(1.4)` |
| Glass edge | `1px solid rgba(255,255,255,.14)` |
| Glass shadow, panels | `0 18px 40px -16px rgba(0,0,0,.6)` |
| Glass shadow, top-bar chips | `0 12px 30px -14px rgba(0,0,0,.6)` |
| Radii | panels (notes, dock) **20**; tool strip **16**; top-bar chips **12**; inner seg buttons **9**; tool buttons **11**; note cards **14**; note field **12**; send button **12**; notes tabs **8** |
| Chosen (on) state | `rgba(255,255,255,.92)` fill, `#111` text: workspace Review, view button, picked tool, Before/After seg, Keep, flyout tab |
| Toggle on | `rgba(255,255,255,.14)` fill, `#fff` |
| Hover | tools `rgba(255,255,255,.08)`; note-panel icon buttons `.1`; flyout `.1` |
| Text ladder | `#fff` → `.8` tools → `.75` reply/agent → `.7` view buttons off → `.65` workspace off → `.6` notes tabs off, placeholders → `.55` headings, card timecodes, toggles off → `.5` ticks, duration → `.45` empty field placeholder |
| Fills inside glass | note card `rgba(255,255,255,.065)` + border `.1`; notes tab on `.12`; New chip `.13`; Send back `.13`; note field `.1`; field buttons `.13`; Before/After seg `rgba(0,0,0,.3)` |
| Toast | `rgba(14,14,16,.82)`, `blur(14px)`, border `.14`, radius 12, top-centre (`top: 80px`; 66px in CR/Tracks) |
| Hidden-panels pill | `rgba(14,14,16,.6)`, `blur(14px)`, border `.16`, radius 99, bottom 22 |
| Review flyout (tabs round) | `rgba(20,20,24,.86)`, `blur(22px)`, border `.14`, radius 14, shadow `0 14px 34px -12px rgba(0,0,0,.7)`, padding 4, buttons 30px radius 9 |
| Play button | 34px white circle, `#111` icon; prev/next 34px circles, no fill |
| Playhead | `#fff`, 2px, with a 6/7px triangle head on the ruler |

Layout (1440x900): top bar `left 20, top 18`, chips **40px** tall, gap 10, padding `0 12`. Tool strip `left 20`, width 56, buttons **42px**, gap 4, padding 6, vertically centred. Notes panel `1048,72` 372 x 808 (20px from the right and bottom). Dock `left 96`, width 932, height 200 (266 open), 20 from the bottom, padding `12px 16px`, gap 10.

## 3. Cutting room (C) and Tracks: dark graphite surfaces

All greys are **cool** (a blue cast of about 3-5 units, hue ~220°), not neutral.

| Role | Value |
|---|---|
| Desk ground | `#121315` |
| Top bar, tab row | `#17181a`, bottom line `#2a2b2f` |
| Panels (tools, bin, notes, dock, inspector) | `#1b1c1f`, line `#2a2b2f`, radius 0, no shadow |
| Monitor box | `#0f1012`, border `#2a2b2f`; picture inset 16px, letterboxed |
| Monitor title bar | 34px, line `#222326` |
| Track head | `#1d1e21`, right line `#2b2c30`; rows divided by `#26272b` |
| Segment group (workspace, views) | `#202124`, border `#2a2b2f`; workspace on `#33353b` `#fff` |
| Review tab on | `#2a2b30` `#fff`; off `rgba(255,255,255,.7)` |
| Inputs / note field | `#232428`, border `#34363c`, radius 11 (panel foot) or 7 (dock) |
| Small buttons (Balance, Add keyframe) | `#2a2c31`, radius 8 |
| Prop cards (inspector) | `#232428`, border `#2e2f34`, radius 10; picked `#ffd257` border on `rgba(255,210,87,.07)` |
| Bin: row on | `#2a2f3c`; Made from `#242529` border `#303136` radius 8 |
| Text | `#fff`, `#f0f0f2`, `#e6e6e8` (primary); `#c9cbd0` (heads); `#a9abb1`; `#8b8d93` (meta); `#7d7f86` (group); `#6b6d73` (dim, ticks) |
| View button on | **`#3d7eff`, `#fff` text** |
| Tool on | `rgba(61,126,255,.18)`, icon `#8fb3ff` |
| Timecode | `#7fa8ff` |
| Playhead | `#ff4d4d` |
| Send | `#3d7eff`, `#fff`, radius 8, padding `8px 14px` |

Layout: top bar **56px**, tab row 34, tool strip 52 wide with 42px buttons, bin 232, notes 368, dock 300 tall from y=600, transport 38px. Tracks rows (CR): ruler 26, Picture 64, Voice 46, Music 46, Effects 34, **Picture first**. Tracks view: Picture 70, Voice 92, Music 290, Effects 56, inspector 210 on top.

## 4. Accent, status and track colours

| Token | Value | Used for |
|---|---|---|
| Blue | `#3d7eff` | logo tile, Send, view on (CR), avatar R, notes count badge on the edge tab, radio on |
| Blue light | `#7fa8ff` (timecode, focus ring), `#8fb3ff` (tool on, In use, Assets counts) | |
| Text on blue | `#fff` | |
| Mark (yours) | `#ffd257` | pins, boxes, ruler marks, keyframes, automation line |
| Mark (client) | `#ff8a5c` | |
| New mark / range | `#7fe0a8` | |
| Fixed / Kept chip | bg `rgba(127,224,168,.16)`, text `#9ff0c0` | |
| To check card | bg `rgba(255,210,87,.09)`, border `rgba(255,210,87,.32)` | |
| OK tick | `#6fd39b` | |
| Tab dot (something new) | `#e7b23a`, 6px | |
| Avatars | R `#3d7eff`, S `#e0703a`, Claude `#cc785c`; 24px, 11px 700 | |
| Track swatch (head bar 4x18) | Picture `#5b82e8`, Voice `#2fa596`, Music `#8b6fe0`, Effects `#e08a2c` | |
| Theatre slim lanes (solid) | Voice `#47d6c1`, Music `#9f86ff`, Effects `#f2a53a` | |
| CR / Tracks clips | Voice bg `#1b5f57` wave `#5fe0cc` top `inset 0 2px 0 #2fbfa9`; Music `#3f3470` / `#a995ff` / `#8b6fe0`; Effects `#6a4614` / `#ffbd5c` / `#e08a2c` | |
| Theatre takes | Voice `rgba(71,214,193,.2)` / `#5fe0cc`; Music `rgba(159,134,255,.22)` / `#b9a8ff`; Effects `rgba(242,165,58,.24)` / `#ffc46b` | |
| Dimmed take | `opacity .5` | |

## 5. Icons, spacing, shadows

- Icons: 18px, `stroke-width 1.7`, round caps and joins, `fill none`; inline sizes 13-17px.
- Radii scale: 3 (slim lanes), 4 (CR clips, shot labels), 6 (Theatre shots, logo tile), 7-9 (CR buttons, seg buttons), 11-12 (tools, chips, fields), 14 (cards, flyout), 16 (tool strip), 20 (glass panels), 99 (pills).
- Spacing: 2/3/4/6/8/10/12/14/16/20. Card padding `11px 12px`; list gap 8; notes header `12px 12px 10px 14px`; send bar `12px 14px`.
- Shadows: glass only (section 2). Cutting room has none. Pins `0 2px 8px rgba(0,0,0,.35)`.

## 6. Where the three mockups disagree

| Item | desk-looks (C / D) | desk-views (round 1) | desk-views-tabs (round 2) |
|---|---|---|---|
| CR top bar height | 44px | 56px | 56px |
| CR tool on | solid `#3d7eff`, `#fff` | `rgba(61,126,255,.18)` + `#8fb3ff` | same as round 1 |
| CR notes tabs | text tabs with a 2px blue underline, 12px 600 | glass-style pill `rgba(255,255,255,.12)` | same as round 1 |
| CR notes | flat rows split by `#26272b` lines, timecode **`#7fa8ff`**, New = amber text `#e7b45a` | the Theatre cards on `#1b1c1f`, timecode `.55` white, New = grey pill | same as round 1 |
| CR panel ground | `#1d1e21`, workspace on `#3a3b40` | `#1b1c1f`, on `#33353b` | same as round 1 |
| CR note field | a bar under the picture (`.fb`, 44px, `#232428`) | in the dock's transport row (28px) | at the foot of the notes panel (64px box, ↵ key); the dock keeps it only when notes are closed |
| D notes drawer | stops 150px above the bottom | full height, 808px | same as round 1 |
| D chip size | `padding: 8px 12px` | fixed 40px height | same |
| D off text | tabs `.65`, workspace `.7` | tabs `.6`, workspace `.65` | same as round 1 |
| D card / chips | card `.07`, chk `.1/.35`, Fixed `.18`, tab on `.14` | `.065`, `.09/.32`, `.16`, `.12` | same as round 1 |
| D shade | `.6` at 18% | `.55` at 16% | same as round 1 |
| Third view | (not in looks) | "Timeline", keys 1/2/3 | renamed **Tracks**, keys Shift 1/2/3; Review tabs Timeline/Voice/Music/Effects added |
| Tracks music row | | 316px | 290px |

Recommendation: take round 2 (desk-views-tabs) as the single set; desk-looks is superseded where it differs.

## 7. Build tokens (web/src/styles.css) for comparison

| Build token (dark) | Value | Mockup equivalent |
|---|---|---|
| `--bg` | `#1b1b1b` | desk `#121315` (CR), `#0a0a0a` (Theatre) |
| `--app` | `#232323` | panels `#1b1c1f`, top bar `#17181a` |
| `--raised` | `#2e2e2e` | seg on `#33353b`, inputs `#232428` |
| `--hover` | `#363636` | `rgba(255,255,255,.08)` |
| `--line` / `--line-2` | `#3a3a3a` / `#4a4a4a` | `#2a2b2f` / `#26272b` / `#2b2c30` |
| `--text` / `-2` / `-3` / `-4` | `#e8e8e8` / `#9c9c9c` / `#8a8a8a` / `#5c5c5c` | `#fff` / `#c9cbd0` / `#8b8d93` / `#6b6d73` |
| `--accent` / `-2` | `#4c8dff` / `#7aa9ff` | `#3d7eff` / `#7fa8ff`, `#8fb3ff` |
| `--on-accent` | `#06122b` | `#fff` |
| `--todo` | `#f2b84b` | marks `#ffd257`, tab dot `#e7b23a` |
| `--done` | `#55c082` | `#9ff0c0` on `rgba(127,224,168,.16)`, ok `#6fd39b` |
| `--vo` / `--music` / `--sfx` / `--pic` | `#3fb7a6` / `#a184e6` / `#e0993c` / `#6f8fe0` | see section 4 (three sets: bright, head, clip) |
| `--black` | `#0d0d0d` | `#0a0a0a` / `#0f1012` |
| `--g-bg` | `rgba(22,22,26,.56)` | `.52` |
| `--g-fill` / `--g-hover` | `.07` / `.12` | card `.065`, hover `.08` |
| `--k-text-2` (glass secondary) | `#a8a8a8` (opaque) | `rgba(255,255,255,.55-.75)` (translucent, picks up the picture) |
| `--ph` | `#ff4d4d` | `#ff4d4d` (match) |
| `--t-meta/small/ui/body/title` | 12 / 13 / **14** / **15** / 17 | 10.5-12 / 12-13 / **13** / **13.5** / – |
| `--r` / `--r-lg` | 6 / 8 | 9-20 depending on the surface |
| Light theme | `#e6e6e6` / `#f4f4f4` / `#fff`, accent `#1f6feb` | not defined by the mockups |
