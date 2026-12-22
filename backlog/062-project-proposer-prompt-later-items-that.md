---
id: 062
title: Project proposer prompt: later items that repeat a stuck item
source: factory
---
## Goal

Give the proposer for other projects (such as cookbook) the same "Items that repeated a stuck item" block the factory's own proposer already gets. This stops it from proposing another variant of an item that got stuck. The owner uses it to get more first-try merges on other projects.

## Contract

Touch only `src/engine/main.ts` (the `proposer` case of `answerForProject`) and add one test file under `test/`. Reuse `repeatedTitles` from `src/engine/repeats.ts` and do not change that file.

- `answer({op:'proposer', project: p, charter, items, snapshotDb})` returns a prompt with the heading `# Items that repeated a stuck item` exactly once when `repeatedTitles(items)` is non-empty. The block text is exactly what `repeatedTitles(items)` returns.
- The block comes after the project proposer's own prompt text and after any dropped-proposals block. The prompt does not end with extra trailing blank lines.
- When `repeatedTitles(items)` returns an empty string, the heading does not appear.
- Item ids on the project proposer's `items` are plain ids (no `name:` prefix). If an item lacks a string `title` or `status`, no exception is thrown and the rest of the prompt is still returned.
- The factory proposer (no `project`) is not changed by this item.

Tests (`test/engine-project-repeats.test.ts`, `node:test`) call `answer` with a project brief and: (a) two items where a later item repeats a stuck item's title, so the heading appears once and names both ids; (b) items with no repeat, so the heading is absent; (c) malformed items, which do not throw.

## Why

Scorecard line moved: "Other projects built out" (cookbook has 0 merged) and "Items that got stuck or parked" (27 of 60). The factory proposer got the repeat block in item 060 (done). The project proposer path in `answerForProject` has only the dropped-proposals block, so cookbook proposals can still repeat a stuck item. The contract is small (3 behaviors, 2 files) and avoids the earlier stuck pattern of large contracts and report files. It needs only `req.items`, so it works inside the jail, where a project's backlog text isn't readable. That is why this item doesn't try to add the size guide or hot-files blocks. The owner can see the effect in `node src/proposals.ts --project cookbook` (fewer rejected or duplicate proposals) and in `node src/items.ts --project cookbook` (fewer stuck items that are followed by a near-copy).
