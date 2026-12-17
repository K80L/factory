# Factory

A software factory that builds and improves itself. An orchestrator (`kernel/`) takes items from `backlog/`, runs one Claude Code builder session per job in a separate git worktree, checks the result with deterministic gates, and merges passing work into `main`. No human approves anything.

## Layout

| Path | Owner | What it is |
|---|---|---|
| `kernel/` | humans only | orchestrator, billing guard, sandbox, gates, event log. **Protected.** |
| `backlog/` | kernel and humans | work items (`NNN-name.md`) and `_charter.md`. Proposed items are committed by the kernel, never by a builder. **Protected.** |
| `holdout/` | humans only | hidden acceptance checks per item. Not in git; builders can't read it. **Protected.** |
| `CLAUDE.md`, `package.json`, `.gitignore`, `.claude/` | humans only | **Protected.** |
| `src/` | factory | everything the factory builds |
| `test/` | factory | tests for `src/` |
| `docs/` | factory | notes and docs |

A job that changes anything outside `src/`, `test/`, `docs/` is rejected.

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

`factory_start`, `factory_stop`, `idle`, `pause`, `hard_stop`, `job_start`, `phase`, `agent_init`, `tool`, `say`, `rate_limit`, `api_retry`, `agent_result` (with `role`: builder, proposer, examiner), `gate`, `calibration` (with `score`, `killed`, `total`), `job_end`, `merge`, `proposal`, `exam`, `item_added`, `item_parked`, `proposal_streak`, `proposals_reset`. `data` is a JSON string.

Job statuses: `running`, `merged`, `failed` (counts as an attempt), `limited` (usage limit, doesn't count), `errored` (API or factory error, doesn't count), `aborted` (includes parked work).

State keys: `phase`, `heartbeat`, `pid`, `usage` (JSON), `paused_until`, `paused_reason`, `proposal_streak`, `propose_after`, `parked:<item id>` (reason).
