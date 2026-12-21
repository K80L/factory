---
id: 027
title: Builder prompt: numbered contract checklist, one test each
source: factory
---
## Goal

Make the builder prompt turn the item's Contract section into a numbered checklist and tell the builder to cover every line with a test that runs the real code before finishing. Builders for the factory and for other projects use it. It targets the top failure cause, hidden-check ("holdout") failures, which are 16 of the 54 unsuccessful jobs.

## Contract

## New file `src/engine/contract-checklist.ts`
Export `contractChecklist(itemBody: string): string`. It is pure and deterministic, with no I/O.

### Finding the contract
- The contract section starts at the first line that, after trimming, matches `^#{1,6}\s+Contract\b` (case-insensitive).
- It ends at the next heading line of the same or a shallower level, or at the end of the text.
- If there is no such heading, return `''`.

### Extracting entries
- Entries are the list items in the section. A list item is a line whose trimmed start is `- `, `* ` or `\d+. `.
- Indented list items count the same as top-level ones.
- A continuation line is a non-blank, non-heading, non-list line that follows a list item and is indented deeper than that item's marker. It is joined to that item with a single space.
- Fenced code blocks (``` ... ```) are skipped entirely: their lines are neither entries nor continuations.
- Whitespace inside each entry is collapsed to single spaces and the entry is trimmed.
- Each entry is cut to at most 300 characters.
- Each "—" is replaced with "-".
- At most 20 entries are kept, in source order. If there are more, a final line `- ... and N more` is added, with N the number dropped. That line is not numbered.
- If the section has no entries, return `''`.

### Output format
- The first line is exactly `# Contract checklist`.
- Next come these lines, joined by `\n`: `1. <entry>`, `2. <entry>`, and so on.
- No trailing newline.
- The whole result is cut to at most 3000 characters.

## Changes to `builderPrompt` in `src/engine/prompts.ts` (and the same in the project builder prompt in `src/engine/project-prompts.ts`)
- When `contractChecklist(item.body)` is non-empty, the prompt contains it once. It is placed after the item body and before the `# Rules` section, followed by this sentence on its own line: `Before you finish, make sure every numbered line above is covered by at least one test that runs the real code, including error paths, boundaries and exit codes.`
- When it is empty, the prompt is byte-for-byte what it is today for that item.
- Everything already in the prompt stays: the item id, the item body, the writable paths, the rule to write real tests, the finished-items section and the retry section.
- The prompt must still pass the kernel's checks: it contains the item id, and it is between 200 and 200,000 characters.

## Tests (`test/engine-contract-checklist.test.ts`)
Each test runs the real functions and `node src/engine/main.ts` with a `builder` request on stdin.
- Bullet and numbered entries are extracted in order.
- Nested items and continuation lines are handled.
- Code fences are skipped.
- A section that ends at the next same-level heading.
- No Contract heading gives `''`.
- A heading with no entries gives `''`.
- 25 entries give 20 numbered lines plus `- ... and 5 more`.
- An entry longer than 300 characters is cut to 300.
- The prompt from `node src/engine/main.ts` contains the checklist and the sentence for an item with a Contract, and an item without one gives the same prompt as before.
- The same checks for a request that carries `project`.
- The existing engine tests still pass.

## Why

The scorecard shows a first-try merge rate of 33% (target 60%). The failures report shows `gate:holdout` as the top cause (16 jobs, items 011, 014, 018, 020, 024, 025). That means builders miss parts of the contract that the hidden checks test. The engine already says "follow the contract to the letter" and digests the previous failure, but it gives the builder no concrete list to check coverage against on the first attempt. The checklist is small and about one thing, and it needs no kernel change. The numbers that should move are the first-try merge rate and the share of jobs failing at `gate:holdout` in `src/failures.ts` and `npm run scorecard`. It also applies to other projects' builders through the project prompt. It avoids the earlier stuck items by being a pure function with an exact format, and not asking for the open-ended judgment that item 025 needed.
