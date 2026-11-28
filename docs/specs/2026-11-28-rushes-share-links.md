# §40 Share links from the desk

Share, in the top bar, makes a link to the film's newest cut through Rushes Cloud and copies it. Guests open the link, mark the frame and leave notes; Rushes Cloud sends those notes back to this desk as guest notes (§39).

## §40.1 Setup

- The desk takes Rushes Cloud's address from `AppOptions.cloud` or the `RUSHES_CLOUD` environment variable (http or https; anything else counts as unset). This stands in for signing in until accounts exist.
- Unset: `GET /api/shares` answers `{ available: false, shares: [] }` and the top bar shows no Share button. Every desk without Rushes Cloud looks exactly as before.

## §40.2 Routes (the desk keeps nothing about shares; it asks the cloud each time)

- `GET /api/shares?video=<film>`: `{ available, shares }`, the cloud's links for this desk (its own origin) and that film, newest first.
- `POST /api/shares { video, version? }`: a link to `version`, or the film's newest cut. The desk works out the cut's file inside the project and sends its own address for notes to come back to; the browser never names a file.
- `POST /api/shares/:id/revoke`: turns a link off. The id must be 32 hex characters.
- The desk's write checks apply (JSON only, local Origin, local Host). The cloud's refusals come back with its words (400, 413, 429); a cloud that doesn't answer is a 502, "Rushes Cloud isn't answering. Check it's running, then try again."

## §40.3 The Share menu

- A filled Share button, first on the right of the top bar.
- Its popover: the film's name, one line on what a link does, "Copy a link to Cut vN" (makes and copies), then Live links: the cut, "Made 28 Nov, until 28 Dec", Copy and Turn off.
- Errors show inside the popover. Escape and a click outside close it.

## §40.4 The next cut on the same link

- `POST /api/shares/:id/cuts { video, version? }`: puts the film's newest cut (or `version`) on a link a guest already has. The cloud keeps every cut on the link, oldest first, up to 20; a version already there is a 409, a link that's off is a 410.
- The Share menu shows "Send Cut vN" on any live link whose newest cut is older than the film's.
- Guests open the link on its newest cut, can switch to the earlier ones, and their notes carry the cut they were on, so the desk gets them on that version.
- Rushes Cloud reads back from the desk which guest notes are done and their `fixVersion`, and the guest sees "Fixed in Cut vN" with "See it in Cut vN". Only done and the version go back to the guest: never the agent's reply.
