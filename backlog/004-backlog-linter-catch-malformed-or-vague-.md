---
id: 004
title: Backlog linter: catch malformed or vague items
source: factory
---
## Goal

A CLI and a pure function that check backlog item files (`backlog/NNN-*.md`) against a fixed set of rules: front matter, required sections, a contract that names a file under src/, duplicates, and vague wording. Problems are reported with file and line. The owner runs it before a build starts, and a person can later wire it into the kernel, so a bad item gets caught before a builder session is spent on it.

## Contract

Implement in `src/lint-backlog.ts`. Node built-ins only. The linter never writes any file.

## Exported function

```ts
export interface Finding { file: string; line: number; severity: 'error' | 'warning'; rule: string }
export function lintBacklog(files: { path: string; text: string }[]): Finding[]
```

The function is pure: no filesystem access. It returns every finding for the given files, sorted by `file` (string compare), then `line` (number), then `rule` (string compare). `line` is 1-based and counts the front-matter lines. Line endings are `\n`. A trailing `\r` on a line is ignored.

## Definitions
- **Front matter**: the text must match `/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/`. Inside it, each line matching `/^(\w+):\s*(.*)$/` (after trimming) is a key/value pair, and the value is trimmed.
- **Heading line**: a line that starts with `## `. A section named X starts at the line whose content with trailing whitespace removed is exactly `## X`. It runs until the next heading line or the end of the file. The section's **body** is the lines after the heading line.
- **Fenced lines**: a line whose trimmed content starts with three backticks toggles fenced mode. The fence lines themselves and every line between them are fenced.
- **Normalized title**: the title in lowercase with every character outside `[a-z0-9]` removed.

## Rules (all of them are checked; each one can produce findings)

| rule | severity | condition | line |
|---|---|---|---|
| `front-matter` | error | the front-matter regex does not match. When this fires, the file gets no other findings. | 1 |
| `missing-id` | error | no `id` key, or the value is empty | 1 |
| `missing-title` | error | no `title` key, or the value is empty | 1 |
| `id-filename` | error | an `id` exists, but the basename of `path` does not start with `<id>-` | 1 |
| `duplicate-id` | error | another file in the input has the same non-empty `id`. Reported on every such file except the one whose `path` sorts first. | 1 |
| `duplicate-title` | error | another file in the input has the same non-empty normalized title. Reported on every such file except the one whose `path` sorts first. | 1 |
| `missing-goal` | error | no `## Goal` section | 1 |
| `missing-contract` | error | no `## Contract` section. When this fires, the four contract rules below do not apply. | 1 |
| `contract-short` | error | the Contract body, joined with `\n` and trimmed, is shorter than 150 characters | line of `## Contract` |
| `no-src-path` | error | the Contract body does not contain the substring `src/` | line of `## Contract` |
| `no-exit-code` | warning | the Contract body contains `node src/` but does not contain `exit` (case-insensitive) | line of `## Contract` |
| `vague:<phrase>` | warning | a non-fenced line of the Contract body contains a phrase from the list below. The match is case-insensitive, and the characters just before and just after the match must not be `[A-Za-z0-9]` (or the match touches the start or end of the line). There is one finding per (line, phrase), even if the phrase appears twice on the line. | that line |

Vague phrases (the rule suffix is the phrase exactly as written here): `etc`, `and so on`, `appropriate`, `appropriately`, `as needed`, `if possible`, `reasonable`, `reasonably`, `properly`, `user-friendly`, `robust`, `gracefully`, `nicely`, `as appropriate`. Example: the line `Handle errors appropriately, etc.` gives `vague:appropriately` and `vague:etc`, but not `vague:appropriate`, because the character after "appropriate" there is `l`. The line `as appropriate` gives both `vague:as appropriate` and `vague:appropriate`.

## CLI

`node src/lint-backlog.ts [--json] <path>...`

- Each `<path>` is a file or a directory. For a directory, lint every entry whose name ends in `.md` and does not start with `_`, sorted by name. The `file` field is `path.join(dir, name)`. For a file argument, lint it whatever its name is, and the `file` field is the argument exactly as given. All files from all arguments are passed to a single `lintBacklog` call, so duplicates are found across arguments.
- Usage errors (exit 2, message on stderr, nothing on stdout): no paths given, an unknown flag (any argument starting with `--` other than `--json`), or a path that does not exist. A directory containing no matching files is not an error.
- Text output (default): one line per finding, in `lintBacklog` order, formatted exactly as `<file>:<line>: <severity> <rule>`. An optional `: <message>` may follow; its wording is free. Then a last line, exactly `<E> errors, <W> warnings`, which is always printed, including `0 errors, 0 warnings`.
- `--json`: stdout is one JSON object `{"findings": Finding[], "errors": E, "warnings": W}`, with findings in `lintBacklog` order. Each finding has exactly the keys `file`, `line`, `severity`, `rule`.
- Exit code: 1 if there is at least one error-severity finding, otherwise 0. Warnings alone give exit 0.
- Running it on the repository's current `backlog/` directory (items 001–003, `_charter.md` skipped) gives exit 0.

Include tests in `test/lint-backlog.test.ts` that call `lintBacklog` directly and also run the CLI on temporary directories.

## Why

Charter priority 1 (understanding failures) is covered by 003 `src/failures.ts`, and the run report and dashboard cover visibility. Priority 2, backlog quality, has nothing yet. The charter names "a linter for backlog items (missing contract, vague wording, untestable statements)" explicitly. Today the only input checks are the kernel's `validateProposal`, which looks at raw proposal fields (contract length, the word `src/`, exact title match), and `parseItem`, which throws on bad front matter. Neither covers human-written item files, required sections, an id that doesn't match its filename, near-duplicate titles, or vague wording. The snapshot shows all 3 jobs merged, so there are no failure patterns to dig into yet. Catching bad items before a build is the cheapest way to avoid wasted sessions. The rules can all be tested with string fixtures, the scope fits one session (about 200–300 lines), and nothing overlaps existing items.
