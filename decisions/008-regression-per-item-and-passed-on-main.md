# 008: The regression gate runs each item on its own, and skips tests that passed on main

**Problem:**
An independent review found two flaws behind the regression failures.
The gate's message named every finished item ("breaks finished items 001, 002, ... 030"), so neither the builder nor the proposer could tell which check broke; the factory even wrote prompt items to work around it.
And the red check accepted a new check file as long as one test failed on main, so tests that passed on main (which by definition freeze behavior that existed before the item) went into the regression suite.

**Cause:**
All finished items' checks ran in one process, and only the overall result was kept.
The red check had per-test results (TAP) but threw them away.

**Options:**
- Reject check files with any test that passes on main (too blunt: "without this item's input, its section is absent" passes on main and is a good test).
- Keep them for the item's own gate, and leave them out of the regression suite.
- For the message: map failing tests back to files from the TAP output, or run each item separately.

**Decision:**
At acceptance (and after strengthening), the tests that pass on main are recorded in `NNN-name.passed-on-main.json` next to the checks.
A test passing on main isn't always about older behavior: a new command's error path "passes" there because the command is missing.
So after bugs are planted in the job's code, any recorded test that caught one is taken off the list: it tests the item's change.
The regression gate skips the tests left on the list (`--test-skip-pattern`, by exact name; names two tests share, and suite names, are never recorded).
The regression gate runs each finished item's checks in their own process, with that item's skip list, and names only the items that failed, each with its own failure text.
Checks accepted before this have no list: a first backfill from each item's pre-merge commit couldn't tell older-behavior tests from a new command's error path (and used the wrong commit for an item merged twice), so it was removed. The hand sweep of 2026-12-21 had already cleaned those checks.

**Cost:**
One process per finished item, run 4 at a time under one shared time budget (13 s for 34 items on this laptop; a hang costs one timeout, not one per item). Items the budget never reached are reported as not checked, separately from items that broke.
The list only shrinks: strengthened checks can't put a test back on it.
A loose test of a new command's error path (only "it fails") that catches none of the planted bugs stays on the list, so that path isn't protected after the merge.
A test that passes on main but guards something the item's contract really requires to stay (an invariant) is no longer protected after the item merges.

**Lesson:**
Use the signal you already have: "this test passes before the feature exists" is a mechanical definition of a frozen check, where a prompt rule is only a request.
A failure message that names everything tells nothing.
