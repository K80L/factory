---
id: 030
title: Builder prompt: name tests that failed on every earlier attempt
source: factory
---
## Goal

On a retry, the builder prompt tells the builder which failing tests have failed on two or more earlier failed jobs of the same item. The text says that tweaking the same approach has not worked, and that the builder should re-read the matching contract lines and change its reading of them. Builders on retries use this. It targets the repeated "holdout" gate failures, such as item 029, which failed three times in a row on the same test.

## Contract

## Contract

Edit `src/engine/prompts.ts` (and a new helper `src/engine/repeat-failures.ts`). Add tests in `test/engine-repeat-failures.test.ts`.

### 1. `repeatedFailures(failures: string[]): string`

Pure and deterministic. It does no I/O and is exported from `src/engine/repeat-failures.ts`.

- `failures` holds the raw `jobs.failure` texts of earlier failed jobs of one item, oldest first.
- Take the failing test names from each text with the existing `failureDigest` parsing. Lines start with `✖ ` or `not ok `, and the trailing ` (N.NNms)` is stripped.
  - If you need names rather than a rendered string, export a small `failingNames(text): string[]` from `src/engine/failure-digest.ts`. The output of `failureDigest` must stay byte-identical.
- A name counts once per failure text. Count the number of texts it appears in.
- Keep only names with a count of 2 or more. Sort them by count (descending), then by first appearance.
- If no name qualifies, return `''`.
- Otherwise return this text and nothing else, with no trailing newline. At most 8 bullets are listed. If more qualify, add a last line `- ... and N more`. Each bullet is cut to 200 characters.

```
# Tests that keep failing
These tests failed on {K} earlier attempts at this item. Changing details around the same approach did not fix them. Re-read the contract lines these tests check and change how you read them before you write code.
- {name} ({count} attempts)
```

`{K}` is `failures.length`. The `{count}` values and the bullet order follow the rules above. The em dash must not appear in the output. If a name contains one, replace it with `-`.

### 2. Builder prompt wiring

- `builderPrompt(item, previousFailure, repeated?: string)` appends `repeated` right after the "Your previous attempt was rejected" block, separated by a blank line, when it is non-empty. With `repeated` omitted or empty, the output is byte-identical to today's. The pinned prompt tests keep passing.
- `answer()` and `main.ts` for a builder request without `project`, with `attempt >= 3` and a readable `FACTORY_DB`, do the following:
  - Read the item's earlier jobs with `FactoryDb.jobsForItem(item.id)` from `FACTORY_ROOT/kernel/db.ts`. This is loaded the same way as `loadCalibration`.
  - Keep jobs whose `status` is `failed` and whose `failure` is non-null.
  - Pass their `failure` texts, in job id order, to `repeatedFailures`.
- Any problem reading the DB (not set, unreadable, missing kernel) gives no extra section and never an error. The request is not failed.
- The builder prompt for another project is not changed in this item.

### 3. Tests (they run the real code)

- Build fixtures with a temp `FactoryDb`: `createJob`, then `updateJob` with `status: 'failed'` and node `--test`-style failure text.
- `repeatedFailures`:
  - A name in two of three texts gives count 2. A name in one text only is dropped.
  - Names that appear once, or in only one text, give `''`.
  - `[]` and `['']` give `''`.
  - 9 qualifying names give 8 bullets plus `- ... and 1 more`.
  - A name repeated inside one text counts once.
- `answer()` with `FACTORY_DB` pointing at a temp DB with 2 failed jobs sharing a failing test name, at `attempt: 3`, contains the section.
- The same request with `FACTORY_DB` unset or pointing at a missing file contains no `# Tests that keep failing` section, and `answer()` does not throw.
- A job with status `errored` or `limited` is ignored.

## Why

Failures table in the snapshot: gate:holdout is the top cause, 19 of 58 unsuccessful jobs. Item 029 failed three times in a row with the identical failing test, "invalid package.json gives the invalid line...". The retry prompt only shows the last failure, so the builder cannot see that its approach has repeatedly not worked. This item adds that history from the DB, which `main.ts` already knows how to read.

It moves the scorecard lines "Merged on the first try" (7 of 20, so fewer retries wasted) and "Items that ended stuck or parked" (8 of 29), because stuck items are mostly holdout repeats. The owner can check it with `node src/failures.ts` (fewer repeated gate:holdout jobs per item) and `node src/report.ts` (turns per job on attempts 3 and above).

It differs from parked 015 (retry advice by cause) and 022 (no-detail failure): it adds no heuristics about causes. It only reports repeated test names, which is a deterministic count. The contract is exact, so hidden checks can cover each branch. That avoids the weak-check parking seen on 015, 022 and 027.
