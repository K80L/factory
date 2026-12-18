---
id: 008
title: Quota burn: plan-window usage by role and item
source: factory
---
## Goal

The factory runs on a Pro subscription. Its real limit is the plan's rolling usage windows (five_hour, seven_day), not dollars. This CLI reads the `rate_limit` events in the log and reports how many percentage points of each window went to each role (builder, proposer, examiner) and backlog item. The owner can then see what eats the quota and what triggers pauses.

## Contract

## Command

`node src/quota.ts --db <path> [--window <name>] [--since <date>] [--json]`

- `--db <path>` (required): path to a factory SQLite database. Open it with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`. The tool must never write to the database.
- `--window <name>`: report only this window name (for example `five_hour`). If no reading has that window, the output has no windows. That is not an error.
- `--since <date>`: anything `Date.parse` accepts. Only events with `ts >= since` (ms) are used. Readings before `since` are ignored completely, including as baselines.
- `--json`: print the JSON described below instead of text.
- Flags may come in any order.
- Exit codes:
  - 0 on success, including when there are no readings.
  - 2 on usage errors: missing `--db`, a db file that doesn't exist, an unknown flag, a flag missing its value, or an unparseable `--since`. The message goes to stderr and nothing goes to stdout.

## Data used

- `events` table, columns `id`, `ts`, `job_id`, `kind`, `data`:
  - Rows with `kind = 'rate_limit'` are readings.
  - Rows with `kind = 'pause'` are only counted.
- `jobs` table, columns `id` and `item_id`: map an event's `job_id` to its item.
- A reading's `data` is JSON that may contain `role` (string) and `unifiedWindows`: an object mapping window name to `{ utilization?: number, resetsAt?: number }`.
- If `data` is not valid JSON, or is not an object, the event is skipped and counted in `skipped`.
- A window entry whose `utilization` is not a finite number is ignored for that window only. It is not counted in `skipped`.

## Attribution (bucket of a reading)

- If `job_id` is not null: role = `data.role` if it is a string, otherwise `"builder"`. Item = that job's `item_id`, or `"?"` if no such job row exists.
- If `job_id` is null: role = `data.role` if it is a string, otherwise `"unknown"`. Item = `null`.

## Points (per window, computed independently for each window name)

1. Collect every reading that has a valid utilization for the window. Sort by `ts` ascending, then by `id` ascending.
2. The first reading contributes 0 points.
3. For every later reading `cur` with predecessor `prev`:
   - If `cur.resetsAt === prev.resetsAt` (both missing also counts as equal), `delta = max(0, cur.utilization - prev.utilization)`.
   - Otherwise the window has reset: `resets += 1` and `delta = 0`.
4. Credit `delta * 100` percentage points to `cur`'s bucket.
5. Every reading also adds 1 to its bucket's `readings`, including readings that contribute 0.
6. `points` for a row = the bucket's raw sum rounded to 1 decimal (`Math.round(x * 10) / 10`). `total_points` = the raw sum over the whole window, rounded the same way.

## JSON output (`--json`)

```json
{
  "windows": [
    {
      "window": "five_hour",
      "readings": 12,
      "resets": 0,
      "first": 0.17,
      "last": 0.5,
      "max": 0.5,
      "total_points": 33.0,
      "rows": [ { "role": "builder", "item": "002", "points": 17.0, "readings": 9 } ]
    }
  ],
  "pauses": 1,
  "skipped": 0
}
```

- `windows` is sorted by window name ascending.
- `first`, `last` and `max` are the raw utilization fractions of the window's first reading, last reading and highest reading.
- `rows` has one entry per bucket that has at least one reading in that window. Sort by `points` descending, then `role` ascending, then `item` ascending, with `null` items last.
- `pauses` = the number of `pause` events in range.
- `skipped` = the number of malformed `rate_limit` events in range.
- With no readings: `{"windows":[],"pauses":N,"skipped":N}`.

## Text output (default)

- For each window, in the same order as JSON:
  - A line containing the window name.
  - A Markdown table with header `| role | item | points | readings |`.
  - One line per row, in the same order as JSON: `| <role> | <item> | <points> | <readings> |`.
    - `<item>` is `-` when the item is null.
    - `<points>` always has exactly one decimal (`17.0`).
  - A line containing `total <total_points one decimal>`.
- If there are no windows, print one line containing `No rate_limit readings`.
- Other wording is free.

## Files

- `src/quota.ts`, exporting `quotaReport(db: FactoryDb, opts: { window?: string; since?: number }): QuotaReport`, which returns the JSON object above.
- `test/quota.test.ts`, with fixtures built through `FactoryDb.event()` / `createJob()` on a temp file.
- The tests must cover at least: a window reset, a negative delta clamped to 0, a null `job_id` with a role, a missing job row (`"?"`), `--since` dropping the baseline, and exit code 2 cases.

## Why

The snapshot has 72 `rate_limit` events, more than any other kind except `tool`, and one `pause`. The owner has decided the factory runs on a Pro subscription with no extra billing, so the binding limit is the plan's usage windows. The API-equivalent dollars that `src/usage.ts` (item 005) reports are not that limit, and no tool in `src/` analyses quota utilization. The dashboard and `kernel/status.ts` only show the latest percentage.

The data shows clear differences:
- Job 2 (item 002) pushed the five_hour window from 33% to 50% by itself, while jobs 1, 3 and 4 used about 1 to 3 points each.
- The proposer and examiner sessions together took several points per proposal (for example 64% to 73% around item 004).

Nobody can currently see this split, and it decides how many items fit before a pause. This is charter priority 3 (usage and efficiency). Priorities 1 and 2 already have tools: failures (003), job explainer (007) and backlog linter (004). With 0 failed jobs so far there is little new failure data to mine.

The contract states the tables and columns used, the exact rules for crediting points across window resets, how malformed data is handled, and the output formats. It fits one builder session: a single CLI of about 200 to 300 lines plus tests.
