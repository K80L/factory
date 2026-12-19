---
id: 020
title: Failure causes: filter and split by project
source: factory
---
## Goal

Make `src/failures.ts` show why other projects' jobs fail, separately from the factory's own. The owner and later engine items use it to see cookbook's failure causes, which are now mixed with the factory's.

## Contract

## Change
Edit `src/failures.ts` and `test/failures.test.ts` only. Existing behavior without the new flag stays as today, except for the added `project` field below.

### Project of a job
Exported `projectOf(itemId: string): string`. If `itemId` contains `:`, the project is the text before the first `:`. Otherwise it is `factory`. Examples: `projectOf('019')` is `factory`, `projectOf('cookbook:003')` is `cookbook`, `projectOf('a:b:c')` is `a`.

### New flag `--project <name>`
`parseArgs` accepts `--project <name>` (value required, non-empty, must not start with `--`; otherwise the same kind of error as the other flags). The returned object gains `project?: string`.
When given, only jobs whose `projectOf(item_id)` equals `<name>` are summarized. `factory` selects the factory's own jobs (ids without `:`). A name with no jobs gives `Unsuccessful jobs: 0 of 0` and `No unsuccessful jobs.` and exit code 0.
`total` in the summary is the count of jobs after the filter.

### Output
- Without `--project`, the text output is exactly as today, with one added section after the table (only when at least one unsuccessful job has a project other than `factory`): a heading line `## By project`, then a table `| project | jobs | unsuccessful |` with one row per project that has at least one job (jobs = all jobs in the window, unsuccessful = counted ones), sorted by project name, with `factory` included.
- `Summary` gains `projects: {project: string, jobs: number, unsuccessful: number}[]` (same rows, same sort, always present in JSON, also with `--project`, where it has just that project's row or is empty if none).
- With `--project <name>`, the first line stays `# Failure causes` and the second line becomes `Unsuccessful jobs: N of M (project: <name>)`. No `## By project` section.
- Item ids in the table are printed as stored (`cookbook:003`).

### Exit codes
Unchanged: 0 on success, 2 on bad arguments or a missing database (message and usage on stderr). Update USAGE to mention `[--project <name>]`.

## Tests (node:test, execute real code)
- `projectOf` for `019`, `cookbook:003`, `a:b:c`, empty string.
- `summarize` on a mix of factory and `cookbook:` jobs: `projects` rows, counts and sort order are right.
- `parseArgs`: `--project cookbook` parsed; missing value, empty value and `--project --json` throw.
- End to end with a temp `FactoryDb` (`createJob`, `updateJob`): run `node src/failures.ts --db <tmp> --project cookbook` and check the header line, only cookbook items in the table, exit 0; with `--project factory` no cookbook items appear; with `--project nope` exit 0 and `No unsuccessful jobs.`.
- Without the flag and with only factory jobs, the output has no `## By project` section; with a cookbook failure present it does.
- All existing failures tests still pass.

## Why

The scorecard's failing line "Other projects built out: 0 of 2" (cookbook has 0 merges) and the 0-of-0 first-try rate on other projects can't be diagnosed because `node src/failures.ts` mixes all jobs: 13 of 32 failures are gate:regression, but nobody can tell which project they belong to. The charter explicitly asks for the reports to show other projects' items (`<name>:<id>`) properly. This is a small change in one file, not an engine change, so it avoids the pinned-output and regression-gate problems that stuck 014, 017 and 018. I did not re-propose 017 and 018, which failed on the regression and holdout gates. Next engine items can use the per-project failure causes. After it merges, run `node src/failures.ts --db .factory/factory.db --project cookbook` to see what blocks cookbook.
