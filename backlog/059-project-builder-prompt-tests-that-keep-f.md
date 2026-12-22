---
id: 059
title: Project builder prompt: tests that keep failing (Vitest too)
source: factory
---
## Goal

When a builder on another project reaches attempt 3 or later, its prompt names the tests that failed on two or more earlier attempts at that item. This works for Vitest and Jest output as well as node:test output. The factory's own builder already gets this (backlog 030). Project builders do not, and the failure-name parser only understands node:test lines. The cookbook project uses Vitest.

## Contract

- Files: `src/engine/repeat-failures.ts`, the `builder` case of `answerForProject` in `src/engine/main.ts`, and tests under `test/`. Do not touch other engine files.
- `repeatedFailures(failures: string[])` also treats these lines as failing-test names, after trimming leading whitespace:
  - A line that starts with `FAIL ` (any number of spaces after FAIL) followed by `<file> > <test name path>`. The name is the whole text after FAIL and the spaces, with any trailing ` Nms` timing removed.
  - A line that starts with `× ` or `✗ `, with the text after the marker as the name. Trailing timings like ` 5ms` or ` (5ms)` are removed.
  - Names from the existing `✖ ` and `not ok ` lines still work as before. Output format, thresholds (2 or more failed attempts), ordering and caps are unchanged.
  - Example: given two failure texts that each contain the line `FAIL  src/a.test.ts > login > rejects bad csrf`, the result contains the bullet `- src/a.test.ts > login > rejects bad csrf (2 attempts)` under the heading `# Tests that keep failing`.
- When `answer` gets a `builder` request with `project` and `attempt >= 3`, it loads the failures with `loadRepeatedFailures(item.id)` and appends the `repeatedFailures` text to the prompt. It adds it as a block that starts with the heading `# Tests that keep failing`, placed before the heading `# Rules`.
  - If the text is empty, or `attempt < 3`, or `attempt` is missing, the prompt has no such heading.
  - It must also work when the item id contains `:` (for example `cookbook:012`). The id is passed to the lookup exactly as given.
  - If the lookup fails or `FACTORY_DB` is unset, the prompt is still produced, without the block.
- Tests build a temp `FactoryDb` with `createJob`/`updateJob` using `failed` jobs whose failure texts contain Vitest lines. They call `answer` with `FACTORY_DB` set. They check the heading and bullet appear at attempt 3 and not at attempt 2.

## Why

Priority 4 and the scorecard line "Other projects built out: 0 of 2 (cookbook 0 merged)" and "Merged on the first try" (0 of 0 on other projects). Item 030 gave the factory's own builder the names of tests that keep failing. The project builder in `src/engine/main.ts` (`answerForProject`) never got this. `namesIn` in `src/engine/repeat-failures.ts` only matches `✖ ` and `not ok `, so it would find nothing in the Vitest output cookbook produces. The change is one thing: repeated failure names for project builders. The contract has 3 top-level bullets, under the 5-bullet limit. It avoids the stuck files `failure-digest.ts` and `project-prompts.ts`. It touches `main.ts` in only one branch. The effect shows in the turns per job and attempts per item for `<name>:<id>` jobs in `node src/failures.ts --project cookbook`, where fewer items should fail 3 or more times on the same test.
