---
id: 049
title: Calibration report: --project filter only, using project-of.ts
source: factory
---
## Goal

`node src/calibration.ts` mixes the factory's planted-bug runs with other projects' runs. Add a `--project <name>` filter so the owner can see how well hidden checks work on one project (for example cookbook). It is the same narrow shape as the merged quota (047), usage (048) and proposals (045) filters.

## Contract

Change only `src/calibration.ts` and add `test/calibration-project.test.ts`. Do not edit `src/project-of.ts`. Import `projectOf` from it. Tests build a temp db with `FactoryDb` (`createJob`, `event`) with `calibration` events, and call the exported functions or `main`'s CLI via `node src/calibration.ts`.

- `parseArgs` accepts `--project <name>` (the next argument) and returns it as `project`. A missing value, an empty value, or a value starting with `--` makes it throw. `main` prints the message to stderr, prints nothing to stdout, and returns exit code 2. The usage line shows `[--project <name>]`. Without the flag, `project` is undefined.
- A new exported function `filterCalibrationByProject(rows: CalibrationRow[], project?: string): CalibrationRow[]` returns a copy of `rows` in the same order. With `project` undefined it keeps every row. Otherwise it keeps a row only if `projectOf(item)` equals `project` (exact, case-sensitive), where `item` is the string field `item` of the row's `data` JSON. If `data` is not valid JSON, or `item` is missing or not a non-empty string, the row's project is `factory`.
- `main` applies the filter after the `--since` read and before `summarizeCalibration`, so `runs`, `summary`, `byKind`, `byFile` and the per-job `round` numbers are computed from the kept rows only. `--min` and `--since` still apply together with `--project`. `summarizeCalibration` itself keeps its current signature and behavior.
- A project with no matching rows gives the same report as a database with no calibration events today, and exit code 0. An unknown project is not an error.
- With `--json`, the output gains a top-level field `project` holding the name. In text output, the first line (the title) is followed by ` (project: <name>)`. Without `--project`, neither appears and the output is the same as today.

## Why

Scorecard lines "Other projects built out: 0 of 2" and "Planted bugs caught by hidden checks" (priority 4, hidden checks for any language) need per-project visibility, and `calibration.ts` is the last of the main reports without a `--project` filter (failures, items, report, proposals, quota and usage have one). Stuck item 043 tried this with a 5-section contract and failed at the holdout gate. Its project detection rested on a `project` field in the event data that the calibration events may not carry. This version derives the project from `data.item` using `projectOf`, which is how 045, 047 and 048 merged once narrowed, and it states the fallback to `factory` for unreadable data up front. The owner can check it with `node src/calibration.ts --db .factory/factory.db --project cookbook`. It is a visibility item, so engine numbers do not move directly. It should lower the stuck/parked share by replacing a stuck item with a merged one.
