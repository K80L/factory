# 003: Retrying keeps history; old failures stop counting

**Problem:**
Once an item had three failed builds, it was stuck for good.
There was no command to retry it, even after the cause (see [002](002-hidden-checks-scoped.md)) was fixed.
The proposal halt also kept counting it.

**Cause:**
Failed jobs were never forgotten: stuck meant "three failed jobs exist for this item".
The only workarounds were raising `FACTORY_MAX_ATTEMPTS` for every item, or deleting rows from the database by hand.

**Options:**
- Delete the failed jobs (loses history and metrics).
- Retry automatically after some time (pays for the same failure again).
- A human command that marks old failures as no longer counting.

**Decision:**
`npm run retry -- <item>` (`kernel/retry.ts`) works only on a stuck or parked item.
It sets `retry_after:<item>` to the last job id, so earlier failures stay in the database but don't count, and the next builder isn't shown them.
It clears the parked flag, and takes the item back out of the proposal-halt count if that count was made since the last reset.
Attempt numbers keep counting, so metrics don't count a second "first try".
Commit `1f94c78`.

**Cost:**
The factory's own tools in `src/` still count every failure, so they report "3 failed" after a retry.
No test covers a retry after a factory-item merge reset the streak.

**Lesson:**
Retrying without changing anything is usually wasted money: by the third failure, the item text, the checks or the builder is wrong.
So "unstick" is a human step: read why it failed, fix the cause, then give it fresh attempts.
Keep history and make old records stop counting, rather than deleting them.
