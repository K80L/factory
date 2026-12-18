---
id: 006
title: Calibration report: which planted bugs the checks miss
source: factory
---
## Goal

A CLI, `node src/calibration.ts`, that reads the `calibration` events from the factory database. It shows each calibration run's score, flags runs below the kill-rate threshold, and groups the surviving planted bugs by mutation kind and by file. The owner uses it to see how close items come to being parked, and which kinds of bugs the hidden checks keep missing. Those are the checks that "catch the fewest planted bugs" from the charter.

## Contract

## Command

`node src/calibration.ts --db <path> [--since <date>] [--min <rate>] [--json]`

Implement in `src/calibration.ts`. Node built-ins only. Never write to the database.

- `--db <path>` is required. Open it with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`.
- `--since <date>` keeps only events with `events.ts >= parseSince(date)`, where `parseSince` is the function exported from `src/report.ts`.
- `--min <rate>` is the kill-rate threshold, a number from 0 to 1 inclusive (for example `0.7`). The default is `0.7`. A run is **below** the threshold when `score < min`.
- `--json` prints exactly one JSON object followed by `\n`, instead of text.
- Arguments may appear in any order.
- Bad input exits with code **2**, writes an error message to stderr and writes nothing to stdout. Bad input means:
  - an unknown argument;
  - a missing `--db`;
  - a missing or empty value for `--db`, `--since` or `--min`, or a value that starts with `--`;
  - a `--db` path that is not an existing file;
  - an invalid `--since` date (`parseSince` throws or returns NaN);
  - a `--min` value that is not a finite number in [0, 1].
- Success exits with code **0**.
- The CLI runs only when `import.meta.main` is true.

## Data read

Only `events` rows with `kind = 'calibration'`, ordered by `events.id` ascending. The fields used are `id`, `ts`, `job_id`, and these keys from the JSON in `data`: `item`, `source`, `score`, `killed`, `total`, `baselineOk`, `survivors`.

Missing data is handled like this:
- `data` that is not valid JSON is treated as `{}`.
- `item`: a non-empty string, else `"?"`.
- `source`: a non-empty string, else `"unknown"`.
- `killed` and `total`: finite numbers, else 0.
- `score`: a finite number, else `killed / total` when `total > 0`, else 0.
- `baselineOk`: `true` unless the value is exactly `false`.
- `survivors`: the string elements of the array, else `[]`. Non-string elements are ignored.
- `job_id`: the column value. It may be null.

**round**: number the calibration events that share the same non-null `job_id` 1, 2, … in id order. Events with a null `job_id` are always round 1. Round 2 means the run happened after the checks were strengthened.

## Exported functions (pure)

```ts
export interface Survivor { file: string; line: number; from: string; to: string; kind: 'operator' | 'string' | 'boolean' | 'number' | 'unparsed'; code: string }
export function parseSurvivor(s: string): Survivor
export function summarizeCalibration(rows: { id: number; ts: number; job_id: number | null; data: string }[], min: number): Report
```

`parseSurvivor` matches `s` against `/^(.+?):(\d+)  (.+?) → (.+?)   in: (.*)$/`. That is the format of `describeMutant` in `kernel/mutate.ts`: two spaces after the line number, ` → ` between from and to, and three spaces before `in: `.
- On a match: `file` = group 1, `line` = Number(group 2), `from` = group 3, `to` = group 4, `code` = group 5.
- On no match: `{ file: "?", line: 0, from: "", to: "", kind: "unparsed", code: s }`.

`kind` is decided by the first matching rule, applied to `from`:
1. `from` is exactly `true` or `false` → `boolean`
2. `from` matches `/^\d+$/` → `number`
3. `from` starts with `'`, `"` or a backtick → `string`
4. otherwise → `operator`

`summarizeCalibration` takes rows already ordered by id. It returns the JSON object described below and applies no time filter.

## JSON output (`--json`)

```json
{
  "min": 0.7,
  "runs": [{ "id": 81, "job": 2, "item": "002", "source": "human", "round": 1, "score": 0.3333, "killed": 10, "total": 30, "baselineOk": true, "below": true, "survivors": 15 }],
  "summary": { "runs": 1, "below": 1, "meanScore": 0.3333, "killed": 10, "total": 30 },
  "byKind": [{ "kind": "string", "survivors": 9 }],
  "byFile": [{ "file": "src/dashboard/server.ts", "survivors": 4, "items": ["002"] }]
}
```

