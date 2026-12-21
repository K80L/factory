---
id: 035
title: Builder prompt: list exact literals from the contract
source: factory
---
## Goal

Builders often pass their own tests but fail the hidden checks (gate "holdout" is the top failure cause: 20 of 63 unsuccessful jobs, and 18 more fail the regression gate). This item adds a pure function that pulls the exact literals out of an item's contract (backtick-quoted strings, headings, exit codes, event and column names). The builder prompt lists them, so the builder uses them verbatim and asserts each one in a test.

## Contract

## Contract

### New module `src/engine/literals.ts`

Export `contractLiterals(itemText: string): string[]`. It is pure and deterministic, does no I/O, and never throws. Anything that isn't a string, and an empty string, gives `[]`.

Only the part of the item text from the line that starts with `## Contract` up to the next line that starts with `## ` (or the end of the text) is scanned. If there is no `## Contract` line, scan the whole text.

A literal is the text between a pair of single backticks on one line. Triple-backtick fenced code blocks are skipped entirely, and their lines are never scanned.

Rules, in order:
1. Trim each literal. Drop empty ones.
2. Drop literals longer than 80 characters.
3. Drop literals with no letter or digit, such as `` `=>` ``.
4. Drop literals that are a single lowercase word of 3 or fewer characters with no digit, such as `` `a` `` or `` `of` ``. Keep every other literal of 1 to 3 characters, such as `` `0` `` or `` `2` ``.
5. Remove duplicates, keeping the first occurrence. Comparison is case-sensitive.
6. Keep at most 25 literals, in order of first appearance.

Replace every em dash "—" in a literal with "-".

### Engine change

For a `builder` request for the factory's own items (no `project` field), when `contractLiterals(item text)` is not empty, `prompts.ts` adds a section to the builder prompt.

- The section starts with the heading line `# Contract literals`.
- It has one line per literal, in order: `- ` followed by the literal wrapped in single backticks.
- It has one sentence telling the builder to use each literal exactly as written and to assert it in at least one test.
- It goes after the item text and before the part about previous failures.

When there are no literals, the prompt must be byte-for-byte what it is today. The prompt must still contain the item id, the writable paths and the rule to write real tests.

The same section is added to project builder prompts in `project-prompts.ts`, and the same two rules hold there. Project builder prompts must still contain the project name.

### Tests (`test/engine-literals.test.ts`)

The tests execute the code with `contractLiterals` and with `node src/engine/main.ts` on a stdin request. They check:
- Literals are extracted from the Contract section only. A backticked string in `## Goal` is ignored.
- Fenced blocks are skipped.
- Each of rules 1 to 6 is applied, including the cap of 25.
- Without a `## Contract` heading, the whole text is scanned.
- Bad input gives `[]`.
- With literals, the prompt contains `# Contract literals` and each literal, in order.
- Without literals, the prompt equals the output for the same request on the current commit. Compare against a golden string built in the test from a literal-free item.
- A project request gets the section, and its prompt still contains the project name.

## Why

The scorecard line "Merged on the first try: 40% (target 60%)" fails. The failure report shows gate:holdout as the top cause (20 jobs) and gate:regression second (18 jobs). Hidden checks assert exact names and formats from the contract, and builders paraphrase them. This is different from parked item 027 (a numbered checklist of bullets, parked because the examiner's planted-bug score was low). This item only extracts literal tokens mechanically, so its contract is small, exact and easy to check. It changes the builder prompt in the engine, as the charter prefers, and feeds both the factory and project builders, which supports the "other projects" priority. First-try merge rate and the share of gate:holdout failures in `node src/failures.ts` should move. Builder turns per job should drop (see `src/usage.ts`). Proposal 033 was avoided because it was cut off.
