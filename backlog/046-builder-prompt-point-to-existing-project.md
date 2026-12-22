---
id: 046
title: Builder prompt: point to existing --project filters to copy
source: factory
---
## Goal

Hidden-check failures (gate:holdout, 40 of 95 unsuccessful jobs) are the top failure cause, and the per-project filter items 038, 040, 041 and 043 are stuck on it. Give the factory builder prompt a short block that lists the src/ tools that already implement a working `--project` filter, so a builder adding that flag copies proven flag parsing, error handling and output labels instead of guessing. Used by the engine for every factory builder session whose item mentions `--project`.

## Contract

Touch only `src/engine/sibling-filters.ts`, `src/engine/main.ts` (the factory `builder` branch of `answer` only) and a new test `test/engine-sibling-filters.test.ts`.

## Function
- `src/engine/sibling-filters.ts` exports `siblingFilterBlock(itemText: string, root: string): string`.
- It returns the empty string when `itemText` does not contain the literal `--project`.
- Otherwise it lists the files directly inside `<root>/src/` (not subdirectories) whose name ends in `.ts`, does not end in `.test.ts`, and whose content contains the literal `--project`. If none, it returns the empty string.
- A non-empty result starts with the heading line `# Existing --project filters` and has one bullet per file, sorted by file name ascending, in the form `- src/<name>.ts`. A file whose content contains `project-of.ts` has the suffix ` (uses src/project-of.ts)` on its bullet.
- A file listed must not be the one the item says to change only if that file lacks `--project`; a file that already contains `--project` is listed even if the item names it.
- After the bullets, one sentence tells the builder to read these files and follow how they parse the flag, report a missing value, and label the output. The sentence's wording is free.
- An unreadable `<root>/src` returns the empty string and never throws.

## Wiring
- The factory `builder` prompt returned by `answer` in `src/engine/main.ts` contains the block exactly once when `siblingFilterBlock(item text, FACTORY_ROOT)` is non-empty, placed after the item's own text, and contains no `# Existing --project filters` heading otherwise. The prompt for another project does not include it.

## Tests
- Temp `<root>/src` fixtures: item text without `--project` gives `''`; with `--project` and two matching files gives the heading and two sorted bullets; a file importing `project-of.ts` gets the suffix; a `.test.ts` file and a file in a subdirectory are not listed; no matching file gives `''`; a missing `src` gives `''`.
- `answer({op:'builder', item, attempt:1}, ctx)` with an item mentioning `--project` has the heading exactly once; without the mention it has none.

## Why

Priority 1 (builders: more first-try merges) and the scorecard line "Merged on the first try: 45% (target 60%)" plus "Items stuck or parked: 23%". `node src/failures.ts` shows gate:holdout is the top cause (40 jobs, items 038, 040, 041, 043 among them), and the repeated stuck items are the per-project filter family, where hidden checks test flag parsing and labelling details the builder had to guess. Existing correct filters (report.ts, failures.ts, items.ts, job.ts, proposals.ts via project-of.ts) already show those conventions, but the builder is never pointed at them. This item feeds that existing code into the engine rather than adding a report. It differs from 035 (exact literals) and 030 (repeated failing tests) because it gives a concrete sibling to copy. Numbers that should move: first-try merge rate and gate:holdout count for items that mention `--project`; the owner can see them with `node src/failures.ts` and `npm run scorecard`. It avoids earlier parked-item failure modes with a small contract of 3 sections and no frozen-prompt promises.
