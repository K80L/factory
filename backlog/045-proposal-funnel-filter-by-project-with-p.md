---
id: 045
title: Proposal funnel: filter by project with --project
source: factory
---
## Goal

`node src/proposals.ts` shows only the factory's own proposals today, mixed with any other project's. Add a `--project <name>` filter so the owner can see how proposer and examiner do on one project (for example cookbook) and on the factory alone. It uses the shared `projectOf`-style rule on the event's `project` field.

## Contract

## Contract

Change only `src/proposals.ts` and add `test/proposals-project.test.ts`. Do not edit `src/project-of.ts`.

- `parseArgs` accepts `--project <name>`. The value is the next argument. A missing value, or a value that is an empty string, is an error (`parseArgs` throws, and `main` prints the message and the usage line to stderr and returns a non-zero code). The usage line shows `[--project <name>]`.
- `summarizeProposals(events, since?, project?)` takes an optional third argument. With `project` undefined, the result is the same as it is without the argument.
- With `project` given, only events whose `data` JSON has a string field `project` equal to `project` (exact, case-sensitive) are counted. The name `factory` selects events whose `data` has no `project` field, or a `project` that is not a string. Events with unparsable `data` count as having no `project` field.
- The filter applies to every event kind the funnel reads (proposal, exam, item_added, item_parked and the rest), before outcomes are worked out. Events with `request: true` are skipped as today.
- When the filter is given, the text output has a line `Project: <name>` directly under the title line. The `--json` output gains a top-level field `project` with the name. Without `--project`, neither appears.
- A project with no matching events gives the same empty-funnel output as an empty database, plus the project marker. Exit code is 0.

## Why

The scorecard fails on other projects (cookbook 0 merged) and the charter asks for reports that show other projects properly. Events for other projects carry `project: <name>` (CLAUDE.md), but `src/proposals.ts` has no project handling (grep finds none), so the proposer and examiner results for another project are mixed into the factory's own funnel. This differs from stuck items 038, 040 and 043: they filter jobs by item id prefix, while this filters events by the `project` field in `data`, so it needs no job-id parsing. The contract is 6 bullets, one file, and pins the edge cases (factory selector, bad data, missing value) the hidden checks tend to probe. The owner can use it to compare proposals rejected per project via `node src/proposals.ts --db ... --project cookbook`.
