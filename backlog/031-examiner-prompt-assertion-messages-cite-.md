---
id: 031
title: Examiner prompt: assertion messages cite the contract clause
source: factory
---
## Goal

Make the examiner (factory items and other projects) write every hidden-check assertion with a message that names the contract clause it tests, the expected value and the actual value. A builder whose job failed the holdout gate then sees which clause it broke. The examiner also drops any assertion it cannot tie to a clause, which reduces over-specified checks.

## Contract

All changes are in `src/engine/prompts.ts` (`examinerPrompt`), `src/engine/project-prompts.ts` (`projectExaminerPrompt`, and the shared check rules there) and their tests under `test/`. Nothing else changes. The strengthen prompts, the builder and proposer prompts, and the engine protocol stay as they are.

1. `examinerPrompt(itemText, outPath)` and `projectExaminerPrompt(p, itemText, outPath)` still contain `outPath` and the full `itemText` and stay between 200 and 200,000 characters. Their existing rules are all kept.
2. Each of the two prompts gains one new rule, in the section that lists the rules for the checks. It tells the examiner, in plain words:
   - Every assertion must carry a message that names the contract clause or numbered point it checks. If the contract has no numbering, the message quotes a few words of the clause.
   - The message must also state the expected and actual values, for example `contract 4: expected "node:test", got ${actual}`.
   - An assertion that no clause of the contract justifies must be removed, because the builder cannot know that behavior.
3. The new rule appears exactly once in each prompt. It is not added to the strengthen prompts.
4. The text of the new rule is identical in both prompts, taken from one exported constant `CLAUSE_MESSAGE_RULE` (string) in `src/engine/prompts.ts`. `project-prompts.ts` imports it.
5. Tests, each of which calls the real functions:
   - The factory examiner prompt contains `CLAUSE_MESSAGE_RULE` exactly once.
   - The project examiner prompt contains `CLAUSE_MESSAGE_RULE` exactly once.
   - Both still contain `outPath` and the item text.
   - The strengthen prompts do not contain it.
   - `node src/engine/main.ts`, given an `examiner` request on stdin (with and without `project`), prints JSON whose `prompt` contains the rule and has a length within 200 to 200,000.
   - A pinned-output test, if one exists for the examiner prompt, is updated only by the added rule.

## Why

`gate:holdout` is the top failure cause: 19 of 58 unsuccessful jobs, across items 011, 014, 018, 020, 024, 025 and 029. Four of those items are stuck. The builder sees only the tail of the hidden check's output, so it often cannot tell which contract clause it broke. The new rule moves the first-try merge rate (35% against a target of 60%) and the number of stuck items (27%, target 15% or less). Checkable with `node src/failures.ts`: the `gate:holdout` job count should fall, and `node src/items.ts` should show fewer stuck items. It also targets over-specified checks, which is the likely cause on 029 (the exact two-line fixture assertion failed). It stays off the stuck items' topics (024 and 029 touch the repo map and the project examiner prompt's map pointer). Item 011 changed the strengthen prompt, 026 added the assertion message to the digest, and neither touches the examiner's first-pass message format. It is a small engine change to one prompt, as the charter asks.
