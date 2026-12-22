# How the factory works

The factory is a program that builds software without a person approving each change.
It takes work items from a backlog, has an AI coding session build each one, checks the result with tests the builder never saw, and merges what passes into `main`.
When the backlog is empty, it writes its own next item.
It works on itself (this repository) and on other projects you register.

This page explains the parts and the words used for them.
The README says how to run it; `decisions/` says why some parts are built the way they are.

## The big picture

```mermaid
flowchart LR
  subgraph Plan
    P[Proposer<br/>or npm run add] --> E[Examiner<br/>writes hidden checks] --> R[Red check<br/>checks must fail on main]
  end
  R --> BL[(Backlog item<br/>+ hidden checks)]
  BL --> B[Builder<br/>one session, own worktree]
  subgraph Verify
    B --> G[Gates] --> C[Plant bugs]
  end
  C --> M[Merge into main]
```

Two loops run inside one process, `npm run factory`:

1. **Planning:** when there's nothing to build, a proposer session writes one new item with an exact contract.
   An examiner session writes hidden checks for it, and the red check makes sure they fail on today's `main`.
2. **Building:** the next pending item goes to a builder session.
   Its work then has to pass the gates and the planted-bug test before it is merged.

Only one thing happens at a time: one session, or one set of checks.

## Who owns what: kernel and engine

The repository is split by who may change it.

| Part | Where | Who changes it | What it is |
|---|---|---|---|
| Kernel | `kernel/` | people only | the orchestrator: the loop, the gates, the sandbox, the billing guard, the database |
| Engine | `src/engine/` | the factory | the code that writes every prompt the kernel sends to a session |
| Factory tools | `src/`, `test/`, `docs/` | the factory | everything the factory builds for itself, such as reports |
| Backlog | `backlog/` | kernel and people | the work items, one markdown file each, and the charter |
| Hidden checks | `private/holdout/` | kernel and people | acceptance tests per item, kept out of this repository |

A job that changes anything outside `src/`, `test/` and `docs/` is rejected by the scope gate.
So the factory can change how it talks to its sessions (the engine), but never how its work is checked (the kernel).
For the same reason, the kernel adds its own rules after every examiner, strengthen and proposer prompt, whoever wrote the rest: an item's checks test only that item, and a contract promises only its own behavior.
The engine can't drop them.
That split is the core safety property: the thing being judged can't change the judge.

## The sessions (roles)

Every piece of thinking is done by one Claude Code session with one job.
Different roles are separate sessions, so no session grades its own work.

| Role | What it does | What it can see |
|---|---|---|
| **Proposer** | writes the next backlog item when the backlog is empty: a title, a goal, an exact contract, and why | the charter, the repository, a snapshot of the factory's database |
| **Drafter** | the same, but from your own words, when you run `npm run add` | your request, the repository |
| **Examiner** | writes the hidden checks for an item from the item's text alone, and later may strengthen them | the item, earlier hidden checks; never the builder's code, except the bugs its checks missed when strengthening |
| **Builder** | implements one item in its own git worktree | the item, the repository, the reason its last attempt failed; never the hidden checks |
| **Survey** | the first look at a newly registered project: what it is, how to set it up and test it | that project's repository |

