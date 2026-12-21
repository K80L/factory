# 005: Item ids are never reused

**Problem:**
The factory's own proposal report (`src/proposals.ts`) counted a rejected proposal as accepted.

**Cause:**
A dropped proposal never reaches `backlog/`, and the next id was computed from backlog files only.
So the next item got the same id, and every event-log reader that groups by id merged the two.

**Options:**
- Fix each reader to find where one item's events end and the next one's start.
- Make ids unique in the event log: the next id comes after every id any proposal or request has used, dropped ones included.

**Decision:**
Ids are unique (`freshItemId` in `kernel/selfbacklog.ts`).
A queued request keeps the id it was given across retries, stored in its request file.

**Cost:**
Backlog numbers have gaps where proposals were dropped.

**Lesson:**
An id that can mean two things depending on time pushes the ambiguity into every reader.
Gaps in a sequence are cheap; reused ids are not.
