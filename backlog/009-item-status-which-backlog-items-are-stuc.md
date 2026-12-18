---
id: 009
title: Item status: which backlog items are stuck and why
source: factory
---
## Goal

The owner's question "which items are stuck and why?" has no answer under src/ today: report.ts lists only jobs and the items that are done. This CLI joins the backlog directory with the jobs table and the parked:<id> state keys. It prints one line per item with its kernel status (done, running, pending, blocked, stuck, parked), the attempts it has used, and why it is stuck, parked or failing. Bad or starving items show up before more quota goes into them.

## Contract

## Command

`node src/items.ts --db <path> --backlog <dir> [--holdout <dir>] [--max-attempts <n>] [--status <s>] [--json]`

- `--db <path>` (required): a factory SQLite database. Open it with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`. Never write to it.
- `--backlog <dir>` (required): a directory of backlog items.
- `--holdout <dir>` (optional): a directory of hidden checks. If you leave it out, every item counts as having checks, so no item is `blocked`. If you give it and the directory doesn't exist, it counts as empty, which is not an error.
- `--max-attempts <n>`: a positive integer. Default `3`.
- `--status <s>`: one of `done`, `running`, `pending`, `blocked`, `stuck`, `parked`. Only matching items appear in `items` (JSON) and in the table rows (text). The summary counts still cover all items.
- `--json`: print JSON instead of text.
- Flags may come in any order.
- Exit codes:
  - 0 on success, including an empty backlog.
  - 2 on usage errors: missing `--db` or `--backlog`, a db file or backlog dir that doesn't exist, an unknown flag, a flag missing its value, `--max-attempts` that is not a positive integer, or an unknown `--status`. The message goes to stderr and stdout stays empty.

## Reading the backlog

- Files: every `*.md` in `--backlog` whose name does not start with `_`. Not recursive.
- Parse each file with `parseItem` from `kernel/backlog.ts`, which gives `id`, `title`, `priority` (default 100) and `source` (`human` or `factory`).
- If `parseItem` throws for a file, that file goes in `invalid` as `{ "file": <basename>, "error": <message> }` and processing continues. `invalid` is sorted by file name.
- An item has checks when `--holdout` is absent, or when the holdout dir contains a file ending in `.test.ts` whose name starts with `<id>-` or `<id>.`.
- Item order: `priority` ascending, then `id` by `localeCompare`. This matches `loadBacklog`.

## Data used

- `jobs` table via `db.jobsForItem(id)`, columns `id`, `status`, `started_at`, `failure`.
- `state` table via `db.getState('parked:<id>')`.
- Jobs whose `item_id` matches no backlog file are ignored.

## Status (first rule that matches wins; the same rules as `itemStatus` in kernel/backlog.ts)

1. any job is `merged` → `done`
2. any job is `running` → `running`
3. state `parked:<id>` is set and non-empty → `parked`
4. the number of `failed` jobs is ≥ max-attempts → `stuck`
5. the item has no checks → `blocked`
6. otherwise → `pending`

## Per-item fields

- `id`, `title`, `source`, `priority`, `status`
- `jobs`: the number of jobs for the item.
- `failed`: the number of those jobs with status `failed`.
- `attempts_left`: `0` if status is `done`, otherwise `max(0, max_attempts - failed)`.
- `last`: the job with the highest `id`, given as `{ "job": id, "status": status, "failure": failure-or-null }`, or `null` if the item has no jobs.
- `parked_reason`: the value of `parked:<id>`, or `null`.
- `reason`: a string.
  - For `parked` it is `parked_reason`.
  - For `stuck`, `running` and `pending` it is the first line of `last.failure`, if `last` exists and `last.failure` is a non-empty string.
  - For `blocked` it is `no hidden checks`.
  - Otherwise it is `""`.

## JSON output

```json
{"max_attempts":3,
 "counts":{"done":0,"running":0,"pending":0,"blocked":0,"stuck":0,"parked":0},
 "items":[{"id":"009","title":"...","source":"factory","priority":100,"status":"stuck","jobs":3,"failed":3,"attempts_left":0,
           "last":{"job":12,"status":"failed","failure":"gate \"holdout\" failed"},"parked_reason":null,"reason":"gate \"holdout\" failed"}],
 "invalid":[]}
```

- `counts` always has all six keys and counts every valid item, whatever `--status` says.

## Text output

- Line 1: `Items: N (done A, running B, pending C, blocked D, stuck E, parked F)`. N is the number of valid items.
- Line 2: a blank line.
- Then the table header `| id | status | failed | jobs | title | reason |`, the separator `|---|---|---|---|---|---|`, and one row per shown item in item order.
- In the `title` and `reason` cells, replace every `|` with `/`. Cut `reason` to 100 characters. If it was longer, the cut text is the first 99 characters followed by `…`.
- If there are invalid files, add a blank line and then one line per invalid file: `Invalid: <file>: <error first line>`.
- An empty backlog prints line 1 with all zeros, the blank line, the header and the separator.

## Tests

Write `test/items.test.ts`. Use a temp db built with `createJob` / `updateJob` / `setState`, and temp backlog and holdout dirs. Cover every status rule and its precedence, `--status`, the defaults and errors for `--holdout` and `--max-attempts`, invalid files, both output formats, exit code 2 cases, and that the db is unchanged afterwards.

## Why

I read the snapshot: 8 jobs, all merged on their first attempt. 84 `rate_limit` and 206 `tool` events. No failed or parked items yet. The charter names "Which items are stuck and why?" as a question the owner actually asks, and no existing tool answers it. report.ts lists jobs and done items. failures.ts groups failed jobs by cause, but not by item, and it ignores backlog files, `parked:` state and blocked items. job.ts explains one job. The kernel now writes its own items and parks them after calibration, and a streak of stuck or parked factory items stops proposing (kernel/run.ts:153-162). So seeing item-level status, and why, is about to matter most. It also serves backlog quality, priority 2: items without checks, and items whose files no longer parse, show up as `blocked` and `invalid`. The tool reuses the kernel's own `parseItem` and the exact `itemStatus` rules from kernel/backlog.ts, so its output agrees with what the orchestrator does. It reads the db only through FactoryDb. It doesn't overlap items 001–008, and at about 150–250 lines plus tests it fits in one session.
