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
- `--port` defaults to 4400. `--port 0` picks a free port. A `--port` that isn't a whole number from 0 to 65535: error on stderr, exit 2.
- Listen on `127.0.0.1` only. Once listening, print exactly one line to stdout: `listening on http://127.0.0.1:<port>` with the real port.
- Open the database read-only with `FactoryDb` from `kernel/db.ts`. Never write to it. New rows written by the factory must show up without restarting the server.

`GET /api/state` → 200, `content-type: application/json; charset=utf-8`, body:

```json
{
  "factory": { "running": true, "phase": "building", "heartbeat": 1765980000000,
               "paused_until": null, "paused_reason": null },
  "usage": { "...": "the parsed JSON of state key 'usage', or null" },
  "jobs": [ "job rows (all columns from kernel/db.ts)" ],
  "events": [ { "id": 1, "ts": 0, "job_id": null, "kind": "phase", "data": { "parsed": "object" } } ]
}
```

- `factory.running` is true when state key `heartbeat` is at most 20 seconds old (`now - heartbeat <= 20000`). `phase`, `heartbeat`, `paused_until`, `paused_reason` come from the state table (numbers as numbers, missing keys as null).
- `jobs`: the 50 newest jobs (highest id first), or all of them if there are fewer.
- `events`: the 100 newest events (highest id first), or all of them if there are fewer, with `data` parsed from its JSON string into an object.
- Trimming: any string longer than 600 characters inside event `data`, `usage`, or a job's text fields is cut to its first 600 characters followed by `…`. Arrays and objects inside event `data` keep at most their first 60 elements or keys. Everything else is returned exactly as stored.
- The response must stay under 200 KB however large the database grows. If the trimming above isn't enough, strings may be cut shorter (never below 24 characters plus `…`), and then the oldest events and jobs dropped first.
- Query strings are ignored: `/api/state?t=1` is the same as `/api/state`.

`GET /` (query string ignored) → 200, `content-type: text/html; charset=utf-8`. One self-contained page (inline CSS and JS, no external resources) that fetches `/api/state` at least every 5 seconds and renders the sections above. Mark clearly when the factory is not running or is paused.

If the database can't be read (for example, the file was deleted while the server runs), `GET /api/state` → 500 with `content-type: application/json; charset=utf-8` and a body `{"error": "<message>"}`.

`HEAD` works like `GET` without a body. Methods other than `GET` and `HEAD` → 405. Any other path → 404 with `content-type: text/plain; charset=utf-8`.
