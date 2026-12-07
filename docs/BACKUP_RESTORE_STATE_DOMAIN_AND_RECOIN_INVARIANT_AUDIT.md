# Backup Restore State-Domain, RECOIN and Owner-Authority Invariant Audit

**Cycle:** 207  
**Scope:** inspect restore state-domain reconciliation, RECOIN wallet/ledger invariants, Owner policy state, security incidents/isolations, descendant roots/lineage and the completeness of the encrypted import diff. Read-only; do not import or restore.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; source review only.  
**Method:** inspected backup structure/count validation, isValidLoadedState(), buildBackupImportDiff(), encrypted restore state replacement/merge behavior, RECOIN state access and wallet creation guards, and descendant lineage fields. No bundle was exported/imported, no restore was run, no live state/backup/database/Supabase/production file was opened or changed.

## Positive controls confirmed

- Encrypted import checks the required owner-role record exists, policies is an object, sectors is non-empty, descendants is an array, descendant IDs/versions/version_history/lineage_path are present, and audit_logs is an array.
- Restore verifies staged payload hash and structure immediately before applying it.
- The primary state file is independently read back and SHA-256 checked against the exact serialized restore candidate; selected record counts are compared.
- Existing audit logs are merged by stable entry ID and sorted; the restore records a BACKUP_RESTORE_COMPLETED event in the candidate.
- The restore path does not write descendant records to Supabase/re_descendants in the inspected method; it updates local state and re-signs local descendant manifests only.
- The current Owner role and explicit confirmation phrase are required.
- These checks protect basic shape and primary-file byte integrity, but they do not prove complete domain, lineage, policy or financial consistency.

## Revalidation — existing canonical findings remain open

- **RE-326:** backup validation requires non-empty descendant lineage_path/version_history but does not validate parent references, lineage continuity, cycles, canonical-root immutability, exact Original Owner ID, or all permission/policy relationships. buildBackupImportDiff() only detects descendant ID presence and version/updated_at/history-length changes.
- **RE-327:** the preview diff exposes nine count rows and limited descendant changes. It omits detailed platform/Owner policy changes, security incidents, active actor isolations, security exceptions, reverse-engineering cases, quantum experiments, AFEKAYE sessions and value-level RECOIN balances/treasury/reserve differences. Restore merges audit_logs only; it replaces the other state domains from the backup snapshot without a dedicated security-state overlay.
- **RE-328:** restore failure outcome still lacks a durable terminal receipt after exact-byte rollback.
- **RE-349/350:** optional AAD binding and unverified pre-restore backup remain open.

## Finding RE-351 — backup validation does not enforce RECOIN wallet/ledger accounting invariants

**Root cause:** hasValidBackupStructure() only checks that recoin_wallets and recoin_ledger are arrays when present; it does not require wallet records when ledger history exists, validate unique wallet IDs, validate ledger-to-wallet references, validate amounts/statuses, or reconcile wallet balances against immutable ledger movements. isValidLoadedState() does not perform RECOIN validation either. computeStateRecordCounts() counts wallets and ledger entries but not balances or value totals. buildBackupImportDiff() shows only wallet and ledger row counts.

**Impact/evidence:** an encrypted backup can pass the current structural validator with a missing wallet array even when ledger history exists, or with inconsistent wallet balances and ledger movements. The live ensureWallet() method explicitly throws when wallet records are missing while ledger history exists, so a structurally accepted restore can leave RECOIN operations unusable. Where wallet.balance differs from ledger-derived totals, the non-Owner view uses wallet balance while the Owner snapshot derives balances from awarded ledger entries, potentially displaying inconsistent values. No backup was imported and no financial record was changed.

**Preferred solution:** add a fail-closed validateRecoinAccountingSnapshot() to the backup import/restore validation path:
- Require recoin_wallets and recoin_ledger arrays whenever RECOIN is enabled or ledger history exists.
- Enforce unique wallet IDs and valid owner/account relationships.
- Validate every ledger entry's finite amount, allowed status/type, wallet references, source/recipient and idempotency identity.
- Reconcile each wallet balance and sub-balance against a deterministic ledger-derived accounting model, including opening balances, transfers, rewards, loans/repayments, treasury and reserve movements.
- Reject unverified/pending contributions, valuations or rewards as settled financial value.
- Produce an Owner-only signed accounting verification receipt and include exact discrepancies in the import preview.

