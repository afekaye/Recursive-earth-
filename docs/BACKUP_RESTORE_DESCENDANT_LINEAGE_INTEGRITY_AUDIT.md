# Backup/Restore Descendant Lineage and Version Integrity Audit

**Cycle:** 199  
**Scope:** encrypted backup validation and restore of descendant parent references, generation continuity, lineage paths, version history, and Owner-visible import-diff completeness.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source/test inspection.  
**Method:** inspected `server/backupManager.ts`, `server/store.ts`, `server.ts`, and `ws1_ws2_hardening.test.ts`. No backup was imported, restored, decrypted in a local environment, or modified; no production/state/database operation occurred.

## Positive controls confirmed

- Encrypted backup verification checks the encrypted bundle/manifest, archive and payload hashes, decompression, JSON parsing, isolated staging round-trip, structural checks, and manifest record counts.
- Import is staged separately and awaits explicit Owner confirmation with the exact phrase `CONFIRM RESTORE LIVE STATE`.
- Restore creates a mandatory pre-restore backup, verifies the staged payload hash, writes primary state before promoting last-good, reads the primary file back, verifies its hash/counts, and rolls back on caught failure.
- Checkpoint restore has separate checks for newer version-history entries, generation changes, parent-ID changes and lineage-path prefix mismatches. This is a positive control for checkpoint restore, but it is not called by encrypted backup import.

## Finding RE-316 — encrypted backup validation does not verify descendant relational lineage/version invariants

**Root cause/evidence:**
- `hasValidBackupStructure()` checks that descendants have a non-empty ID/version and non-empty `version_history` and `lineage_path` arrays. It does not validate unique descendant IDs, parent references, cycles, generation continuity, parent/path consistency, version ordering, or whether the current version matches the history.
- `isValidLoadedState()` is even shallower: it verifies Owner/user, policies, sectors and that `descendants` is an array, then returns true.
- Both encrypted backup verification and `confirmEncryptedBackupRestore()` rely on these validators. The restore path then rebuilds in-memory descendant seals for every restored descendant without first validating the ancestry graph.
- The checkpoint-restore conflict logic has parent/generation/path checks, but the encrypted backup restore path does not call that logic.

**Impact:** an encrypted backup with structurally non-empty but relationally inconsistent descendant records can pass verification and be restored. Examples include dangling parent IDs, parent cycles, mismatched generation numbers/path segments, duplicate IDs, or out-of-order/contradictory version history. The post-restore seal regeneration can then sign the loaded record contents without proving the lineage relationships are valid. This is a static validator gap; no backup was crafted or restored.

**Preferred solution:** implement a pure, versioned descendant graph validator shared by backup verification, import preview, restore confirmation, startup validation and checkpoint restore. Validate unique IDs; every non-null parent exists; no cycles; generation equals parent generation + 1; lineage path is consistent with the parent chain; version history is ordered and internally consistent with the current version; and all required Owner/sector references are valid. Validate the complete candidate before staging and again immediately before commit. Do not auto-repair or re-sign an invalid descendant graph; quarantine the candidate and require Owner review.

**Alternative:** until the full graph validator is available, reject encrypted backups containing any descendant with a parent reference or non-default lineage/history that cannot be fully validated; provide a read-only Owner report for manual reconciliation. This is restrictive and should be a temporary containment path only.

**Dependencies/resources:** Owner approval for schema/compatibility and recovery policy; versioned graph-validator contract; historical backup compatibility matrix; isolated fixtures for dangling parents, duplicate IDs, cycles, wrong generation, inconsistent path and version order; explicit no-data-loss reconciliation process.

**Security/data implications:** preserve original backup bytes and existing live records. Never silently drop, reparent, re-sign or rewrite invalid historical descendants. Invalid candidates must remain staged/quarantined for Owner review, not committed.

**Verification criteria:** construct synthetic isolated backup candidates for every invariant violation and prove preview/confirm rejects them before any live write; valid multi-generation backups pass; post-restore parent graph, generations, paths and histories exactly match candidate; restart preserves same graph; pre-restore rollback remains intact; no invalid candidate is sealed or reported as successfully restored.

