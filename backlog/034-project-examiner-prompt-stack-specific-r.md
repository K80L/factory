---
id: 034
title: Project examiner prompt: stack-specific recipes for testing from outside
source: factory
---
## Goal

Give the examiner (and strengthen) prompt for other projects a short list of concrete, reliable ways to test a project of the stack it sees, so hidden checks for TypeScript, Python or other non-factory projects run and catch planted bugs on the first round. Used by the engine for every `examiner` and `strengthen` request that carries `project`.

## Contract

Add to `src/engine/project-prompts.ts` an exported function `testingRecipes(p: { stack: string; test: string | null }): string[]`, and use it in `projectExaminerPrompt` and `projectStrengthenPrompt`.

## `testingRecipes`
- Matching is case-insensitive substring search on `p.stack` and `p.test` (joined with a space). `null` test counts as empty. Never throws; non-string or empty input gives `[]`.
- Returns one line per matching rule, in this fixed rule order, each starting with `- ` and the exact lead given below. Each line is a single line (no newline). A rule matches at most once however many keywords hit.
  1. keywords `vitest`, `jest`: lead `- JS test runner:` - the line must also contain the text `exit code` and the text `own node:test test()`.
  2. keywords `express`, `fastify`, `koa`: lead `- HTTP server:` - the line must contain `free port` and `10 s`.
  3. keywords `react`, `jsdom`, `testing library`: lead `- UI components:` - the line must contain `jsdom` and must say not to launch a browser.
  4. keywords `prisma`, `postgres`, `mysql`, `mongodb`: lead `- Database code:` - the line must say to mock the client and never to connect.
  5. keywords `pytest`, `python`, `django`, `flask`, `fastapi`: lead `- Python:` - the line must contain `python3 -c` or `pytest`, and `cwd`.
  6. keywords `cargo`, `rust`: lead `- Rust:` - the line must contain `cargo test`.
  7. keywords `go test`, ` go `, `golang`: lead `- Go:` - the line must contain `go test`.
- A stack with no keywords returns `[]`.

## Prompt wiring
- When `testingRecipes` returns at least one line, both prompts contain a section: a line exactly `# Ways to test this stack` followed by the lines, one per line, placed after the "Rules for the checks" section.
- When it returns `[]`, neither prompt contains the text `# Ways to test this stack`.
- The factory's own examiner and strengthen prompts (requests without `project`) are unchanged byte for byte.
- Prompts still contain the project name and `outPath`, and stay within 200 to 200,000 characters.

## Tests (`test/project-testing-recipes.test.ts`)
Execute the code: each rule matched alone and its required phrases; fixed ordering with several matches (cookbook stack text: Express, Prisma, React, Vitest gives lines 1, 2, 3, 4 in that order); case-insensitivity; null test; empty stack; section present or absent in both prompts; `node src/engine/main.ts` with an examiner request for a project returns the section.

## Why

Scorecard lines "Other projects built out: 0 of 2" and "Planted bugs caught by hidden checks: median 73% (target 80%)" fail. Cookbook (Express, Prisma, React, Vitest) has no merges, and the project examiner prompt in src/engine/project-prompts.ts (`projectCheckRules`) only gives generic advice, with one paragraph on Vitest. The builder side got stack awareness in 032 (`unavailableServices`), but the examiner side did not. It is a distinct item from stuck 024 (repo map wiring) and 029 (repo map tooling). It also avoids 033's failure area (proposer prompt, unfinished). It is small, one function plus two wiring points, with a deterministic contract. Numbers to move: hidden-check catch rate on other projects (`node src/calibration.ts`), and the examiner "wrote no file" or "checks failed to run" outcomes in `node src/proposals.ts`. The owner can see both in the report.
