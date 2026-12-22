# 009: Roll back the engine only on new ways of failing

**Problem:**
The engine rollback fired 4 times; in 3 of them the same items failed the same way again on the old engine, so the engine wasn't the cause.
Each rollback relabeled the failures as not counting, which quietly gave those items extra builds (8 builds against a limit of 3).

**Cause:**
The trigger was "the last 3 builds, across 2+ items, failed with one engine version".
Items that were already failing because of their checks met that test as soon as the factory changed its engine.
Also, the trigger read each job's engine version with `recentEvents(limit, jobId, 'engine')`, which ignored the job id when a kind was given, so it compared the latest engine event instead of each job's own.

**Options:**
- Keep the trigger and cap builds per item.
- Count a failure as evidence only if the item hadn't failed the same way (at the same gate) before this engine version.
- Replace the trigger with an offline evaluation of each engine version (better, much more work).

**Decision:**
Rollback looks at the failures since the last merge and needs 3 different items, each failing in a new way, with the same engine version (one piece of evidence per item).
**Update, 2026-12-22:** it first allowed 3 pieces across 2 items. That fired when one hard item (029) failed an older item's check and then its own, and one other item failed: neither was the engine's fault.
A failure is new only if it's the item's first failure of that kind (the gate it failed at): an item failing the same way three times is one piece of evidence, not three, whether the earlier failures came with this engine or another. Repeats don't count, and don't block the others.
Failures caused by newer work on main (a rebase conflict, or a gate failing after the rebase) are never evidence.
An item's history leaves out failures an earlier rollback blamed on an engine, and failures from before a person retried the item: otherwise a second bad engine, or one that breaks retried items, could never be rolled back.
Builds are capped at 6 per item (`FACTORY_MAX_BUILDS`), counting the ones a rollback excused.
`recentEvents` now filters by both job and kind.

**Cost:**
A bad engine that only breaks items which were already failing the same way won't trigger a rollback.
A bad engine that makes each item fail the same way every time needs three different items to fail before it's rolled back.

**Lesson:**
An automatic remedy needs evidence that the thing it blames changed the outcome.
