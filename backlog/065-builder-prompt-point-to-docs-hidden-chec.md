---
id: 065
title: Builder prompt: point to docs/hidden-checks.md when it exists
source: factory
---
## Goal

gate:holdout is the top failure cause (56 of 135 unsuccessful jobs) and builders never learn how hidden checks are written. Add a short doc that explains this, and have the factory builder prompt point to it so builders write contract-faithful code the first time.

## Contract

Touch only `docs/hidden-checks.md`, `src/engine/prompts.ts` (or the smallest engine file that builds the factory builder prompt), `src/engine/main.ts` if wiring is needed, and a new test under `test/`.

1. `docs/hidden-checks.md` exists. Each full sentence is on its own line. It contains exactly these `## ` headings, in this order: `## What a hidden check is`, `## How they are written`, `## Why builds fail them`, `## What to do before you finish`. The last section has at least 4 bullet lines starting with `- `, covering: sort keys and direction, exact output literals, missing or zero values, and exit codes.
2. In `answer({op:'builder', item, attempt, previousFailure}, ctx)` for the factory (a request with no `project`), if the file `docs/hidden-checks.md` exists under `ctx.root` (the `FACTORY_ROOT` directory), the returned prompt contains the heading `# Hidden checks` exactly once. Under it is one line containing the path `docs/hidden-checks.md`. The block comes after the item's contract text and before any previous-failure text.
3. If the file does not exist under the root, the prompt contains no `# Hidden checks` heading and `answer` does not throw.
4. The block is the same with and without `previousFailure`, and is not added to prompts for requests that carry `project`.
5. The prompt still contains the item id and is between 200 and 200,000 characters.
Tests build a temp root with and without the file and call `answer` directly.

## Why

Priority 1 (first-try merges). `node src/failures.ts` shows gate:holdout as the top cause (56 of 135 unsuccessful jobs, 20 items) and builders have no explanation of how hidden checks are written. The owner can see the effect in `node src/failures.ts` (gate:holdout count per new job) and the scorecard first-try merge rate. The change is small (one doc, one prompt block), avoids the hot files failures.ts and failure-digest.ts, and has 5 bullets at most. It also fills the charter's call for docs a new builder session needs. It differs from stuck items 053 and 015: it adds a static pointer and doc rather than computed advice, so a failed measurement of strengthened checks is less likely to park it.
