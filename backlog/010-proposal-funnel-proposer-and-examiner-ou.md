---
id: 010
title: Proposal funnel: proposer and examiner outcomes
source: factory
---
## Goal

Shows the owner what happens to the factory's self-proposed backlog items before any build starts: how many proposals were accepted, rejected by the examiner, invalid, or skipped, how many exam rounds each needed, and why rounds and proposals failed. Use it to find out whether the planning stage itself is producing bad, untestable items and wasting quota.

## Contract

## Command

`node src/proposals.ts --db <path> [--since <date>] [--json]`

- `--db <path>` is required. Open it read-only with `new FactoryDb(path, { readOnly: true })` from `kernel/db.ts`. Never write to the database or to any file.
- `--since <date>` takes the same formats as `parseSince` in `src/report.ts` (`YYYY-MM-DD`, optionally with `THH:MM` and a zone; UTC if none). It keeps only proposals whose **opening event** has `ts >= since`. Events attached to a kept proposal are always included, even if they are earlier than `since` (they can't be).
- Flags may appear in any order. Exit code 2 with a message on stderr and nothing on stdout when: `--db` is missing, the db file does not exist, `--since` is invalid or has no value, or there is an unknown argument. Exit 0 otherwise, including when there are no proposals.

## Data read

Only the `events` table (`id`, `ts`, `job_id`, `kind`, `data`), processed in ascending `id` order. Kinds used: `proposal`, `exam`, `item_added`. If `data` is not valid JSON, treat it as `{}`. Treat missing fields as absent (shown as `-` in text, `null` in JSON).

The kernel writes these shapes (`kernel/selfbacklog.ts`):
- `proposal` `{outcome:"skip", rationale}`; `{outcome:"invalid", errors:[string], title?}`; `{outcome:"proposed", id, title, rationale}`; `{outcome:"rejected", id, title?, reason}`
- `exam` `{id, round, ok, tests?, fail?, reason?}`. `round` is a number for the initial exam rounds (job_id null), or the string `"strengthen"` (job_id set) when checks are strengthened during a build.
- `item_added` `{id, title, source}`

## Grouping into proposals

Each `proposal` event with outcome `skip`, `invalid` or `proposed` **opens** a new proposal. A `proposal` event with outcome `rejected` does not open one.
- `skip` → outcome `skip`. `invalid` → outcome `invalid`. Both are closed immediately.
- `proposed` stays open until the next event that opens a proposal. While it is open:
  - an `exam` event with a numeric `round` and `data.id` equal to the proposal's id is one of its **exam rounds**
  - a `proposal` event with outcome `rejected` and the same id sets the outcome to `rejected`
  - an `item_added` event with the same id sets the outcome to `accepted`
  - if neither happens, the outcome is `pending`
- Exam events with `round` `"strengthen"` are counted only in the strengthen totals, wherever they appear. Other exam, rejected and item_added events that match no open proposal are ignored.

`reason` for a proposal: `rejected` → the rejected event's `reason`; `invalid` → `errors` joined with `"; "`; `skip` → `rationale`; `accepted`/`pending` → absent.

## JSON output (`--json`)

One JSON object on stdout:
```
{
  "total": number,
  "outcomes": {"accepted": n, "rejected": n, "invalid": n, "skip": n, "pending": n},   // all five keys always present
  "examRounds": {"total": n, "ok": n, "failed": n},        // numeric rounds only, from kept proposals
  "firstRound": {"passed": n, "of": n},                     // "of" = kept proposals with ≥1 exam round; "passed" = those whose first round (lowest event id) has ok === true
  "strengthen": {"runs": n, "ok": n},                       // strengthen exams with ts >= since (all if no --since)
  "proposals": [ {"ts": number, "outcome": string, "id": string|null, "title": string|null,
                  "rounds": number, "reason": string|null,
                  "exams": [ {"round": number, "ok": boolean, "tests": number|null, "fail": number|null, "reason": string|null} ] } ]
}
```
`proposals` is in chronological order (by opening event id). `exams` is in event order. A round with `ok` missing counts as `ok: false`. `title` for a `proposed` proposal comes from the proposed event, for `invalid` from its `title` field, and is null for `skip`.

## Text output (default)

```
Proposals: <total> (accepted <a>, rejected <r>, invalid <i>, skip <s>, pending <p>)
Exam rounds: <total> (ok <k>, failed <f>); first round passed: <passed> of <of>
Strengthen runs: <runs> (ok <k>)

| time | outcome | id | title | rounds | reason |
|---|---|---|---|---|---|
| 2026-12-17T21:44Z | accepted | 003 | Failure causes: ... | 1 | - |
```
- One row per proposal, in chronological order. `time` is the opening event's ts as `YYYY-MM-DDTHH:MMZ` (UTC, the same as `src/report.ts`). Absent values are `-`.
- If there are no proposals, print the three summary lines, the blank line and the two header lines only.
- Then, only if at least one kept exam round failed: a blank line, `## Failed exam rounds`, then the table `| id | round | tests | fail | reason |` with `|---|---|---|---|---|`, one row per failed numeric round in event order.
- In every table cell: replace each newline with a space, escape `|` as `\|`, and if the result is longer than 120 characters, cut it to its first 117 characters followed by `...`.

## Exported functions

- `summarizeProposals(events: EventRow[], since?: number): ProposalSummary`: a pure function that returns exactly the JSON object above. Events may be given in any order; sort them by `id`.
- `main(args: string[]): number`: runs the CLI and returns the exit code. The module runs `main` only when `import.meta.main` is true.

Tests go in `test/proposals.test.ts` and build fixtures with `FactoryDb.event()` on a temp file. They cover: accepted, rejected after failed rounds, invalid, skip, pending, a reused id after a rejection, strengthen exams, `--since`, cell escaping and truncation, and every exit-2 case.

## Why

Items 001–009 already cover the build side: jobs (report, job explainer), failures (failures.ts groups job failures by gate and cause), usage and quota by role, calibration, and item status. None of them reads `proposal`, `exam` or `item_added` events. I searched src/ for them and only the dashboard mentions `proposal_streak`. So the planning stage is the one part of the factory nobody can see. In the snapshot there are 7 proposal events, 7 exam events and 7 item_added events. The kernel (`kernel/selfbacklog.ts`) can drop proposals as invalid, reject them when the examiner can't write red checks, or re-run exam rounds with feedback, and each of those paths spends proposer and examiner quota without leaving any backlog file. This tool serves charter priority 2 (backlog quality: which proposals fail before they are built, and why) and priority 3 (the exam rounds each proposal took). It doesn't overlap usage.ts, which reports cost by role but not outcomes. The kernel writes a fixed set of event shapes, so the contract can be exact and deterministic. It's a single CLI, roughly 200–300 lines with tests. One limit on what I checked: a combined bash command that queried the snapshot with sqlite3 and grepped the kernel was blocked, because it needed approval and this session can't grant it. I got the event counts from an earlier query and the event shapes from reading kernel/selfbacklog.ts directly.
