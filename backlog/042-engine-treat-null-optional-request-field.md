---
id: 042
title: Engine: treat null optional request fields like missing ones
source: factory
---
## Goal

Make `node src/engine/main.ts` accept `null` wherever a request field is optional, with the same output as when the field is missing. Today the factory `builder` op crashes on `previousFailure: null`. Builders and the hidden checks written for engine items hit this, so correct work fails the holdout gate.

## Contract

Touch only `src/engine/` (mainly `main.ts`, plus the digest helpers if needed) and tests under `test/`. Do not change `kernel/`.

Protocol: `node src/engine/main.ts` reads one JSON request on stdin and prints `{ "prompt": "..." }` on stdout. Use `FACTORY_ROOT` set to the repo and `FACTORY_DB` set to a database snapshot or temp db, as the kernel does.

1. `{op:"builder", item:{id,title,body,source}, attempt:2, previousFailure:null}` exits 0. Its prompt is identical to the prompt for the same request with `previousFailure` omitted.
2. The same holds for `previousFailure:null` on a builder request that carries a `project` object. It must not contain the retry or failure-digest headings.
3. `{op:"examiner", itemText, outPath, feedback:null}` and `{op:"strengthen", ...}` with any optional string field set to `null` exit 0. The prompt equals the prompt with that field omitted.
4. `{op:"proposer", ...}` with `project:null` gives the same prompt as with `project` omitted. The same holds for `snapshotDb:null` when it is optional.
5. A builder request with `previousFailure:""` (empty string) still behaves as it does today: no retry section.
6. Exported helpers `failureDigest(null)` and `regressionDigest(null)` (from `src/engine/failure-digest.ts` and `src/engine/regression-digest.ts`) return `''` and do not throw. `undefined` and `''` also return `''`.
7. A request with a non-null `previousFailure` string produces the same prompt as before this change.
8. Tests under `test/` spawn `node src/engine/main.ts` with the JSON on stdin and compare stdout for the `null` and omitted forms, for each case above. They also call the two helpers directly.

## Why

The snapshot shows gate:holdout is the top failure cause (37 of 92 unsuccessful jobs), and a single error explains many of the recent ones. Jobs 58, 82, 100, 102, 111 and 113 (items 014, 036, 041) all failed with `engine exited 1: Cannot read properties of null (reading 'trim')`. Items 036 and 041 are stuck because of it. Cause: `src/engine/main.ts:134` passes `req.previousFailure` straight into `builderPrompt`. `failureDigest` and `regressionDigest` guard only against `undefined`, so `null` throws. The project path at `main.ts:43` already uses `?? undefined`. The examiner at line 144 has the same shape.

This targets "first-try merge" and "stuck or parked", both failing on the scorecard (40% first-try, 23% stuck). It should cut gate:holdout in `node src/failures.ts`, and the stuck count in `node src/items.ts`. Items like 036 and 041 should merge once this lands.

The item is small and about one thing. It doesn't repeat parked 015, 022 or 027, which tried to add advice. This one fixes a crash.
