# Recursive Earth — RECOIN Draft Migration vs Live Private-Schema Contract

**Cycle:** 90  
**Live project:** nekhagvhliunivnqyeje (ACTIVE_HEALTHY, PostgreSQL 17.12)  
**Repository baseline:** main b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only SQL/catalog inspection. No migration, DDL, grant, RLS or row changes.

## 1. Live schema evidence

Read-only list_tables for public and recursive_earth_private shows:
- recursive_earth_private.recoin_sync_state exists, RLS enabled, 0 rows;
- recursive_earth_private.recoin_sync_mutations exists, RLS enabled, 0 rows.
- The columns observed align with the draft migration: global scope key, schema_version, revision, snapshot JSONB, last_mutation_id, updated_at; and mutation_id, actor_local_id, actor_email, action, snapshot_hash, committed_revision, created_at.

Read-only pg_proc inspection found:
- public.commit_recursive_earth_recoin_snapshot(bigint, uuid, jsonb, text, text, text)
- public.read_recursive_earth_recoin_snapshot()
- both have prosecdef=false (SECURITY INVOKER);
- both have empty search_path;
- observed function ACL is postgres and service_role only.

No live data rows exist in either private RECOIN table. This does not establish the feature gate or adapter is enabled.

## 2. Draft migration source inspected

Draft PR #32 branch: integrate/competition-recoin-cloud-2026-12-05  
File: supabase/migrations/20261205200000_recursive_earth_recoin_transactional_sync.sql  
Blob: ffbf96ea45eab80e67892b29b950507c3d8e5e30

The file creates:
- private recoin_sync_state;
- private recoin_sync_mutations;
- an index on mutation created_at;
- RLS on both private tables;
- revokes from public/anon/authenticated;
- service_role-only table grants;
- two public RPC functions, with SECURITY INVOKER and restricted EXECUTE grants.

The live function signatures, SECURITY INVOKER status and empty search_path align with the draft's contract. The draft function bodies implement expected-revision compare-and-swap, row locking, idempotency by mutation ID + snapshot hash, owner_bootstrap gating and an 8 MiB snapshot limit.

**Important provenance qualification:** the live migration history records version 20261205200740, whereas the draft source file begins 20261205200000. The live function/catalog inspection is not proof that this exact draft file is byte-for-byte the applied SQL. Exact source provenance remains RE-104. Direct table grants were not independently re-queried in this cycle; the source migration's intended grants are not a substitute for live grant verification.

## 3. RE-105 — Cloud mutation journal is an idempotency index, not a full immutable financial event ledger

### Root cause and evidence
The draft/live recoin_sync_mutations table stores mutation_id, actor IDs/email, action, snapshot_hash and committed_revision. It does not store individual RECOIN double-entry rows, wallet postings, transaction details, or a prior snapshot. recoin_sync_state holds only the latest global snapshot.

The current-main local RECOIN ledger is bounded to 300 entries (RE-062). Therefore a snapshot exported from current main can omit older financial history; the cloud mutation journal cannot reconstruct omitted ledger entries because it stores only snapshot hashes and metadata.

### Impact
The cloud adapter provides transactional snapshot synchronization and idempotency. Draft PR #32's store branch includes the full ledger after removing current-main truncation, but the cloud design retains only the latest snapshot, not versioned historical snapshots; if the current snapshot is lost/corrupted, mutation metadata alone cannot reconstruct prior balances/events. The live tables are currently empty, so no existing cloud financial rows are at risk in this cycle.

### Solution
Keep responsibilities distinct:
1. retain the full local RECOIN ledger (remove truncation only after approved source changes and migration tests);
2. define a dedicated append-only financial event table with stable event IDs, paired debit/credit entries, transaction ID, actor, policy/approval provenance, timestamps, reversal links and immutable amount/currency/value semantics;
3. enforce double-entry conservation and unique idempotency keys transactionally;
4. keep the snapshot table as a current projection/cache, not the sole historical source;
5. archive event segments with sequence ranges, hash chain/checkpoints and verified restore;
6. reconcile wallet balances against the complete event ledger before any cloud activation.

### Alternative
Store immutable versioned full snapshots at every committed mutation, but this increases storage and still requires event-level semantics for accounting, reversals and audit. A double-entry event ledger is preferred.

### Dependencies/security/data
RE-060/073 durable commit contract, RE-062 full history, RE-061 idempotency, RE-064 composite LOVE/ULVEES settlement, transaction schema, retention/archive, RLS/grants and independent accounting review. No live table creation or data seed is authorized.

### Verification
- Simulate >300 RECOIN events; prove current-main truncation is reproduced as a known defect, draft branch retains all events, and cloud snapshot recovery from a prior verified version works.
- Concurrent same-ID/same-payload retries create one effect; same ID/different payload conflicts.
- Double-entry debits/credits balance; reversal references original transaction; no reward without verified funding/approval.
- Restore from event archive reconstructs wallet balances and matches snapshot.
- Verify RLS, grants and RPC execution against anon/authenticated/service_role in a disposable project.
- No production data or wallet is used in tests.

**Approval:** new schema, migrations, grants, cloud activation and RECOIN accounting changes require separate explicit Owner approval. No changes made.  
**Exact next action:** design the append-only RECOIN event ledger and reconciliation contract in a separate proposal; keep current cloud feature gate off.

## 4. Additional verification limitations
- Live table RLS and zero-row status were observed; direct table grants were not independently queried in this cycle.
- Function ACL and security mode were inspected, but no live RPC call was executed.
- No PostgREST or anon/authenticated denial test was run against the live project.
- Draft PR CI evidence is not a live production test and does not resolve the migration timestamp/source mismatch.
- No RECOIN cloud snapshot was seeded; no cloud sync activation is claimed.

## 5. Cycle acceptance and preservation

Read-only live catalog/migration/function metadata and draft source inspection only. No SQL writes, migrations, DDL, grants, RLS, row mutations, cloud sync activation, wallet changes, root registry or protected descendant access.

RE-105 has root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. RE-104 remains open.

**Next cycle:** Cycle 91 — audit the RECOIN application adapter and feature-gate state against the live RPC contract, verify no accidental direct table access or browser credential exposure, and map remaining activation blockers; no cloud calls or writes.


## Correction recorded in Cycle 92
The earlier assertion that the current-main RECOIN ledger is capped at 300 entries was incorrect. Current-main source inspection found no 300-entry truncation of the persisted recoin_ledger array; 80-entry slices are UI display projections only. The snapshot builder includes the full ledger. RE-105 is therefore a historical cloud snapshot recovery gap, not a current-main 300-entry truncation issue. The progress ledger summary and Cycle 90 assessment are corrected.

## Cycle 94 correction — current-main ledger truncation confirmed
Cycle 92's correction was incorrect because the store.ts file used for that comparison came from draft PR #32, not main. Current-main blob 030aee399229c5a0a5975eac80343fec101173f3 truncates recoin_ledger to 300 in awardVerifiedRecoin() and awardLoginCoin(); the draft PR #32 branch removes these caps. Cycle 90's original 300-entry finding was correct. See Cycle 94 and RE-114/RE-115 for the full current-main evidence and remediation.