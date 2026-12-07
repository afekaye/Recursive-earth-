# Recursive Earth — Cycle 216 Pre-Operation Backup Guard Call-Site Audit

**Cycle:** 216  
**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Canonical ledger branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Inspected ledger checkpoint:** `7e040b472713bc1d84f72f1bfca624943bb2710d`  
**Application baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Scope:** read-only source/test inspection; no routes invoked, no backup created, no state/policy/financial/DB/Supabase/production mutation.

## 1. Objective

Inspect the Owner policy-mutation and pre-operation backup call sites to determine whether a backup failure can be ignored before protected state changes. Map the helper contract, all callers, route boundaries, existing tests, root cause, remedy and verification criteria.

## 2. Source evidence and provenance

| File | Blob SHA | Relevant locations |
|---|---|---|
| `server/store.ts` | `030aee399229c5a0a5975eac80343fec101173f3` | helper around lines 1900–1937; call sites around 2671, 2967, 3005, 3093, 4874, 5905, 6096, 7321 and 8921 |
| `server/backupManager.ts` | `9d104e748da7a49322f725c874537427a22600b8` | backup bundle publication and pruning around lines 280–350 |
| `server.ts` | `3342b3c8422bfbcc060c236d071ca68e5b3f853b` | routes around lines 425–445, 1494–1578, 2250–2285 |
| `ws1_ws2_hardening.test.ts` | `7cf1b90aea6643c3f66468e8c3c8f52ebb370eb8` | normal lifecycle test and unrelated audit-archive failure fixture |
| `tests/economyAndAtomicAccess.test.ts` | `b3fb9c13159eaddf4f742736a7dcfe7d6f20ae9a` | normal RECOIN policy update/access tests |
| `package.json` | `29de41aeaaea5486b4556ac03e3149f699bc618f` | current 14-file test command |

## 3. Helper contract

`createPreOperationBackup(trigger, actorEmail, actionDescription)` returns `BackupManifest | null`.

- On success it calls `createBackupBundle()`, records `BACKUP_PRE_OP_CREATED`, and returns the manifest.
- On any caught exception it records `BACKUP_CREATE_FAILED` and returns `null`.
- It does not throw the failure back to the caller.
- Therefore every protected caller must check the result before mutating state.

The current `createBackupBundle()` writes an archive and manifest and then calls `pruneBackups(backupDir)`. The current-main pruning behaviour is the already-open RE-261 preservation blocker. A non-null manifest is also not, by itself, an independently verified restorable-backup receipt. The no-pruning/durability work in PR #37 and RE-356 remains a prerequisite; do not create backups or merge that PR as part of this read-only cycle.

## 4. Call-site map

### 4.1 Seven callers ignore the nullable result

| Store method | Route / trigger | Protected mutation after ignored result | Risk |
|---|---|---|---|
| `claimOwnerPassword()` | `POST /api/auth/claim-owner` | Sets Owner password hash and `owner_claimed` | First-run Owner authentication state can change without a pre-operation backup |
| `updateUserGovernance()` | `PATCH /api/owner/users/:id` | Changes role, clearance, permissions and/or password | Access-control and credential changes can proceed without the required safety copy |
| `updatePolicies()` | `PATCH /api/owner/policies` | Changes global platform policies and hardware-profile status | Global governance, external-sharing/hardware policy state can change without the required safety copy; existing RE-354 scope |
| `updateSector()` | `PATCH /api/owner/sectors/:id` | Changes sector status, access policy, version or governance notes | Sector access/governance changes can proceed without the required safety copy |
| `hydrateAndSyncSupabase()` | Owner `POST /api/owner/supabase-sync`; also called at startup when configured | Merges a fetched remote snapshot into local state and persists the merged state | Conditional remote hydration can replace/merge local state without a successful pre-merge backup |
| `updateRecoinPolicy()` | `PATCH /api/owner/recoin/policy` | Changes RECOIN reward, limits, billing and governance policy | Financial policy can change without the required safety copy; canonical RE-354 |
| `updateCreationLifecycle()` | `PATCH /api/owner/creation-registry/:sourceId` | Changes lifecycle overrides; may pause/revoke OS profiles or lock descendant access/exports | Creation/descendant governance changes can proceed without the required safety copy |

The seven callers share the same nullable helper contract. RE-354 was originally declared for `updateRecoinPolicy()`; this cycle expands its affected scope to the six additional callers above. No duplicate primary ID is created because the root cause and central remedy are the same.

### 4.2 Two callers check for null

- `restoreEcosystemCheckpoint()` checks the pre-operation backup result and aborts with a conflict response when it is null.
- `confirmEncryptedBackupRestore()` checks the pre-restore result and aborts restoration when it is null.

These are positive controls for the null-result gate. They still require separate review of independent backup verification/durable receipt semantics; the encrypted restore verification gap is already tracked under RE-350.

## 5. Route and authorization observations

