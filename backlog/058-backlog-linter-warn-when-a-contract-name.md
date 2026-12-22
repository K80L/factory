---
id: 058
title: Backlog linter: warn when a contract names many source files
source: factory
---
## Goal

Items whose contract spreads over many source files tend to get stuck, because the builder has to keep several files consistent and hidden checks probe each of them. The backlog linter should warn about this, so the owner and the proposer's output review see it before the item is built.

## Contract

Change only `src/lint-backlog.ts` and add `test/lint-backlog-files.test.ts`. Tests call the exported `lintBacklog(files)` with in-memory item texts and, for the CLI case, run `node src/lint-backlog.ts --json <path>` on a temp file.

- In the Contract section, a "source path" is a substring matching the regex `src/[A-Za-z0-9_./-]+\.ts` (it must end in `.ts`). Paths under `test/` are not counted. Text inside fenced code blocks (between lines starting with three backticks) is ignored. The same path written twice counts once.
- If the Contract section names 4 or more distinct source paths, `lintBacklog` returns one extra finding for that file: `{ severity: 'warning', rule: 'contract-many-files', line: <the line of the "## Contract" heading, same as contract-long uses> }`. With 3 or fewer distinct paths it returns no such finding.
- The finding appears at most once per file, and no other finding for that file changes. In particular `contract-long`, `no-src-path` and `vague:*` are produced exactly as before.
- The finding is a warning, so it does not change the exit code: the CLI exit code is still decided only by errors. The `--json` output lists it in `findings` and counts it in `warnings`. The text output prints it like the other warnings, with the rule name.
- A Goal section or any other section mentioning many paths does not trigger it. Only the Contract section counts.

Tests: three distinct paths gives no finding; four gives one; the same path repeated six times gives none; a `test/...` path does not count; a path inside a fenced block does not count; a path in the Goal section does not count; the CLI `--json` run reports the rule and `warnings` incremented by one with exit code 0 when there are no errors.

## Why

Priority 2 and the scorecard line "Items that got stuck or parked: 26 of 56 (46%)". The snapshot shows stuck items on holdout gates (040, 041, 043, 049, 050, 052 to 054), and the "files where earlier items got stuck" data shows items touching several of the same hot files (main.ts, failures.ts, failure-digest.ts). The linter has a clause-count warning (055) but nothing that sees file sprawl. This is a narrow one-rule change in a file with no stuck history (src/lint-backlog.ts), using the same structure as 055. The check is deterministic and needs no database. The owner can see it with `node src/lint-backlog.ts backlog/*.md`, and later with the stuck-share on the scorecard going down. It does not move engine numbers directly. I did not pick work on the cookbook project because the snapshot has no cookbook jobs, proposals or failures yet, so there is nothing in src/ to act on.
