# Rushes §42.5: connector installs no longer pile up

## The bug

The ACP connectors (§34) are installed into `<cache>/connectors/<agent>-<version>.tmp-<pid>-<time>` and renamed into place
when complete. Every Rushes process that found an adapter missing started its own install, and nothing ever cleaned a
folder whose process was stopped part-way. On the Mac mini, 148 of 150 entries in `~/Library/Caches/rushes/connectors`
were abandoned copies of the Claude connector (10 GB). Reproduced: six processes asking at once ran six installs, and
the second to finish failed with `ENOENT` on its rename.

## The fix (src/server/agent/connectors.ts)

- **One install at a time per adapter version, across processes.** A lock folder `<adapter>.lock` (made atomically, with the
  owner's pid and time). Others wait for it and use its result. A lock whose owner has died, or that is older than any
  fetch can run, is taken over.
- **Sweep.** `sweepStale` removes `*.tmp-<pid>-<time>` folders whose process is gone or that are older than 20 minutes (a
  fetch is killed at 15). It runs under the lock before an install, and when the desk starts (`prepareConnectors`), so a
  cache with nothing to fetch is tidied too. A live process's folder is never touched.
- **Cleanup never fails a good install.** Folder removal retries a busy folder and never throws on the success path.
- **Graceful exit** removes the folder being built and ends the npm running in it.
- A killed process (SIGKILL, a crash) can't tidy up: the next start does.

Not changed: old adapter versions (`claude-0.107.3` after a bump) stay, as an older Rushes on the same Mac may still use them.

## Checked

Unit tests (including six simulated processes: one install). Five real processes against the npm registry at once: one
install, nothing left. A process killed with SIGKILL mid-install left its lock and folder; the next process took over the
lock, removed the folder and installed.
