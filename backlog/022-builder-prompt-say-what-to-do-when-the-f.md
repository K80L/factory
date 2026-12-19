---
id: 022
title: Builder prompt: say what to do when the failure has no detail
source: factory
---
## Goal

When a builder's previous attempt failed with a gate message that carries no test output (for example a bare `gate "regression" failed:`), the retry prompt currently shows an empty code block and the digest adds nothing. This item makes the retry prompt say so in plain words and tell the builder how to find the failure itself. The builders of the factory and of other projects use it.

## Contract

## Contract

New file `src/engine/empty-failure.ts` exports `emptyFailureNote(previousFailure: string | undefined, testCommand: string): string`.
Pure and deterministic, with no I/O.

### Behaviour of `emptyFailureNote`
- Returns `''` when `previousFailure` is `undefined` or only whitespace.
- Returns `''` when `failureDigest(previousFailure)` from `src/engine/failure-digest.ts` is non-empty, because the digest already names failing tests.
- Otherwise it returns a note that starts with the exact heading line `# The failure had no test output`. The note:
  - states that the earlier failure message named no failing test;
  - contains `testCommand` verbatim inside a code block;
  - tells the builder to run that command first, before changing code, to see which tests fail;
  - if the message names a gate (matches `gate "<name>" failed`), repeats that gate name `<name>` in the note;
  - is at most 800 characters.
- The note contains no em dash.

### Wiring
- `builderPrompt` in `src/engine/prompts.ts` appends the note after the existing retry section, using the test command `node --test test/*.test.ts`.
- The project builder prompt in `src/engine/project-prompts.ts` does the same, using the project's own `test` command from the request.
  If the project has no `test` command, it uses the text `the project's test command`.
- When `previousFailure` is absent, or the digest is non-empty, both prompts are byte-for-byte identical to what they produce today.
- Both prompts still contain the item id, and `node src/engine/main.ts` still answers builder requests, for the factory and for projects, within the 200 to 200,000 character limit.

### Tests
Add `test/engine-empty-failure.test.ts`, run with `node --test`. It covers:
- `undefined` and whitespace input give `''`;
- a failure string with `✖ some test` gives `''`;
- `gate "regression" failed:` gives a note with the heading, the gate name and the command;
- the note is at most 800 characters;
- the factory and project builder prompts, called through `main.ts` with a blank gate failure, contain the heading;
- the same prompts without `previousFailure` do not contain the heading.

## Why

I could only partly check this, because my shell was denied after the first few queries. What I saw: 13 of 37 unsuccessful jobs were `gate:regression`, and the backlog notes for stuck items 014, 017 and 018 show `gate "regression" failed:` with nothing after the colon. The 021 digest only helps when the failure text contains `✖` or `not ok` lines, so these retries get an empty code block and no direction. Each retry is a 1 to 1.5 minute job that fails again, which counts as an attempt and ends in stuck items (5 of 21, 24%, against a 15% target).

The scorecard lines this should move are "Merged on the first try" and "Items that ended stuck or parked". The effect is limited to retries whose failure text has no test names. To check it, compare the attempt counts and `gate:regression` jobs per item in `node src/failures.ts` for items built after the change. I haven't checked why the regression gate output is empty. If that is a kernel logging problem, this item only works around it.

I did not propose another engine item for other projects, such as a repo map. The engine runs jailed with only the factory repo visible, so a project map isn't possible without a kernel change. That also means I couldn't see any cookbook job output.
