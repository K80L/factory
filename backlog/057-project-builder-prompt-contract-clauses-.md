---
id: 057
title: Project builder prompt: contract clauses behind failing tests
source: factory
---
## Goal

Builders on other projects (for example cookbook) get the same help on retries as the factory's own builders. When an earlier attempt failed hidden tests, the prompt maps each failing test name to the contract bullet it most likely tests. This should raise first-retry merge rate on other projects, which is the scorecard's "Other projects built out" line and "Merged on the first try" line.

## Contract

Touch only `src/engine/main.ts` and a new test file under `test/`. Reuse `failingClauses` from `src/engine/failing-clauses.ts` unchanged.

- In `answer` in `src/engine/main.ts`, for a `builder` request that carries `project`, when `failingClauses(req.item.body, req.previousFailure)` returns a non-empty string, the returned prompt contains that exact string once, with the heading `# Contract clauses behind the failing tests`.
- The block appears after the line-for-line end of the item's body (the text `# Backlog item <id>: <title>` followed by the body) and before the `# Environment` heading.
- With no `previousFailure`, or with a previous failure that names no failing tests (so `failingClauses` returns an empty string), the heading `# Contract clauses behind the failing tests` does not appear in the prompt.
- The prompt still contains the item id, the project name, and the full item body.

Tests (`test/engine-project-failing-clauses.test.ts`, `node:test`): call `answer({op:'builder', project: {...}, item, previousFailure}, ctx)` with an item whose contract has two bullets and a previous failure containing a line `✖ <test name that shares words with bullet 2>`. Check: heading present exactly once; it sits between the item body and `# Environment`; a request without `previousFailure` has no such heading; a request with a failure that has no `✖` or `not ok` lines has no such heading.

## Why

I looked at `src/engine/main.ts`. The factory builder branch adds `failingClauses` (backlog 051) and `repeatedFailures`. The project builder branch (line 48) only wraps the prompt with the checklist, literals and planted bugs, so it gets none of the retry help. Cookbook has 0 merged items and other-project first-try merges are 0 of 0, so the scorecard's other-projects line fails. Hidden checks for projects are also `node:test` files, so the `✖` and `not ok` test-name format that `failingClauses` parses is the same. Expected movement: first-try and second-try merges on other projects, and fewer turns per retry job. The owner can see it in `node src/report.ts --project <name>` and `node src/failures.ts --project <name>`. I kept it to one contract area and one main file to avoid the stuck-item pattern. `repeatedFailures` for projects is left for a later item, so each effect can be told apart.
