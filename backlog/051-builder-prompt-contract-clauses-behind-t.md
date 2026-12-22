---
id: 051
title: Builder prompt: contract clauses behind the failing tests
source: factory
---
## Goal

When a retry follows a failed gate, the builder only sees failing test names (the hidden check's assertion detail is cut off), so it guesses which contract sentence it broke. This adds a deterministic mapping from each failing test name to the contract bullet it most likely tests, and shows those bullets in the retry prompt. It is for the factory's own builder sessions.

## Contract

Add `src/engine/failing-clauses.ts` exporting `failingClauses(itemBody: string, previousFailure?: string | null): string`, plus tests under `test/` that call it and call `answer` from `src/engine/main.ts`. Pure, no I/O, no network.

**Inputs**
- Failing test names are the names after a line prefix `✖ ` or `not ok ` (leading whitespace allowed), with a trailing ` (<number>ms)` removed. Duplicates count once, in first-seen order.
- Contract bullets are the lines of `itemBody` that, after trimming leading whitespace, start with `- ` or `* `. The bullet text is the rest of the line, trimmed.

**Matching**
- Tokens are the maximal runs of ASCII letters and digits in a string, lowercased, keeping only runs of 3 or more characters, as a set of distinct tokens.
- For each failing name, the score of a bullet is the number of distinct tokens it shares with the name.
- A name matches the bullet with the highest score, the earliest bullet on ties, and only if that score is 2 or more. Names with no match are skipped.

**Output**
- Returns the empty string if `previousFailure` is undefined, null or blank, if there are no failing names, or if no name matches.
- Otherwise returns the heading line `# Contract clauses behind the failing tests`, then one line per matched name in failing-name order: `- <name> -> <bullet text>`. The em dash is never used. At most 6 lines are kept. Each line is cut to 300 characters.

**Wiring**
- `answer({op:'builder', item, attempt, previousFailure})` without `project` contains that heading exactly once when `failingClauses(item.body, previousFailure)` is non-empty, and not at all otherwise (including when `previousFailure` is missing). The block comes after the line `# Backlog item <id>: <title>` and its body, and before the first occurrence of the text of the existing `# Failing tests (digest)` heading if that heading is present. The prompt keeps the item id and the item's full body.

**Examples**
- Body bullet `- Skips done items and other-project items` and a failure line `✖ skips done, other-project, empty items (1ms)` gives a line `- skips done, other-project, empty items -> Skips done items and other-project items`.
- A failing name that shares only one token with every bullet gives no line for that name.

## Why

The scorecard fails on first-try merges (50% of 20, target 60%) and stuck-or-parked items (45%). `node src/failures.ts` shows gate:holdout is the top cause: 46 of 101 unsuccessful jobs, across 16 items. Job 128 (item 050) shows the cause: the stored failure has only passing lines plus one failing test name, with no assertion detail, so the builder cannot tell which clause the hidden check tests. Mapping failing names to contract bullets points the builder at the sentence to re-read, using only data the engine already receives. This differs from stuck 036, which gave general advice, and from 031, which put clauses in the examiner's assertion messages. 031 only helps when the examiner wrote them that way. The contract is one pure function and one wiring point, so it is small. The numbers to watch: first-try merge rate, gate:holdout count in `node src/failures.ts`, and attempts per item in `node src/items.ts`.
