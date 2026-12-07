# Recursive Earth — Persistence Call-Site Risk Classification and Staged Migration

**Cycle:** 65  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only classification and implementation proposal. No source code changed.

## 1. Inventory summary

A fresh scan of current-main `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3` found:
- 70 `this.persistToDisk(` call occurrences;
- 60 distinct containing methods;
- 2 important explicit caller-side checks: `reconcileOfflineMutations()` and `confirmEncryptedBackupRestore()`;
- many other mutation methods return or complete without receiving a durable success/failure outcome.

The count includes multiple persistence points within `loadFromDisk()` and `invokeGovernedChannelProbe()`; counts are call occurrences, not method counts.

## 2. Risk classification

### Tier 0 — security, Owner authority, financial state and recovery
Convert first; no success response until durable commit is confirmed:
- `claimOwnerPassword`, `revokeSession`, `createLoveUser`, `updateUserGovernance`, `updatePolicies`;
- `updateDescendantPolicy`, `registerConnectionChannel`, `updateConnectionChannelStatus`, `invokeGovernedChannelProbe`;
- `resolveHydrationConflict`, `hydrateAndSyncSupabase`, `updateAntiRePolicy`, `clearActorIsolation`, `recordSecurityIncident`, `grantIpException`, `revokeIpException`;
- `updateRecoinPolicy`, `awardVerifiedRecoin`, `awardLoginCoin`, `runNegativeSandboxSimulation`, `createBalanceComparison`, `submitLoveContribution`, `registerValueAsset`, `transferRecoin`, `executeNegativeChallenge`;
- `createEcosystemCheckpoint`, `restoreEcosystemCheckpoint`, `reconcileOfflineMutations`, `registerOwnerPasskeyMeta`, `removeOwnerPasskeyMeta`, `confirmEncryptedBackupRestore`;
- `loadFromDisk` startup migration/recovery commit paths.

### Tier 1 — core application, lineage, sector and user-visible state
Convert after Tier 0, retaining the same commit contract:
- `createSector`, `updateSector`, `createDescendant`, `evolveDescendantVersion`;
- `addReverseEngineeringCase`, `addQuantumExperiment`, `addAfekayeSession`, `addWillSession`;
- `updateDesktopPreferences`, `updateEcosystemConfig`;
- `createGameModule`, `recordGamePlay`, `updateGameModuleGovernance`;
- `registerOsProfile`, `updateOsProfileStatus`;
- `createSocialCommunity`, `postSocialMessage`, `moderateSocialMessage`;
- `declareLaunchStatus`, `createSponsorshipRequest`, `updateSponsorshipStatus`;
- `updateCreationLifecycle`, `createUcreRecord`;
- `createAtomicProject`, `advanceAtomicLifecycle`, `recordReinvestment`.

### Tier 2 — supporting telemetry and audit projections
These still need explicit failure semantics, but may use a durable outbox/buffer with clearly reported pending state:
- `recordAudit` (audit evidence itself must not be silently dropped; archival failure needs a visible degraded state);
- `getActiveActorIsolation` (expiry mutation must not be treated as persisted unless commit succeeds).

### Note on overlapping classification
Some Tier 1 methods can trigger RECOIN rewards or Owner/security decisions; those sub-operations inherit Tier 0 requirements. A method's tier is determined by the most critical state it mutates, not its UI label.

## 3. Staged migration proposal

1. Add a strict `persistCandidateState(candidate)` API returning a discriminated result: committed, committed_degraded, or not_committed. Include commit version/hash and error classification.
2. Keep the existing `persistToDisk()` only as a deprecated compatibility adapter during migration; add static checks preventing new calls.
3. Build a candidate-state transaction wrapper with safe rollback and no stale last-good overwrite.
4. Convert Tier 0 methods and their API routes first; ensure server responses distinguish committed, pending_reconciliation and failed.
5. Convert Tier 1 methods; add post-commit outbox for Supabase sync.
6. Convert Tier 2 audit/telemetry projections with bounded queues and explicit dropped/pending counters.
7. Remove the legacy void method only when all 60 methods and 70 call sites are accounted for and tests prove no caller ignores commit outcome.

## 4. Test matrix

- Unit: typed outcomes, candidate validation, rollback, idempotency and commit receipts.
- Failure injection: primary write, rename, file fsync, directory fsync, last-good write, read-back, corruption-blocked state, disk full, process crash.
- Security: session revocation, Owner permission change, channel revocation and actor isolation must survive restart before success is shown.
- Financial: RECOIN issuance, login reward, transfer, LOVE/ULVEES and BALANCE rewards reconcile to immutable journal.
- Sync: remote Supabase sync occurs only after local durable commit; retries are idempotent.
- Exhaustiveness: a static AST/grep-based test enumerates every persistence call and fails if a mutation caller does not handle the result.

## 5. Approval and next action

**Approval:** this is a classification and proposal only. Production refactor, state format changes, remote sync semantics and deployment require explicit Owner approval.

**Exact next action:** design the typed persistence result and candidate-state wrapper in an isolated proof of concept, including the semantics of primary success with last-good failure. Do not change main.
