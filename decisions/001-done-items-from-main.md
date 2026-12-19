# 001: What is done is read from main, not a local database

**Problem:**
After moving the factory from one laptop to another, it started rebuilding items that were already merged.
Item 001 got three builds that found nothing to change, and was marked stuck.
Item 002 was built and merged a second time (`6d6de33`).

**Cause:**
An item counted as done only if this machine's own SQLite database had a merge job for it.
Each machine keeps its own database, so a new machine knew nothing.
The source of truth was `main`, but the factory wasn't reading it.

**Options:**
- Sync the database between machines (merge conflicts, and binary files in git).
- Mark items done in their backlog files (builders can't, and it's one more thing to keep in step).
- Read `main`'s history: merges already record which item they finished.

**Decision:**
After each sync, the factory scans `main` for merge commits.
For the factory's own items, a merge has a subject ending in "(backlog NNN)" and a `Factory-Job:` trailer; other projects' merges carry a `Factory-Item:` trailer.
Each found item gets a `merged:<item>` state key, and an item with that key is done, which also outranks old local failures.
Commit `04a1f23`.

**Cost:**
Reverting a merge on `main` doesn't reopen its item.
A builder could, in principle, write a commit message that looks like a merge, and mark some other item done without building it.
Scorecard counters still count local jobs only.

**Lesson:**
Keep state that must survive a machine change in the shared artifact (git), not in local caches.
Local databases are fine for history and metrics, but "what's done" should come from what actually landed.
