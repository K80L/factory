---
id: 053
title: Builder prompt: edge cases hidden checks usually try
source: factory
---
## Goal

The factory's builder prompt gets a short fixed checklist of the edge cases hidden checks most often exercise, so builders write their own tests for them before finishing. It is used by the engine for every builder session on the factory's own items, aimed at fewer gate:holdout failures.

## Contract

Change only `src/engine/prompts.ts` (or a new `src/engine/edge-cases.ts` imported by it) and add tests in `test/edge-cases-prompt.test.ts`. Do not touch `src/engine/project-prompts.ts`.

Contract for the factory `builder` request (a request without `project`), through `answer` in `src/engine/main.ts`:
- The returned prompt contains the heading `# Edge cases hidden checks try` exactly once, with and without `previousFailure`, and for attempt 1 and later attempts.
- The heading appears after the heading or text that carries the item's contract, and before any `previousFailure` digest section.
- Under the heading are exactly these six bullets, each starting with `- ` and with the lead word shown: `Empty:` (empty string, null, undefined, whitespace only, empty array, missing database rows), `Unknown:` (unknown ids, unknown flags, unknown enum values), `Exit codes:` (every error path exits non-zero and prints to stderr, success exits 0), `Exact output:` (headers, separators, trailing newline and key names exactly as the contract writes them), `Order:` (ties broken in a stated order, sort keys named in the contract), `Limits:` (a length or count cap holds on the largest input).
- The block contains no character `—` and is at most 900 characters.
- The prompt still contains the item id, the item's contract text and the writable-paths rule.

Tests: call `answer({op:'builder', item, attempt:1})` and `attempt:2` with a `previousFailure`; assert the heading count is 1, the six lead words appear in the given order under it, the block ordering rules above, the length cap, and that the item id is still present.

## Why

gate:holdout is the top failure cause (49 of 104 unsuccessful jobs in `node src/failures.ts`, last stuck items 049, 050, 052 all failed hidden checks while the builder's own tests passed). Recent passing-only failure details (job 132) show builders miss one edge case among otherwise passing tests. Earlier retry-advice items (022, 036) only help after a failure and are stuck or parked. This one acts on attempt 1, is a fixed, easy-to-check block, and doesn't depend on failure detail. Numbers that should move: first-try merge rate (50% vs target 60%) and the stuck or parked share, visible with `node src/report.ts` and `node src/failures.ts` (gate:holdout count). Caveat: it is a general checklist, so the effect may be modest.
