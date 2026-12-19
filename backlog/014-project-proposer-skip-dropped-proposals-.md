---
id: 014
title: Project proposer: skip dropped proposals, scope to project
source: factory
---
## Goal

Give the proposer prompt for other projects the same "proposals that never reached the backlog" block that the factory's own proposer already gets (src/engine/dropped.ts), limited to that project's own proposals. This stops the project proposer from re-proposing rejected near-duplicates. The owner and the factory use it for the proposer of every registered project, including cookbook.

## Contract

## Change
Touch only `src/engine/dropped.ts`, `src/engine/main.ts`, and tests under `test/`.

### 1. `droppedProposals` gets an optional project filter
Signature becomes `droppedProposals(events: EventRow[], backlogIds: string[], project?: string): string`.
- When `project` is undefined: the output is byte-for-byte what it is today for the same inputs, and events whose `data` JSON has a `project` field are ignored. This is a change for the factory's own proposer only if such events exist. Today's tests must still pass.
- When `project` is a string: only `proposal` and `item_added` events whose parsed `data.project === project` are considered. All other events, including the factory's own and those of other projects, are ignored.
- Unparsable `data`, or a missing `data.project`, is treated as no project (so it is not counted for a named project).
- No qualifying dropped proposals still returns `''`.

### 2. `answer` wires it for project proposer requests
In `answer(req, ctx)`, when `req.project` is set and `req.op === 'proposer'`:
- The prompt is `projectProposerPrompt(...)` as now, with `droppedProposals(ctx?.events ?? [], ids, req.project.name)` inserted by the existing `withBlock` helper (before `# How to decide`), only when that string is non-empty.
- `ids` is the ids of `req.items`.
- When the block is empty, the prompt is identical to today's.
- For other ops (builder, examiner, strengthen) with `req.project`, the output is unchanged.

### 3. The CLI loads proposal events for project proposer requests
In the `import.meta.main` block, `loadProposalEvents()` is called for every proposer request. That means it is also called when `req.project` is set. A failure to load still gives `[]`, never an error. The exit code and stdout format (`{ "prompt": "..." }`) are unchanged.

## Tests (node:test, must execute the real code)
- With events for `proposal` rejections tagged `project: 'cookbook'` and some tagged `project: 'other'` and some with no project: `answer({op:'proposer', project:{...cookbook brief}, charter, items, snapshotDb}, {events})` includes the cookbook titles and none of the others.
- The same events, with `droppedProposals(events, ids)` (no project), return only what the untagged events give, as before.
- Zero matching events leaves the prompt equal to `projectProposerPrompt(...)` output.
- The block appears before `# How to decide`.
- A malformed `data` string does not throw.

## Observable effect
Rejected or duplicate proposals for cookbook appear under the dropped-proposals heading in its proposer prompt. The owner can check with `echo '<request json>' | FACTORY_DB=<db> node src/engine/main.ts`. Metric: the proposals-rejected count per project, from `node src/proposals.ts`, should fall.

## Why

The scorecard line "Other projects built out: 0 of 2" fails, and a project's proposer is its only source of items. In src/engine/main.ts, `droppedProposals` and the proposal-event loading run only for the factory's own proposer (`!req.project`). The project proposer therefore gets no feedback about proposals that were rejected before, so it can keep proposing near-duplicates of items that never reached the backlog. This engine change is small and about one thing, and uses an existing tool (src/engine/dropped.ts). It should lower rejected proposals on other projects. I could not read the snapshot for cookbook's events, because that query was blocked. I did not confirm that events for other projects carry `project` in `data`, though CLAUDE.md says they do, so the builder should check this against kernel/db.ts and the event log.
