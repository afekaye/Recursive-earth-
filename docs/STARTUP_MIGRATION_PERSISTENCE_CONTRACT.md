# Recursive Earth — Pure Startup Migration Planner and Typed Persistence Outcome Contract

**Cycle:** 107  
**Status:** Architecture/design only. No production code, persistence, backup or database changes.
**Related findings:** RE-102, RE-111, RE-118, RE-119, RE-120, RE-135, RE-141, RE-150.

## 1. Design objective

Separate startup migration decisions from side effects and make every persistence outcome explicit. No startup migration may rewrite the existing state until a verified pre-migration backup exists. Financial state must never be reset or reseeded merely because a field is missing, malformed or empty.

## 2. Pure migration planner

Proposed pure function:

planStartupMigration(rawPrimaryBytes, parsedState, schemaVersion, integrityReport, policy) -> MigrationPlan

The planner performs no filesystem, network, database or mutation operation. It returns:

- plan_id and source_state_hash;
- detected schema version and target version;
- candidate state (or none);
- field-level changes;
- risk classification (non_financial, financial, identity/security, destructive);
- required backup class and verification requirements;
- blockers and quarantine instructions;
- required Owner approvals;
- exact tests required before commit.

### Decision rules

| Input condition | Planner result |
|---|---|
| Valid current schema | no-op |
| Valid non-financial legacy field with known safe default | candidate migration; backup required |
| Missing wallets + non-empty ledger | blocked; no seeding; preserve raw bytes |
| Empty wallets + any ledger history | blocked; no seeding; Owner review |
| Malformed/non-array ledger | quarantine raw state; RECOIN blocked; no replacement with [] |
| New install with no prior state/history | initialization proposal only; genesis requires approved policy |
| Unknown schema version | blocked; no downgrade/defaulting |
| Invalid signature/hash/backup provenance | blocked and alert |
| Backup unavailable or unverified | abort all state mutation |

The planner must not treat a malformed field as a missing field. It must not infer that zero/empty is safe. A new-install path must be distinguishable from a legacy/corrupted state.

## 3. Typed persistence outcome

Replace void persistToDisk semantics with an explicit result:

- not_committed — primary commit did not occur; in-memory state remains prior state.
- committed_verified — primary and last-good are written and read-back hashes verified.
- committed_degraded — primary committed and verified, but last-good/replica redundancy failed; memory must match primary, writes requiring redundancy are blocked, repair is queued.
- rolled_back_verified — candidate commit failed and exact previous primary/last-good bytes were restored and verified.
- rollback_failed_blocked — prior bytes could not be restored/verified; persistenceBlockedOnCorruption remains true and sensitive writes fail closed.

Each result includes operation_id, before_hash, candidate_hash, primary_hash, last_good_hash, backup_manifest_id, phase, error_code and next_action.

**Invariant:** never revert in-memory state to the old candidate if the primary file is already verified as committed. In that case return committed_degraded and keep memory aligned with primary.

## 4. Proposed commit protocol

1. Capture exact primary and last-good bytes/hashes.
2. Validate candidate state and schema.
3. Create a pre-operation backup of exact prior bytes.
4. Read back backup archive/manifest and verify hashes; abort if not verified.
5. Write a transaction journal with operation ID, before/after hashes and phase PREPARED; fsync file and directory.
6. Atomically write/rename candidate primary; fsync directory.
7. Read back primary and verify candidate hash.
8. Atomically promote last-good; fsync directory.
9. Read back last-good and verify hash.
10. Mark journal COMPLETE and fsync.
11. Only then report committed_verified.
12. If primary is committed but last-good fails, report committed_degraded, keep candidate in memory, mark redundancy stale and prevent financial/identity writes until repair/redundancy verification.
13. If primary never committed, restore exact prior bytes; verify both; report rolled_back_verified only after exact hash match.
14. If rollback cannot be verified, enter persistenceBlockedOnCorruption and require Owner recovery.

## 5. Startup backfill protocol

1. Read raw bytes without rewriting.
2. Verify current and last-good candidates independently.
3. Parse and validate top-level and domain-specific state, especially RECOIN wallets/ledger.
4. Produce pure MigrationPlan.
5. If blocked, preserve raw bytes/quarantine and start only safe read-only surfaces if possible.
6. If migration is permitted, create and verify pre-migration backup.
7. Commit through the typed journal protocol.
8. Verify restart loads exactly the committed candidate.
9. Record migration version, source hash, output hash, backup ID and tests.

No financial migration may be silently applied on startup. Owner approval is required for wallet seeding, genesis balances, ledger repair, identity changes or destructive transformations.

## 6. Recovery and self-healing integration

The three-layer architecture may replicate journal/backup metadata and supervise repair, but it must not allow multiple layers to write the same state concurrently. A single fenced writer/lease owns each state partition. Other layers hold verified checkpoints and read-only replicas. Failover must transfer the journal epoch and committed sequence, not just copy a JSON file.

A failed layer may run repair in isolation. It rejoins only after hash reconciliation, journal catch-up, schema compatibility and independent verification. The recovery controller cannot bypass Owner approval for financial, identity or destructive migrations.

## 7. Required tests

- Pure planner fixtures for every decision rule above.
- Backup archive, manifest, read-back and hash failure.
- Crash at each journal/primary/last-good phase.
- Primary committed + last-good failure: memory equals primary and result is committed_degraded.
- Pre-primary failure: exact previous bytes restored.
- Rollback failure: persistence blocked.
- Restart after every injected failure yields deterministic state.
- RECOIN missing-wallet + ledger history never seeds.
- Malformed ledger never becomes [].
- Backup failure never persists migration.
- Multi-layer stale-writer/fencing test ensures one writer only.

## 8. Approval and next action

This is a proposed persistence contract. It does not authorize implementation, SQL, backup modification, data migration, wallet repair or production deployment.

**Exact next action:** prepare a separate source patch proposal for Owner review, starting with pure migration planner and typed persistence outcome, plus isolated tests. Do not modify main or protected data.
