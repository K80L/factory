# Charter

The owner writes this file; the factory reads it before proposing each new backlog item. Edit it to steer what the factory builds.

## Purpose

Make the factory a great product: one that builds software well without help, gets better at it on its own, and can later take on other projects (an existing repo, or a new product described in a sentence) and build them out.

The factory now changes how it works through its engine, `src/engine/` (see CLAUDE.md). The engine writes every prompt the kernel sends to builders, the proposer and the examiner. Improving the factory mostly means improving the engine, and feeding it what the factory's tools in `src/` already know.

## What good items look like

- An engine change with a clear, checkable effect: for example, the builder prompt includes the cause of this item's earlier failures in plain words (from `src/failures.ts`), or the proposer prompt includes which items overlap (so it stops proposing near-duplicates). Say in the rationale which numbers should move (first-try merge rate, turns per job, planted bugs caught, proposals rejected) and how the owner can see them.
- Wiring existing tools into the engine instead of writing new standalone reports. There are already many reports (`src/report.ts`, `failures.ts`, `usage.ts`, `quota.ts`, `job.ts`, `items.ts`, `calibration.ts`, `proposals.ts`, `lint-backlog.ts`). A new report is only worth it if the engine or a person will use it within a week.
- Groundwork for working on other projects, as pure functions with exact contracts that the engine can use: surveying an unfamiliar repository (languages, layout, how to run its tests, entry points), summarizing a codebase for a builder, writing a project charter from a description.
- Docs in `docs/` that a new builder session needs: how the factory works, how to write a good item, what failed before and why.

## Rules for engine changes

- Keep each change small and about one thing, so its effect can be told apart from others. If three builds in a row fail after an engine change, the kernel rolls it back.
- The engine must stay fast (it runs before every session) and must not need the network.
- Never remove information a builder needs to pass the gates: the item's contract, the writable paths, the rule to write real tests.

## Out of scope

- Anything outside `src/`, `test/`, `docs/`, anything needing the network or new dependencies.
- Visual polish, themes, or rewriting things that already work.

## Priorities right now

1. Builders: more merges on the first try, fewer turns per job.
2. Proposals: less overlap with existing items, more items that change how the factory works.
3. Hidden checks: catch more planted bugs on the first round.
4. Groundwork for other projects: repository survey and codebase summaries.
