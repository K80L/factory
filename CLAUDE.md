# Factory

A software factory that builds and improves itself. An orchestrator (`kernel/`) takes items from `backlog/`, runs one Claude Code builder session per job in a separate git worktree, checks the result with deterministic gates, and merges passing work into `main`. No human approves anything.

## Layout

| Path | Owner | What it is |
|---|---|---|
| `kernel/` | humans only | orchestrator, billing guard, sandbox, gates, event log. **Protected.** |
| `backlog/` | kernel and humans | work items (`NNN-name.md`) and `_charter.md`. Proposed items are committed by the kernel, never by a builder. **Protected.** |
| `private/` | humans and kernel | a separate private git repo: `holdout/` (hidden checks per item) and `projects/` (other projects). Not in this repo; builders can't read it. **Protected.** |
| `holdout/` | humans only | where hidden checks live when there's no `private/`. Not in git. **Protected.** |
| `CLAUDE.md`, `package.json`, `.gitignore`, `.claude/` | humans only | **Protected.** |
| `ARCHITECTURE.md`, `slides/` | humans only | how the factory works, for a new reader, as text and as a slideshow. **Protected.** |
| `decisions/` | humans only | decision log: problems we hit building the factory, and what we decided. **Protected.** |
| `src/` | factory | everything the factory builds |
| `test/` | factory | tests for `src/` |
| `docs/` | factory | notes and docs |

A job that changes anything outside `src/`, `test/`, `docs/` is rejected.

When a change to the kernel adds, removes or changes a part of how the factory works (a role, a gate, an item state, a command, where state lives), update `ARCHITECTURE.md` in the same commit.

## Other projects

The factory also works on other git repositories, registered with `npm run project -- add <path>` (`kernel/project-cli.ts`, `kernel/project.ts`). Each has settings, a charter, a backlog and hidden checks in `~/.factory/projects/<name>/`, outside its repo, and merges go to its main branch. The loop takes turns between projects. In the database, other projects' jobs have item ids `<name>:<id>`, and their events carry `project: <name>` (the factory's own have no `project` field). A src/ tool that reads jobs should treat an item id containing `:` as another project's item.

## The engine: how the factory changes itself (src/engine/)

`src/engine/` is the factory's own machinery, and the factory owns it. The kernel asks it for every prompt it sends to an agent: builder, proposer, examiner, strengthen. Changing the engine changes how the factory works from the next session on. This is where tools in `src/` take effect: the engine may import them (for example, to tell a builder why earlier jobs failed, or to give the proposer a summary of usage).

