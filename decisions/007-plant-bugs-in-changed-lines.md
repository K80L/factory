# 007: Plant bugs only on the lines a job changed

**Problem:**
Items whose contracts required editing large, shared files were parked: their hidden checks "caught" 40 to 57% of planted bugs, under the 70% bar.
Most of the bugs their checks missed sat in older code that happened to share a file with the change (other prompts, other functions), which those checks had no reason to test.

**Cause:**
Calibration planted bugs anywhere in every source file the job changed.
That measures how well the checks cover the whole file, not how well they cover the item.
An item that adds ten lines to a 400-line file starts out unable to reach 70%, however good its checks are.
Telling builders to put new code in new files (item 013) can't help when the contract requires editing a shared file.

**Options:**
- Lower the bar for such items (weakens the measure for everyone).
- Exclude whole files that existed before (misses real changes inside old files).
- Plant bugs only on lines the job added or changed, from `git diff -U0` against main.

**Decision:**
Only changed lines (`changedLines` in `kernel/git.ts`, used by `calibrate`).
The examiner's strengthen round, which is shown the surviving bugs, now sees only bugs in the item's own code.

**Cost:**
A job that changes one line in a function and breaks the rest of it isn't measured on the rest; the regression gate (older items' checks) is what protects older code.
A job whose changed lines hold nothing mutable scores 1, as before when there was nothing to mutate.
Small changes give small samples: a one-line change may offer 1 to 3 places for a bug, and a single uncatchable one (a timeout of 10000 changed to 10001) parks the item.
We kept that strict on purpose: with one planted bug, any allowance for survivors would mean the checks aren't tested at all, and a parked item is safe (nothing merges; the item panel shows the surviving bug).
We'll look at how often it happens before changing anything.
A renamed file counts as new (the diff runs with `--no-renames`), so all its lines can get bugs.
The diff runs with a fixed format whatever the user's or the repo's git config says, and the parser counts only real `+` lines; a file that still has no entry falls back to every line.
The engine's builder prompt (`src/engine/planted.ts`, factory-owned) still tells builders bugs land anywhere in a changed file; that text is now out of date.

**Lesson:**
A metric has to measure what the decision it feeds is about.
"Are this item's checks good?" is a question about the item's change, so the sample must come from that change.
