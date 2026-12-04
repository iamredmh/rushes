# Why the build looks "slightly off"

Measured at 1440x900 against desk-views-tabs (round 2). Ordered by how much each one changes the look.

1. **Type one size up.** Mockup: Geist 13px, notes 13.5px. Build: 14px labels, 15px notes and buttons. Fix: `styles.css --t-ui/--t-body`, `body`, `.nx`.
2. **Neutral, lighter greys in Cutting room.** Mockup: cool graphite `#121315/#17181a/#1b1c1f`, lines `#2a2b2f`. Build: `#1b1b1b/#232323/#2e2e2e`, lines `#3a3a3a`. Fix: `styles.css --bg --app --raised --line --text-*`.
3. **Theatre's chosen state.** Mockup: Review, the view and the picked tool are white pills (`rgba(255,255,255,.92)`, `#111`). Build: faint `.07`, blue, and a blue tint. Fix: `desk.css .ws .tab[aria-selected]`, `.vseg button.on`, `.tool[aria-pressed]` under `.shell.dv-theatre`.
4. **Grey clips.** Mockup clips are tinted (`#1b5f57/#3f3470/#6a4614`) with a 2px top line in the track colour. Build: `#2e2e2e` with a grey border. Takes too. Fix: `desk.css .sblock`, `.strack .wave`.
5. **Navy text on blue.** Mockup: `#fff` on `#3d7eff`. Build: `#06122b` on `#4c8dff`, on Send, the view button and avatars. Fix: `styles.css --on-accent --accent`.
6. **Note cards faint and tall.** Fill `.03` should be `.065` (border `.1`, radius 14). Cards are 111px tall against 72. Timecodes are blue 13px; they should be grey `.55` 12px. Fix: `desk.css .npanel .note`, `styles.css .nt .t`.
7. **Opaque greys on glass.** The mockup uses translucent whites `.5–.8`; the build uses `#a8a8a8/#8a8a8a`. Fix: the `--text-2/-3` overrides in `desk.css .shell.dv-theatre`.
8. **Theatre top bar.** Mockup: six 40px chips, radius 12, inset 20/18. Build: three 44px bars, radius 14, inset 12. Fix: `desk.css .shell.dv-theatre > .top`.
9. **Toast.** Mockup: glass at the top centre, 13px 500, radius 12. Build: solid grey at the bottom centre, 15px, radius 6. Fix: `styles.css .toast`.
10. **Transport.** Theatre play should be a 34px white circle and prev/next round; the build has squares. The CR timecode should be `#7fa8ff`; it is white. Fix: `desk.css .transport .btn.tplay`, `.transport .tc`.
11. **Tool buttons.** 36px, radius 6; should be 42px, radius 11, icons `rgba(255,255,255,.8)`. Fix: `desk.css .tool`.
12. **Send bar.** Should be one 58px row with the agent left and the "Send 2 notes" pill right. The build has a 93px block with a full-width button, a badge, a switch and a caption. Fix: `desk.css .nfoot`.
13. **CR note field.** Should be one 64px box (`#232428`, radius 11) with mic, pen and ↵ inside. The build has a target row plus a separate textarea and a send button. Fix: `desk.css .npanel .comp/.cbox`.
14. **Track heads.** Should be 168px on `#1d1e21` with a 4x18 bar and 10px M/S. The build's are 272px, transparent, with an 8px square and 13px M/S. Fix: `desk.css .thead`, `.shead .sw/.ms`.
15. **Duller colours.** Lanes should be `#47d6c1/#9f86ff/#f2a53a` and marks `#ffd257`. The build has `#3fb7a6/#a184e6/#e0993c` and `#f2b84b`. Fix: `styles.css --vo --music --sfx --todo`.

## Structural

- CR/Tracks: Picture should be the top row; the build has it last, plus a zoom row.
- Ruler: the build has a separate marker band (52px against 26).
- CR transport: should be left-aligned; the build centres the controls and adds a slider and fullscreen.
- Tracks: no tool strip; no keyframe inspector (left out on purpose).
- Missing: Share chip, "New" chip, notes fold/filter icons, Made from.
- Extra: status bar, "…" menu, done rings, sub-line, Picks/Proxies, level sliders, Preview tag.
- Proportions: CR top bar 44 (should be 56), tab row 42 (should be 34), monitor ends at y511 (should be y600). Theatre panels sit 16px from the edges (should be 20).
