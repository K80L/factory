# Live dashboard

```
node src/dashboard/server.ts --db .factory/factory.db [--port 4400]
```

Open the printed URL. The page polls `GET /api/state` every 3 s and shows:

- a banner: **running** (green), **paused** until a time (amber), **running but no
  events for 10+ min** (amber, possibly stuck), **NOT running** (red, heartbeat older
  than 20 s), or **can't reach server** (red);
- the current job (item, attempt, phase, how long, latest event);
- subscription usage windows from state key `usage`, and whether extra usage is off;
- the 50 newest jobs and the 100 newest events.

Files: `src/dashboard/state.ts` builds the snapshot (it opens the database read-only
for each request, so new rows show up immediately); `server.ts` is the CLI and HTTP
handler; `page.html` is the self-contained page. The JSON stays under 190 KB: long
strings, arrays and objects are cut down first, then the oldest rows are dropped.
