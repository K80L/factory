# Decision log

Architecture and design decisions in the factory: where a problem exposed a flaw in how the system is built, what we considered, and what we chose.
Commit messages say what changed; these entries say why, and what the choice gives up.

Humans and their assistants write these entries.
Builders can read this folder but can't change it: any job that touches files outside `src/`, `test/` and `docs/` is rejected.

## What belongs here

An entry is about the system's design: where state lives and what is its source of truth, how components are split, how work is verified, how failure is modeled and recovered from.
Ordinary bugs, setup and configuration choices, and environment quirks don't belong here, unless they reveal a design flaw.

## Writing an entry

Add one file per decision, named `NNN-short-name.md` with the next number, and add a line to the index below.
Use these sections:

- **Problem:** what we saw.
- **Cause:** the design flaw behind it.
- **Options:** the designs we could have chosen.
- **Decision:** what we chose, with the commit.
- **Cost:** what the choice gives up, and any known gaps.
- **Lesson:** the general software-factory or architecture idea behind it.

Keep entries short, and update an entry's Decision if we later change course, rather than rewriting history.

## Index

| # | Date | Decision |
|---|---|---|
| [001](001-done-items-from-main.md) | 2026-12-17 | What's done is read from main, not a machine's local database |
| [002](002-hidden-checks-scoped.md) | 2026-12-18 | Each item's hidden checks test only that item |
| [003](003-retry-keeps-history.md) | 2026-12-18 | Retrying a stuck item keeps its history and stops counting it |
| [004](004-requests-through-a-queue.md) | 2026-12-19 | Your requests go through a queue; only the factory writes the backlog |
| [005](005-item-ids-never-reused.md) | 2026-12-19 | Item ids are never reused |
| [006](006-kernel-rules-on-every-prompt.md) | 2026-12-21 | The kernel adds its scope rules to every examiner and proposer prompt |
| [007](007-plant-bugs-in-changed-lines.md) | 2026-12-21 | Plant bugs only on the lines a job changed |
| [008](008-regression-per-item-and-passed-on-main.md) | 2026-12-21 | The regression gate runs each item on its own, and skips tests that passed on main |
| [009](009-rollback-only-on-new-failures.md) | 2026-12-21 | Roll back the engine only on new ways of failing |
| [010](010-strengthened-checks-scored-on-unseen-bugs.md) | 2026-12-21 | Strengthened checks are scored on bugs the examiner wasn't shown |
