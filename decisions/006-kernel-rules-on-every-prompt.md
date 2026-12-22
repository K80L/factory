# 006: The kernel adds its scope rules to every examiner and proposer prompt

**Problem:**
Most failed jobs (43 of 71 on one laptop) failed because hidden checks froze text that later items changed on purpose.
Items that edit the engine's prompts had checks that compared whole prompts with saved copies, or required other prompts, ops and projects to stay "byte for byte as today".
Each later prompt item then broke some earlier item's check at the regression gate, and checks went stale when another item merged first.
Fixing the checks by hand (twice, then a sweep of 21 files) only fixes today's checks.

**Cause:**
The proposer kept writing contracts that promised everything else stays unchanged, and the examiner wrote checks from those contracts, as it should.
Nothing told either of them that every check runs again, forever, after every later job.
The obvious place to say so, the examiner and proposer prompts, belongs to the engine, which the factory itself writes and rewrites.

**Options:**
- Fix the built-in prompts in `kernel/prompts.ts` (they're only a fallback; the engine writes the prompts actually used).
- Edit the engine's prompts in `src/engine/` by hand (the factory owns them and can rewrite them away).
- Reject contracts or checks that contain freezing phrases (too blunt: "unchanged when the input is empty" is a legitimate, same-run property).
- Have the kernel add its own rule after every examiner, strengthen and proposer prompt, whoever wrote the rest.

**Decision:**
The kernel adds its rule (`kernelRuleFor` in `kernel/prompts.ts`, applied in `enginePrompt`).
Examiners and strengtheners are told: test only this item's contract, never assert that a whole prompt or long generated text equals anything (a saved copy, another function's output, or another run's output plus this item's part), and check "unchanged" clauses through this item's part only (absent without its input, present once with it).
**Update, 2026-12-22:** examiners are also told to shape requests to the engine like the kernel's own (`sampleRequests` in `kernel/engine.ts`): absent values left out, not `null`, and items with every field the kernel sends. Items 036 and 041 were stuck on checks that sent `null` fields and items without a `source`, which crashed or garbled the engine's existing code and had nothing to do with the items.
Proposers and the `npm run add` drafter are told: promise only the item's own behavior, and for prompt changes say what is added and where, not the full text.
The existing hidden checks were swept to the same rule.

**Cost:**
It's an instruction, not a proof: an examiner can still write a frozen check, and only a later failure would show it.
Swept checks are a little weaker: "the rest of the prompt is unchanged" can only be checked relatively now.

**Lesson:**
A rule about what gets checked belongs to the part of the system that owns checking, even when it's delivered as words in a prompt.
In a system that edits its own instructions, put the instructions it must never lose where it can't edit them.
A regression suite built from many small acceptance tests needs each test to stay in its lane; snapshots without a human to re-approve them become permanent blockers.
