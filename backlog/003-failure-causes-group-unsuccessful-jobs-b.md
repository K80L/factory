---
id: 003
title: Failure causes: group unsuccessful jobs by cause
source: factory
---
## Goal

A CLI that reads the factory database and sorts every unsuccessful job into a fixed set of causes (failing gate, timeout, no changes, rebase conflict, parked, usage limit, and so on), with counts per cause and per item. The owner uses it to answer "why are jobs failing, and which cause matters most?" without opening each job's failure text.

## Contract

Command: `node src/failures.ts --db <path> [--since <date>] [--json]`

Implement in `src/failures.ts`. Also export a pure function `classifyFailure(status: string, failure: string | null): string` that returns the cause key defined below.

### Input handling
- `--db` is required. If it is missing, has no value, or the file does not exist: print an error to stderr, print nothing to stdout, exit 2. An unknown flag, or `--since` with no value or a value that is not a valid date: same, exit 2.
- `--since` takes an ISO date or date-time in UTC (`2026-12-02` or `2026-12-02T09:00:00Z`). Only jobs with `started_at >= since` are counted.
- Open the database read-only with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`. Never write to it. Read only the `jobs` table, using columns `id`, `item_id`, `status`, `started_at`, `failure` (see `JobRow` in `kernel/db.ts`).

### Which jobs count
Jobs with status `failed`, `limited`, `errored` or `aborted`. Jobs with status `merged` or `running` are left out of the cause counts entirely.

### Classification: `classifyFailure(status, failure)`
Let `f` = `failure` with leading whitespace removed (`""` if null). Try these rules in order. The first one that matches wins:

| # | condition | cause key |
|---|---|---|
| 1 | status is `limited` | `usage-limit` |
| 2 | `f` starts with `billing guard` | `billing` |
| 3 | `f` starts with `parked:` | `parked` |
| 4 | `f` starts with `factory stopped mid-job` | `restart` |
| 5 | `f` starts with `factory error:` | `factory-error` |
| 6 | `f` starts with `could not fast-forward main` | `merge-blocked` |
| 7 | `f` starts with `could not rebase onto main` | `rebase-conflict` |
| 8 | `f` starts with `after rebasing onto main, gate "X" failed` (X = any characters except `"`) | `reverify:X` |
| 9 | `f` starts with `gate "X" failed` | `gate:X` (e.g. `gate:tests`, `gate:holdout`, `gate:scope`; `gate "holdout" failed (strengthened checks)` is `gate:holdout`) |
| 10 | `f` starts with `the builder finished without changing any files` | `no-changes` |
| 11 | `f` starts with `hidden checks passed once and then failed` | `flaky-checks` |
| 12 | `f` matches `/^session exceeded \d+ min/` | `timeout` |
| 13 | status is `errored` | `agent-error` |
| 14 | anything else | `other` |

The prefixes are case-sensitive.

### Text output (default), exit 0
```
# Failure causes
Unsuccessful jobs: <N> of <T>
```
`T` is the number of jobs in the time window, all statuses included. `N` is the number of counted jobs. Then a blank line and this table, with one row per cause that occurs at least once:
```
| cause | jobs | counts as attempt | items | last job |
|---|---|---|---|---|
| gate:tests | 3 | 3 | 004, 007 | 12 |
```
- `jobs`: the number of counted jobs with this cause.
- `counts as attempt`: how many of those jobs have status `failed`.
- `items`: the distinct `item_id`s, sorted ascending by string comparison and joined with `, `.
- `last job`: the highest job id with this cause.
- Rows are sorted by `jobs` descending, then by cause key ascending (string comparison).
- If `N` is 0, print the two header lines, then a blank line, then exactly `No unsuccessful jobs.` and no table.

### JSON output (`--json`), exit 0
Print a single JSON object to stdout and nothing else:
```json
{"total": T, "unsuccessful": N,
 "causes": [{"cause": "gate:tests", "jobs": 3, "attempts": 3, "items": ["004","007"], "lastJob": 12, "jobIds": [5,9,12], "example": "<failure text of lastJob, first line only, at most 200 characters; \"\" if null>"}]}
```
`causes` uses the same order and contents as the text table (an empty array when N = 0). `jobIds` are ascending.

### Tests
`test/failures.test.ts` builds temp databases with `FactoryDb` (`createJob`, `updateJob`) holding jobs for every rule above, plus merged and running jobs. It checks both output modes, the `--since` filter, the empty database, and exit code 2 for bad input. It also unit-tests `classifyFailure` on each rule, including the order cases: a `limited` job whose failure text starts with `gate "tests" failed` is `usage-limit`, and an `errored` job with text `factory error: boom` is `factory-error`.

## Why

The charter's first priority is understanding failures, grouped by cause, and nothing under src/ does that yet. The only tools are `src/report.ts`, which lists jobs, and the dashboard. I read `kernel/run.ts` and `kernel/agent.ts`: every unsuccessful job's `jobs.failure` text starts with one of a small number of fixed kernel strings (`gate "X" failed`, `after rebasing onto main, gate "X" failed`, `the builder finished without changing any files`, `could not rebase onto main`, `parked:`, `billing guard`, `session exceeded N min`, `factory error:`, `factory stopped mid-job`, `could not fast-forward main`). Because of that, causes can be sorted exactly and deterministically, and the contract can be tested without guessing. The snapshot has only 2 merged jobs so far, but the factory now writes its own backlog items and enforces mutation calibration with parking, so failed and parked jobs are about to start showing up. The owner will need this tool within days. It reads only the `jobs` table through `FactoryDb`, needs no dependencies, and fits easily in one session, at roughly 150–300 lines plus tests.
