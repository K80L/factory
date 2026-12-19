---
id: 015
title: Builder retry advice by failure cause (factory and projects)
source: factory
---
## Goal

When a builder is retried, the engine adds a short "what to do differently" block chosen by the cause of the previous failure, using classifyFailure from src/failures.ts. Builders for the factory and for other projects get it. This should raise retry merge rates and cut wasted turns, since today a retry only receives the raw failure text.

## Contract

## Change
Touch only a new `src/engine/retry-advice.ts`, `src/engine/prompts.ts`, `src/engine/project-prompts.ts`, and tests under `test/`.
Do not touch `src/engine/main.ts`, because the request already carries `previousFailure`.

### 1. `retryAdvice(previousFailure?: string): string`
Exported from `src/engine/retry-advice.ts`.
It is pure, with no I/O.
It imports `classifyFailure` from `../failures.ts`.
That module imports `../kernel/db.ts` statically.
The engine runs from a copy of src/ with no kernel/, so first check whether the import resolves there.
If it does not, copy the prefix patterns locally and keep a test that compares the local copy with `classifyFailure` on one sample string per cause below.

- `undefined`, `''` or whitespace-only input returns `''`.
- Otherwise call `classifyFailure('failed', previousFailure)`.
  The returned string is `'# What to do differently'` and a newline, followed by 1 to 4 bullet lines (`- `) for the cause.
- Cause `no-changes`: the bullet tells the builder it must edit files under the writable paths, that finishing with only a summary counts as failure, and that it should start writing code in its first few turns.
- Cause `gate:holdout`: the bullet tells it that hidden checks exercise the Contract literally, to re-read the Contract and the failure text line by line, and to match the exact names, formats and exit codes.
- Cause `gate:regression` or any `reverify:*`: the bullet tells it that it broke earlier finished behavior, to run the whole existing test suite, not only its own files, and to avoid editing shared modules beyond what the item needs.
- Cause `gate:tests`: the bullet tells it to run `node --test` on every test file it touched and to fix the failing assertion before finishing.
- Cause `gate:scope`: the bullet tells it to revert any change outside the writable paths.
- Cause `timeout`: the bullet tells it to make a smaller first version that meets the Contract, and to stop exploring.
- Every other cause returns `''`.
- The output never contains an em dash.
- Deterministic: the same input always gives the same output.

### 2. Wiring
- `builderPrompt(item, previousFailure)` in `src/engine/prompts.ts` and `projectBuilderPrompt(...)` in `src/engine/project-prompts.ts` insert `retryAdvice(previousFailure)` right after the existing "previous attempt was rejected" block, only when it is non-empty.
- When it is empty, the prompt is byte-identical to today's.
- A builder prompt without `previousFailure` is unchanged.
- The item id, the contract text, the writable paths and the real-tests rule are all still present.

## Tests (node:test, execute real code)
- One test per cause above, plus an unknown cause and an empty input.
- Each failure string is built with the real prefixes: `gate "holdout" failed: ...`, `the builder finished without changing any files`, `session exceeded 30 min ...`, `after rebasing onto main, gate "regression" failed ...`.
- `builderPrompt` and `projectBuilderPrompt`, with and without a failure.
  The no-failure and unknown-cause outputs equal the old output.
- `echo '{"op":"builder",...,"previousFailure":"the builder finished without changing any files"}' | node src/engine/main.ts` exits 0 and the prompt contains the heading.
  Run it with `FACTORY_ROOT` unset, as the engine does.

## Observable effect
Retry prompts show the heading `# What to do differently`. Numbers that should move: first-try and second-try merge rate (`node src/items.ts`, `npm run scorecard`), and builder turns per retry job (`node src/usage.ts`). The `no-changes` row of `node src/failures.ts` (7 of 19 unsuccessful jobs now) and the `gate:regression` and `gate:holdout` rows should shrink.

## Why

The snapshot shows 19 of 21 jobs unsuccessful. The causes are no-changes (7), gate:regression (6) and gate:holdout (3). The first-try merge rate is 1 of 7 (14%) against a target of 60%. That is the main failing scorecard line, and retries get only raw failure text. The charter names "builder prompt includes the cause of earlier failures in plain words (from src/failures.ts)" as a good item. No existing item does this: 013 is parked and covers planted bugs, and 014 is stuck and covers the proposer. The change is small and about one thing: it touches no kernel code and needs no DB access. It applies to other projects' builders too, which helps the cookbook line (0 merged). It avoids 014's failure, a regression-gate break from changing shared engine code, by leaving main.ts alone and keeping the unchanged-output cases byte-identical and tested.
