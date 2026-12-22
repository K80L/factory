# 010: Strengthened checks are scored on bugs the examiner wasn't shown

**Problem:**
After a low score, the examiner is shown the planted bugs its checks missed and writes stronger checks.
The kernel then re-measured with the same random seed, so on the same bugs.
Scores after strengthening clustered just above the 70% bar (6 of 10 between 70% and 77%).

**Cause:**
Grading on the answer key: the checks were tested on exactly the mistakes they had been told about.

**Options:**
- Re-measure on a different sample of bugs, leaving out the ones the examiner saw.
- Also hide the builder's code from the strengthening examiner, so its checks can't be fitted to one implementation.

**Decision:**
Re-measure on bugs the first measurement never planted: not the ones the examiner was shown, and not the ones the old checks already caught (scoring on those would give unchanged checks 100% for free).
If fewer than 5 such bugs exist (common now that bugs go only on changed lines), all of them are used again, but only when the first measurement planted every possible bug: then the score is a full count (the checks catch all of them), not a sample they could be tuned to.
When the first measurement was a sample and too few new bugs remain, the item is parked for a person.
The builder's code stays visible for now: writing checks blind would make more of them fail on a correct build, and the owner's priority is stability.

**Cost:**
More items may park after strengthening, since the score is now honest.
Strengthened checks can still be fitted to the builder's implementation.

**Lesson:**
A score used to accept work must come from data the worker didn't see.
