---
id: 019
title: Builder prompt: engine items must not change pinned prompt output
source: factory
---
## Goal

When a builder item edits `src/engine/`, the builder prompt gets a short block that names the engine functions whose exact output is pinned by existing tests, and says to attach new prompt content in `answer()` in `main.ts`, only when it is non-empty. This targets the `gate:regression` failures that stop engine-prompt items. The factory builder, the main reader of the prompt, is the user.

## Contract

## Change
Touch only a new `src/engine/pinned.ts`, `src/engine/main.ts`, and tests under `test/`.
Do not change `src/engine/prompts.ts`, `src/engine/project-prompts.ts` or `src/engine/planted.ts`.
Their output for existing inputs is exactly what earlier tests pin.

### 1. `pinnedExports(testFiles: { name: string; text: string }[]): { module: string; names: string[] }[]`
Exported from `src/engine/pinned.ts`.
It is pure, with no I/O and no kernel imports.
- Considers only files whose `name` ends in `.test.ts`.
- Finds static imports whose specifier ends in `engine/<module>.ts` or `./<module>.ts` and resolves to `src/engine/` (a specifier containing `/engine/`, or `./` in a file whose name starts with `engine`).
  `import type` statements are ignored.
- Parses named imports (`import { a, b as c } from '...'`): the imported name is `a` and `b`, not the alias.
  The braces may span several lines.
- Returns one entry per module, sorted by `module` (the bare file name, for example `prompts`), with `names` unique and sorted.
  Modules with no named imports are left out.
- No matching imports returns `[]`.
- Deterministic.

### 2. `engineChangeNotes(itemText: string, testFiles): string`
Exported from `src/engine/pinned.ts`.
- If `itemText` does not contain the substring `src/engine`, returns `''`.
- Otherwise returns a block whose first line is exactly `# Existing tests pin engine prompt output`.
- The block names every module and exported name from `pinnedExports(testFiles)`, one line per module in the form `- <module>.ts: name1, name2`.
- The block tells the builder, in plain words, that finished items' tests compare the exact output of those functions.
  It tells the builder to leave their output unchanged for every existing input.
  It tells the builder to put new prompt content in a new module and attach it in `answer()` in `src/engine/main.ts` only when it is non-empty.
  It tells the builder to run the whole test suite before finishing.
- The block has no em dash, no leading or trailing whitespace, and no more than 40 lines.
  When there are no pinned names, the module lines are left out and the rest remains.
- Deterministic.

### 3. Wiring in `main.ts`
- `AnswerContext` gets an optional `testFiles?: { name: string; text: string }[]`.
- In `answer()`, for a factory builder request (no `project`), `engineChangeNotes(req.item.title + '\n' + req.item.body, ctx?.testFiles ?? [])` is inserted immediately before the planted-bugs block, separated by a blank line, only when non-empty.
  If the item has no `title` or `body`, treat the missing value as an empty string.
- When it is empty, the prompt is byte-identical to today's.
  Requests for other projects are unchanged.
- The CLI path reads `*.test.ts` files from `FACTORY_ROOT/test` (or `../../test` relative to `main.ts` when unset), only for factory builder requests.
  Any read problem gives `[]` and never an error.

### Tests
- `pinnedExports`: multi-line imports, aliases, `import type` ignored, non-test files ignored, sorting and dedupe, no imports.
- `engineChangeNotes`: empty when the item does not mention `src/engine`; the exact first line; module lines; the length limit.
- `answer()`: a builder request about `src/engine` with test files contains the block before the planted heading; a builder request with an unrelated item is byte-identical to the output without `testFiles`.
- An end-to-end run of `node src/engine/main.ts` with a builder request on stdin and `FACTORY_ROOT` set to a temp dir that has `test/x.test.ts`.

## How to see the effect
`gate:regression` failures on items that touch `src/engine/` should fall.
The owner can read them in `node src/failures.ts` (cause `gate:regression`: 13 jobs now).
First-try merge rate on engine items should rise.

## Why

Failure causes show `gate:regression` as the top cause, with 13 of 32 unsuccessful jobs. It is the reason items 013, 014, 017 and 018 failed. The gate output for jobs 26, 28, 32, 33 and 35 shows the same pattern. Edits to engine prompt functions broke earlier items' hidden tests that pin exact output. Examples are `withPlantedBugs: without the retry heading ... appends block + newline` and the proposer prompt equality test. Item 016 said to run the full suite, but it doesn't name what is pinned, so builders keep editing `prompts.ts` and `project-prompts.ts` directly. This item gives them the list of pinned names and the right place for new content, which is `main.ts` composition. It targets two scorecard lines. One is "Merged on the first try", at 18% against a 60% target. The other is "Items that ended stuck or parked", at 22% against 15%. It is not a repeat of 016, 017 or 018. Those say to run the suite or protect finished items in general terms. This one computes which functions are pinned from the test files and applies only to engine items. Items 017 and 018 should merge after it, since they are the ones stuck on regression.
