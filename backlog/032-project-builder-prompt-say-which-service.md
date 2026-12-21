---
id: 032
title: Project builder prompt: say which services are unavailable
source: factory
---
## Goal

Builders on other projects waste turns trying to start databases or call external APIs that the sandbox does not provide. The project builder prompt should state, from the project's declared stack, which services are unavailable and what to do instead. The first user is the cookbook project (Express, Prisma on PostgreSQL, @google/genai).

## Contract

## Contract
Change `src/engine/project-prompts.ts` only (plus tests under `test/`).

### New export
`unavailableServices(p: { stack: string; network: boolean }): string[]`

Matching is case-insensitive against `p.stack`. Each rule below that matches adds exactly one line to the result, in this order:
1. stack contains `prisma`, `postgres`, `mysql`, `mongodb`, `redis` or `sqlite server`: one line that starts with `- No database is running` and names the matching keyword(s) as written in this list.
2. stack contains `@google/genai`, `openai`, `anthropic` or `stripe`: one line that starts with `- External APIs are not reachable` and names the matching keyword(s).
3. stack contains `playwright`, `puppeteer`, `cypress` or `selenium`: one line that starts with `- No browser is available` and names the matching keyword(s).

Rules 1 and 2 always apply when matched. Rule 3 applies when matched. If `p.network` is true, rule 2 still applies, because only package registries are reachable.
An empty stack, or a stack with no matching keyword, returns `[]`. The function never throws, including for an empty string.
Every returned line ends with this sentence: `Fake it the way the project's existing tests do, and never start or call it.`

### Prompt change
`projectBuilderPrompt` must include a section headed exactly `# Services you do not have` when `unavailableServices` returns at least one line. The section lists those lines, one per line, in order. The section sits after the `# Environment` section and before the `# Rules` section.
When the result is empty, the prompt is byte-for-byte what it is today. Existing pinned outputs for projects with no matching keyword must not change.

### Tests (`test/project-unavailable-services.test.ts`)
Call the real functions with:
- the cookbook stack string `Node 20, Express 4, Prisma 5 on PostgreSQL, zod, @google/genai, cheerio`, expecting exactly two lines (rules 1 and 2) in that order
- an empty stack, expecting `[]`
- a stack with only `React, Vite`, expecting `[]`
- `Playwright` in mixed case, expecting one line starting `- No browser is available`
- a full `projectBuilderPrompt` for each of the above, checking the section order and presence, and that the no-match prompt does not contain `# Services you do not have`

## Why

Scorecard line "Other projects built out: 0 of 2" fails, and cookbook has 0 merged items. Its stack (Prisma on PostgreSQL, @google/genai) needs services the jail can't provide. The project builder prompt at `src/engine/project-prompts.ts:27` only handles the Prisma HOME issue. It never says that no database or external API exists. Builders can therefore burn turns on `prisma migrate` or on real calls, then fail the job's tests.

I expect first-try merges and turns per job to move for other projects. The owner can see this in `node src/usage.ts` (turns per job for `cookbook:*` items) and in `node src/items.ts --project cookbook`.

I chose this over re-proposing the stuck 024 or 029 (repo map for proposer, examiner and per-package tooling). Those failed at the holdout gate, and I could not see why. This item is a single pure function with an exact string contract, so two correct implementations pass the same checks.

Caveat: I could not read the snapshot's cookbook events beyond the proposal log. I'm inferring the failure mode from the stack description, not from observed cookbook jobs.
