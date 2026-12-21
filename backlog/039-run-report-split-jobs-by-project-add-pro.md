---
id: 039
title: Run report: split jobs by project, add --project filter
source: factory
---
## Goal

`src/report.ts` mixes the factory's own jobs with other projects' jobs (item ids `<name>:<id>`) in one count and one "Items done" line. The owner needs to see how builds on other projects are going, since that is what the scorecard judges.

## Contract

Change only `src/report.ts` and add `test/report-project.test.ts`. The test builds a temp db with `FactoryDb` (`createJob`, `updateJob`) and calls `renderReport` and `parseArgs`.

- A job's project is the text before the first `:` in `item_id`. A job with no `:` in its `item_id` belongs to the factory itself, which is the project named `factory` in this report.
- `parseArgs` accepts `--project <name>`. The returned object has `project?: string`. A missing value, or a value starting with `--`, throws `--project needs a value`. Existing flags and errors behave as they do now.
- `renderReport(jobs, project?)`. With `project` given, only jobs of that project are counted and listed. `--project factory` selects only the jobs with no `:`. The first line is still `# Factory report`. A project with no jobs gives `Jobs: 0 (merged 0, failed 0, interrupted 0)` and `Items done: none`.
- Without `project`, if the jobs come from two or more projects, the output has a heading line `## By project` placed after the `Items done:` line and before the job table. Under it come one line per project, sorted by name with `factory` first, in the format `- <name>: <n> jobs, <m> merged, <k> items done`. Here `k` is the number of distinct item ids with a merged job. If all jobs belong to one project, the `## By project` heading is absent, so output for a factory-only db has no `## By project` line.
- `main` applies `--project` together with `--since`, and both filters narrow the same job list. An unknown project name is not an error and gives the empty report above.
- The test must cover: factory-only db has no `## By project`; mixed db lists `factory` then another project with the right counts; `--project cookbook` keeps only `cookbook:*` jobs; `--project factory` excludes `cookbook:*` jobs; `--since` combined with `--project`; the missing-value error.

## Why

The scorecard line "Other projects built out" is the furthest from target (0 of 2), and the charter names making `src/report.ts` show other projects properly. `src/failures.ts` and `src/items.ts` already handle `<name>:<id>`, and `src/report.ts` has no project handling at all. Item 038 (usage by project) is stuck on regression, so this is a separate, smaller file with a short contract of 5 bullets, in line with the done-item size guide. The owner can see the effect by running `node src/report.ts --db .factory/factory.db --project cookbook` and checking how many jobs and merged items other projects have.
