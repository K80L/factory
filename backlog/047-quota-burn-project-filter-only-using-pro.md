---
id: 047
title: Quota burn: --project filter only, using project-of.ts
source: factory
---
## Goal

`node src/quota.ts` mixes the factory's and other projects' plan-window usage. Add a `--project <name>` filter, so the owner can see how much of the weekly quota one project uses. This feeds the scorecard's self-share (cap 20%) and usage-per-merge lines.

## Contract

Change only `src/quota.ts` and add `test/quota-project.test.ts`. Tests build a temp db with `FactoryDb` (`createJob`, `event`) and call the exported functions. Do not edit `src/project-of.ts`. Import `projectOf` from it.

- `parseArgs` accepts `--project <name>` (the next argument). A missing value, an empty value, or a value starting with `--` makes `parseArgs` throw. `main` prints the message to stderr and returns a non-zero code. The usage line shows `[--project <name>]`.
- `quotaReport(db, opts)` accepts an optional `opts.project`. With it undefined, the result is the same as without it.
- With `project` given, only `rate_limit` events whose `job_id` maps through the `jobs` table to an `item_id` with `projectOf(item_id) === project` are counted (exact, case-sensitive). Events with a null `job_id`, or a `job_id` not found in `jobs`, count as project `factory`. All other filters (`--window`, `--since`) still apply together with `--project`.
- A project with no matching events gives the same output as a database with no rate-limit events today. Exit code is 0.
- With `--json`, the output gains a top-level field `project` holding the name. In text output, a line `Project: <name>` appears directly under the title line. Without `--project`, neither appears.

## Why

Scorecard "Other projects built out" fails (cookbook 0 merged) and the factory's own usage share is 100% against a 20% cap, yet `src/quota.ts` takes no project filter (its parseArgs only knows --db, --window, --since, --json). The charter asks for reports that show other projects properly. Stuck item 040 tried this plus a "By project" split. The snapshot shows its related stuck siblings fail the hidden check on combining `--project` with `--since` and on the extra output sections. This version drops the split section, reuses the now-merged `projectOf` helper (044), and follows the merged proposals.ts shape (045: marker line under the title, `project` JSON field). It has 5 bullets, within the size guide. The owner can check it with `node src/quota.ts --db .factory/factory.db --project cookbook`. No engine numbers move. It is a visibility item for the self-share cap.
