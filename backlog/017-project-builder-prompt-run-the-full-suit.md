---
id: 017
title: Project builder prompt: run the full suite, protect finished items
source: factory
---
## Goal

Give the builder prompt for other projects (cookbook and any registered project) the "finished items must keep working" section that the factory's own builder prompt got in backlog 016. Project builders then run the project's whole test command and keep earlier behavior intact, so fewer jobs fail at the regression gate. The owner and the factory use it for every project builder session.

## Contract

## Change
Touch only `src/engine/project-prompts.ts` and tests under `test/`. Do not edit `src/engine/prompts.ts`, `src/engine/main.ts` or `src/engine/planted.ts`.

### `projectBuilderPrompt(p, item, previousFailure?)` (exported, same signature)
The returned prompt gains a section headed exactly `# Finished items must keep working`, placed after the `# Rules` section and before the `# Your previous attempt was rejected` section (when that exists).
The section is a plain addition: every other part of the prompt stays as it is today, character for character.

The section says, in any wording:
1. After the change, the hidden checks of the project's earlier finished items run again, and breaking one makes the job fail.
2. Keep the observable behavior of existing exports, commands, endpoints, output formats and status codes unless this item's contract explicitly changes them.
3. Before finishing, run the whole existing test suite, not only the new tests, and leave it passing.
4. If an existing test fails because of the change, fix the code. Edit the existing test only if the contract requires the old behavior to change.

Conditional on `p.test`:
- When `p.test` is a non-empty string, the section contains that command verbatim inside backticks.
- When `p.test` is null, the section still appears, tells the builder to run the project's own test command, and does not contain the text `null` or `undefined`.

### Through `answer`
`answer({op:'builder', project: p, item, previousFailure}, ctx)` in `src/engine/main.ts` returns a prompt where the heading `# Finished items must keep working` appears exactly once. It appears both with and without `previousFailure`, and the planted-bugs block (`# Planted bugs: every file you change is tested in full`) is still present, and the retry heading, when present, is still after both. Requests without `project` are unchanged, so the factory's own builder prompt is byte-for-byte as today.

### Constraints
The prompt must still contain the item id, the project name and the item body, and stay within 200 to 200,000 characters. The existing `engine` gate must pass.

## Tests (node:test, must execute the real code)
- With `p.test = 'npm test'`: the prompt contains the heading once and contains `` `npm test` `` inside the section.
- With `p.test = null`: the heading is present and the section text has no `null` or `undefined`.
- With and without `previousFailure`: the heading comes before `# Your previous attempt was rejected` when that exists, and that retry heading is still last.
- Through `answer` with a project request: heading present exactly once, planted-bugs heading present, order: Rules, Finished, Planted, Retry.
- Through `answer` without `project`: output equals `answer` output on the same request before the change (assert it contains no project-only wording and the existing test/engine-finished.test.ts still passes).
- Removing the section from the prompt text leaves exactly the old `projectBuilderPrompt` output (build the old output in the test from the section boundaries).

## Observable effect
`echo '{"op":"builder","project":{...},"item":{...}}' | node src/engine/main.ts` shows the new section. Metric to watch: the share of other-project jobs failing at the `regression` gate and the first-try merge rate for other projects, from `node src/failures.ts` and `node src/report.ts`.

## Why

The scorecard fails on "Other projects built out: 0 of 2" and on first-try merges (22%, 0 of 0 on other projects). Backlog 016 (done) added the "run the full suite, keep earlier behavior" section to the factory's own builder prompt in src/engine/prompts.ts. I checked src/engine/project-prompts.ts and the project builder prompt has no such rule. It only says "run the tests", with no warning that earlier items' hidden checks run again. This engine change is small and about one thing. It reuses text that has already merged and works, so it avoids what made 014 (stuck on the regression gate), 015 (parked for weak checks) and 013 (low kill rates) fail: it touches one new function body and has a narrow contract. It should raise first-try merges on other projects and lower regression-gate failures there. I found no cookbook events in the snapshot, so I couldn't confirm the baseline, and the contract states the metric to check.