- `runs`: one entry per calibration event, in id order. `job` is `job_id` (or null). `survivors` is the number of survivor strings recorded. `below` is `score < min`.
- `score` and `meanScore` are rounded to 4 decimals with `Math.round(x * 1e4) / 1e4`. The comparison with `min` uses the unrounded score.
- `summary.runs` is the number of runs, and `summary.below` is how many of them are below the threshold. `summary.meanScore` is the mean of the unrounded scores, then rounded, or 0 when there are no runs. `summary.killed` and `summary.total` are sums over all runs.
- `byKind` has one entry per kind among all survivors of all runs, and only kinds that occur. It is sorted by `survivors` descending, then `kind` ascending.
- `byFile` has one entry per `file` among all parsed survivors (`kind` ≠ `unparsed`). `items` lists the distinct run `item` values, sorted ascending. It is sorted by `survivors` descending, then `file` ascending.
- All ascending sorts use plain code-unit string comparison.
- With no calibration events in the window, the output is `{"min":<min>,"runs":[],"summary":{"runs":0,"below":0,"meanScore":0,"killed":0,"total":0},"byKind":[],"byFile":[]}`.

## Text output (default)

1. `# Calibration`
2. `Runs: <runs>, below <min>: <below>, mean score: <meanScore as a percentage, 0 decimals>%, caught <killed>/<total>`. `<min>` is printed with `String(min)`. Example: `Runs: 4, below 0.7: 1, mean score: 72%, caught 86/120`.
3. A blank line, then `## Runs`, the header `| event | job | item | source | round | score | caught | baseline | below |`, its separator `|---|---|---|---|---|---|---|---|---|`, and one row per run in id order: `| <id> | <job or -> | <item> | <source> | <round> | <score as a percentage, 0 decimals>% | <killed>/<total> | <ok or FAILED> | <yes or no> |`.
4. A blank line, then `## Survivors by kind`, the header `| kind | survivors |`, its separator, and the rows in `byKind` order.
5. A blank line, then `## Survivors by file`, the header `| file | survivors | items |`, its separator, and the rows in `byFile` order. `items` is joined with `, `.

A section with no rows prints its heading, header and separator only. Percentages use `Math.round(score * 100)`.

## Tests

`test/calibration.test.ts` builds temp databases with `FactoryDb` (`createJob`, `event('calibration', data, jobId)`). The tests cover:
- `parseSurvivor` on each kind, and on an unparseable string;
- round numbering, including two calibration events in one job;
- defaults for missing or invalid fields and invalid JSON;
- `--min` changing `below`;
- `--since`;
- both output formats and sort orders;
- the empty database;
- every exit-2 case;
- the database file being unchanged after a run.

## Why

I looked at the snapshot first. All 5 jobs merged, and `node src/failures.ts` reports 0 unsuccessful jobs, so there is nothing to group by cause yet. The likeliest way the next factory item will fail is calibration. In `kernel/run.ts`, a factory item whose hidden checks catch fewer than `minKillRate` (0.7) of the planted bugs is sent to strengthening. If it still scores below 0.7 after that, it is parked as `aborted` and counted toward the proposal streak.

The snapshot's 4 calibration events scored 0.33 (item 002, human), 0.90, 0.83 and 0.80. Items 004 and 005 merged with little room above 0.7. Each event records up to 15 survivors in the `describeMutant` format. In the snapshot the survivors follow clear patterns: many are string-literal mutations (`'duplicate-id' → 'duplicate-id_'`), and there are `?? → ||` mutations and `true → false` on `readOnly`. No tool under `src/` reads these events. `report.ts`, `failures.ts`, `usage.ts` and `lint-backlog.ts` ignore them, and `kernel/line.ts` only shows the latest score.

The charter names "checks that catch the fewest planted bugs" and says to understand failures before they happen. This tool shows how close each item came to being parked, and which mutation kinds and files keep surviving. That points to which kinds of hidden checks are weak. It doesn't overlap 003 (job failure text), 004 (item files) or 005 (sessions and turns). It reads only `events` through `FactoryDb`, and the survivor format and kind rules come straight from `kernel/mutate.ts`, so it can be tested exactly. It should take roughly 200–300 lines plus tests, which fits one session.
