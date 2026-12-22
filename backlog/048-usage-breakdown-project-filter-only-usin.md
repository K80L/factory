---
id: 048
title: Usage breakdown: --project filter only, using project-of.ts
source: factory
---
## Goal

`node src/usage.ts` mixes the factory's and other projects' sessions, turns and cost. Add a `--project <name>` filter so the owner can see what one project costs per role and item. It is the same narrow shape as the merged quota (047) and proposals (045) filters.

## Contract

Change only `src/usage.ts` and add `test/usage-project.test.ts`. Tests build a temp db with `FactoryDb` (`createJob`, `event`) and call the exported functions. Do not edit `src/project-of.ts`. Import `projectOf` from it.

- `parseArgs` accepts `--project <name>` (the next argument) and returns it as `project`. A missing value, an empty value, or a value starting with `--` makes it throw. `main` prints the message to stderr and returns exit code 2. The usage line shows `[--project <name>]`. Without the flag, `project` is undefined.
- `summarizeUsage(sessions, tools, jobItems, project?)` takes an optional fourth argument. With it undefined, the result is the same as today.
- With `project` given, an `agent_result` or `tool` event is counted only if `projectOf(item)` equals the name (exact, case-sensitive). `item` is the `jobItems` entry for the event's `job_id`. Events with a null `job_id`, or a `job_id` not in `jobItems`, count as project `factory`. The totals (`sessions`, `turns`, `cost_usd`), `byRole`, `byItem` and `byTool` all use only the counted events. The `--since` filter still applies together with `--project`.
- A project with no matching events gives the same output as a database with no events today. Exit code is 0.
- With `--json`, the output gains a top-level field `project` holding the name. In text output, a line `Project: <name>` appears directly under the `# Usage` title line. Without `--project`, neither appears.

## Why

Scorecard "Other projects built out" fails (cookbook 0 merged) and the factory's self-share is 100% against a 20% cap, yet `src/usage.ts` still has only --db, --since and --json. Stuck item 038 tried this together with a by-project split and failed at the regression gate. Items 045 (proposals) and 047 (quota) merged once narrowed to the filter alone, reusing `projectOf` from 044, so this copies the shape that works: 5 bullets, no extra sections. Numbers it helps: cost and turns per project (a prerequisite for the scorecard's merged items per usage line). The owner can check it with `node src/usage.ts --db .factory/factory.db --project cookbook`. It is a visibility item, so no engine numbers move directly.