There's no separate "prompter" or "checker" role.
Prompts come from the engine (or the kernel's built-in prompts if the engine fails).
Checking is done by the examiner's hidden checks and by the kernel's gates, which are plain code, not sessions.

Sessions run in a sandbox (the "jail"): they may write only inside their own checkout, and have no network except, for other projects, their package registries.

## An item's life

```mermaid
stateDiagram-v2
  [*] --> pending: committed with hidden checks
  [*] --> blocked: no hidden checks
  pending --> running: picked by the loop
  running --> done: passed everything, merged
  running --> pending: failed, attempts left
  running --> stuck: 3rd failed build
  running --> parked: checks too weak
  stuck --> pending: npm run retry
  parked --> pending: npm run retry
```

- **pending:** waiting to be built. The loop takes pending items by priority, then id; items you request with `npm run add` have a higher priority than the factory's own.
- **running:** a builder session or its checks are in progress.
- **done:** merged into `main`, on this machine or another (the factory reads `main`'s history to know).
- **stuck:** 3 builds failed, or 6 in all counting ones an engine rollback excused. Retrying unchanged would fail the same way, so a person has to look.
- **parked:** the build passed, but its hidden checks caught too few planted bugs to trust it. The work is kept on an `unverified/job-N` branch.
- **blocked:** it has no hidden checks, so it's never built.

`npm run retry -- <id>` gives a stuck or parked item fresh attempts after you've fixed the cause.
Old failures stay in the database but stop counting.

## The gates

After a builder finishes, the kernel commits its work and runs the gates in order.
The first one that fails ends the attempt, and its output becomes the "previous failure" the next builder is shown.

| Gate | It asks | It fails when |
|---|---|---|
| **scope** | did the job only change what it's allowed to? | a file outside `src/`, `test/`, `docs/` (or a project's writable paths) changed |
| **tests** | do the repository's own tests pass? | any test, old or new, fails |
| **engine** | if the engine changed, does it still answer? | the new engine can't produce valid prompts for sample requests |
| **holdout** | does it do what this item asked? | the item's own hidden checks fail |
| **regression** | does everything that worked before still work? | the hidden checks of any item already merged fail (each item runs on its own, a few at a time, under one shared time budget; the failure names only the items that broke) |

Then come the planted bugs (below).
Before merging, the work is rebased onto the latest `main` and the gates run again ("reverify"), then `main` is fast-forwarded.

## Hidden checks and planted bugs

**Hidden checks** are acceptance tests for one item, written by the examiner from the item's contract.
They live in `private/holdout/` (a separate private git repository), so builders can't read them, not even in git history.
They're what makes "no human approves anything" possible: the builder must satisfy tests it has never seen.

The **red check** runs new hidden checks on today's `main` before the item is accepted.
They must fail there, because the feature doesn't exist yet; checks that already pass test nothing.
A single test that does pass on `main` may be checking behavior that existed before the item, so it's recorded next to the checks (`NNN-name.passed-on-main.json`).
If it later catches one of the bugs planted in the item's own code, it's testing the item after all (a new command's error path also "passes" on `main`, where the command is missing), and it's taken off the list.
The regression gate skips the tests left on the list: later items may change that older behavior on purpose.

**Planting bugs** (calibration) tests the tests.
After a build passes the gates, the kernel makes up to 30 small deliberate mistakes on the source lines the job added or changed: it flips a comparison, changes a number by one, alters a string.
Older code that shares a file with the change is left alone, because the item's checks are about its own change.
It reruns the hidden checks on each mutated copy.
The share of mistakes the checks catch is the **kill rate**.
For items whose checks the examiner wrote, it must be at least 70%; otherwise broken code could pass them.
Below that, the examiner gets one **strengthening** round, shown the mistakes its checks missed.
The stronger checks are then scored on mistakes that weren't planted the first time, so they can't pass on the ones they were shown, or on the ones the old checks already caught.
When the change is too small for 5 new mistakes, all of them are used again, but only if the first measurement already planted every possible one (then the score is a full count, not a sample); otherwise the item is parked for a person.
If the checks are still too weak, the item is parked.

## When things go wrong

- **Proposal halt:** if the last 3 items the factory wrote itself ended stuck or parked, it stops proposing until you reset it (`--reset-proposals`) or retry them. Writing more items would only add more failures.
- **Engine rollback:** if, since the last merge, 3 builds across 2 or more items failed with the same new engine version, each in a way that item hadn't failed before, the kernel goes back to the last engine version that produced a merge.
- **Usage and spend:** on a subscription, the factory pauses at 80% of a usage window. On an API key (opt-in), it stops for the day at a dollar cap (`FACTORY_MAX_USD_PER_DAY`, $100 by default).
- **Hard stop:** repeated errors or the billing guard write `.factory/STOP`; the factory won't start again until you delete it.

## Where things live

| Path | What |
|---|---|
| `kernel/` | the orchestrator (see the file map below) |
| `src/engine/` | the factory's prompts and the code that builds them |
| `src/`, `test/`, `docs/` | what the factory builds, and its tests |
| `backlog/NNN-name.md` | one item: front matter (`id`, `title`, `source`, `priority`, `checks`) and Goal, Contract, Why |
| `backlog/_charter.md` | your direction for the proposer |
| `private/holdout/` | hidden checks, one file per item |
| `private/projects/` | registered other projects and their settings |
| `private/machines/` | which machine works on what |
| `.factory/factory.db` | this machine's database: jobs and the event log (SQLite) |
| `.factory/requests/` | requests from `npm run add` waiting for the factory |
| `.factory/repos/` | clones of other projects, when started with a repository URL |
| `decisions/` | the decision log: why the factory is built the way it is |

## Kernel file map

| File | Responsibility |
|---|---|
| `run.ts` | the main loop: pick work, run a job through the gates, merge, propose, pause and stop |
| `agent.ts` | start a Claude Code session, stream its events, the billing guard and spend cap |
| `jail.ts`, `proxy.ts`, `proc.ts` | the sandbox for sessions and checks, the registry proxy, running processes |
| `gates.ts` | the gates and running hidden checks |
| `calibrate.ts`, `mutate.ts` | planting bugs and measuring the kill rate |
| `selfbacklog.ts` | proposing, examining, the red check, strengthening, taking requests |
| `engine.ts` | asking `src/engine/` for prompts, falling back to `prompts.ts`, engine rollback |
| `prompts.ts` | the kernel's built-in prompts |
| `backlog.ts` | reading items and deciding their status |
| `db.ts` | the database: jobs, events, state keys |
| `git.ts`, `sync.ts` | worktrees, commits, merges; pulling and pushing both repositories |
| `project.ts`, `project-cli.ts`, `target.ts`, `machine.ts` | other projects, `npm run factory <url>`, which machine claims what |
| `add.ts`, `requests.ts` | `npm run add` and its queue |
| `retry.ts` | `npm run retry` |
| `watch.ts`, `watch.html`, `line.ts`, `item.ts` | the factory line page and its item panel |
| `status.ts`, `scorecard.ts`, `doctor.ts` | `npm run status`, the scorecard, setup checks |

## Glossary

- **Attempt:** one build of one item. An item gets 3 before it's stuck.
- **Builder:** the session that implements an item.
- **Calibration:** see planted bugs.
- **Charter:** `backlog/_charter.md`, your instructions for what the proposer should work toward.
- **Contract:** the exact, testable part of an item: commands, functions, outputs, error cases. The examiner writes checks from it and the builder must satisfy it.
- **Drafter:** the session `npm run add` uses to turn your request into an item.
- **Engine:** `src/engine/`, the factory-owned code that writes every prompt.
- **Kernel rules:** short rules the kernel adds after every examiner, strengthen and proposer prompt (`kernelRuleFor` in `kernel/prompts.ts`), so checks and contracts stay scoped to their own item.
- **Event log:** the `events` table in `.factory/factory.db`; every step the factory takes is recorded there.
- **Examiner:** the session that writes and strengthens hidden checks.
- **Gate:** a deterministic check the kernel runs on every build (scope, tests, engine, holdout, regression).
- **Hidden checks (holdout):** an item's acceptance tests, invisible to builders.
- **Job:** one attempt at one item, from setup to merge or failure; a row in the `jobs` table.
- **Kernel:** `kernel/`, the human-owned orchestrator.
- **Kill rate:** the share of planted bugs the hidden checks catch.
- **Line page:** the live view at `http://127.0.0.1:4500` while the factory runs; click an item to see its story.
- **Parked:** passed the gates, but its checks were too weak to trust the merge.
- **Planted bugs:** small deliberate mistakes the kernel makes in a build to see whether the hidden checks notice.
- **Project:** another repository the factory works on, with its own backlog, charter and hidden checks.
- **Proposer:** the session that writes the next item when the backlog is empty.
- **Red check:** new hidden checks must fail on `main` before an item is accepted.
- **Regression:** a build breaking something an earlier item delivered; caught by the regression gate.
- **Request:** an item you asked for with `npm run add`, queued until the factory writes its checks.
- **Retry:** `npm run retry`, which gives a stuck or parked item fresh attempts.
- **Scope:** the paths a job may change.
- **Strengthening:** the examiner's one round to improve checks that caught too few planted bugs.
- **Stuck:** 3 failed builds; needs a person.
- **Worktree:** a separate git checkout per job, so a session's changes never touch your working copy.
