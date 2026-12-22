---
id: 061
title: Project builder prompt: per-package test commands for monorepos
source: factory
---
## Goal

Builders on a multi-package project (such as cookbook: server/ and client/, each with its own package.json and Vitest) are told which test command to run in which directory. Today the prompt shows one project test command, so a builder can run the wrong package's tests or none. The reader is the project builder prompt in `src/engine/project-prompts.ts`.

## Contract

Add `src/engine/package-tests.ts` and tests under `test/`. Touch `src/engine/project-prompts.ts` only to append one section to `projectBuilderPrompt`.

1. `packageTests(dir: string): { dir: string; command: string }[]` is exported. It looks at `dir` itself and its direct subdirectories, skipping `node_modules` and names that start with `.`. A directory counts only if it has a `package.json` whose `scripts.test` is a non-empty string. The result has `{ dir: <path relative to dir, "." for dir itself>, command: "npm test" }`. It is sorted by `dir`. A missing `dir`, an unreadable `package.json` or invalid JSON gives no entry and never throws.
2. `packageTestsSection(dir: string): string` is exported. It returns `""` when `packageTests(dir)` has fewer than 2 entries. Otherwise it returns a section that starts with the heading `# Tests run per package`. It has one line per entry that contains the entry's `dir` and the text `cd <dir> && npm test`. It also has a sentence telling the builder to run the tests of every package it changed.
3. `projectBuilderPrompt` output contains the heading `# Tests run per package` exactly once when the project checkout has two or more such packages. The heading comes after the line that names the project's test command. It is absent when the checkout has fewer than two. If the checkout directory can't be found, the prompt has no such section and the builder request still succeeds.
4. Tests build temp directories with real `package.json` files. They cover: two packages, one package, a package with an empty or missing `scripts.test`, invalid JSON, a missing `dir`, sort order, `node_modules` skipped, and the section appearing once in the built prompt.

## Why

Moves the failing scorecard line "Other projects built out: 0 of 2" (cookbook has 0 merged). Cookbook is a two-package monorepo, and the builder prompt names a single test command, so a builder may run the wrong suite or skip a package and fail the regression gate. The contract has 4 bullets, within the size guide. It avoids the stuck files `failures.ts` and `calibration.ts`, and it adds a new file that `main.ts` does not need to change. The effect to watch is the first-try merge rate and turns per job for `<project>:` items in `node src/report.ts --project cookbook`, plus a drop in regression-gate failures in `node src/failures.ts --project cookbook`. I could not check the cookbook job history. My last database command was denied by the permission prompt, and `failures.ts --project cookbook` showed 0 jobs.
