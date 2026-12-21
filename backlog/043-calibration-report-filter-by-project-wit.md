---
id: 043
title: Calibration report: filter by project with --project
source: factory
---
## Goal

`src/calibration.ts` mixes the factory's own calibration runs with other projects' runs, so the owner cannot see how well hidden checks catch planted bugs on one project (for example cookbook). Add a `--project <name>` filter so the planted-bug numbers of other projects can be read on their own. Used by the owner when judging the scorecard line "Planted bugs caught by hidden checks" and priority 4 (hidden checks that work for any language).

## Contract

Change only `src/calibration.ts` and add tests in `test/calibration-project.test.ts`. Do not change the existing output when `--project` is absent.

## CLI
- New optional flag `--project <name>`. Usage line becomes `usage: node src/calibration.ts --db <path> [--since <date>] [--min <rate>] [--project <name>] [--json]`.
- A missing value for `--project` (last argument, or next token starts with `--`) is a usage error: message on stderr, exit code 2, nothing on stdout. An empty-string name is also a usage error.
- `--project factory` selects the factory's own runs. Any other name selects runs of that project.

## Which runs belong to which project
- Read the `calibration` events from table `events` as today.
- A calibration event's project is the string field `project` in its `data` JSON. If `data` has no `project` field, is not valid JSON, or the field is not a non-empty string, the event belongs to `factory`.
- With `--project <name>`, keep only events whose project equals `<name>` (exact, case-sensitive match) before summarizing. Round numbers, the summary, `byKind` and `byFile` are computed from the kept events only.
- Without `--project`, all events are kept, exactly as today.
- `--since` and `--min` still apply together with `--project`.

## Output
- If `--project` is given and no events match, exit 0 and print the normal report for zero runs (the same output as an empty database today), with the heading line of the text report followed by ` (project: <name>)`. Do not treat an unknown project as an error.
- With `--project` and matches, the text report's heading line is followed by ` (project: <name>)` as well.
- JSON output (`--json`) with `--project` adds a top-level string field `project` equal to the given name. Without `--project` the JSON has no `project` field.

## Tests
- Use a temp db built with `FactoryDb`, `createJob()` and `event()`, with `calibration` events: some with `project: "cookbook"` in data, some with `project: "factory"`, some with no `project`, one with malformed JSON data.
- Cover: `--project cookbook` keeps only cookbook runs and its summary counts match; `--project factory` includes the no-project and malformed-data events; unknown project gives zero runs and exit 0; no flag gives the same output as before; `--project` combined with `--since` and `--min`; missing and empty value exit 2; `--json` has `project` only when the flag is given.

## Why

Scorecard line "Planted bugs caught by hidden checks" (median 77%, target 80%) and "Other projects built out: 0 of 2" fail, and the charter asks that reports show other projects properly. `failures.ts`, `items.ts`, `job.ts` and `report.ts` already split by project. `usage.ts` and `quota.ts` tried it (038 and 040) and got stuck, so this item stays on a different file with a small contract of 4 sections. `calibration.ts` and `proposals.ts` still lack the filter. Calibration is the one that bears on the failing planted-bug line. The owner can check it with `node src/calibration.ts --db .factory/factory.db --project cookbook`. It stays small to avoid the holdout failures seen on 038 and 040: exact rules for project detection and empty results are stated up front.
