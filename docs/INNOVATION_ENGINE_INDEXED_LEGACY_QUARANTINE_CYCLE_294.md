# Cycle 294 — indexed legacy quarantine lookup

## Finding and root cause

Cycle 274's duplicate-preserving quarantine used repeated linear `Array.find` scans over the growing `quarantinedLegacy` array for preferred IDs, collision IDs and exact duplicates. For N distinct legacy rows, these scans can require quadratic work and create an avoidable availability/performance risk during large migrations.

## Implemented isolated correction

- Build an ID-to-entry-list map once from existing quarantined rows.
- Resolve preferred IDs, collision IDs and exact duplicate candidates through map lookups while preserving the previous deterministic ID/collision order.
- Update the index as each new quarantine entry is appended.
- Retain structured-clone-safe raw copying and deep strict equality from Cycle 293.
- Add tests for pre-existing ID collisions, deterministic collision suffixes, repeated collision idempotency and a 6,000-row batch with unique IDs, full row preservation and repeated migration.

## Verification

- Exact implementation/test head: `86c6d098925d94f656d8e6b17d7f4091439dd37c`.
- GitHub Actions run `48503807871` completed successfully on that exact head.
- Persistence/authorization suite: **151 passed, 0 failed**; the 6,000-row indexed migration/collision regression passed.
- Canonical application/server TypeScript validation: passed.
- Server/test TypeScript validation: passed.
- Production build: passed.

## Limitations

The map reduces lookup work to expected O(N) across distinct IDs, apart from the cost of cloning and comparing row contents. It does not establish production IndexedDB migration safety, cross-account authorization, offline receipt verification or RECOIN settlement. Production integration remains Owner-approval gated.

No production files, live queues, wallets, RECOIN ledger, database/Supabase, backups, canonical roots, protected descendants, permissions, main branch or deployment changed.
