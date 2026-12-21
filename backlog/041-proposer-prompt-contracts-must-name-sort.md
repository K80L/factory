---
id: 041
title: Proposer prompt: contracts must name sort keys and columns
source: factory
---
## Goal

Stop the proposer from writing contracts that leave output details open (which column rows are sorted by, what "the same measures" means), because the examiner then guesses and the hidden check fails the correct build. The factory's proposer and, through the contracts it writes, the examiner and builders benefit.

## Contract

Add `src/engine/precision.ts` exporting `precisionBlock(): string`, and tests in `test/engine-precision.test.ts`. In `src/engine/main.ts`, the factory `proposer` branch (and the project proposer branch, if it already appends the size guide) appends this block right after the size-guide block.

- `precisionBlock()` returns text that starts with the heading line `# Make the contract precise` and contains the heading exactly once.
- It tells the proposer, each as its own bullet line: (1) when a contract orders rows, name the exact field to sort by, the direction, and the tie-break field; (2) when a contract says "the same fields/measures as X", list those fields by name instead; (3) when a contract adds a Markdown section or JSON key, give its exact heading or key name and the exact names of its columns or fields; (4) say how a missing or zero value is shown.
- It names item 040 as the example of the failure: its hidden check failed because "sorted by those measures descending" did not say which measure comes first.
- Tests: `precisionBlock()` has the heading once and four bullet lines starting with `- `; `answer({op:'proposer', ...}, ctx)` output contains the heading exactly once, and it appears after the size-guide heading (`# How big a contract can be`) and before the scorecard block; `answer` for `builder`, `examiner` and `strengthen` ops does not contain the heading.
- The block adds under 1,200 characters, and the engine still answers sample requests in under 60 s (the `engine` gate).

## Why

Top failure cause in `node src/failures.ts` is gate:holdout (34 of 89 unsuccessful jobs). Stuck items 038 and 040 failed there; job 110 for 040 failed on "rows sorted by points descending, then by name", a detail the contract never pinned down, so the examiner and builder chose differently. Item 037 gave the proposer a size guide but nothing on precision, and no existing item (011, 012, 018, 037) covers it. Priorities 1 and 2: first-try merges and fewer stuck items. Scorecard lines it moves: "Merged on the first try" (45%) and "Items that ended stuck or parked" (21%). The owner can see it in `node src/failures.ts` (holdout count falling) and `node src/items.ts` (fewer stuck items). It is a small engine change about one thing, and it avoids the earlier failures by not changing any report.
