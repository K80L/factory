---
id: 023
title: Repo map tool for builders on other projects
source: factory
---
## Goal

Give builders on unfamiliar repositories (such as the two-app cookbook monorepo) a compact, deterministic map of the codebase that they can print in one command, so they spend fewer turns exploring. The project builder prompt tells them to run it first. Used by the engine and by builder sessions on other projects.

## Contract

## Module `src/repo-map.ts`

Exports `repoMap(dir: string, opts?: { maxChars?: number }): string` and works as a CLI: `node src/repo-map.ts <dir>` prints `repoMap(dir)` followed by a newline and exits 0. A missing or non-directory argument, or no argument, prints an error to stderr and exits 1. Node built-ins only, synchronous, no network, never writes files.

### What `repoMap` returns (plain text, deterministic: same tree gives the same string)
1. A first line `# Map of <basename of dir>`.
2. `## Packages`: one line per directory (depth 0 to 3 below `dir`) that holds a `package.json`, sorted by relative path (root is `.`), formatted `- <relpath>: <name or "(unnamed)"> | scripts: <script names, comma separated, in package.json order, or "none">`. Directories named `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next` or starting with `.home` are never entered. Unparseable package.json files are listed with `name: (invalid package.json)`. If none exist the section reads `- none`.
3. `## Layout`: the entries of `dir` and of each package directory one level down, directories shown with a trailing `/`, sorted, with the same exclusions, at most 40 entries per directory (extra ones replaced by one line `... N more`).
4. `## Tests`: the number of files matching `*.test.*` or `*.spec.*` (any extension) per package directory (or per top-level directory when there are no packages), counted at any depth with the same exclusions, formatted `- <relpath>: <count>`, omitting zeros. If there are none, `- none`.
5. `## Guidance files`: the relative paths of those present from `README.md`, `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md` at the root or in a package directory, sorted; or `- none`.

Output is cut to `maxChars` (default 4000) characters: if longer, it is truncated at a line boundary and ends with the line `... truncated`. The result never exceeds `maxChars` plus that line. An empty directory still returns all five sections with `- none` entries.

## Engine wiring (`src/engine/project-prompts.ts`)
`projectBuilderPrompt` gains, in its Rules section, one bullet. When `process.env.FACTORY_ROOT` is set it reads: run `node <FACTORY_ROOT>/src/repo-map.ts .` first to get a map of the repository, and carry on without it if the command fails. When `FACTORY_ROOT` is unset the prompt is byte-identical to today's. All other text, the item id, the project name, the rules, the retry section and the planted bugs block stay unchanged. The engine sample requests in `kernel/engine.ts` must still pass.

## Tests (`test/repo-map.test.ts`)
Build temp trees with `fs.mkdtempSync` covering: a two-package monorepo (root plus `server/` and `client/`, with scripts, tests at several depths, and a `node_modules` dir that must be ignored), an invalid package.json, an empty dir, truncation with a small `maxChars`, determinism across two calls, the CLI exit codes (0 for good dir, 1 for missing dir and for no argument), and the builder prompt with and without `FACTORY_ROOT`.

## Why

The scorecard lines "Other projects built out: 0 of 2" (cookbook has 0 merges) and "Merged on the first try: 0 of 0 on other projects" fail, and the charter names a compact codebase map for builders as a good engine item. The engine cannot see the project checkout (it runs in a jail with only FACTORY_ROOT and a DB snapshot), so the map is a tool that the builder runs, and the engine only points to it. It does not overlap 014 or 017 (stuck on regression), which touched other prompt sections, and it adds a new file with its own tests, so existing pinned outputs only change when FACTORY_ROOT is set. Numbers that should move: turns per job and first-try merge rate on `<name>:<id>` jobs, visible in `node src/usage.ts` and `node src/items.ts`.
