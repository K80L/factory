---
id: 024
title: Point project proposer and examiner at the repo map
source: factory
---
## Goal

Item 023 added `src/repo-map.ts` and told project builders to run it first. The project proposer and the project examiner also start cold in an unfamiliar checkout (for example the cookbook monorepo) and spend turns exploring. Make their prompts tell them to run the same map, so proposals are better grounded and hidden checks start from the right package and test runner.

## Contract

## Change (only `src/engine/project-prompts.ts`, plus tests)

Applies to `projectProposerPrompt`, `projectExaminerPrompt` and `projectStrengthenPrompt`. Builder prompt is untouched.

### Behavior
- Define one small non-exported helper in `src/engine/project-prompts.ts` that returns the repo-map instruction text, so all three prompts use the same wording.
- When `process.env.FACTORY_ROOT` is set (non-empty), each of the three prompts contains exactly one additional line (a bullet or a sentence on its own line) that:
  - contains the exact command string `node <FACTORY_ROOT>/src/repo-map.ts .` with `<FACTORY_ROOT>` replaced by the env value, and
  - says to run it first from the project checkout, and to carry on without it if the command fails.
- For the strengthen prompt the command runs against the project checkout, not the subject, so the line says to run it in the checkout the examiner is in (cwd), using `.` as the argument.
- When `FACTORY_ROOT` is unset or empty, the output of all three functions is byte-identical to the output before this change, for any inputs. Existing pinned outputs must keep passing.
- Everything else in the prompts is unchanged: project name, `outPath`, the item text, the survivors list, the charter and items list, the check rules, the length limits (200 to 200,000 chars), and the kernel rules for these prompt types (an examiner or strengthen prompt must still contain `outPath`).
- The engine sample requests in `kernel/engine.ts` must still pass (`engine` gate). `node src/engine/main.ts` for a `proposer`, `examiner` or `strengthen` request that carries `project` and runs with `FACTORY_ROOT` set must print a prompt that contains the repo-map command exactly once; without `project` (the factory's own prompts) the output is unchanged and never mentions repo-map.

### Tests (`test/engine-project-repomap.test.ts`)
Use `node:test`. Set and restore `process.env.FACTORY_ROOT` around each case.
1. With `FACTORY_ROOT=/x/f`, each of the three prompts contains `node /x/f/src/repo-map.ts .` exactly once.
2. With `FACTORY_ROOT` unset, each of the three prompts does not contain `repo-map`, and equals the output computed with the env var deleted (run twice for determinism).
3. With `FACTORY_ROOT` set, removing the added line leaves text equal to the unset output (insertion-only change): check by asserting the set output has the unset output's length plus the added line's length (including its newline), and that every line of the unset output appears in the same order in the set output.
4. Examiner and strengthen prompts with `FACTORY_ROOT` set still contain `outPath`, and the builder prompt output is identical in both modes except for the existing 023 bullet.
5. Run `node src/engine/main.ts` as a child process with a project-carrying `proposer` request and `FACTORY_ROOT` set: stdout parses as JSON with a `prompt` string containing the command once; the same request without `project` has no `repo-map`.

## Why

The scorecard fails on "Other projects built out: 0 of 2" (cookbook has 0 merges) and "Merged on the first try ... 0 of 0 on other projects". The charter names a compact codebase map through the engine as a good item for other projects. 023 wired the map into the builder only. Proposer and examiner sessions on another project hit the same cold start, and the examiner's checks have to pick the right package and test runner (`server/` vs `client/`). This is a one-thing, insertion-only change that is gated on `FACTORY_ROOT`. That avoids what stuck 014, 017 and 018, which changed text that finished items' hidden checks pin (regression gate). Numbers that should move: turns per proposer and examiner session on `<name>:<id>` jobs (`node src/usage.ts`), and the rate of proposals rejected and of hidden checks failing for wrong-package reasons (`node src/proposals.ts`, `node src/calibration.ts`). It doesn't overlap 014 (dropped proposals), 017 (full suite) or 020 (failure report split).
