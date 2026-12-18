---
id: 012
title: Proposer prompt: proposals that never reached the backlog
source: factory
---
## Goal

The proposer only sees items that made it into backlog/. Proposals that were rejected, invalid or cut off (proposed, then never examined or added) are invisible to it, so it can propose them again or reuse their idea without knowing why they died. This engine change adds a short block to the factory's proposer prompt, built from proposal and item_added events in the database snapshot, that lists those proposals and why they ended.

## Contract

## Files
- New `src/engine/dropped.ts`: pure functions, no I/O.
- Change `src/engine/main.ts`.
- Tests under `test/`, for example `test/engine-dropped.test.ts`. Keep `test/engine.test.ts` passing.
- **Do not modify any other existing file under `src/`** (in particular `src/proposals.ts`). The kernel plants bugs in every changed `src/` file, and changes to code the checks don't cover lower the calibration score. That is why item 011 was parked.
- The engine runs from a copy of `src/` with no `kernel/` next to it. So `src/engine/dropped.ts` and `src/engine/main.ts` must not statically import, directly or through another module, anything that imports `kernel/`. `src/proposals.ts` imports `../kernel/db.ts`, so don't import it. `import type` is fine, because type stripping removes it.

## 1. `droppedProposals(events, backlogIds, limit?)` in `src/engine/dropped.ts`
```ts
import type { EventRow } from '../../kernel/db.ts';
export function droppedProposals(events: EventRow[], backlogIds: string[], limit?: number): string
```
`limit` defaults to 10. The function must not modify its inputs, and the same input must always give the same output.

**Grouping.** Process `events` in ascending `id` order, whatever order they arrive in. Parse `data` as JSON; if it is invalid, or not an object, treat it as `{}`. Skip every event whose data has a string `project` field (that event belongs to another project). Skip events whose `kind` is neither `proposal` nor `item_added`. An id value counts if it is a string, or a number converted with `String()`. The algorithm keeps at most one *open* entry:
- `proposal` with `outcome: 'proposed'` and a valid `id`: create an entry `{label: 'unfinished', id, title}`. `title` is `data.title` if it is a string, otherwise null. This entry becomes the open one, replacing any previous open entry, which keeps its label.
- `proposal` with `outcome: 'proposed'` and no valid id: closes the open entry and creates nothing.
- `proposal` with `outcome: 'invalid'`: create an entry `{label: 'invalid', id: null, title: data.title string or null, reason}`. `reason` is `data.errors` joined with `'; '` (each element through `String()`) if `errors` is an array, otherwise null. This also closes the open entry.
- `proposal` with `outcome: 'skip'`: closes the open entry and creates nothing.
- `proposal` with `outcome: 'rejected'` whose id equals the open entry's id: set label `rejected`, set `reason` to `data.reason` if it is a string (otherwise null), then close the entry. A `rejected` event that doesn't match the open entry is ignored.
- `item_added` whose id equals the open entry's id: that entry is accepted. Drop it, then close.
- Anything else is ignored.

**Listed entries.** All entries labelled `unfinished`, `rejected` or `invalid`, except those whose id is in `backlogIds`. If there are none, return `''`.

**Output.** Lines joined with `\n`, in this order:
1. `# Proposals that never reached the backlog` (exactly this text).
2. Zero or more lines of free text. Tests don't check them, but none of them may start with `- ` or `Total:`.
3. Exactly one line `Total: <n>`, where n is the number of listed entries before `limit` is applied.
4. Up to `limit` lines, newest first (the reverse of the order in which entries were created). Format: `- <label> | <id> | <title> | <reason>`. Use `-` for a null id, title or reason; `unfinished` entries always have reason `-`. In title and reason, every run of whitespace (including newlines) becomes one space, and the result is trimmed. A reason longer than 200 characters after that is cut to its first 200 characters followed by `…`. Titles are never cut.

