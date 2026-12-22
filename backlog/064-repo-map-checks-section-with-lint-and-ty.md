---
id: 064
title: Repo map: Checks section with lint and typecheck commands
source: factory
---
## Goal

Builders on other projects (for example cookbook, a two-package TypeScript monorepo with oxlint) get a list of the project's own lint, typecheck and build commands per package from the repo map. They then run them before finishing, which cuts failures the project's own checks would have caught. Used by project builders through `node src/repo-map.ts .`.

## Contract

Touch only `src/repo-map.ts`, `src/engine/project-prompts.ts` and tests under `test/`.

1. `repoMap(dir)` output gets a new section with the exact heading `## Checks before finishing`. It goes after the existing per-package listing, and the heading appears exactly once.
2. The section has one bullet per (package, script) pair. A package is a directory with a `package.json`, as the repo map already finds them. A script counts when its name is exactly one of `lint`, `typecheck`, `type-check`, `check`, `build`, `test`.
3. Each bullet has exactly this format: `- <rel>: npm run <script>`, where `<rel>` is the package path as the existing listing shows it (the root package uses the same label the existing listing uses for the root). For the `test` script the command is `npm test`, not `npm run test`.
4. Order: packages in the same order as the existing listing. Within a package, scripts in this fixed order: lint, typecheck, type-check, check, build, test.
5. If no package has any matching script, the section is omitted entirely (no heading).
6. A package whose `package.json` is invalid JSON or has no `scripts` object contributes no bullets and does not make `repoMap` throw.
7. `projectBuilderPrompt` in `src/engine/project-prompts.ts` gets one new bullet in its `# Rules` list. It includes the exact phrase `## Checks before finishing` and tells the builder to run every command listed under that heading for the packages it changed, and to fix failures before it ends. The bullet appears even when `FACTORY_ROOT` is unset.

Tests: build fixture directories in a temp dir with `package.json` files, covering a monorepo with two packages (checks 2 to 4), a repo with no matching scripts (check 5), an invalid `package.json` (check 6) and the builder prompt text (check 7).

## Why

The scorecard line "Other projects built out: 0 of 2" fails, and cookbook has 0 merged items, so nothing yet shows how its builders fail. Cookbook has lint and typecheck scripts per package, but the builder prompt only says to run the test command. Builds that pass tests and then fail the project's own lint would waste an attempt. This moves first-try merges on other projects (`node src/report.ts --project cookbook`, `node src/failures.ts --project cookbook`). It avoids the stuck items 054 and 061. It does not add a Tooling or test-runner section or per-package test commands. It adds only a list of script commands and one prompt bullet, with fully specified format and ordering. It does not touch the hot files `failures.ts` or `engine/main.ts`.
