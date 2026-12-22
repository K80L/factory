---
id: 054
title: Repo map: Tooling section with test runner and frameworks
source: factory
---
## Goal

Add a small "## Tooling" section to the output of `repoMap()` in `src/repo-map.ts`. For each package it names the test runner and the main frameworks. Builders on other projects, such as the cookbook monorepo with server/ and client/, already run the repo map first. They then learn how to run tests and which stack each package uses without opening manifests.

## Contract

Changes go only in `src/repo-map.ts` and tests under `test/`. This is a smaller split of stuck item 029, which had 20 bullets. This item covers test runner and frameworks only. Entry points and config files are left out.

1. `repoMap(dir, opts)` adds a section with the heading `## Tooling` after the `## Tests` section, if there is one, and before `## Guidance files`. The existing `maxChars` truncation applies to the whole text as before.
2. The section has one line per package, in the same order as the `## Packages` section. If there are no packages, the section is the single line `- none`. A package is a directory the existing map already lists as one.
3. Each line is `- <rel>: test: <runner> | frameworks: <list>`.
   - `<rel>` is the same path text the `## Packages` section uses for that package.
   - A field with no value is written as `none`.
   - `<list>` is the names joined with `, ` and sorted alphabetically.
4. `<runner>` is the first of `vitest`, `jest`, `mocha`, `ava`, `playwright` that appears as a key in the package's `dependencies` or `devDependencies`. `@playwright/test` counts as `playwright`. If none is found and `scripts.test` contains `node --test`, it is `node:test`. Otherwise it is `none`.
5. `<list>` for frameworks is the subset of `react`, `vue`, `svelte`, `express`, `fastify`, `koa`, `next`, `vite`, `prisma`, `typescript`, `zod` found as keys in `dependencies` or `devDependencies`. `@prisma/client` counts as `prisma`.
6. A package whose package.json is invalid JSON gets the line `- <rel>: (invalid package.json)`.
7. Tests in `test/repo-map.test.ts` build temp directories and call `repoMap`. Cases:
   - A fixture with `server/` (vitest, express, prisma, zod) and `client/` (vitest, react, vite) gives exactly `- client: test: vitest | frameworks: react, vite` and `- server: test: vitest | frameworks: express, prisma, zod`, in that order, if those are the `## Packages` names.
   - The `node:test` fallback.
   - vitest wins over jest.
   - `@playwright/test` gives `playwright`.
   - A package with no frameworks gives `frameworks: none`.
   - An invalid package.json.
   - A directory with no packages gives `- none`.
   - Two calls on the same directory return identical text.

## Why

Scorecard line "Other projects built out: 0 of 2" fails, and cookbook has 0 merged items. The "Merged on the first try" line also fails, at 45%. The project builder prompt (`src/engine/project-prompts.ts:84`) already runs `src/repo-map.ts` first. Today's map doesn't say which test runner or frameworks each package uses, so a builder has to open manifests itself. Item 029 tried to add this and was stuck on the regression gate with a 20-bullet contract, far above the done median of 0 bullets plus 5. This item keeps one pure function and one exact line format, with 7 bullets, mostly test cases. It leaves the engine alone, because the engine items 024 and 050 got stuck at the holdout gate. Numbers that should move: first-try merge rate and turns per job (`node src/usage.ts --project cookbook`) for `<name>:<id>` items. The owner can also see the new section by running `node src/repo-map.ts <path>`.
