# Cycle 293 — structured-clone-safe legacy outbox quarantine

## Finding and root cause

Review of Cycle 274's lossless legacy quarantine found that it used `JSON.parse(JSON.stringify(...))` both to copy snapshots and to copy each legacy row. IndexedDB's structured-clone data model is broader than JSON. This transformation can lose or alter `undefined`, `BigInt`, `Date`, `Map`, `Set`, typed arrays, `NaN`, negative zero and cyclic references; it can also throw on cycles or BigInt. The `raw ?? null` expression additionally changed an undefined row into null. Therefore the prior claim of lossless preservation was not true for all structured-cloneable IndexedDB values.

## Implemented isolated correction

- Use native `structuredClone` for snapshot copies and raw legacy-row copies.
- Use Node's `isDeepStrictEqual` to detect exact structured-clone-equivalent duplicates without lossy JSON fingerprints.
- Preserve an undefined row as undefined rather than coercing it to null.
- If a value is not structured-cloneable, abort the migration with a clear error before returning a partially migrated snapshot; the caller's source snapshot remains unchanged.
- Add tests for BigInt, Date, Map, Set, typed arrays, undefined object properties, NaN, negative zero, cyclic references, repeated migration, appending to an existing snapshot, and rejection of an uncloneable function-bearing row without source mutation.

## Verification

Await exact-head CI. No test pass is claimed until the final PR head completes.

## Limitations and next work

This remains an isolated synthetic POC. It does not prove that production IndexedDB migration, account attribution, offline authorization or RECOIN settlement is safe. Production integration requires a separate Owner-approved migration design, schema/version handling, authenticated server-derived identity and transaction receipts.

A separate performance issue remains for follow-up: repeated linear searches in the quarantine loop may make large migrations quadratic. It is not claimed fixed by this cycle.

No production files, main branch, live IndexedDB, wallet/RECOIN ledger, database/Supabase, backups, canonical roots, protected descendants, permissions or deployment changed.
