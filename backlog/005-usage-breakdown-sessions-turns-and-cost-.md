---
id: 005
title: Usage breakdown: sessions, turns and cost by role and item
source: factory
---
## Goal

A CLI, `node src/usage.ts`, that answers "where does usage go?" from the event log. It shows sessions, turns and API-equivalent cost split by session role (builder, proposer, examiner), by backlog item, and by tool name. The owner uses it to spot expensive items and roles, and sessions that use a lot of turns.

## Contract

## Command

`node src/usage.ts --db <path> [--since <date>] [--json]`

- `--db <path>` is required. It points to a factory SQLite database. Open it read-only with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`. The file must never be modified.
- `--since <date>` keeps only events with `events.ts >= parseSince(date)`. Parse the date with `parseSince` exported from `src/report.ts` (an ISO date or date-time, UTC unless an offset is given). Without it, all events are used.
- `--json` prints one JSON object followed by `\n`, instead of text.
- Bad input exits with code **2**, writes an error message to stderr and writes nothing to stdout. Bad input means: an unknown argument, a missing or empty value for `--db` or `--since`, a value that starts with `--`, an invalid `--since` date, a missing `--db` flag, or a `--db` path that isn't an existing file. Arguments may appear in any order.
- Success exits with code **0**.

## Data read

- `events` rows with `kind = 'agent_result'`: one row per session. Fields used: `ts`, `job_id`, and from the JSON in `data`: `role`, `turns`, `cost_usd`.
- `events` rows with `kind = 'tool'`: one row per tool call. Fields used: `ts`, `job_id`, and `data.name`.
- `jobs.item_id`, used to map `job_id` to an item.

### Normalisation rules

- **role**: `data.role` if it is a non-empty string. Otherwise `"builder"` if `job_id` is not null (older builder rows have no role). Otherwise `"unknown"`.
- **turns**: `data.turns` if it is a finite number, else 0. The same rule applies to **cost** with `data.cost_usd`.
- **item**: the `item_id` of the job whose `id = job_id`. If `job_id` is null the event has no item and is left out of `byItem` (it is still counted in totals and in `byRole`). If `job_id` is not null but no job has that id, the item is `"?"`.
- **tool name**: `data.name` if it is a non-empty string, else `"unknown"`.
- Rows whose `data` is not valid JSON are treated as `{}`.

## JSON output (`--json`)

```json
{
  "sessions": 8, "turns": 70, "cost_usd": 4.1234,
  "byRole":  [{ "role": "builder", "sessions": 4, "turns": 50, "cost_usd": 3.29, "maxTurns": 24 }],
  "byItem":  [{ "item": "002", "sessions": 1, "turns": 24, "cost_usd": 1.89, "toolCalls": 30 }],
  "byTool":  [{ "name": "Bash", "calls": 40 }]
}
```

- `sessions` is the number of `agent_result` events in the window. `turns` and `cost_usd` are the sums of their normalised values. All cost values are rounded to 4 decimal places (`Math.round(x * 1e4) / 1e4`).
- `byRole` has one entry per role that appears. `maxTurns` is the largest normalised `turns` of a single session in that role. Sort by `cost_usd` descending, then `role` ascending.
- `byItem` has one entry per item that has at least one `agent_result` **or** `tool` event in the window. `sessions`, `turns` and `cost_usd` come from `agent_result` events. `toolCalls` counts `tool` events whose `job_id` maps to that item. Entries with no sessions have `sessions: 0, turns: 0, cost_usd: 0`. Sort by `cost_usd` descending, then `item` ascending.
- `byTool` has one entry per tool name among all `tool` events in the window, including events with a null `job_id`. Sort by `calls` descending, then `name` ascending.
- Ascending sorts use plain code-unit string comparison.
- An empty database, or a window with no events, prints `{"sessions":0,"turns":0,"cost_usd":0,"byRole":[],"byItem":[],"byTool":[]}`.

## Text output (default)

Lines in this order:

1. `# Usage`
2. `Sessions: <sessions>, turns: <turns>, cost: $<cost_usd with exactly 2 decimals>`
3. Followed, for each of the three sections, by a blank line, a heading line, then a Markdown table:
   - `## By role`, header `| role | sessions | turns | max turns | cost |`, rows `| <role> | <sessions> | <turns> | <maxTurns> | $<cost 2 decimals> |`
   - `## By item`, header `| item | sessions | turns | tool calls | cost |`, rows `| <item> | <sessions> | <turns> | <toolCalls> | $<cost 2 decimals> |`
   - `## By tool`, header `| tool | calls |`, rows `| <name> | <calls> |`
   - Each header line is followed by its `|---|...|` separator line, with one `---` per column. Rows follow the same order as in the JSON.
   - A section with no rows prints the heading, header and separator, and no rows.

## Exports (for tests)

`src/usage.ts` exports `summarizeUsage(sessions, tools, jobItems)`. Its arguments are:
- `sessions`: `{ ts: number, job_id: number | null, data: string }[]` from `agent_result` rows
- `tools`: the same shape, from `tool` rows
- `jobItems`: `Map<number, string>` from job id to item id

It returns the JSON object above, with no time filtering. The CLI must only run when `import.meta.main` is true.

## Tests

`test/usage.test.ts` builds fixtures with `FactoryDb` on a temp file using `event()` and `createJob()`. It covers role inference for rows without a role, `"?"` for unknown job ids, null-job events, `--since`, both output formats, sort order, the empty database case, exit code 2 cases, and the database being unchanged after a run.

## Why

Charter priorities 1 and 2 are done: 003 groups failures by cause and 004 lints backlog items. Priority 3, "where sessions and turns go", has no tool yet. `src/report.ts` only shows per-job cost from the `jobs` table. That leaves out proposer and examiner sessions, which in the snapshot are logged as `agent_result` events with `job_id` null (proposer $0.30 over 7 turns, examiner $0.66 over 9 turns). These sessions are a real share of usage that nothing reports today. The snapshot also has 70 `tool` events with a `name` field and 8 `agent_result` events. Builder sessions range from 7 turns (job 1) to 24 turns (job 2, $1.89), a spread worth surfacing. One older builder row has no `role` field, so the contract defines how to infer it. The tool reuses `parseSince` and the CLI conventions from report.ts and failures.ts, does not overlap them, and fits in one session (about 150–250 lines plus tests).