## 2. Proposer prompt (`src/engine/main.ts`)
- `answer(req, ctx?)` takes an optional `ctx: { events?: EventRow[] }`.
- For `op: 'proposer'` **without** `project`: let block = `droppedProposals(ctx?.events ?? [], req.items.map(i => i.id))`.
  - If block is non-empty, the prompt contains it exactly once, after the `# Backlog so far` list and before `# How to decide`. Apart from that insertion (plus separating blank lines), the prompt is identical to today's.
  - If block is empty, the prompt is exactly today's prompt.
- Proposer requests with `project`, and `builder`, `examiner` and `strengthen` requests, give exactly today's output whatever `ctx` holds.

## 3. CLI (`node src/engine/main.ts`, one JSON request on stdin)
- Only for a factory proposer request (op `proposer`, no `project`), and only if `FACTORY_DB` is a non-empty path: load `FactoryDb` with a dynamic `import()` of `path.join(FACTORY_ROOT, 'kernel', 'db.ts')`. If `FACTORY_ROOT` is unset or empty, use `../../kernel/db.ts` relative to `main.ts` instead. Open the DB with `{ readOnly: true }`, read `recentEvents(1000, undefined, 'proposal')` and `recentEvents(1000, undefined, 'item_added')`, close it, and pass the combined events as `ctx.events`.
- If the import fails, or the DB is missing or unreadable, carry on with no events. The output is then today's prompt, with exit 0. A DB problem must never cause a non-zero exit.
- No other request opens the DB.
- This must work when `src/` alone is copied to a temp directory and run there with `FACTORY_ROOT` pointing at the repository.
- Exit codes don't change: 0 on success, and 1 with a message on stderr for bad JSON or an unknown op.

## Tests the builder should write
- Unit tests:
  - empty result (no events, and everything accepted)
  - each label
  - an id that is in `backlogIds` gets excluded
  - events from another project are ignored
  - unsorted input
  - newest-first ordering, `limit`, and `Total`
  - the 200/201-character reason boundary
  - whitespace collapsing
  - bad JSON
  - numeric ids
- CLI tests with a temp DB built using `new FactoryDb(file)` and `db.event('proposal', {...})`:
  - a block appears for a factory proposer request
  - no block for a project proposer request
  - `FACTORY_DB` pointing at a nonexistent file gives exit 0 and no block
  - running a copy of `src/` placed in a temp dir works

## Why

This targets charter priority 2: less overlap and fewer repeats in proposals. It wires the proposal history that `src/proposals.ts` already decodes into the engine, rather than adding another report.

**What the snapshot shows**
- `node src/proposals.ts` reports proposal 012, "Builder prompt: tell builders where bugs get planted", as `pending` with 0 exam rounds. It was proposed and then cut off. It is not in backlog/, and the backlog list this proposer received doesn't mention it. So the next proposer can re-propose it, or something close to it, without knowing it exists. As the factory proposes more, rejected and invalid proposals will vanish the same way.
- The 011 park also shaped this contract. Job 11 lists 30 survivors in `src/calibration.ts` across items 006 and 011. The builder changed an existing file, the kernel planted bugs there, and the item's checks never touched that code: 33% → 37%, so it was parked. This contract therefore forbids changing existing `src/` files.
- It also rules out importing `src/proposals.ts`. `kernel/engine.ts` copies `src/` alone (`materialize`), and `proposals.ts` statically imports `../kernel/db.ts`, so that import would crash the engine and send it to the fallback prompt.

**Why not the other priorities**
- Builders are 10/10 first-try merges, so there is little to gain there right now.
- 012, which is in flight, already covers the planted-bug issue for builders. This item doesn't overlap it, or any of 001–011.

**Numbers to watch**
- Proposals rejected or invalid, and repeated titles in `node src/proposals.ts --db .factory/factory.db`.
- Whether the dropped 012 idea comes back as a near-duplicate.
- `engine` events for `op: proposer` should show `source: engine`, not `fallback`. That confirms the DB read doesn't break the engine.

Only the factory proposer prompt changes, so builds can't be hurt and an engine rollback can't be triggered.
