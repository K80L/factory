---
id: 038
title: Usage breakdown: filter and split by project
source: factory
---
## Goal

`src/usage.ts` learns about other projects. The owner can see how many sessions, turns and dollars the factory spends on each project, and on a single project with `--project`. The factory's engine and the scorecard can then judge cost per merge on other projects.

## Contract

## Contract

Change `src/usage.ts` only, plus tests in `test/usage-project.test.ts`.
Mirror what item 020 did for `src/failures.ts`.

### Project of an item
- An item id containing `:` belongs to the project named by the text before the first `:`.
- Any other item id, and the id `?`, belongs to the project `factory`.
- Export `projectOf(itemId: string): string` implementing this.

### CLI
- New optional flag: `--project <name>`.
  `node src/usage.ts --db <path> [--since <date>] [--project <name>] [--json]`.
- `--project` with no value, or with a value starting with `--`, exits non-zero with a message on stderr.
- With `--project <name>`, the by-role and by-item tables, the totals and the tool counts count only sessions and tool events whose job's item belongs to that project.
- Events whose job id is null or unknown belong to `factory`.
- A project with no matching events prints the normal empty output and exits 0.
- Without `--project`, all existing output is unchanged, except for the section below.

### By-project section
- Without `--project`, if at least one session belongs to a project other than `factory`, the text output ends with a heading line `## By project`, then a Markdown table with the header `| project | sessions | turns | cost_usd |`, one row per project sorted by project name ascending.
- If every session belongs to `factory`, there is no such section.
- With `--json`, the object gains a `projects` array of `{ project, sessions, turns, cost_usd }` with the same sort. It is present whenever `--project` is not given, and empty or all-`factory` data gives a one-row or empty array. With `--project <name>`, `projects` is omitted.

### Tests
- Temp `FactoryDb` fixtures with jobs for item ids `007`, `cookbook:001` and `cookbook:002`, each with `agent_result` events.
- `--project cookbook` sums only cookbook sessions. `--project factory` excludes them. An unknown project gives empty output and exit 0.
- The by-project rows and sort order in both text and JSON output.
- A null-job event counts as `factory`.
- Missing `--project` value exits non-zero.

## Why

The charter says to make the reports show other projects' items properly. `src/failures.ts`, `items.ts` and `job.ts` have been through that. `usage.ts`, `quota.ts`, `report.ts`, `calibration.ts` and `proposals.ts` have no project handling at all. A grep for "project" in them finds nothing. The scorecard's "Other projects built out" line is at 0 of 2, and its "first try on other projects" line is 0 of 0. Cookbook has no jobs yet, so the owner has no way to see what a project run costs. This is a small, self-contained contract of 4 bullet groups that copies a pattern that already merged (020). The goal is to avoid the contract-size failures that stuck 029, 036 and 015. It touches no engine prompt, so it can't hit the holdout or regression gates that blocked the recent prompt items. The owner can check it with `node src/usage.ts --db .factory/factory.db --project <name>` once another project has jobs.
