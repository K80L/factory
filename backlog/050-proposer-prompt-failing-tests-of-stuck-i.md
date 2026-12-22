---
id: 050
title: Proposer prompt: failing tests of stuck items
source: factory
---
## Goal

The proposer sees stuck items only as "gate holdout failed:" with no reason, because the backlog note is the first line of the failure. Give the factory proposer the failing test names and assertion messages from each stuck item's last failed job, so it stops proposing items that hit the same wall. Used by the factory proposer on every proposal.

## Contract

Add `src/engine/stuck-failures.ts` and `test/engine-stuck-failures.test.ts`. In `src/engine/main.ts`, change only the factory `proposer` branch of `answer`. Node built-ins only. Tests must execute the code (no source-string checks).

- `stuckFailureBlock(items: { id: string; status: string }[], lastFailures: Record<string, string | null>): string` is pure and does no I/O.
- It considers only items whose `status` is `stuck` or `parked` and whose id has a non-empty (after trim) string in `lastFailures`. Items whose id contains `:` are skipped. If none qualify, or an argument is not an array or object, it returns `''` and never throws.
- Otherwise it returns a block starting with the heading line `# Why stuck items failed`, then one bullet per qualifying item, in the order of `items`, formatted `- <id>: <digest>`. `<digest>` is the text `failureDigest(failure)` from `src/engine/failure-digest.ts` returns, with newlines replaced by single spaces, cut to at most 400 characters. If that digest is `''`, the digest is the first non-empty line of the failure, cut to 200 characters.
- At most 8 bullets are written, taking the last 8 qualifying items of `items`.
- Loading: `loadLastFailures(dbPath: string | undefined, ids: string[]): Record<string, string | null>` opens `dbPath` read-only with `FactoryDb` from `kernel/db.ts`. For each id it returns the `failure` column of the highest-`id` row of table `jobs` with that `item` and status `failed`. An id with no such job maps to `null`. If `dbPath` is undefined or cannot be opened, it returns `{}`.
- The factory `proposer` prompt gets the block, when non-empty, placed after the dropped-proposals block and before the `# How big a contract can be` section. `answer` reads `lastFailures` from `ctx.lastFailures` when given, otherwise from `loadLastFailures(req.snapshotDb, <ids of stuck and parked items in req.items>)`. A failure in loading never fails the request; the block is simply left out.
- Tests: two stuck items with a failing-tests text each give two bullets in item order with the failing test name in each; a `done` item and a `proj:1` item are skipped; no qualifying items gives `''`; the 8 bullet cap keeps the last 8; a 1000-character digest is cut to 400; `loadLastFailures` against a temp `FactoryDb` (using `createJob` and `updateJob`) returns the failure of the highest job id, and `null` for an item with only merged jobs; `answer({op:'proposer', ...}, {lastFailures})` contains the heading exactly once, and a request with no stuck items has no such heading.

## Why

Priority 2 (proposals that avoid past dead ends) and the scorecard line "Items that ended stuck or parked: 11 of 48 (23%)". In the snapshot, gate:holdout is the top failure cause (43 of 98 unsuccessful jobs), yet the backlog list shows stuck items as `gate "holdout" failed:` with nothing after it, so the proposer cannot tell why 043 or 049 failed (for 049 the job 125 failure text names "CLI --json --project ... contract byKind" expected 3 got 4). This is the unfinished 033, cut off before examination and not rejected for a cause. It is narrowed to one pure function plus a loader, reusing `failureDigest`. The owner can check it by reading the proposer prompt for the `# Why stuck items failed` heading, and by watching the stuck or parked share and the proposals-rejected count in `node src/proposals.ts`.
