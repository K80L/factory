---
id: 002
title: Live dashboard
priority: 2
---
## Goal

A local web page that shows, live, what the factory is doing: whether it is running or paused, subscription usage, the current job and its phase, recent jobs and their outcomes, and a feed of recent events. Someone glancing at it should know within seconds whether the factory is working, stuck, or stopped.

## Contract

Command: `node src/dashboard/server.ts --db <path> [--port <n>]`

- `--db` is required. If it is missing or the file does not exist, print an error to stderr and exit with code 2.
- `--port` defaults to 4400. `--port 0` picks a free port.
- Listen on `127.0.0.1` only. Once listening, print exactly one line to stdout: `listening on http://127.0.0.1:<port>` with the real port.
- Open the database read-only with `FactoryDb` from `kernel/db.ts`. Never write to it. New rows written by the factory must show up without restarting the server.

`GET /api/state` → 200, `content-type: application/json`, body:

```json
{
  "factory": { "running": true, "phase": "building", "heartbeat": 1765980000000,
               "paused_until": null, "paused_reason": null },
  "usage": { "...": "the parsed JSON of state key 'usage', or null" },
  "jobs": [ "job rows (all columns from kernel/db.ts), newest first, at most 50" ],
  "events": [ { "id": 1, "ts": 0, "job_id": null, "kind": "phase", "data": { "parsed": "object" } } ]
}
```

- `factory.running` is true when state key `heartbeat` is within the last 20 seconds. `phase`, `heartbeat`, `paused_until`, `paused_reason` come from the state table (numbers as numbers, missing keys as null).
- `events`: newest first, at most 100, `data` parsed from its JSON string into an object.
- The response must stay under 200 KB however large the database grows. Send only what the page shows.

`GET /` → 200, `content-type: text/html`. One self-contained page (inline CSS and JS, no external resources) that fetches `/api/state` at least every 5 seconds and renders the sections above. Mark clearly when the factory is not running or is paused.

Any other path → 404.
