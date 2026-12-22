---
id: 060
title: Proposer prompt: later items that repeat a stuck item's title
source: factory
---
## Goal

The factory proposer sometimes proposes an item that is a near-copy of an earlier stuck or parked one (043 then 049, 040 then 047). Tell the proposer which existing items already repeat a stuck or parked item, so it stops proposing the same thing again and proposals overlap less with existing items.

## Contract

Add `src/engine/repeats.ts` and `test/repeats.test.ts`. Edit only the factory `proposer` branch in `src/engine/main.ts` to append the block.

- `repeatedTitles(items)` is exported from `src/engine/repeats.ts`. `items` is an array of `{ id: string, title: string, status: string }`. It returns a string. It never throws, and returns `''` for non-array input or when nothing matches. Entries that are not objects, or lack a string `title` or `status`, are skipped.
- Tokens of a title: lowercase it, split on any run of characters that are not `a-z` or `0-9`, drop tokens shorter than 3 characters, and take the set. Two titles are similar when the Jaccard index of their token sets (intersection size divided by union size) is at least 0.5. Two titles with an empty token set are never similar.
- A repeat is a pair (stuck, later) where `stuck.status` is `stuck` or `parked`, the titles are similar, and `later.id` sorts after `stuck.id` as a string (ids are zero-padded). Any status counts for `later`.
- When there is at least one repeat, the output starts with the line `# Items that repeated a stuck item`. Then there is one line per repeat, sorted by `stuck.id` then `later.id`, in the form `- <later.id> repeats <stuck.id> (<stuck.status>)`. The last line is `Do not propose another variant of these. Propose something on a different subject, or say what made the stuck one fail and how yours avoids it.`
- In the factory proposer prompt (no `project`), the block is added once when it is not empty, using `req.items` (each with its `id`, `title`, `status`). It appears after the `# Files where earlier items got stuck` section when that section is present. Items without a title are skipped. Test through `answer({op:'proposer', ...})` that the heading appears once with two similar items and not at all with unrelated ones. Example: titles `Calibration report: filter by project with --project` (043, stuck) and `Calibration report: --project filter only, using project-of.ts` (049, any status) give `- 049 repeats 043 (stuck)`.

## Why

Priority 2 (proposals: less overlap with existing items). The snapshot shows items 043 and 049 on the same calibration --project filter. 049 was proposed after 043 got stuck, then it got stuck on the same hidden-check failure (jobs 115-117, 123-125). Likewise 040 then 047. Each stuck repeat cost three failed jobs, which hurts the stuck/parked scorecard line (26 of 58). Earlier items work on files (056 hot files) and contract size (037), but none compares titles, so a re-proposal under a new file or flag goes unnoticed. Numbers that should move: proposals rejected or stuck after being a repeat (see `node src/proposals.ts` and `node src/items.ts`), and the share of stuck or parked items. The contract is 5 bullets, in a new file, so it avoids main.ts trouble spots by touching only one branch.
