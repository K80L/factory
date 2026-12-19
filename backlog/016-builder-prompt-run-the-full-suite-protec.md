---
id: 016
title: Builder prompt: run the full suite, protect finished items
source: factory
---
## Goal

Cut regression-gate failures for builders. The builder prompt tells the builder that hidden checks of every finished item run again after its change. It tells the builder to run the whole existing test suite, not only its own new tests, and to keep the behaviour of existing exports and CLIs unless the item says to change it. Used by the kernel for every builder session on the factory's own repo.

## Contract

## Change
Touch only `src/engine/prompts.ts` and tests under `test/`. Do not change the `builderPrompt` signature or `src/engine/project-prompts.ts`.

### 1. New section in `builderPrompt(item, previousFailure?)`
The returned prompt gets one new section titled exactly `# Finished items must keep working`. It goes after the `# Rules` section and before the `# Your previous attempt was rejected` section, if that one is present. The section is always present, with or without `previousFailure`.

The section must say, in plain words:
- After your change, the hidden checks of every finished backlog item run again. Breaking one fails the job at the "regression" gate.
- Keep the observable behavior of existing exports, CLI flags, output formats and exit codes unless this item's contract explicitly changes them. When a contract says output is "unchanged" or "as today", it means byte for byte.
- Before you finish, run the whole existing suite and leave it passing, not just your own new tests. The section must contain the exact command string `node --test test/*.test.ts` on its own line inside a code block.
- If an existing test fails because of your change, fix your code. Edit the existing test only if this item's contract requires the old behavior to change.

### 2. Nothing else changes
- The existing rules stay in the prompt, including the item id, the item body, the writable paths, the protected paths, and the rule to write real tests. All existing builder-prompt tests must still pass.
- The new section adds no more than 1200 characters.
- The prompt for another project (`project-prompts.ts`) is unchanged byte for byte.

## Tests (node:test, must execute the real code)
- `builderPrompt(item)` contains `# Finished items must keep working` and `node --test test/*.test.ts`.
- The same holds with a `previousFailure`. The new heading appears before `# Your previous attempt was rejected`, and after `# Rules`.
- The prompt still contains the item id, the item body, `src/`, `test/` and `docs/`.
- The length of the prompt with the section is at most 1200 characters more than the length of the prompt with the section's text removed.
- Through `answer({op:'builder', item, attempt:1}, ...)` in `src/engine/main.ts`, the printed prompt includes the section, and the length stays within the kernel limit of 200 to 200,000 characters.

## Observable effect
`echo '{"op":"builder","item":{"id":"099","title":"t","body":"b"},"attempt":1}' | node src/engine/main.ts` prints a prompt with the new section. Metrics that should move: the `gate:regression` row in `node src/failures.ts` (9 of 23 unsuccessful jobs in the current snapshot), and the first-try merge rate in `npm run scorecard`.

## Why

`node src/failures.ts` on the snapshot shows `gate:regression` as the top failure cause: 9 jobs, on items 013 and 014, and 014 is stuck on it. The builder prompt only says "run node --test on your test files", so builders never run the existing suite. They also don't know that finished items' hidden checks run again. This is a small engine change about one thing. It targets the scorecard line "Merged on the first try: 1 of 8 (13%)", and should cut wasted attempts and turns per job. It differs from parked item 015, which gives retry advice by cause after a failure. This one prevents the most common failure before the first attempt, and its contract is only prompt text, so the examiner can test it exactly. I could not read the gate-failure event details, because a DB query was denied. The exact regression failure text of 014 is therefore unconfirmed.
