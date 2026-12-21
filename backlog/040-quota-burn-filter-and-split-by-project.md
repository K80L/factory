---
id: 040
title: Quota burn: filter and split by project
source: factory
---
## Goal

`node src/quota.ts` reports plan-window usage by role and item but treats other projects' items (`<name>:<id>`) as plain items. Add a `--project <name>` filter and a per-project split, so the owner can see how much of the weekly quota goes to the factory itself and how much to each other project. This feeds the "factory share of usage" and "merged items per 10% of weekly usage" scorecard lines.

## Contract

Change `src/quota.ts` and add `test/quota-project.test.ts`. Tests build a temp db with `FactoryDb` (`createJob`, `event`) and run the CLI or its exported functions.

- Project of a job: the part of `jobs.item_id` before the first `:`. An item id with no `:` belongs to project `factory`. Events with a null job id or a job id not in `jobs` belong to `factory`. The same rule applies to events whose job is found in `jobs`.
- New flag `--project <name>`: only sessions and tools of jobs in that project are counted. A missing value, or a value starting with `--`, is an error as for the other flags: message on stderr, non-zero exit. A project with no jobs gives the same empty output as a window with no data today, exit 0.
- Without `--project`, the Markdown output gains a section with the heading `## By project`. It has one row per project with the same measures the existing window table gives per role, sorted by those measures descending and then by name. With `--project`, the section is left out.
- With `--json`, the output gains a top-level key `projects`, an object keyed by project name whose values have the same fields as one existing role entry. Existing keys keep their meaning. With `--project`, `projects` has only that project.
- Tests cover: id with and without `:`, null-job events, an unknown job id, `--project` for a project with data, `--project` for an unknown project, a missing flag value, and both output formats.

## Why

The scorecard's weakest line is "Other projects built out" (0 of 2), and the factory's own share is 100% against a 20% cap, but `quota.ts` cannot show that split. The charter asks for the reports to show other projects properly. `failures.ts`, `items.ts`, `job.ts` and `report.ts` (039) already do. 038 did the same for `usage.ts` and is stuck at the regression gate, so this item avoids touching `usage.ts` and uses a small contract of 5 bullets, as the size guide asks. It is no duplicate of 038 because it is limited to `quota.ts`. The owner can check it by running `node src/quota.ts --db .factory/factory.db` and reading the `## By project` section. No engine numbers move. It is a visibility item that serves the self-share cap.