**Status:** inspected; relational validation gap confirmed statically; preferred/alternative remedies designed; no backup crafted/imported/restored and no runtime tests; not independently verified; Owner approval required.

## Finding RE-317 — encrypted backup preview omits security-critical descendant differences

**Root cause/evidence:** `buildBackupImportDiff()` identifies an existing descendant as modified only when `version`, `updated_at`, or `version_history.length` differs. It does not compare or display `owner_id`, `parent_descendant_id`, `generation_number`, `lineage_path`, `access_policy`, individual permissions, `export_locked`, `protected_resources`, or blueprint security invariants. A candidate that changes one or more of those fields while keeping the three compared values unchanged is not listed as modified. Even when `updated_at` differs, the summary does not identify the security fields changed.

**Impact:** the Owner can receive a backup import preview that appears unchanged for a descendant even though the candidate alters ownership, lineage, access policy, export lock, sharing or reverse-engineering permissions. Explicit confirmation is still required, but the review information is incomplete for a high-impact restore.

**Preferred solution:** produce a deterministic field-level descendant diff covering every security- and lineage-relevant field, including old/new values or privacy-safe summaries, and classify changes as restrictive, permissive, ownership, lineage, version-history or metadata changes. Highlight any permission broadening or lineage mismatch prominently. The same canonical comparison schema should be used by preview and the graph validator.

**Alternative:** until field-level diff is implemented, block restore when any security-sensitive descendant field differs from live state and show a generic Owner-review-required warning with a separate offline report. Do not imply that an incomplete summary is a full diff.

**Dependencies/resources:** Owner approval for preview contract; canonical descendant policy/lineage field registry; redaction rules for protected resource names; test fixtures for one-field-at-a-time and combined changes.

**Security/data implications:** improve informed Owner review without changing live data or permissions. Do not expose protected internals to non-Owner users; backup import preview remains Owner-only.

**Verification criteria:** synthetic candidates changing only owner, parent, generation, path, access policy, each permission, export lock, protected resources and security invariants all appear in the preview with correct classification; unchanged records remain absent; field-level diff is deterministic; no candidate is committed during preview; Owner-only access remains enforced.

**Status:** inspected; incomplete diff logic confirmed statically; preferred/alternative remedies designed; no backup import or runtime tests; not independently verified; Owner approval required.

## Revalidation and test coverage

- The separate checkpoint-restore path compares version-history additions, updated timestamps, parent IDs, generation and lineage-path prefix before non-forced restore. This does not cover encrypted backup import.
- `ws1_ws2_hardening.test.ts` includes encrypted export/preview/restore round-trip and rollback checks, but the inspected test file does not cover malformed descendant parent graphs, duplicate descendant IDs, generation/path mismatch, version ordering, or security-field-only import diffs.
- No local test command was run; only read-only GitHub repository access was available.

## Remediation register and acceptance

- **RE-316:** encrypted backup validation lacks relational descendant graph/history checks; shared versioned graph validator and restrictive interim alternative designed; Owner approval required.
- **RE-317:** import preview omits security-critical descendant fields; complete field-level diff and restore-blocking alternative designed; Owner approval required.
- RE-306/307 and RE-314/315 remain open/relevant; not duplicated.
- No backup, state, descendant, lineage, permission, source, database, Supabase or production data was changed.
- **Next task:** Cycle 200 — read-only audit of the restore rollback path and post-restore seal/audit consistency, including failures after primary commit but before last-good promotion and any mismatch between disk, memory and seal state. Do not execute a restore or induce filesystem failures.

**Meaningful-cycle result:** two distinct backup-integrity/Owner-review findings with root causes, evidence, preferred/alternative remedies, dependencies, security/data implications, Owner approval status and measurable verification criteria.

**Cycle acceptance:** accepted as a read-only audit deliverable. No issue is represented as fixed; no runtime test or independent verification is claimed.
