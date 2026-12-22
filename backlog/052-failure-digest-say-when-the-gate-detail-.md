---
id: 052
title: Failure digest: say when the gate detail shows only passing tests
source: factory
---
## Goal

Builders retrying after a gate failure get a failure digest built from failing test names. When the recorded detail contains only passing test lines (for example a holdout detail cut to its first lines), the digest is empty and the builder gets no signal. This item makes the digest say so plainly and tell the builder what to do. Used by the engine for every retry of the factory's own items.

## Contract

Change only `src/engine/failure-digest.ts` and add tests in `test/failure-digest-passing-only.test.ts`.

Definitions: a passing line is a line whose trimmed start is `✔ ` or `ok `. A failing line is one that `failureDigest` already treats as a failing test (`✖ ` or `not ok `).

Contract for the exported `failureDigest(previousFailure)`:
- If `previousFailure` has at least one failing line, the output is exactly what it is today.
- If `previousFailure` is empty, null, undefined or whitespace only, the output is `''`.
- If `previousFailure` has at least one passing line and no failing line, the output is a block that starts with the heading `# Failing tests (digest)`. The next line is a single bullet that starts with `- The recorded detail lists only passing tests`. That bullet also contains the phrase `run the full suite` and does not contain any test name from the input.
- If `previousFailure` has no passing line and no failing line, the output is `''`.
- The output never contains the character `—`, and is at most 1500 characters.

Tests (using only `failureDigest`, no I/O): one input per bullet above, asserting the exact heading, the bullet prefix, the phrase, the absence of the passing test names, and `''` for the empty cases. A mixed input with one `✔` line and one `✖` line yields the failing-test digest only.

## Why

Failures show gate:holdout is the top cause (46 of 101 unsuccessful jobs, items 011 to 050). The job 128 timeline for item 050 shows `holdout FAIL: ✔ two stuck items give two bullets...`, a passing test as the detail. `failureDigest` only keys on `✖` and `not ok`, so it returns nothing and the retry gets no pointer. This targets builder priority 1 (first-try merges, fewer turns) and the scorecard line "Merged on the first try" (50% vs 60% target) and the stuck or parked line. It differs from parked item 022, which covered an empty detail and had weak hidden-check coverage. This one has five short, exact output cases that are easy to check. Caveat: I couldn't confirm across other jobs that detail often holds only passing lines, since the DB read was blocked. Check with `node src/job.ts --db <db> <id>` on the other holdout failures. First-try merge rate and turns per job on retries are the numbers that should move, visible in `node src/report.ts` and `node src/failures.ts`.
