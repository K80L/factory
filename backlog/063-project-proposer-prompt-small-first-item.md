---
id: 063
title: Project proposer prompt: small first items until one merges
source: factory
---
## Goal

The scorecard line "Other projects built out" is at 0 of 2: cookbook has no merged item. Early items on an unfamiliar project are where first-try merges are lost. This item makes the project proposer ask for small, self-contained first items until the project has a merged item. The factory's proposer for other projects is the user.

## Contract

Add `src/engine/first-items.ts` and tests `test/engine-first-items.test.ts`. In `src/engine/project-prompts.ts`, only `projectProposerPrompt` changes, and only to insert this section.

## Contract

- `src/engine/first-items.ts` exports `firstItemsSection(items: { status: string }[], test: string | null): string`.
- It returns the empty string when at least one item has `status === 'done'`.
- Otherwise (an empty list, or only items with other statuses) it returns a block that starts with the exact heading line `# First items for this project` and has exactly 4 lines starting with `- `, in this order: (1) the item must be small: at most 150 lines of change and at most 2 source files; (2) it must be self-contained: no new database tables, no new services, no cross-package change; (3) its contract must name the command the builder runs to check it, which is the `test` argument in backticks when `test` is not null, and the words `the project's own test command` when `test` is null; (4) it must add one visible behavior only, such as one function, one endpoint or one command.
- `projectProposerPrompt` places the section after the `# Backlog so far` block and before the `# How to decide` heading, with one blank line on each side. When `firstItemsSection` returns the empty string the prompt contains no `# First items for this project` heading.
- The heading appears exactly once in the prompt for a project whose items are `[]`, and for a project whose items are all `stuck` or `parked`. It does not appear when one item is `done`, even if other items are stuck.
- Tests execute `firstItemsSection` and `projectProposerPrompt` for the cases above (empty list, only stuck, one done plus one stuck, `test` null and non-null) and check the heading count, the 4 bullets and the position of the section.

## Why

Priority 4 and the v1 scorecard line "Other projects built out: 0 of 2" (cookbook 0 merged). The project proposer prompt has no guidance for an empty backlog, so the first proposed item can be large (a monorepo with Prisma and Express). That risks the first-try merge rate on other projects (0 of 0 now). To check it, run `npm run scorecard` and `node src/failures.ts --project cookbook`: cookbook's first jobs should merge on the first try and its first item's contract should be at most 150 lines. This avoids stuck item 061: it adds one new file and one small insertion, and the check is a single heading that can be tested exactly. It does not repeat any earlier item. Item 060/062 are about repeat titles, not an empty backlog.
