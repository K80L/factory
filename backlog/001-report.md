---
id: 001
title: Markdown run report
priority: 1
---
## Goal

A command that summarizes what the factory has done, read from its SQLite database, so a person can see in ten seconds what happened overnight.

## Contract

Command: `node src/report.ts --db <path> [--since <date>]`

- `--db` is required. If it is missing, or the file does not exist, print an error to stderr and exit with code 2. Unknown flags: also exit 2.
- `--since` takes an ISO date or date-time (`2026-12-02` or `2026-12-02T09:00:00Z`, both UTC). Only jobs with `started_at` at or after it are counted and listed.
- Open the database read-only with `FactoryDb` from `kernel/db.ts`.
- Print Markdown to stdout and exit 0. The first four lines are exactly:

```
# Factory report
Jobs: <total> (merged <m>, failed <f>, interrupted <i>)
API-equivalent cost: $<sum of cost_usd, 2 decimals>
Items done: <ids of items with a merged job, sorted, comma+space separated, or "none">
```

  `interrupted` counts jobs with status `limited`, `errored` or `aborted`. `running` jobs count only toward the total.

- Then a blank line and a table with one row per job, ordered by job id ascending:

```
| job | item | attempt | status | started | minutes | cost |
|---|---|---|---|---|---|---|
| 2 | 001 | 2 | merged | 2026-12-02T09:00Z | 12.0 | $0.75 |
```

  `started` is UTC, formatted `YYYY-MM-DDTHH:MMZ`. `minutes` is `(ended_at - started_at)` in minutes with one decimal, or `-` if the job has not ended. `cost` is `$` plus 2 decimals.

- With zero jobs, print the four lines (`Jobs: 0 (merged 0, failed 0, interrupted 0)`, `$0.00`, `none`) and the table header.
