---
id: 013
title: Builder prompt: every changed file gets planted bugs
source: factory
---
## Goal

Builders don't know that the kernel plants bugs anywhere in every source file a job changes, not just in the changed lines. Item 011 was parked because its builder refactored 23 lines of the 170-line `src/calibration.ts`, so most of the 30 planted bugs landed in old report code that the item's checks never touch. This engine change adds a short block to every builder prompt, for the factory and for other projects. It explains that rule and tells builders to put new code in new files and keep edits to existing files to what the contract requires.

## Contract

## Files
- New `src/engine/planted.ts` (pure, no I/O, no imports from `kernel/`).
- Change `src/engine/main.ts` so builder prompts go through it.
- Do **not** change `src/engine/prompts.ts` or `src/engine/project-prompts.ts`.
- Tests under `test/` (for example `test/engine-planted.test.ts`). Keep `test/engine.test.ts` and `test/engine-dropped.test.ts` passing.

## 1. `src/engine/planted.ts`
```ts
export const PLANTED_HEADING: string; // exactly '# Planted bugs: every file you change is tested in full'
export function plantedBugsBlock(minKillRate?: number): string;
export function withPlantedBugs(prompt: string, block: string): string;
```

### `plantedBugsBlock(minKillRate = 0.7)`
- Returns a string whose first line is exactly `PLANTED_HEADING`. There is no leading whitespace, and the string doesn't end with a newline.
- Contains `${Math.round(minKillRate * 100)}%` (with the default, `70%`). For example, `plantedBugsBlock(0.85)` contains `85%`.
- Total length is from 300 to 2000 characters.
- Deterministic: the same argument always gives the same string.
- The free text (not checked word for word) must tell the builder:
  - after the build, the factory plants small bugs (flipped operators, changed numbers, strings and booleans) anywhere in every non-test source file the job added or changed, including lines the builder didn't touch;
  - the job is parked if the hidden checks catch fewer than that percentage;
  - so put new code in new files; change existing source files only where the contract requires it, and minimally; don't refactor, move or re-export existing code; don't edit an existing file just to reuse a helper (copy a small helper into the new file instead);
  - make sure the builder's own tests exercise every branch and boundary of the code it writes.

### `withPlantedBugs(prompt, block)`
- If `block === ''`, return `prompt` unchanged.
- Otherwise, let `at = prompt.indexOf('# Your previous attempt was rejected\n')`.
  - If `at >= 0`: return `prompt.slice(0, at) + block + '\n\n' + prompt.slice(at)`.
  - Else: return `prompt.replace(/\s+$/, '') + '\n\n' + block + '\n'`.
- Doesn't throw for any string input.

## 2. `src/engine/main.ts`
- For `op: 'builder'`, both without `project` and with `project`, the prompt is `withPlantedBugs(P, plantedBugsBlock())`. `P` is exactly the prompt the engine produces today:
  - `builderPrompt(req.item, req.previousFailure)` from `src/engine/prompts.ts` for the factory;
  - `projectBuilderPrompt(req.project, req.item, req.previousFailure)` from `src/engine/project-prompts.ts` for another project.
- So the block appears exactly once. It comes after the item body and the Rules section, and before the "Your previous attempt was rejected" section when there is a `previousFailure`. The prompt still contains the item id, the item body, and (for projects) the project name.
- `proposer`, `examiner` and `strengthen` prompts, with or without `project`, are byte-for-byte what they are today. In particular, the proposer still gets the dropped-proposals block from `src/engine/dropped.ts`.
- CLI behaviour doesn't change otherwise (`node src/engine/main.ts`, JSON on stdin):
  - exit 0 with `{"prompt": ...}` on stdout;
  - exit 1 with a message on stderr for bad JSON or an unknown op;
  - builder requests still never open the database.

## Tests the builder should write
- `plantedBugsBlock`:
  - the heading is the first line;
  - `70%` with the default, `85%` for 0.85, `50%` for 0.5;
  - the length bounds;
  - no trailing newline;
  - deterministic.
- `withPlantedBugs`:
  - empty block gives the prompt unchanged;
  - with the retry heading, the block is inserted directly before it;
  - without it, trailing whitespace is trimmed and the result ends with `block + '\n'`;
  - when the retry heading appears twice, the first occurrence is used.
- `answer()`:
  - a factory builder request, with and without `previousFailure`, and a project builder request each equal `withPlantedBugs(old prompt, plantedBugsBlock())`;
  - the proposer, examiner and strengthen prompts (with and without `project`) don't contain `PLANTED_HEADING`.
- CLI: one builder request through `node src/engine/main.ts` returns a prompt containing `PLANTED_HEADING` and the item id, with exit 0.

## Why

**Why 011 was parked (from the snapshot).** Job 11 passed every gate, including all 14 hidden checks. It was parked only on calibration (33%, then 37% after strengthening).

Its survivors are mostly in `src/calibration.ts`, at lines 44, 51, 63, 68, 70, 130, 140, 142 and 171:
- table headers like `'## Runs'` and `'FAILED'`;
- the `--min` range check;
- `totalSum = 0`.

That is old report code which item 011's checks have no reason to test. Commit 9dc544a shows why it was in scope: the builder changed 23 lines of `src/calibration.ts` (moving a helper out to `src/survivor.ts`). `kernel/calibrate.ts` plants bugs in every changed `src/` file through `changedFiles()` and `findMutants()` on the whole file, so 170 untested lines entered the mutant pool.

Job 2 (dashboard, 33%) is the other run below 0.7. Every item that merged with a narrow footprint scored 80–100%.

**Fit with the charter.** No builder or examiner prompt says how calibration works. So the strengthen round, and the examiner, can never fix this kind of failure: they would have to test unrelated old code. Telling builders fixes it where it starts. This serves priority 3 (planted bugs caught on the first round) and priority 1 (fewer parked builds). It also applies to other projects (priority 4), where `mutableFiles()` mutates any non-test JS/TS file a job touches.

**Kept small on purpose.**
- One new pure file plus a few lines in `main.ts`. `prompts.ts` and `project-prompts.ts` are left alone, so this item's own calibration doesn't pull in hundreds of lines of template code.
- It only adds text to builder prompts, and the contract, writable paths and test rule are kept. That makes an engine rollback unlikely.
- It doesn't overlap 001–012: those are reports, the proposer's dropped-proposals block (012) and examiner lessons (011, parked). 011 tried to fix the examiner side. This fixes the builder side, which is the real cause of 011's failure.

**What should move.** In `node src/calibration.ts --db .factory/factory.db`:
- the "below 0.7" count stays at 0 for new runs;
- the mean first-round score rises from 74%;
- the share of survivors in files the item didn't create goes down.

In `node src/items.ts`, fewer items get parked for calibration. `engine` events with `op: builder` and `source: engine` confirm the new prompt was used. If 011 is ever re-queued, it should pass, because its builder would no longer touch `src/calibration.ts`.
