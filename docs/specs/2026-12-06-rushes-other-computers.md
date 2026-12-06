# Rushes §45: Other computers

Asked for by Red on 6 Dec 2026, after we looked at Scarlet's linked computers (github.com/Forward-Future/scarlet, MIT).
Red's calls: an optional add-on switched on in Settings, so the first install stays small; built on Tailscale, which he
always uses; start with "Your other computers". The mockup is `docs/specs/2026-12-06-rushes-brand-refs-mockup.html`, published as the "Rushes brand mockup" page (https://claude.ai/artifact/B6N5DPhD7UUQUYyHzp2pKQ)
(page "Other computers").

## Why

Red runs Rushes on the Mac mini and reviews from his MacBook. Today that takes an SSH tunnel on ports 4580–4599, and it
breaks in three ways we keep hitting:

- A desk started over SSH can't read the mini's login Keychain, so Send to AI shows "Claude Code: Not signed in".
- Desks stop after their idle minutes, and nothing on the MacBook can start one again without SSH.
- Restarts get handed to whoever is near the mini (GrokBot, or Red at home).

Rushes also has no list of desks at all: each project runs its own server, found through its `.rushes/server.json`.
So nothing on either Mac can say "these are your projects, and these are running".

## Goals

1. **Your desks, on this Mac.** A Desks list showing every Rushes project this Mac has opened: running or not, which
   films, the last change. Open one, start one, stop one. Built in, no add-on, useful on its own.
2. **Your other computers.** With the add-on on, the same list shows the projects on your other Macs (or Windows and
   Linux machines), grouped by computer. Opening one works exactly like opening a local desk.
3. **Send to AI runs where the files are.** A desk on the mini is started by the mini's own Rushes, in its logged-in
   session, so the agent there is signed in, whoever asked for it.
4. **Nothing to type.** No ports, no tunnels, no SSH. Sign in to Tailscale once on each computer.
5. **Small install.** The networking helper is fetched only when the user turns the add-on on.

## Non-goals (this version)

- Copying projects or footage between computers. A remote desk serves its files from where they are.
- Keeping brand packs or rules in step across computers (§46 kits do it by hand for now; automatic later).
- Other people's computers. This is one person's own machines, under one Tailscale login. Guests keep using share
  links (§40).
- Updating every computer at once (Scarlet has it; later).

## §45.1 Desks on this Mac (built in)

### The register

- `<user config dir>/rushes/desks.json` (`DesksFileSchema`), written by every `rushes serve`, `rushes open` and desk
  start, and by `rushes stop`:

```json
{ "schema": 1, "desks": [
  { "id": "nyx7ne2n", "name": "Caffeine: What's new", "root": "/Users/mac_mini/Documents/…/2026-11-18-caffeine-whats-new",
    "films": 3, "port": 4580, "running": true, "openedAt": "…", "changedAt": "…" }
] }
```

- `running` is checked, not trusted: a desk is running when its project's `.rushes/server.json` names a live pid that
  answers `/api/health` with the same project id. A stale entry shows as stopped.
- A project folder that no longer exists drops off the list after 30 days unseen; "Forget" removes one now.
- Same file rules as `agent-defaults.json`: 0600, atomic writes, outside every project (R10).

### The Desks menu

- The project name at the far left of the top bar opens **Desks** (key `G` then `D`). Rows: project name, films count,
  "Running" or "Stopped", last change ("Notes 2 h ago"). This desk's row is ticked.
- A running row opens its desk in this tab (Cmd-click: new tab). A stopped row's **Start** starts its server on the next
  free port from 4580 and opens it.
- Each row's ⋯ menu: Stop, Show in Finder, Forget.
- `rushes desks` lists the same thing in the terminal; `rushes desks --json` for agents. GrokBot and Claude can use it
  instead of guessing ports.

## §45.2 The add-on

### Switching it on

- **Settings** opens from a gear in the top bar's right-hand group (new; machine-wide choices move here over time, the
  agent menu stays where it is). Its first page is **Other computers**, set up as one question per step:
  1. "Link this Mac with your other computers?" **Turn on** / Not now. Says in one line what it does and that it uses
     the user's own Tailscale account.
  2. While fetching: "Getting the link helper… 31 MB" with a progress bar, as connectors are fetched (§34).
  3. "Sign in to Tailscale" **Open sign-in**: the browser opens Tailscale's page; the step waits and moves on by itself.
  4. "Linked as **reds-mac-mini**". The computer list below (§45.3).
- **Turn off** stops the helper and signs this computer out of the account. "Remove helper" deletes the download.

### The helper

