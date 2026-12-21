# 002: Each item's hidden checks test only that item

**Problem:**
Items 011 and 013 each failed three builds and went stuck, and the factory stopped proposing new items.
Inspecting the kept builds showed they had done their items correctly.

**Cause:**
The examiner, while writing hidden checks for item 012, also pinned how every other request type behaved: "other prompts unchanged" and "the examiner never opens the database".
Item 011 needed the examiner to read the database, and item 013 needed to add a section to the builder prompt.
The regression gate runs every done item's hidden checks, so 012's checks rejected both.
011's own checks did the same to the proposer, which 012 had changed.
No build could ever pass.

**Options:**
- Raise the attempt limit (spends more money on the same failure).
- Delete 012's hidden checks entirely (loses real coverage).
- Delete only the assertions that test other items' behavior.

**Decision:**
Removed four cross-item assertions from the hidden checks for 011 and 012 (in the private repo).
Verified that `main` still passes every done item's checks, and that the kept 011 and 013 builds pass their own checks plus all earlier ones.
Then retried both items (see [003](003-retry-keeps-history.md)); 011 merged.

**Update, 2026-12-19:**
It happened again, as predicted.
Items 014 and 017 were stuck on older checks (012's and 016's) that froze exactly what the new items' contracts changed; one assertion was removed from each.
Item 018 was stuck on a bug in its own checks (a fake repo without `kernel/`, so the engine could never load the database).
In all three, a kept build had done the item correctly.

**Update, 2026-12-21:**
The whole hidden-check set was swept to this rule, and the kernel now tells every examiner and proposer (see [006](006-kernel-rules-on-every-prompt.md)).

**Cost:**
Until 2026-12-21 the examiner prompt still allowed this, and the next item could write the same kind of check.
(Since 2026-12-21 the kernel tells every examiner this; see [006](006-kernel-rules-on-every-prompt.md).)

**Lesson:**
A regression suite made from per-item acceptance tests only works if each test is scoped to its own item.
A test that freezes everything else turns every later change into a "regression".
When a stuck item's builds look right, suspect the checks, not the builder.
