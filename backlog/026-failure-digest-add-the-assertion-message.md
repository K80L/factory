---
id: 026
title: Failure digest: add the assertion message to each failing test
source: factory
---
## Goal

The retry digest in the builder prompt (factory and other projects) now lists only failing test names. For hidden-check ("holdout") failures, the assertion message is the only clue the builder gets about what the contract required. This item adds one short message per failing test to the digest, so a retry fixes the real gap instead of guessing. Users: builder sessions on retry.

## Contract

## Change

Edit `src/engine/failure-digest.ts` only (plus `test/engine-failure-digest.test.ts`). The exported signature stays `failureDigest(previousFailure?: string): string`. Callers in `prompts.ts` and `project-prompts.ts` must not need changes.

## Behavior

Everything that works today stays the same: the heading `# Failing tests (digest)`, name extraction from lines starting (after leading whitespace) with `✖ ` or `not ok `, trailing ` (N ms)` removal, dedupe by name, the cap of 10 names, the `- ... and N more` line, em dash replaced by `-`, and returning `''` when there is no input or no names.

New: each name bullet may carry a message. For a name N, find the message as follows.
1. Look at the lines after any occurrence of a name line for N, stopping at the next name line (a line that begins a name as above, for any name).
2. The message is the first such line whose trimmed text begins with `AssertionError` or `Error`, or (TAP style) begins with `error:`. Take the text after the first `: ` (or after `error:` for TAP). Strip surrounding whitespace and one pair of surrounding single or double quotes. If the result is empty, there is no message.
3. If several occurrences of N exist, use the first occurrence that yields a message.
4. Collapse internal whitespace runs to one space and replace em dashes with `-`.

Output format: a bullet with a message is `- <name>: <message>`. A bullet without a message stays `- <name>`. Each bullet is truncated to 200 characters, and the whole digest to 1500 characters, as today.

## Examples (must hold)

- Input has `✖ parses flags (1.2ms)` then a line `  AssertionError [ERR_ASSERTION]: expected exit code 2, got 0` then a stack line `      at foo (file.ts:1:1)`. Bullet is `- parses flags: expected exit code 2, got 0`.
- A name followed directly by the next name line has no message, and its bullet is `- <name>`.
- Messages after a name line belong to the nearest preceding name only, never to an earlier one.
- Input with no `✖ ` or `not ok ` lines returns `''`.

## Tests

Add at least 6 cases to `test/engine-failure-digest.test.ts`. Cover: spec-reporter message, TAP `error:` message with quotes, a duplicate name whose first occurrence has no message, a name with no message, the 200-character bullet cap, and a check that `builderPrompt` contains the message when `previousFailure` includes it. Run `node --test test/engine-failure-digest.test.ts test/engine.test.ts`, and run the whole suite.

## Why

The top failure cause is gate:holdout (16 jobs, 6 items, including stuck items 018, 020, 024 and 025), then gate:regression (15). The digest from backlog 021 gives only test names, and the raw dump is cut at 4000 characters. The examiner prompt tells the examiner that the builder sees only assertion messages, so those messages are the most useful retry signal and the digest drops them. This item targets the scorecard line "Merged on the first try" (29% vs 60%), the stuck/parked rate (24% vs 15%), and turns per job on retries. The owner can see it in `node src/failures.ts`: the holdout and regression counts per item should fall, and attempts per merged item should drop. It differs from parked 015 and 022, which failed on hidden-check strength. This one is a small pure function with a precise contract that is easy to test, and it changes one thing in the engine.
