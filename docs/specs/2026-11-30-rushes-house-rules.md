# §41 House rules

Some notes keep coming back: "the effects are too loud again". A house rule is a standing instruction the agent reads before every round of fixes, on every film in the project, so the user never writes the same note twice. The user makes rules; the agent can offer one. Nothing becomes a rule until the user keeps it.

## §41.1 The file

`.rushes/rules.json` (`RulesFileSchema`), made on the first write:

```json
{ "schema": 1, "rev": 3, "rules": [
  { "id": "r_1a2b3c", "text": "Sound effects sit 3 dB under the music.", "status": "on", "by": "agent",
    "from": ["n_…", "n_…"], "createdAt": "…", "keptAt": "…" }
] }
```

- `text`: one line, 1 to 300 characters (`RULE_TEXT_MAX`). Invisible and format characters, control characters and line breaks are taken out (`core/rules.ts ruleText`), so the words the user sees are all the words the agent gets.
- `status`: `on` (followed), `off` (kept but left out), `offered` (the agent's offer, waiting for the user).
- `by`: `user` (written, or made from a note) or `agent` (offered, then kept).
- `from`: the notes it came from. An offer names two or more; a rule made from a note names that note.
- `keptAt`: when it went on (null while offered).
- At most 100 rules (`RULES_MAX`). The same words twice, in any case, are refused.

## §41.2 Who does what

| | User (the desk) | Agent (MCP, CLI, curl) |
|---|---|---|
| Read | Plan › House rules | `rushes_get_rules`, `rushes rules`, `rules` in `rushes_get_batch`, every Send's prompt |
| Add | `POST /api/rules` (on at once) | — |
| Offer | — | `POST /api/rules/offer`, `rushes_suggest_rule`, `rushes rules suggest` |
| Keep (as offered, or in new words) | `POST /api/rules/:id/keep` | — |
| Say no | `POST /api/rules/:id/decline` (the offer goes) | — |
| Edit, switch on or off | `PATCH /api/rules/:id` | — |
| Remove | `DELETE /api/rules/:id` | — |

The user's routes need the desk's `x-rushes-project` header (R8, `byOf`); without it they answer 403 `user_only`. An offer is refused (nothing written) when it names fewer than two notes, a note not in the project, a rule that exists or is already offered, or when five offers already wait (`OFFERS_MAX`).

## §41.3 What the agent gets

- **Send:** the batch's prompt starts with the rules that are on, numbered, under "House rules for this project. Follow them in every change, on every film:". After the notes comes one line on offering a rule with `rushes_suggest_rule`; the recent changes still end the prompt (R11). Rules that are off are left out. With none on, only the offer line is added.
- **A Plan page's request** (Send to agent from Brief, Storyboard: `/api/agent/ask`) starts with the rules too.
- **`rushes_get_batch`** returns `rules`: the text of each rule on now.
- A rules file that can't be read adds nothing: the batch is still sent.

## §41.4 The desk

- **Plan › House rules**, the fourth page on the Plan switch, always open. It lists every kept rule with where it came from ("Kept 30 Nov · from 3 notes", "Written by you · 28 Nov", "Off"), a switch, Edit and Remove, and **Add a rule** at the foot (Enter adds). Offers waiting show at the top of the page. The tab has a dot while an offer waits. Key `1` opens it only when it was the Plan page last used.
- **The offer** shows at the top of the notes panel's Notes tab on every page until it is answered: **Keep rule**, **Edit first** (the words in a field, Enter keeps), **No thanks**. No pop-up and no sound.
- **Make a house rule** on the selected note card: the note's words, on one line, in a field to edit into an instruction; **Make rule** adds it, on at once, from that note. A guest's note can start a rule too; only the user keeps it.
- Activity (area Project, kind `rule`): "House rule added / offered / kept / declined / edited / on / off / removed: <text>", written by whoever did it.

## §41.5 Not in this version

- A rule for one film only. Rules cover every film in the project.
- Rules shared across projects or a team (later, with Studio).
- Rushes judging sameness itself: the agent proposes, naming the notes.

## §41.6 Tests

`test/core/rules.test.ts`, `test/server/rules.test.ts`, `test/mcp/rules.test.ts` (MCP tools and the CLI), `e2e/rules.spec.ts` (offer card, Edit first, No thanks, Make a house rule, the page's switch, edit, add and remove). Send is never pressed in the browser tests.
