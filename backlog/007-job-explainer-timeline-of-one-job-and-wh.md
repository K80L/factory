---
id: 007
title: Job explainer: timeline of one job and why it ended
source: factory
---
## Goal

A CLI, `node src/job.ts`, that tells the full story of one job from the factory database: its row, a phase timeline with durations, every gate result, every agent session, tool-call counts, calibration runs, and the failure text. The owner uses it to answer "why did job N fail, and where did its time go?" without reading raw events. `src/failures.ts` gives the counts across jobs; this tool explains a single job.

## Contract

## Command

`node src/job.ts --db <path> [--json] <job-id>`

Implement in `src/job.ts`. Node built-ins only. The CLI runs only when `import.meta.main` is true. Never write to the database.

- `--db <path>` is required. Open it with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`.
- `<job-id>` is exactly one positional argument and must match `/^[1-9]\d*$/`.
- Arguments may appear in any order.
- **Exit 2** (message on stderr, nothing on stdout) for: an unknown flag (any argument starting with `--` other than `--db` and `--json`), a missing `--db`, a `--db` with no value or a value starting with `--`, a `--db` path that is not an existing file, no positional argument, more than one positional argument, or a positional that does not match the pattern above.
- **Exit 1** (message on stderr, nothing on stdout) when no job has that id (`db.job(id)` returns undefined).
- **Exit 0** otherwise.

## Data read

- The job row: `db.job(id)`. Columns used: `id`, `item_id`, `attempt`, `status`, `phase`, `branch`, `started_at`, `ended_at`, `cost_usd`, `turns`, `failure`, `commit_sha`.
- Every `events` row with `job_id = id`, ordered by `events.id` ascending (for example `db.recentEvents(Number.MAX_SAFE_INTEGER, id)` reversed). Fields used: `id`, `ts`, `kind`, `data`. Data that isn't valid JSON (or isn't a JSON object) is treated as `{}`.

## Exported pure function

```ts
export function explainJob(job: JobRow, events: EventRow[]): Explanation
```
(`JobRow` and `EventRow` come from `kernel/db.ts`. `events` may arrive in any order. The function sorts them by `id` ascending itself.) It returns exactly the object the `--json` mode prints.

## Explanation (the `--json` output: one JSON object followed by `\n`)

```json
{
  "job": {"id": 7, "item": "004", "attempt": 2, "status": "failed", "branch": "job/7-x", "started_at": 1765980000000, "ended_at": 1765980600000, "minutes": 10, "cost_usd": 0.75, "turns": 30, "commit_sha": null},
  "failure": "gate \"tests\" failed:\n...",
  "cause": "gate:tests",
  "phases": [{"phase": "setup", "ts": 1765980000000, "ms": 2000}],
  "gates": [{"gate": "tests", "ok": false, "ms": 812, "after": null, "detail": "first line of detail"}],
  "sessions": [{"role": "builder", "outcome": "success", "turns": 30, "cost_usd": 0.75}],
  "tools": [{"name": "Bash", "calls": 12}],
  "calibrations": [{"score": 0.6, "killed": 6, "total": 10}],
  "retries": 0
}
```

- `job`: copied from the row. `item` = `item_id`. `minutes` = `(ended_at - started_at) / 60000` rounded to 1 decimal (`Math.round(x * 10) / 10`), or `null` if `ended_at` is null.
- `failure`: the `failure` column as stored (null stays null).
- `cause`: `classifyFailure(status, failure)` imported from `src/failures.ts` when status is `failed`, `limited`, `errored` or `aborted`. Otherwise `null`.
- `phases`: one entry per `phase` event, in id order. `phase` = `data.phase` if it is a string, else `"?"`. `ts` = event ts. `ms` = ts of the next `phase` event minus this ts. For the last phase it is `job.ended_at - ts` if `ended_at` is not null, else `null`.
- `gates`: one entry per `gate` event, in id order. `gate` = `data.gate` (string, else `"?"`). `ok` = `data.ok === true`. `ms` = `data.ms` if it is a finite number, else `null`. `after` = `data.after` if it is a string, else `null`. `detail` = the first line of `data.detail` (text before the first `\n`), cut to at most 200 characters, `""` if `data.detail` is missing or not a string.
- `sessions`: one entry per `agent_result` event, in id order. `role` = `data.role` if it is a non-empty string, else `"builder"`. `outcome` = `data.outcome` if it is a string, else `null`. `turns` and `cost_usd` = the data value if it is a finite number, else 0.
- `tools`: one entry per distinct tool name among `tool` events. The name is `data.name` if it is a non-empty string, else `"unknown"`. Sorted by `calls` descending, then `name` ascending (code-unit comparison).
- `calibrations`: one entry per `calibration` event, in id order. `killed` and `total` = finite numbers, else 0. `score` = `data.score` if it is finite, else `killed/total` when `total > 0`, else 0.
- `retries`: the number of `api_retry` events.
- Every other event kind is ignored. A job with no events gives empty arrays and `retries: 0`.

## Text output (default)

The lines below in this order. `<x>` placeholders are filled from the Explanation. Times are UTC `YYYY-MM-DDTHH:MM:SSZ`.

```
# Job <id> (item <item>, attempt <attempt>): <status>
Started: <started_at time>  Minutes: <minutes with 1 decimal, or ->  Cost: $<cost_usd, 2 decimals>  Turns: <turns>
Cause: <cause, or ->
```
Then, only if `failure` is not null: a blank line, `## Failure`, then the failure text cut to its first 20 lines.