- `rushes-link`: a small Go program built on Tailscale's open-source `tsnet` library, so the Tailscale app is not
  needed (it may be installed too; they don't clash). Built per platform in CI (darwin-arm64, darwin-x64, win-x64,
  linux-x64, linux-arm64) and attached to the GitHub release, with a SHA-256 list.
- Fetched into `<cache dir>/link/<version>/` on Turn on, checked against the release's hash, marked ready last
  (`READY`, as `src/tools/cache.ts`). Never in the npm package. A version mismatch with Rushes fetches the matching one.
- Its identity (Tailscale node key) lives in `<user config dir>/rushes/link/` (0700), so it survives cache clears.
- It joins the account as `rushes-<computer name>` and listens inside the account only, on port 46580.
- Scarlet's `apps/desktop/net/main.go` is the model; we may adapt its code under MIT with credit in NOTICE.

### Who can reach it

- Every incoming connection is checked with Tailscale's WhoIs: the caller must be signed in as **the same Tailscale
  user** (not just the same tailnet, so a shared or work tailnet's other people are refused) and its node name must
  start `rushes-`. Anything else is dropped before Rushes sees it.
- Requests then reach the local desk on `127.0.0.1:<port>` with the desk's own Host, exactly as the SSH tunnel's do
  today, so the desk's Host, Origin and `x-rushes-project` checks (`src/server/app.ts`) are unchanged.
- A linked computer counts as "not here" for §35.5: anything that resumes an agent session on this screen shows the
  command for that computer instead.

### Starting desks remotely: the host service

- On Turn on, Rushes offers to keep a small **host service** running at login (a LaunchAgent on macOS, a Startup
  entry on Windows, a systemd user unit on Linux), "so your other computers can start desks here while you're away".
  It runs in the user's own login session, which is why its desks can read the Keychain.
- It does three things only: keeps the helper up, answers "which desks do you have" from `desks.json`, and starts or
  stops a desk when a linked computer asks. It starts desks with no idle shutdown unless the user set one.
- macOS asks once for Documents access for a background item. The step says so and waits.
- Without the host service, the add-on still works while some Rushes desk on that computer is running.

## §45.3 Your other computers in the Desks menu

- Under this Mac's rows, one group per linked computer: its name ("Red's MacBook Pro"), a laptop or desktop glyph, and
  Online / Last seen 3 h ago. Its projects show as rows, as local ones do.
- Opening a remote row asks the remote host to start the desk if it's stopped, then opens a local address
  (`127.0.0.1:<local port>`) that the helper forwards to it. The tab works as any desk: notes, Send to AI, Share.
- The top bar names the computer beside the project ("on Mac mini") whenever the desk isn't this one's.
- Offline computers keep their last known projects, greyed, with "Last seen".
- Settings › Other computers lists the computers, with **Forget** per computer (it stays forgotten until it links again).

## §45.4 Copy

- Off: "Link this Mac with your other computers. Open a project on your Mac mini from your MacBook, and Send to AI runs
  on the computer that has the files. Uses your own Tailscale account."
- Fetch failed: "Couldn't get the link helper. Check you're online, then try again."
- Not signed in: "Signed out of Tailscale on this Mac. Sign in again to see your other computers."
- Refused: nothing is shown to the caller; the log on the receiving computer says which node was refused and why.

## §45.5 Routes and tools

- `GET /api/desks`: `{ here: Desk[], computers: { id, name, kind, online, lastSeen, desks: Desk[] }[], link: LinkState }`.
- `POST /api/desks/:id/start`, `POST /api/desks/:id/stop` (local or remote; remote goes through the helper).
- `GET /api/link`, `POST /api/link/on`, `POST /api/link/off`, `POST /api/link/forget/:computer`. User-only (R8).
- MCP: `rushes_desks` (read only). Agents never turn the add-on on or off.
- CLI: `rushes desks [--json]`, `rushes link on|off|status`.

## §45.6 Tests

- Unit: the register (stale pids, forgetting, 30-day drop), WhoIs filter (same user passes; same tailnet other user,
  non-`rushes-` node and failed WhoIs all refused), hash check refuses a tampered download.
- Integration: two helpers on a test control server (Tailscale's `testcontrol`, as Scarlet's `main_test.go`), a desk
  started remotely, a note left through the forward lands in the project.
- e2e: Desks menu with fake register and fake computers (online, offline, starting); Settings steps with a fake fetch.
- Fresh-device check: a clean Mac with no Tailscale app turns the add-on on and links to the mini.

## §45.7 Order of work

1. §45.1 Desks on this Mac (ships alone; no add-on).
2. Helper build in CI + fetch + Settings steps.
3. Remote list and open, with Rushes running on both.
4. Host service at login.
