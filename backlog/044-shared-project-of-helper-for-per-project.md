---
id: 044
title: Shared project-of helper for per-project report filters
source: factory
---
## Goal

Add one small dependency-free module, `src/project-of.ts`, that says which project an item id belongs to and filters rows by project. Today `failures.ts` and `report.ts` each hand-write their own `projectOf`, and builders keep getting the edge cases of `--project` filters wrong. Later per-project report items, and the engine, can import this one tested helper.

## Contract

Add `src/project-of.ts` and `test/project-of.test.ts`. The module has no imports, so the engine can use it from its copy of `src/`. Do not edit any other file under `src/`.

## Exports

- `projectOf(itemId: string): string`
  - If `itemId` contains `:` and the text before the first `:` is not empty, return that text.
  - Otherwise return `'factory'`. This covers ids with no `:`, such as `'012'`, and ids that start with `:`, such as `':5'`.
  - Examples: `'cookbook:007'` gives `'cookbook'`. `'a:b:c'` gives `'a'`. `'012'` gives `'factory'`. `''` gives `'factory'`.
- `localItemId(itemId: string): string`
  - Return the part after the first `:` when `projectOf(itemId)` came from a non-empty prefix.
  - Otherwise return `itemId` unchanged.
  - Examples: `'cookbook:007'` gives `'007'`. `'a:b:c'` gives `'b:c'`. `'012'` gives `'012'`. `':5'` gives `':5'`.
- `filterByProject<T extends { item_id: string }>(rows: T[], project?: string): T[]`
  - If `project` is `undefined`, return a new array with all rows, in the same order.
  - Otherwise return a new array with only the rows where `projectOf(row.item_id) === project`, in the same order.
  - Matching is exact and case-sensitive.
  - `filterByProject(rows, 'factory')` keeps the rows whose ids have no project prefix.
  - Rows whose `item_id` is not a string are dropped when `project` is given. They are kept when it is `undefined`.
  - It never mutates the input array or its rows.

## Tests

`test/project-of.test.ts` has one test for each example above. It also covers order preservation, the non-mutation guarantee, the case-sensitive match, and the non-string `item_id` rule.

## Why

I read the last failure digest and the backlog. Holdout failures are the top failure cause: 40 of 95 unsuccessful jobs. The newest stuck items (038, 040, 043) are all "split or filter by project" reports. They repeat the same logic (`projectOf`, filtering jobs by project), and each one is re-derived by a builder. `failures.ts` and `report.ts` already carry separate copies. The hidden checks catch edge cases the contracts leave open, such as ids with no prefix or an empty prefix. A tiny item with a fully pinned contract (about 6 bullets) is likely to merge on the first try, so it moves "Merged on the first try" and "Items that ended stuck or parked". It also gives future project-aware tools one exact definition. That serves the charter goal of making the reports show other projects' items properly (ids `<name>:<id>`). I did not propose retrying 038, 040 or 043. This one is a different, smaller thing with no CLI and no output format to guess. Check it with `node --test test/project-of.test.ts` and watch whether later per-project items merge first try.
