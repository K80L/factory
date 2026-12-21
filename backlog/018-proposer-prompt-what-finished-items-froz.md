---
id: 018
title: Proposer prompt: what finished items froze
source: factory
---
## Goal

Tell the factory's proposer which files and functions finished items promised to keep unchanged, so it stops proposing items that contradict an earlier item's frozen behavior. The proposer prompt gains a short block built from the contracts of done items. The owner sees fewer items stuck at the regression gate.

## Contract

## Change
Add `src/engine/frozen.ts` and tests under `test/`. In `src/engine/main.ts`, only the factory `proposer` branch of `answer` changes (it appends the block after the existing dropped-proposals block and before the scorecard block). Do not change any other op, any project request, or any other prompt: those outputs stay byte for byte as today. No network. The engine stays under 60 s.

### `frozenClaims(items: {id: string; text: string}[], limit?: number): string` (exported)
Pure, no I/O, never throws on odd input (non-string `text` is skipped).
`items` are finished items with their full markdown text. `limit` defaults to 10.
A claim is a single line of an item's text, trimmed, that matches case-insensitively any of: `unchanged`, `byte for byte`, `byte-for-byte`, `character for character`, `exactly as today`, `as today`, `do not edit`, `must stay`, AND mentions at least one path-like token (a token matching `[\w./-]+\.(ts|md|json)` or a path starting `src/`, `test/` or `docs/`).
Result:
- If there are no claims: the empty string `''`.
- Otherwise: starts with the exact heading line `# What finished items froze`, then one short sentence line saying that the hidden checks of these items run again after every job and that an item that contradicts one of them will fail at the regression gate, then one bullet per claim in the form `- <id>: <claim>`.
- Claims keep the order of `items` (as given), then line order. Exact duplicate claim lines across items are listed once (first item wins). At most `limit` bullets. Each claim is cut to 240 characters, with `…` appended when cut.
- Deterministic: same input gives the same string. No trailing newline.

### Through `answer`
For `{op:'proposer'}` without `project`, `answer` reads `${FACTORY_ROOT}/backlog/<file>.md` for the items in `req.items` whose `status` is `done` and whose `id` matches the file's `NNN-` prefix, passes `{id, text}` to `frozenClaims`, and appends the result with a blank line before it when non-empty. A missing or unreadable file is skipped. When `FACTORY_ROOT` is unset or the result is empty, the proposer prompt is byte for byte what it was before this item.
`answer` itself does this reading, so a direct call `answer(req)` with `FACTORY_ROOT` set in the environment and no context gives the block; it is not enough to read the files only in the CLI. `AnswerContext` may also carry the item texts (for example `ctx.doneItems`); when it does, `answer` uses them instead of reading files.

## Tests (node:test, execute the real code)
- Two items, one with the line `The prompt for another project (src/engine/project-prompts.ts) is unchanged byte for byte.` and one with no such line: output has the heading once and exactly one bullet `- <id>: ...`.
- A line with `unchanged` but no path-like token is not a claim. A line with a path but none of the trigger phrases is not a claim.
- Duplicate claim lines across items listed once; `limit` honoured; a 400-character claim is cut to 240 plus `…`.
- No claims, empty list, non-string text: returns `''` and does not throw.
- `answer` factory proposer with a context carrying a frozen claim: the prompt contains the block after the dropped-proposals block (when present) and before the scorecard block. With no claims the prompt equals the pre-change output.
- `answer` for a project proposer, examiner, builder and strengthen: unchanged (no heading).

## Observable effect
`echo '{"op":"proposer", ...}' | FACTORY_ROOT=$PWD node src/engine/main.ts` shows `# What finished items froze`. Numbers to watch with `node src/failures.ts` and `node src/report.ts`: jobs failing at gate `regression` (12 of 26 failures today), and items ending stuck (3 of 17, target 15% or less).

## Why

The scorecard fails on first-try merges (20%) and stuck or parked items (18%). `node src/failures.ts` shows gate:regression is the top failure cause: 12 of 26 unsuccessful jobs, across items 013, 014 and 017. Item 017 failed three times at the regression gate with all its own tests passing. The cause is in the backlog text. Item 016's contract says "The prompt for another project (`project-prompts.ts`) is unchanged byte for byte". Item 017 changes exactly that file, so it contradicts a finished item's hidden checks. No builder can fix that, because the contradiction sits in the item itself. The gate detail also shows only passing test lines, so builders can't diagnose it. The fix belongs upstream, in the proposer. Proposer prompts today list titles but not what finished items froze. This item feeds the proposer that information through the engine. It is small and about one thing, and it uses only the backlog files already in FACTORY_ROOT. It avoids 015's failure (a vague "advice" contract) by having a pure function with an exact grammar. It is not a repeat of 012, which covers dropped proposals, or of 014 and 017, which are project prompts.
