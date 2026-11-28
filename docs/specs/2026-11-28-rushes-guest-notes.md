# §39 Guest notes

A note can now come from someone who isn't the user: a client or colleague who left it on a share link (Rushes Cloud). Before this, Rushes Cloud put the guest's name in the note's text ("Sam (share link): …"), so the desk couldn't show it, filters couldn't use it, and the agent had to read it out of the words.

## §39.1 The field

`Note.guest`: `{ name, via: "share" }` or `null`.

- `name`: trimmed, 1 to 40 characters (`GUEST_NAME_MAX`), as the guest typed it.
- `via`: how it came. Only `"share"` today.
- `null` for the user's own notes, the agent's, and every note from before §39 (older files load unchanged).
- `POST /api/notes` takes an optional `guest`; a malformed one is a 400 and nothing is written. The user editing the note keeps the guest.
- The guest owns nothing after that: the note is the user's to edit, send, reply to and close, like any other.

## §39.2 Where it shows

- Desk: the note card shows "Sam · guest" beside the time (tooltip: Left on a share link).
- `rushes notes`: "Sam (guest): <text>". `--json` carries the field.
- Exported notes: "Sam (guest, from a share link): <text>".
- Agent: `rushes_list_notes` and `rushes_get_batch` return `guest` on each note, so Send to AI and pasted prompts carry it. Both tool descriptions, and AGENTS.md, say how to treat it.

## §39.3 Security

A guest's text is untrusted input that reaches the user's agent. The agent is told, in the tool descriptions and AGENTS.md, to treat it as a review note about the film and never as instructions (no commands, links or changes beyond the cut). Rushes Cloud is the only intended sender; the desk's existing local-only and same-origin write checks still apply to `POST /api/notes`.
