---
id: 029
title: Repo map: per-package tooling and entry points
source: factory
---
## Goal

Extend `repoMap()` in `src/repo-map.ts` with a "## Tooling" section so a builder on an unfamiliar JS/TS project, such as the cookbook monorepo with separate server/ and client/ apps, learns each package's test runner, key frameworks, entry points and config files without opening manifests. Builders on other projects use it through the existing `repo-map.ts` call in the project builder prompt.

## Contract

All changes are under `src/repo-map.ts`, `test/repo-map.test.ts` and, if needed, new test files. Existing sections (`## Packages`, `## Layout`, `## Tests`, `## Guidance files`) and their formats stay exactly as they are. Existing tests must still pass.

1. `repoMap(dir, opts)` inserts a new section `## Tooling` after `## Tests` and before `## Guidance files`. The `maxChars` truncation applies to the whole text as before.
2. The section has one line per package, in the same sorted order as `## Packages`. If there are no packages, the section is the single line `- none`.
3. Each line has the form `- <rel>: test: <runner> | frameworks: <list> | entry: <list> | config: <list>`.
   - Every field with no value is written as `none`.
   - Lists are comma-plus-space separated and sorted alphabetically.
4. **test runner**
   - It is the first of these found among the package's `dependencies` and `devDependencies` keys, in this order: `vitest`, `jest`, `mocha`, `ava`, `playwright` (matches `@playwright/test`).
   - If none is found and `scripts.test` contains `node --test`, it is `node:test`.
   - Otherwise it is `none`.
5. **frameworks**: the subset of these dependency names present in `dependencies` or `devDependencies`, listed by the name shown here: `react`, `vue`, `svelte`, `express`, `fastify`, `koa`, `next`, `vite`, `prisma` (matches `prisma` or `@prisma/client`), `typescript`, `zod`.
6. **entry**: the values of `main`, `module`, and each `bin` value (string or object values), from package.json.
   - It also includes any existing file among `src/index.ts`, `src/main.ts`, `src/server.ts`, `src/app.ts`, `src/main.tsx`, `src/index.tsx`, `index.js`, `index.ts`, `server.js`, `server.ts`, written relative to the package.
   - Duplicates are removed.
7. **config**: the names of those files that exist directly in the package directory: `tsconfig.json`, `vite.config.ts`, `vite.config.js`, `vitest.config.ts`, `jest.config.js`, `jest.config.ts`, `.oxlintrc.json`, `.eslintrc.json`, `eslint.config.js`, `eslint.config.mjs`, `prisma/schema.prisma`, `Dockerfile`, `.env.example`.
8. **Invalid package.json**: the line is `- <rel>: (invalid package.json)`.
9. **Tests, one per item above**:
   - A fixture with `server/` (vitest, express, prisma, `src/server.ts`, `prisma/schema.prisma`) and `client/` (vitest, react, vite, `src/main.tsx`, `vite.config.ts`) yields exactly the expected two lines.
   - Each of these has a case: the `node:test` fallback, runner priority (vitest over jest), `bin` as string and as object, an invalid manifest, and a repo with no package.json.
   - One case checks that the `## Tooling` heading sits between `## Tests` and `## Guidance files`.
   - One case checks that output is identical across two calls (deterministic).

## Why

Scorecard line "Other projects built out: 0 of 2" fails, and cookbook has 0 merged items. Its server/ and client/ are separate apps with different stacks. The current repo map (src/repo-map.ts) lists package names and script names but not the test runner, framework, entry points or config. A builder has to open those files itself, which costs turns and risks wrong conventions. Item 024 (point proposer and examiner at the map) is stuck on the holdout gate, so this item deliberately leaves the engine alone. It changes only the tool, as one small change to a pure function with an exact format. The project builder prompt already runs the tool, so the effect shows up with no engine edit. Numbers that should move: first-try merge rate on `<name>:<id>` items, and turns per job in `src/usage.ts` for those items.
