---
id: 021
title: Builder prompt: digest the previous failure, not a raw dump
source: factory
---
## Goal

When a builder is retried, the engine shows a short digest of why the last attempt failed (failing test names, then each failing test's first error lines) ahead of the raw text, so the 4000-character window is not spent on giant assertion dumps. Builders for the factory and for other projects get it. The owner reads retry prompts and the retry merge rate.

## Contract

## Change
Touch only a new `src/engine/failure-digest.ts`, `src/engine/prompts.ts`, `src/engine/project-prompts.ts`, and a new `test/engine-failure-digest.test.ts`.
Do not touch `src/engine/main.ts` (the request already carries `previousFailure`).
Do not import `kernel/` or `src/failures.ts` (the engine runs from a copy of `src/` with no `kernel/`).
No I/O, no time, no randomness.

### 1. `failureDigest(previousFailure?: string): string`
Exported from `src/engine/failure-digest.ts`. Pure and deterministic.

- `undefined`, `''` or whitespace-only input returns `''`.
- Otherwise find the failing tests in the text. A failing test is a line that, after optional leading whitespace, starts with `✖ ` (node:test spec reporter) or `not ok ` (TAP). Its name is the rest of the line with any trailing ` (<number>ms)` removed and trimmed. Keep first-seen order, drop duplicates, keep at most 10 names.
- If no failing test is found, return `''` (the raw text alone is shown, as today).
- Otherwise return the heading line `# Failing tests (digest)` followed by a newline and one bullet per name, `- <name>`, each on its own line. If more than 10 distinct failing names exist, the last line is `- ... and N more`, where N is the number not listed.
- Each bullet is cut to 200 characters. The output never contains an em dash (replace `—` with `-` in names).
- The whole return value is at most 1500 characters.

### 2. Wiring
- `builderPrompt(item, previousFailure)` in `src/engine/prompts.ts` and `projectBuilderPrompt(...)` in `src/engine/project-prompts.ts` insert `failureDigest(previousFailure)` inside the existing "previous attempt was rejected" block, after the line that says why it failed and before the fenced raw failure text, only when non-empty. Keep the raw text and its 4000-character cap.
- When the digest is empty, the prompt is byte-identical to today's. A prompt without `previousFailure` is unchanged.
- The item id, the contract, the writable paths, the finished-items section and the real-tests rule are all still present.

## Tests (node:test, execute real code)
- node:test spec output with 3 failing and 5 passing lines gives the 3 names in order, with `(1.22ms)` suffixes removed.
- TAP `not ok 2 - name` lines give names.
- Duplicate failing names are listed once.
- 12 distinct failures give 10 bullets plus `- ... and 2 more`.
- A 5000-character name is cut; total output is at most 1500 characters.
- Empty, whitespace, undefined and text with no failing tests return `''`.
- `builderPrompt` and `projectBuilderPrompt` with and without a failure: the no-digest outputs equal the output built without the digest, and a digest output contains the heading before the raw failure fence.
- `echo '<builder request with a previousFailure containing "✖ foo (1ms)">' | node src/engine/main.ts` exits 0 and the prompt contains `- foo`. Run it with `FACTORY_ROOT` unset.
- Run the whole existing suite (`node --test test/*.test.ts`) and leave it passing; existing pinned prompt tests must not change.

## Observable effect
Retry prompts after a holdout or regression failure begin with `# Failing tests (digest)`. Numbers that should move: second-try merge rate and builder turns per retry job (`node src/items.ts`, `node src/usage.ts`), and the `gate:holdout` and `gate:regression` rows of `node src/failures.ts`.

## Why

The scorecard line "Merged on the first try: 3 of 13 (23%)" and "stuck or parked 25%" are failing. In the snapshot, 13 of 37 unsuccessful jobs are gate:regression and 8 are gate:holdout. Job 35 (item 018) shows the failure text is a huge assertion dump, so the 4000-character window shows almost no useful signal. Job 42 (item 020) failed 3 of 12 tests, and the names are the actionable part. This is an engine change about one thing, the shape of the failure text. It does not overlap the parked item 015, which is advice by cause. 015 parked because the examiner wrote no file and hidden checks caught 40% of planted bugs, not because of its design. This item uses no failures.ts import and leaves main.ts alone. It also avoids 014, 017 and 018, which broke finished behavior, by requiring byte-identical output when there is no digest and by running the full suite. Another project's builder gets the same change, which helps the 0-merged cookbook line.