**Alternative:** if legacy backups lack sufficient ledger provenance, stage them as “accounting not verified” and block live restore until a separately reviewed migration/reconciliation produces a balanced, auditable ledger. Never silently initialize missing wallets or infer financial value.

**Dependencies/resources:** Owner-approved RECOIN accounting model; canonical transaction/event types; immutable ledger/idempotency rules; treasury/reserve accounting; RE-326/327 full diff; isolated fixtures for valid and inconsistent legacy backups.

**Security/data implications:** no wallet or ledger data was changed. Preserve all live and backup financial records. A failed accounting check must not mutate live state or mark any reward/contribution/valuation as confirmed.

**Verification criteria:** isolated tests cover missing wallet array with non-empty ledger, duplicate wallet IDs, unknown wallet references, negative/non-finite amounts, duplicate transaction IDs, transfer imbalance, wallet-vs-ledger mismatch, treasury/reserve mismatch and unverified reward records. Valid balanced snapshots pass; every inconsistent snapshot fails closed with a precise discrepancy report. Independent reconciliation recomputes every wallet balance from ledger history.

**Approval/status:** accounting schema and any legacy migration require Owner approval. Inspected; missing cross-domain accounting validation confirmed statically; preferred/legacy alternatives designed; no bundle/restore/runtime test; not independently verified.

## Owner, policy and security-state reconciliation

- isValidLoadedState() accepts any user record with role='owner' and a string email; it does not bind the backup Owner to the live Original Owner ID. buildBackupImportDiff() compares only owner_email and emits a warning; mismatch does not block preview/restore. This revalidates RE-326.
- The backup policies object is checked only for object shape. No field-by-field policy diff is presented, so older backups may restore external-sharing, quantum-hardware, permission or other policy values without a clear preview. This revalidates RE-327.
- Restore replaces security_incidents, actor_isolations and security_exceptions with the backup snapshot; only audit_logs are merged. A backup older than a recent incident/isolation may therefore remove current forensic/security state. This revalidates RE-327 and RE-272/273.
- Recommended safe design: show exact Owner identity, policy, security incident, active isolation, exception, sector/permission and descendant lineage differences. Preserve append-only incident history and active security restrictions by default; any explicit rollback of security policy/isolation must be a separately named Owner action with a durable reason and audit receipt.
- Descendant lineage validation must check parent existence, cycle absence, root identity, owner/creator attribution, generation, permissions and protected-root invariants. The current restore path changes only local state and does not write Supabase descendant rows; no protected Supabase root was modified.

## Import diff completeness

- computeStateRecordCounts() includes quantum_experiments and afekaye_sessions, but buildBackupImportDiff() does not render those rows.
- The diff displays counts for RECOIN wallets and ledger entries but no balance, earned/generosity split, treasury/reserve, contribution status or transaction-value comparison.
- The diff does not expose security_incidents, actor_isolations, security_exceptions, policies, reverse_engineering_cases, quantum experiments or AFEKAYE sessions.
- The post-restore count comparison checks users, sectors, descendants, version history, UCRE, RECOIN wallets/ledger, checkpoints and audit logs; it does not compare all fields available in BackupRecordCounts. The exact primary file hash still verifies serialized bytes, but the count report is incomplete as an independent domain check.
- No restore diff was generated during this review.

## Remediation register and cycle acceptance

- RE-326/327/328: revalidated; no duplicate IDs assigned.
- RE-272/273 and RE-349/350: revalidated; no source changes.
- **RE-351:** backup import/restore lacks RECOIN wallet-ledger accounting invariants; fail-closed accounting validator and legacy reconciliation alternative designed; Owner approval required.
- No export/import/restore, passphrase, live backup, source/state/database/Supabase/production operation or runtime test occurred.
- **Meaningful cycles completed:** 153 (raw ledger tally; provisional pending Cycle 202 reconciliation approval)
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this report commit.
- **Exact next action:** Cycle 208 — inspect the RECOIN ledger event schema, idempotency and transaction atomicity as used by backup validation; design a deterministic accounting snapshot/validator contract with test vectors. Read-only; no wallet/ledger mutation.

**Cycle acceptance:** one distinct restore-state/financial-invariant audit produced a new RE-351 finding with root cause, evidence, preferred/alternative solutions, dependencies, security/data implications, Owner approval status and measurable verification criteria. No financial value or restore is claimed verified.
