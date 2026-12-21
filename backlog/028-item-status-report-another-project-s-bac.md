---
id: 028
title: Item status: report another project's backlog with --project
source: factory
---
## Goal

Make `src/items.ts` report the status of another project's backlog items. Today it looks up jobs by the bare item id, so pointed at a project's backlog dir it shows every item as pending with 0 jobs. The owner and later engine items use it to see which cookbook items are stuck or parked.

## Contract

## Change
Edit `src/items.ts` and `test/items.test.ts` only. Without the new flag, behavior and output are exactly as today.

### New flag `--project <name>`
`parseArgs` accepts `--project <name>`. The value is required, non-empty and must not start with `--`. Otherwise it returns the same kind of error string as the other flags (`--project needs a value`). The returned `Args` gains `project?: string`. USAGE mentions `[--project <name>]`.

### Lookups when a project is given
`buildReport(db, backlogDir, opts)` takes a new optional `opts.project?: string`. `describeItem` takes a new optional trailing parameter `project?: string`, and the exported `buildReport` passes it through. When `project` is set and non-empty, for an item with id `X`:
- Jobs are fetched with `db.jobsForItem(`${project}:${X}`)`.
- The parked reason is read with `db.getState(`parked:${project}:${X}`)`.

All status rules (done, running, parked, stuck, blocked, pending), `attempts_left`, `last` and `reason` are unchanged and computed from those jobs and that state.

### Output
- `ItemReport.id` stays the bare id from the item file (`003`), not `cookbook:003`, in both JSON and text.
- `Result` gains `project?: string`, present only when `--project` was given, and set to that name. Without the flag the JSON has no `project` key.
- With `--project`, the text output's first line is `Project: <name>`, followed by the usual `Items: ...` line and the table. Without it, the first line is the `Items:` line as today.

### Exit codes
Unchanged: 0 on success, 2 on bad arguments, a missing db file or a missing backlog dir (message plus usage on stderr).

## Tests to write
- `parseArgs`: `--project cookbook` parsed; missing value, `--project --json`, and a trailing `--project` return error strings.
- `describeItem`/`buildReport` with a fake `Source` whose `jobsForItem` and `getState` only answer for `cookbook:003` and `parked:cookbook:004`: with `project: 'cookbook'`, item `003` with a merged job is `done`, item `004` is `parked` with the stored reason, and item `005` with three failed jobs under `cookbook:005` is `stuck`. Without `project`, the same source gives all of them `pending` with 0 jobs.
- A factory item `003` with its own jobs is not affected by `cookbook:003` jobs, in either direction.
- End to end: build a temp `FactoryDb` (`createJob` with item id `cookbook:001`, `updateJob` to merged), write a temp backlog dir with `001-x.md`, run `node src/items.ts --db <tmp> --backlog <dir> --project cookbook --json`. Check exit 0, `project` is `cookbook`, item `001` is `done` with `jobs` 1. Run again without `--project` and check item `001` is `pending`, 0 jobs, and no `project` key.
- Text output starts with `Project: cookbook` when the flag is given, and does not start with it otherwise.

## Why

The scorecard's top failing line is "Other projects built out: 0 of 2", and the charter asks that `src/items.ts` and the other reports show other projects' items properly. `src/items.ts` has no project awareness. It calls `jobsForItem(item.id)` and `getState('parked:<id>')`, but other projects' jobs are stored as `<name>:<id>` and parked as `parked:<name>:<id>`, so a project backlog always looks idle. This item fixes that in one file. It is small and has a precise contract, unlike 020, 024 and 025, which stuck at the holdout gate with wide or fuzzy contracts, so it should clear the hidden checks. Numbers to watch: the owner can run `node src/items.ts --db .factory/factory.db --backlog ~/.factory/projects/cookbook/backlog --project cookbook` and see real stuck and parked counts for cookbook. That gives the data for later engine items aimed at the first-try merge rate on other projects (currently 0 of 0). I did not repeat 020, which covers `failures.ts` and is stuck. This item touches a different file and has a much smaller surface.
