---
id: 036
title: Builder prompt: retry advice when a hidden check failed
source: factory
---
## Goal

When a builder retries after the `holdout` gate failed, the prompt tells it in plain words what that failure means and how to fix it. The hidden checks were written from the item contract alone, so the failing test names point at contract clauses the code misses. Used by the engine for the factory's own builder and for other projects' builders.

## Contract

Add `src/engine/holdout-advice.ts` exporting `holdoutAdvice(previousFailure?: string): string`.
It must be pure and deterministic, with no I/O.

## Detection
- Return `''` if `previousFailure` is undefined, empty or whitespace-only.
- Return `''` unless the text contains the exact substring `gate "holdout" failed`.
- Return `''` for any other gate failure, for example `gate "regression" failed`.

## Output when detected
Return a Markdown block that:
1. Starts with the line `# Hidden check failed`.
2. States that the hidden checks were written from the item's contract alone, and that the builder cannot read them.
3. Includes these instructions, in any wording, each as its own bullet:
   - For each failing test name, find the contract sentence it most likely covers.
   - Re-read the contract for edge cases: empty input, missing data, invalid input, exact output formats, exit codes.
   - Do not weaken or delete your own tests to get past the failure.
   - Do not try to read `holdout/` or `private/`.
4. If `failureDigest(previousFailure)` from `src/engine/failure-digest.ts` is non-empty, appends it after the bullets, separated by a blank line.
5. Contains no em dash character.
6. Is at most 2500 characters. The digest is cut first if needed.

## Wiring
- `src/engine/prompts.ts` builds the `builder` prompt (factory items). When `holdoutAdvice(previousFailure)` is non-empty, include it in that prompt.
- Do the same in `src/engine/project-prompts.ts` for other projects' builders.
- The prompt must still contain the item id, the contract, the writable paths and the rule to write real tests.
- If `holdoutAdvice` returns `''`, the builder prompt must be byte-identical to what it was before this change. Check this with the existing pinned-output tests, which must still pass.
- The advice appears at most once in a prompt. When the previous failure is a holdout failure, the separate `# Failing tests (digest)` block is not repeated. The digest appears only inside the advice block.

## Tests (`test/engine-holdout-advice.test.ts`)
- Each `''` case above.
- A holdout failure with failing test names in the `✖ name` format: the output starts with `# Hidden check failed`, contains each name once, and has no `—`.
- Length cap with 50 failing names.
- A builder request through `node src/engine/main.ts` (factory and project variants) with a holdout `previousFailure`: the heading appears exactly once, and the item id is still present.
- A builder request with no `previousFailure` is unchanged.
- A builder request with a `gate "regression" failed` `previousFailure` has no `# Hidden check failed` heading.

## Why

The failure report shows `gate:holdout` as the top cause: 22 of 68 unsuccessful jobs. It hit items 011, 014, 018, 020, 024, 025, 029 and 035, and several of those are now stuck. The scorecard line "Merged on the first try" is at 40%, against a target of 60%. "Items that ended stuck or parked" is at 32%, against a target of 15% or less. This item targets the retry after a holdout failure. Today the builder gets only a failing-test digest and no explanation of what a hidden failure means or what to do about it. Item 025 covered regression-gate failures. Item 021 added the digest. Neither covers holdout. This item is a different, narrow change and doesn't repeat parked items 022 and 027 (contract checklist) or 035 (literals). The owner can check it by looking at the retry-after-holdout merge rate in `src/failures.ts` and `src/items.ts`, and at turns per job in `src/usage.ts`. Item 018 stalled at the holdout gate. Its tests were string-contains checks. This contract is checked by running the engine, so two implementations can both pass.