Then a blank line, `## Phases`, and one line per phase: `- <phase> <s>s` where `<s>` = `ms/1000` with 1 decimal, or `- <phase> -` when `ms` is null. If there are no phases, the single line `(none)`.

Then a blank line, `## Gates`, and one line per gate: `- <gate> PASS` or `- <gate> FAIL`, followed by ` (after <after>)` when `after` is not null, followed by `: <detail>` when `ok` is false and `detail` is non-empty. `(none)` if there are none.

Then a blank line, `## Sessions`, one line per session: `- <role> <outcome or -> turns=<turns> cost=$<cost_usd 2 decimals>`. `(none)` if there are none.

Then a blank line, `## Tools`, one line per tool: `- <name> <calls>`. `(none)` if there are none.

Then, only if there are calibrations: a blank line, `## Calibration`, one line per run: `- <killed>/<total> (<round(score*100)>%)`.

Then, only if `retries > 0`: a blank line, `API retries: <retries>`.

## Tests

`test/job.test.ts` builds temp databases with `FactoryDb` (`createJob`, `updateJob`, `event(kind, data, jobId)`). It covers: a failed job with phases, a failing gate, a strengthened `after` gate, sessions, tools, a calibration and an api_retry; a merged job (cause null, no Failure section); a running job (minutes null, last phase ms null); a job with no events; events belonging to other jobs being ignored; malformed `data`; both output modes; and exit codes 2 and 1. It calls `explainJob` directly and also runs the CLI.

## Why

Charter priority 1 is understanding failures, and the charter names "Why did this job fail?" as a question the owner asks. Existing tools answer it only in aggregate: `src/failures.ts` gives a cause and the first line of the failure text, `src/usage.ts` gives totals by role and item, `src/calibration.ts` gives kill rates, and `src/report.ts` gives a row per job. None of them shows one job in full: which phase it reached, how long each phase took, which gate failed with what detail, whether checks were strengthened (`gate` events with `after: 'strengthen'`), how many sessions and turns it used, which tools dominated, and whether the API retried. I read `kernel/run.ts` and `kernel/agent.ts`, and the event shapes are fixed by the kernel: `phase{phase}`, `gate{gate,ok,ms,detail,after}`, `agent_result{role,outcome,turns,cost_usd}`, `tool{name}`, `calibration{score,killed,total}`, `api_retry`. That makes the contract exactly testable with `FactoryDb.event()` fixtures. The tool reuses `classifyFailure` from 003, so it adds no overlap. The snapshot shows 6 of 6 jobs merged so far, but factory-written items now go through calibration, strengthening and parking. The first failed or parked job is likely soon, and this is the tool the owner will open first when it happens. It fits one session: about 200–300 lines plus tests, built-ins only, read-only. (A command to sample the snapshot's raw events was denied because it needed approval, so the field shapes come from the kernel source, not from live rows.)
