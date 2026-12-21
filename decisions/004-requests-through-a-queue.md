# 004: Your requests go through a queue; only the factory writes the backlog

**Problem:**
The owner needed a way to ask for work (`npm run add`).
Adding an item means running the examiner, a red check on main, committing the item to main and saving hidden checks to the private repo.
The running factory does all of those itself, on the same checkout and the same files, at any moment.

**Cause:**
Two processes writing the backlog would race: both could pick the same next item id, run git commands on the root checkout at the same time, or commit while the factory syncs the private repo.

**Options:**
- Refuse `npm run add` while the factory runs (the owner has to stop the factory to ask for anything).
- Lock: `npm run add` waits for the factory to reach a safe point (two writers, and a lock both must honor).
- A queue: `npm run add` only drafts the item and drops it in `.factory/requests/`; the factory's loop is the only writer and takes requests between jobs.

**Decision:**
A queue.
The drafting session runs in `npm run add` (it only reads, in its own checkout), so the owner can read and approve the draft right away.
The expensive and stateful part (examiner, red check, commit) runs in the factory's loop, before the next job.
A request it can't use moves to `requests/rejected/` with the reason; one that hits an error, a usage limit or billing stays queued.
Requested items are the owner's (`source: human`) but their checks are the examiner's (`checks: examiner`), so they're held to the same planted-bug bar as factory items.

**Cost:**
A request waits for the current job to finish, which can be half an hour.
If the factory isn't running, nothing happens until it starts.
An approved request is only cancelled by deleting its file before the factory takes it.

**Lesson:**
When a long-running process owns some state, let other tools submit work to it instead of writing the state themselves.
A single writer with an inbox is simpler to reason about than shared locks.
Separate who an item belongs to (source) from who wrote its checks (examiner or human): the trust rules follow the checks, not the owner.