- Protocol (see `kernel/engine.ts`): `node src/engine/main.ts` reads one JSON request on stdin and prints `{ "prompt": "..." }`. Requests: `builder` (item, attempt, previousFailure), `proposer` (charter, items, snapshotDb), `examiner` (itemText, outPath, feedback), `strengthen` (itemText, currentChecks, survivors, subject, outPath, score). Requests for another project also carry `project` (name, about, stack, setup, test, protected, writable, network, registries). The engine answers those from `src/engine/project-prompts.ts`.
- It runs from the committed `src/` on main, in the jail: no network, no file writes, 60 s limit. `FACTORY_ROOT` is the repo (read-only) and `FACTORY_DB` is a database snapshot.
- Rules the kernel enforces: a builder prompt must contain the item id; a prompt for another project must contain its name; an examiner or strengthen prompt must contain `outPath`; 200 to 200,000 characters (the engine's part, before the kernel adds its rule).
- If the engine fails, the kernel uses its built-in prompts (`kernel/prompts.ts`) for that call. A job that changes `src/engine/` must pass the `engine` gate (the new engine answers sample requests). If, since the last merge, three builds across two or more items fail with a new engine version, each in a way that item hadn't failed before, the kernel goes back to the last engine that produced a merge, and those failures don't count (they still count toward `FACTORY_MAX_BUILDS`).
- The kernel, gates, billing guard, sandbox and hidden checks stay human-owned. The engine can change what agents are told, never what is checked.
- The kernel adds its own rule after every examiner, strengthen and proposer prompt, whoever wrote the rest (`kernelRuleFor` in `kernel/prompts.ts`): checks test only their own item and never compare whole prompts; contracts promise only their own behavior. The engine can't drop or change it.

## Conventions for code in src/

- Node 24, TypeScript run directly by node (type stripping). No build step, no dependencies, no network.
  - Use `.ts` extensions in relative imports: `import { x } from './x.ts'`.
  - Use `import type` for type-only imports.
  - No `enum`, `namespace`, or constructor parameter properties (type stripping can't handle them).
- Tests: `node:test` + `node:assert/strict`, files named `*.test.ts` under `test/` or next to the code in `src/`. Run with `node --test <files>`.
- Tests must execute the code they test. A test that only checks that a string appears in a source file isn't a test.
- The factory's state lives in SQLite at `.factory/factory.db`. Read it with `kernel/db.ts` (`new FactoryDb(path, { readOnly: true })`); don't hand-write SQL against a schema you guessed. The schema and row types are defined in `kernel/db.ts`.
- To build test fixtures, open a `FactoryDb` on a temp file and call `event()`, `createJob()`, `updateJob()`, `setState()`.
- CLIs: parse `process.argv` by hand, print errors to stderr, exit non-zero on bad input.
- HTTP servers: `node:http`, bind to `127.0.0.1`.

## Event kinds in the log

`factory_start`, `factory_stop`, `idle`, `pause`, `hard_stop`, `job_start`, `phase`, `agent_init`, `tool`, `say`, `rate_limit`, `api_retry`, `agent_result` (with `role`: builder, proposer, examiner), `gate`, `calibration` (with `score`, `killed`, `total`; after strengthening also `after: strengthen` and `fresh`: whether it was scored on bugs not planted before), `job_end`, `merge`, `proposal`, `exam`, `item_added`, `item_parked`, `proposal_streak`, `proposals_reset`, `engine` (with `op`, `source`: engine or fallback, `version`, `error`), `engine_rollback`, `engine_unpinned`, `project_added`, `self_share` (with `share`, `cap`, `held`), `sync` (with `repo`, `state`: pulled, pushed, diverged, error, kernel_changed), `prepare`, `project_paused` (with `project`, `reason`), `item_retried` (with `item`, `was`: stuck or parked, `after`: the last job id that no longer counts), `request` (an item you asked for with `npm run add`; `outcome`: queued, examining, error (it stays queued), rejected; its `exam` events carry `request: true` and its `item_added` carries `requested: true`, so a tool counting proposals should skip them). The `npm run add` drafter's prompt is the kernel's own (`drafterPrompt`), not part of the engine protocol. `agent_result` also has role `drafter` (the `npm run add` session that writes the item from your request). `agent_result` also has role `survey` (the first look at a new project). `data` is a JSON string.

Job statuses: `running`, `merged`, `failed` (counts as an attempt), `limited` (usage limit, doesn't count), `errored` (API or factory error, doesn't count), `aborted` (includes parked work).

State keys: `phase`, `heartbeat`, `pid`, `usage` (JSON), `paused_until`, `paused_reason`, `proposal_streak`, `propose_after`, `parked:<item id>` (reason), `merged:<item id>` (its merge is on main, maybe from another machine; the item counts as done), `retry_after:<item id>` (failed jobs up to this id no longer count as attempts), `streak_counted:<item id>`, `proposal_streak_reset` (when the streak was last zeroed), `request_wait` (why a queued request is waiting), `activity` (JSON), `engine_good` (commit), `engine_pinned` (commit or `fallback`), `engine_bad` (tree id), `last_job_project`, `last_proposal_project`, `self_held`, `project:<name>:<key>` (another project's `proposal_streak`, `propose_after`, `blocked_until`). Other projects' parked items use `parked:<name>:<id>`.
