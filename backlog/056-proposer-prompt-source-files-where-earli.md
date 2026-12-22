---
id: 056
title: Proposer prompt: source files where earlier items got stuck
source: factory
---
## Goal

Tell the proposer which `src/` files earlier items touched and how those items ended, so it stops proposing a third and fourth variation on a file that already stuck items (for example `src/calibration.ts`). Used by the factory's own proposer on every proposal.

## Contract

Add `src/engine/hot-files.ts` and `test/engine-hot-files.test.ts`. In `src/engine/main.ts`, only the factory `proposer` branch of `answer` changes: it appends the block after the existing contract-size block. Do not change other ops or the project proposer.

1. `hotFiles(items: {id: string; status: string; text: string}[]): string` is exported from `src/engine/hot-files.ts`. It never throws. It skips entries that are not objects or lack a string `status` or `text`.
2. A file reference is any match of the regex `src/[A-Za-z0-9_./-]+\.ts` in an item's text. Strip a trailing `.` or `,` if the match has one. Each item counts at most once per file. Only items with status `done`, `stuck` or `parked` count.
3. A file is "hot" when at least 2 items with status `stuck` or `parked` reference it. If no file is hot, return the empty string.
4. Otherwise return a block that starts with the line `# Files where earlier items got stuck`. After it comes one bullet per hot file, sorted by stuck-or-parked count descending, then by path ascending: `- <path>: <S> stuck or parked (<ids>), <D> done (<ids>)`. Ids are sorted ascending and joined with `, `. If `D` is 0, write `0 done` with no parentheses. After the bullets comes one final line that contains the phrase `touch a different file` and the phrase `smaller`.
5. In `main.ts`, the block is added only when `hotFiles` returns a non-empty string. It uses the same items (with their full text) as the contract-size block. Tests cover: no hot file gives the empty string, a file with 2 stuck items, the sort order, the done list, an item counted once per file, and malformed entries. One test calls `answer` with a proposer request and checks the heading appears exactly once.

## Why

The scorecard fails on stuck or parked items (46%). The snapshot shows `gate:holdout` (55 jobs) and `gate:regression` (36 jobs) as the top failure causes. Several stuck items repeat the same shape on the same file: 040, 043 and 049 all edit `src/calibration.ts` or `src/quota.ts` with a per-project filter. 041 and 050 are both proposer-prompt tweaks. Existing proposer blocks cover contract size (037), dropped proposals and frozen claims (018), but none say which files are risky. This item avoids the failure of 033 and 050, which asked for failure reasons: it only counts references in item text, so it needs no failure data. The contract has 5 bullets, the allowed limit. Numbers that should move: stuck or parked share (scorecard line 3) and first-try merge rate. The owner can check with `node src/items.ts` and `npm run scorecard`, and by looking for fewer new items that touch one file with 2 or more earlier stuck items.
