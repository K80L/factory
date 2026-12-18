---
id: 011
title: Examiner prompt: planted bugs earlier checks missed
source: factory
---
## Goal

The examiner writes hidden checks without knowing which planted bugs got past earlier checks. Right now an average of 21% get through on the first round, mostly at boundaries (operator, number and boolean flips). This engine change gives the examiner a short, plain summary of those earlier survivors from the database snapshot, built with the existing `src/calibration.ts`. The examiner can then add checks for those patterns in the first round, so fewer items need a strengthen round.

## Contract

## Files
- New `src/engine/lessons.ts` (pure functions, no I/O).
- Change `src/engine/main.ts` so the examiner prompt includes the lessons.
- Tests under `test/` (for example `test/engine-lessons.test.ts`); keep `test/engine.test.ts` passing.

## 1. `survivorLessons(rows, limit?)` in `src/engine/lessons.ts`
```ts
import type { CalibrationRow } from '../calibration.ts';
export function survivorLessons(rows: CalibrationRow[], limit?: number): string
```
- `rows`: calibration events in ascending `id` order. They have the same shape as `CalibrationRow` in `src/calibration.ts` (`{ id, ts, job_id, data }`, where `data` is the event's JSON string, with `item` and `survivors: string[]`). `limit` defaults to 8.
- Parse each survivor string with `parseSurvivor` from `src/calibration.ts`. Skip a row whose `data` isn't valid JSON, or that has no `survivors` array, without throwing. Skip non-string array entries too.
- **Filtered out** (never counted or shown): survivors of kind `unparsed`, and survivors whose `code`, with leading whitespace trimmed, starts with `type `, `export type `, `interface `, `export interface ` or `import `. These are type-only lines, and no runtime check can catch them.
- If no survivors are left, return `''` (the empty string).
- Otherwise, return lines joined with `\n`, in this order:
  1. `# Bugs earlier checks missed` (exactly this text).
  2. One or more lines of free text, which the tests don't check.
  3. Exactly one line `Kinds: <kind> <n>, <kind> <n>, ...`. It covers every remaining kind with n ≥ 1, sorted by count descending, then by kind name ascending. Example: `Kinds: operator 19, number 12, boolean 5`.
  4. Up to `limit` example lines, newest first. That means rows in descending order; within one row, survivors keep their array order. Each line has the format `- <item> <file>:<line> \`<from>\` → \`<to>\` in: <code>`. `<item>` is the row's `data.item`, or `?` if it is missing or not a string. `<code>` is trimmed, and if it is longer than 160 characters it is cut to its first 160 characters followed by `…`.
- The function must not modify `rows`. Giving it the same input twice must produce the same output.

## 2. Examiner prompt (`src/engine/main.ts`)
- `answer(req, ctx?)` takes an optional second argument `ctx: { calibration?: CalibrationRow[] }`. For `op: 'examiner'`:
  - If `survivorLessons(ctx.calibration ?? [])` is non-empty, the prompt includes that block once, unchanged. It goes after the backlog item text and before the `feedback` section, if there is one. The prompt still contains `outPath` and everything the current examiner prompt contains.
  - If the lessons are empty, or `ctx` is missing, the prompt is exactly the same as today's.
- `builder`, `proposer` and `strengthen` prompts don't change, whatever `ctx` contains.
- CLI (`node src/engine/main.ts`, JSON on stdin) for an examiner request:
  - If `FACTORY_DB` is a non-empty path to a readable database, read up to the 200 most recent `calibration` events with `FactoryDb` (`readOnly: true`), put them in ascending id order, and pass them as `ctx.calibration`.
  - Load `FactoryDb` with a dynamic import from `path.join(process.env.FACTORY_ROOT, 'kernel', 'db.ts')`. If `FACTORY_ROOT` is unset or empty, use the repository that contains `main.ts` (`../../kernel/db.ts` relative to it).
  - The engine runs from a copy of `src/` that has no `kernel/` next to it, so a static import of the kernel won't work.
  - If `FACTORY_DB` is unset, empty, missing or unreadable, or the import fails, use no calibration data. The output is then exactly what it is today, with exit 0. A DB problem must never make the engine exit non-zero.
  - Other ops never open the database.
- Exit codes stay as they are: 0 on success, and 1 with a message on stderr for an unknown op or bad JSON.

## Tests the builder should write
- Unit tests for `survivorLessons`:
  - the empty result, and the case where everything is filtered out
  - the kind order, including ties
  - newest-first ordering across several rows
  - the `limit` cutoff
  - the 160-character truncation boundary: 160 characters stay unchanged, 161 get cut
  - a row with bad JSON
  - a missing `item`
- A CLI test that builds a temp DB with `new FactoryDb(file)` and `db.event('calibration', {...}, jobId)`. Running `main.ts` with `FACTORY_DB` set to it and an examiner request must give a prompt with `# Bugs earlier checks missed`. With `FACTORY_DB` pointing to a nonexistent file, it must exit 0 and give a prompt without that block.

## Why

This is charter priority 3: catch more planted bugs in the first round. It wires an existing tool (`src/calibration.ts`) into the engine instead of adding another report.

What the snapshot shows:
- The calibration report gives 9 runs with a mean first-round score of 79%. 56 of 270 planted bugs survived, and the strengthen round has never run.
- The survivors by kind are operator 19, string 15, number 12 and boolean 5. Most are boundary flips (`===`→`!==`, `>=`→`>`, numeric constants) that the examiner could target if it knew about them.
- Some of the string survivors are type-alias literals (for example `src/proposals.ts:10 'rejected' → 'rejected_'` in `export type ProposalOutcome`), which no check can catch. The filter keeps that noise out of the prompt.

Why not the other priorities:
- Builders are already at 10/10 first-try merges with about 11 turns per job, so there is little to gain there.
- Proposals have had 0 rejections, so overlap isn't measurably hurting yet.

This change is small and about one thing (only the examiner prompt changes, and builder prompts don't), so if something breaks it can't cost builds or trigger an engine rollback.

The number to watch is the first-round calibration score for items examined after this merges: mean score and number of runs below 0.7 in `node src/calibration.ts --db .factory/factory.db`, and survivors by kind dropping for operator, number and boolean. The owner can also check that `engine` events for `op: examiner` show `source: engine`, which means the new prompt was actually used rather than the fallback.

It doesn't overlap any of items 001–010. Those are all standalone reports; none of them changes a prompt.
