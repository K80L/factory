---
id: 025
title: Builder prompt: explain regression-gate failures in plain words
source: factory
---
## Goal

When the previous builder attempt failed the `regression` gate, the engine adds a short, plain-words block to the next builder prompt. It names the finished items that broke and says what the failure means and how to avoid it. Builders on the factory and on other projects use it.

## Contract

## Change (only `src/engine/regression-digest.ts`, the call sites in `src/engine/prompts.ts` and `src/engine/project-prompts.ts`, and tests)

### Function
`export function regressionDigest(previousFailure?: string): string` in `src/engine/regression-digest.ts`. It is pure and has no I/O.

Rules:
- Return `''` if `previousFailure` is undefined, is blank, or does not contain the text `this change breaks finished items (`.
- Otherwise read the item ids from the first parenthesised, comma-separated list after that text. An id is `[A-Za-z0-9_:-]+`. Keep the order and drop duplicates.
- Return a string that starts with the line `# Regression failure (digest)`. It must contain:
  - one line `Broken finished items: <ids joined by ", ">`. If there are more than 10 ids, list the first 10 and then append `, and N more`.
  - one line `The detail was cut short, so run \`node --test test/\` yourself to see which tests fail.`
  - one line saying that finished items' checks compare earlier output exactly. The line must say: do not change text that existing code already produces for existing inputs, and put any new text behind a new optional input that existing callers do not pass.
- The result is at most 1500 characters and contains no em dash.
- If the failure text has the header but no parsable ids, still return the heading and the last two lines, and omit the `Broken finished items` line.

### Wiring
- `builderPrompt` in `src/engine/prompts.ts` and the project builder prompt in `src/engine/project-prompts.ts` append `regressionDigest(previousFailure)` as its own section, after the existing failure section. They add nothing when it returns `''`.
- When `previousFailure` is absent, or is not a regression failure, both prompts must be byte-identical to today's output. Do not touch any other prompt text. The existing pinned tests must pass unchanged.
- The engine sample requests in `kernel/engine.ts` must still pass.

### Tests (`test/engine-regression-digest.test.ts`, `node:test`)
1. A realistic regression failure string gives the heading, the ids in order, and the `node --test test/` line. It stays at or under 1500 characters.
2. Cases that return `''`: undefined, an empty string, a `gate "holdout" failed` text, and a text with failing `✖` lines but no regression header.
3. More than 10 ids are truncated with `, and N more`. Duplicate ids appear once.
4. A header with no ids returns the heading without a `Broken finished items` line.
5. Run `node src/engine/main.ts` as a child process with a `builder` request carrying a regression `previousFailure`. The prompt contains the heading exactly once. The same request without `previousFailure` has no heading, and its output equals the output before this change. Do this for both a factory request and a request with `project`.

## Why

The failure report shows `gate:regression` as the top cause: 16 of 44 unsuccessful jobs, across items 013, 014, 017, 018 and 024. Each failure was counted as an attempt, and several items ended stuck, so the scorecard shows "stuck or parked 29%" against a 15% target. In job 51, the gate detail is cut to about 2000 characters and starts with "…". `failureDigest` finds no `✖` lines in it and returns nothing, so the retry builder gets no guidance. Item 022 only covered "no detail" in general terms. This item targets the single biggest cause, and it touches no existing prompt text, so it avoids what stuck 017, 018 and 024. Numbers that should move: first-try merge rate (31% now), the share of items stuck or parked, and attempts per item after a regression failure. The owner can see them in `node src/failures.ts` (the `gate:regression` row should shrink) and `npm run scorecard`. It doesn't overlap 021 (digest of failing test names) or 019 (pinned outputs).
