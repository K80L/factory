# Charter

The owner writes this file; the factory reads it before proposing each new backlog item. Edit it to steer what the factory builds.

## Purpose

Make the factory's own work easier to see, easier to trust, and cheaper to run. Everything it builds lives under `src/` and is used by people (and later by the kernel, once a person wires it in).

## What good items look like

- Tools that turn the event log, git history and backlog into answers to questions the owner actually asks: What happened overnight? Why did this job fail? Which items are stuck and why? Where does usage go?
- Analysis that finds patterns across jobs: repeated failure causes, gates that fail most often, sessions that use the most turns, checks that catch the fewest planted bugs.
- Checks on the factory's inputs: a linter for backlog items (missing contract, vague wording, untestable statements), so bad items are caught before a build is wasted on them.
- Small, sharp command-line tools with exact contracts. Prefer one useful tool over a framework.

## Out of scope

- Anything that needs the network, new dependencies, or changes outside `src/`, `test/`, `docs/`.
- Visual polish, themes, or rewriting things that already work.
- Features nobody would use within a week.

## Priorities right now

1. Understanding failures (why jobs fail, grouped by cause).
2. Backlog quality (catching bad items before they are built).
3. Usage and efficiency (where sessions and turns go).
