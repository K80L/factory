---
id: 037
title: Proposer prompt: contract size of done vs stuck items
source: factory
---
## Goal

The factory's proposer is told how large the contracts of finished items were compared with items that ended stuck or parked, so it keeps new contracts small enough to merge. Used by the engine for the factory's own proposer. It targets the stuck and parked share and the first-try merge rate.

## Contract

## Contract

Add `src/engine/size-guide.ts` exporting `contractSizeGuide(items: { id: string; status: string; text: string }[]): string`.
It is pure and deterministic, with no I/O. Anything that is not an array, or an element that is not an object with string `status` and `text`, is skipped and never throws.

### Measuring one item
- The contract section of `text` is the lines after the first line that is exactly `## Contract` (after trimming trailing spaces) up to, not including, the next line that starts with `## `, or the end of the text. If there is no such heading, the item is not measured.
- Its size is the number of lines in the contract section that, after trimming leading spaces, start with `- ` or with digits followed by `. `.

### Groups
- Done group: measured items with `status === 'done'`.
- Trouble group: measured items with `status` equal to `stuck` or `parked`.
- The median of a group is the middle value of its sizes sorted ascending. For an even count it is the mean of the two middle values, rounded down to an integer.

### Output
- Return `''` if the done group or the trouble group is empty.
- Otherwise return a Markdown block that:
  1. Starts with the line `# How big a contract can be`.
  2. Contains the line `- done: N items, median M contract bullets` for the done group (N = count, M = median).
  3. Contains the line `- stuck or parked: N items, median M contract bullets` for the trouble group.
  4. Contains one line of the form `- biggest stuck or parked: <id> (<size> bullets)` naming the trouble item with the largest size (ties go to the lowest id by string compare).
  5. Ends with one sentence telling the proposer to keep new contracts at or below the done group's median plus 5 bullets, and to split anything bigger into two items. The sentence contains the number `median + 5` computed (for example `at most 17 bullets`), written as `at most <number> bullets`.
  6. Has no em dash character.

### Wiring
- The factory `proposer` prompt built by `src/engine/main.ts` includes the block when `contractSizeGuide` of the backlog items (status, id and full text, read the same way the existing frozen-claims block reads item text) is non-empty. It appears exactly once, after the `# What finished items froze` block if that is present and before the scorecard block.
- If the block is empty, nothing is added to the proposer prompt.
- If reading item text fails, the proposer prompt is built without the block and no error is raised.
- Prompts for other projects and all other ops are not affected.

### Tests (`test/engine-size-guide.test.ts`)
- Each `''` case: empty list, only done items, only stuck items, items with no `## Contract` heading, non-array input, malformed elements.
- Counting: dash bullets, numbered bullets (`1. `), indented bullets count; prose lines, bullets under other `## ` headings and bullets after the next `## ` heading do not.
- Median for odd and even group sizes, including rounding down.
- The biggest stuck-or-parked line, including a tie.
- The `at most <n> bullets` number equals done median plus 5.
- A proposer request through `node src/engine/main.ts` with a fixture `FACTORY_ROOT` containing backlog items: the heading appears exactly once, after the frozen block when present and before the scorecard block; with only done items it does not appear.
- The output has no `—`.

## Why

The scorecard fails on first-try merges (40% vs 60%) and on stuck or parked items (17% vs 15%). Items 015, 022, 024, 027, 029 and 036 ended stuck or parked, and `node src/failures.ts` shows gate:holdout (30 jobs) and gate:regression (25) as the top causes. Stuck items like 036 and 029 pile wiring, byte-identity and many test clauses into one contract, which gives hidden checks more to disagree with. The proposer sees only titles and notes today, never how large its contracts are. This gives it measured evidence from this factory's own history, and is not the same as parked 033, which explains why items failed in words. The owner can see it work as fewer stuck or parked items and a rising first-try merge rate in `src/items.ts` and `src/failures.ts`. It stays one narrow, deterministic engine change that is testable by running the engine.
