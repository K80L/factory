---
id: 055
title: Backlog linter: warn when a contract has too many clauses
source: factory
---
## Goal

Add one rule to `src/lint-backlog.ts` that warns when an item's Contract section has more than 7 top-level clauses. Humans and the proposer's own checks can then catch oversized contracts before they are built, because big contracts are what get stuck.

## Contract

Changes go only in `src/lint-backlog.ts` and tests under `test/`. Do not change other rules, the `Finding` shape, the output formats or exit codes.

1. `lintBacklog` emits a finding with `severity: 'warning'` and `rule: 'contract-long'` when the Contract section has 8 or more top-level clauses. It emits at most one such finding per file, with `line` equal to the line of the `## Contract` heading (the same line value the `contract-short` rule uses).
2. A top-level clause is a line inside the Contract section that starts at column 0 with a number, a dot and a space (`1. `, `12. `), or with `- ` or `* `. A line indented by one or more spaces or tabs is not a top-level clause. Lines inside fenced code blocks (between lines starting with three backticks, after trimming) are not counted. Blank lines and plain paragraph lines are not counted.
3. Exactly 7 top-level clauses gives no `contract-long` finding. Exactly 8 gives one.
4. The text form of the finding (CLI without `--json`) uses the message `contract has more than 7 clauses`, through the same message lookup the other fixed-message rules use. The `--json` output carries `rule: "contract-long"` like any other finding.
5. Tests in `test/lint-backlog.test.ts` call `lintBacklog` with in-memory items. Cases:
   - 7 numbered clauses gives no finding, and 8 gives one, with the heading line number.
   - 8 `- ` bullets give the finding.
   - 8 clauses where 3 are indented sub-bullets (5 top-level) give no finding.
   - Clauses inside a fenced block are not counted.
   - Two files with 8 clauses each give one finding each.
   - An item with no Contract section gives `missing-contract` and no `contract-long`.

## Why

Scorecard fails on stuck or parked items (47%, target 15%) and first-try merges (45%). The "How big a contract can be" data shows done items have a median of 0 bullets and stuck or parked items have a median of 5, with 029 at 20 bullets. Today's linter checks vagueness and length but not oversized contracts, so nothing flags them before they are built. This is one pure rule with an exact threshold, a small contract (5 clauses), and no engine change, because the recent engine items (036, 041, 050, 053) got stuck at the holdout gate. The owner sees it with `node src/lint-backlog.ts backlog/`. Over time the stuck share should fall as oversized items are caught and split.