- The user-governance, global-policy, sector, Supabase-sync, RECOIN-policy and creation-registry mutation routes are registered with `requireAuth` and `requireOwner`.
- The first-run Owner claim route is intentionally unauthenticated at the session layer and relies on its claim-secret/bootstrap rules; this audit does not propose weakening or changing that flow.
- The Supabase sync path is conditional. This cycle inspected source only and did not connect to, query, mutate or synchronize Supabase.
- No route was called and no Owner permission was changed.

## 6. Test coverage assessment

The current `package.json` test command runs 14 test files. All 14 were inspected for pre-operation backup failure coverage.

- `ws1_ws2_hardening.test.ts` contains a normal creation-lifecycle invocation and an audit-archive failure fixture. The latter blocks the audit-archive directory and tests audit archival failure; it does not inject failure into `createPreOperationBackup()` or assert that the protected caller aborts.
- `tests/economyAndAtomicAccess.test.ts` exercises a normal `updateRecoinPolicy()` call and RECOIN access/economy behaviour; it does not inject a failed pre-operation backup.
- No dedicated test was found that injects `createPreOperationBackup()` returning null and asserts unchanged state for the seven ignored callers.
- The two null-checking restore callers have source-level guards, but this audit did not execute their tests.

**Test status:** inspected, not run. No runtime or failure-injection result is claimed.

## 7. Finding and mandatory resolution register

### RE-354 — expanded cross-sector scope: required pre-operation backup failure is ignored

**Status:** revalidated and expanded; open.  
**Root cause:** a helper that explicitly returns `null` on backup failure is called without checking its result by seven protected mutation paths.  
**Evidence:** the helper at `server/store.ts` around lines 1900–1937; ignored call sites around lines 2671, 2967, 3005, 3093, 4874, 6096 and 7321; two checked callers around 5905 and 8921.  
**Impact:** authentication, user permissions, global policy, sector governance, conditional cloud hydration, RECOIN policy and creation lifecycle operations can proceed after the required pre-operation backup has failed. This weakens rollback and data-preservation guarantees.  
**Remedy:** introduce one mandatory pre-operation guard returning a typed, independently verified backup receipt. Every required caller must obtain that receipt before changing in-memory state. A null result, malformed manifest, missing archive, hash mismatch, uncertain durability or failed verification must abort the operation before mutation. Return a typed failure to the API caller. For Supabase hydration, skip the merge and preserve local state when the required backup is unavailable.  
**Alternative:** until the guard is implemented and verified, block the affected operation whenever the backup cannot be confirmed; show the Owner the exact safe error and allow retry only after an approved, verified destination is available. Never bypass the gate, prune history or overwrite an existing backup.  
**Dependencies:** Owner approval for source changes; RE-261 no-pruning preservation; RE-356 directory-fsync/durability classification; RE-329/331 complete inventory; RE-160 durable commit receipt.  
**Security/data implications:** fail closed for Owner authentication, user/permission, global policy, sector, RECOIN and creation-lifecycle changes; do not alter canonical roots or protected descendants; do not perform financial or Supabase operations in the remediation test harness.  
**Approval:** source implementation requires separate Owner approval under the current continuation boundary.  
**Implementation sequence:** (1) add a typed verified pre-operation backup receipt; (2) centralize the required-backup guard; (3) apply it to all seven ignored callers; (4) ensure abort happens before the first in-memory mutation; (5) map typed failures to truthful HTTP/API responses; (6) retain the two existing null-checking controls and strengthen them to require verification; (7) document the startup-Supabase fail-closed behaviour.  
**Acceptance criteria:** inject backup creation failure, ENOSPC, EACCES, malformed/missing manifest, missing archive, hash mismatch and uncertain durability. For every affected method, assert exact in-memory and persisted state is unchanged, no protected mutation or remote hydration occurs, and the route reports failure. For success, verify the backup before mutation, restart the store, and confirm the pre-operation snapshot and post-operation state. Confirm no historical backup is pruned or overwritten.  
**Next action:** Owner review/approval of the source-level fail-closed guard proposal; until then, retain the finding as open and do not invoke affected routes to reproduce it on live state.

## 8. Cycle acceptance

The nullable helper, all nine call sites, seven ignored results, two checked results, affected Owner routes, test coverage gap and common remediation are mapped. RE-354 is expanded rather than duplicated. A technically credible resolution path, alternative, dependencies, security/data implications, approval status and measurable verification criteria are recorded.

**Tests and operations:** source/test inspection only. No tests run; no routes invoked; no backup created, verified, deleted or restored; no financial operation; no Supabase/database request; no source, test, permission, project or production state changed.

**Accepted cycle records after this entry:** 159 / 500.

**Next cycle:** Cycle 217 — read-only audit of the existing `createBackupBundle()` publication and retention sequence against the no-pruning requirement, including whether a failed manifest publication can leave an orphan archive and whether current pre-operation callers can mistake a manifest-only result for a verified backup. Do not create, delete, prune, restore or modify backups.
