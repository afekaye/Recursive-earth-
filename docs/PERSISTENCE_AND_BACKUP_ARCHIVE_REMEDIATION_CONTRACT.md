# Persistence Commit and Backup Archive Boundary Remediation Contract

**Status:** Isolated design and acceptance contract only — not production implementation.  
**Baseline reviewed:** PR #124 head `e8809a30dca2cffd4d4e2eee88bb8663aa069fac`; PR #120 head `63b62ad7d3e38bca7d2fcd032d53d9fe5d8d2d20`; base `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`.  
**Protected scope:** No SQL/Supabase schema or data, canonical roots, descendants, credentials, permissions, backups, or production files may be modified as part of this design.

## 1. Finding: persistence failure is not an operation result

### Evidence in PR #124

- `RecursiveEarthStore.persistToDisk()` returns `void`.
- It writes the primary state file and then the last-good file in separate operations. A failure in the second write can leave the two files at different generations.
- The catch block records `lastPersistError` and a local audit entry, but does not propagate failure to callers.
- Owner credential claim mutates the Owner password hash and `owner_claimed`, calls `recordAudit()`, calls `persistToDisk()`, starts a Supabase profile sync, and returns `ok: true` without checking a durable commit result.
- `recordAudit()` mutates the live audit list, calls `persistToDisk()`, then starts remote audit synchronization without checking persistence.
- Supabase hydration assigns `mergeOut.nextState` to live state and rebuilds descendant seals before persistence; it then continues remote write-back without checking persistence.
- Startup recovery/initialization call sites at approximately lines 2450, 2515, 2564 and 2569 also call persistence without a result contract.
- The exact PR #124 source contains 71 textual `this.persistToDisk(...)` call sites. This is a caller inventory starting point, not a claim that all 71 are independently exploitable.

### Required design

1. Replace the void persistence contract with a discriminated result, for example:
   - `committed`: candidate generation, primary durable receipt, last-good/previous-generation receipt, and verification details.
   - `not_committed`: stage, error class, whether any candidate bytes were written, and recovery-required state.
   - `indeterminate`: commit may have crossed the durable boundary but could not be verified; force recovery/read-only mode until reconciliation.
2. Do not treat a successful write syscall as proof of a complete transaction. Define and test the actual durability boundary, including file and containing-directory flush semantics supported by the target platform.
3. Prefer immutable, versioned state generations plus a small atomic commit pointer/manifest (or an equivalently journaled protocol). Preserve the previous verified generation until the new generation is fully written, flushed, verified and committed. Do not assume two independent renames form one atomic transaction.
4. Build mutations against a candidate copy. Do not publish candidate state to `this.state`, rebuild authoritative seals, or expose success until its commit result is `committed`. On failure retain the prior committed in-memory generation and mark the store recovery-required.
5. A pre-operation backup is necessary but not sufficient. Before a destructive/high-impact operation proceeds, verify the newly created backup from its persisted manifest and archive bytes, including identity, checksums, structural validation and restorability. A returned manifest object alone is not a verified receipt.
6. Audit persistence must avoid recursion. Stage the operation audit record in the same candidate transaction; do not call a side-effecting audit helper that independently commits or syncs before the operation transaction commits.
7. Gate remote effects behind the local commit: no Supabase profile/policy/sector/descendant/audit write, queue acknowledgement, or success response until the required local commit has a verified receipt. Remote failures after local commit must be represented as a separate retryable outbox state, not as a rollback of the committed local operation.
8. Startup recovery must distinguish `recovered-and-committed`, `recovered-but-not-committed`, `recovery-unavailable`, and `fresh-state-committed`. Only a verified committed state may enter normal writable mode. A missing primary must not silently permit a fresh state if recovery or its commit failed.
9. API routes must map persistence-unavailable/indeterminate outcomes to a structured retryable 503 response and must never return success for an uncommitted mutation. Owner authentication/claim remains unavailable or read-only if its credential commit is not verified.

## 2. Required persistence caller matrix

Before implementation, enumerate every persistence call site and record:

| Caller class | Required transaction behavior | Required external-effect rule |
|---|---|---|
| Owner claim / credential lifecycle | Candidate credential state; verified commit before success | No profile sync or session issuance before commit |
| User, role, policy, sector, RECOIN and creation governance | Candidate state plus audit in one commit | No success response or downstream action before commit |
| Audit/security incident | Durable append/retention transaction with explicit result | No remote audit sync before local commit |
| Supabase hydration | Merge into isolated candidate; validate; commit; then publish state | No remote write-back before commit |
| Ordinary local mutations | Candidate commit and explicit failure propagation | No dependent work before commit |
| Startup migration/repair | Validate migrated candidate and commit before serving writes | No background sync until committed |
| Backup failure/audit path | Preserve existing committed state; record failure safely | Never initiate remote side effects because backup failed |
| Restore/rollback | Verify source and candidate, commit as a distinct generation | Never publish candidate or report success before verified commit |

For each call site capture: method name, state mutation timing, return type, audit behavior, remote effects, caller response, failure rollback behavior, and tests. Grouping is permitted only when the same call path and invariants are demonstrated.

## 3. Persistence fault-injection acceptance suite

The test seam must inject failures at each boundary without touching real user data:

- pre-operation backup creation failure;
- backup manifest/archive written but verification fails;
- candidate serialization failure;
- generation file open/write/flush failure;
- primary commit-pointer write/rename/flush failure;
- last-good/previous-generation retention failure;
- process restart after each simulated crash point;
- audit staging failure;
- remote sync attempted before local commit (must be suppressed);
- remote sync failure after local commit (must remain retryable without duplicate mutation);
- Supabase merge validation failure;
- Supabase merge commit failure (prior in-memory state and seals remain unchanged);
- Owner claim persistence failure (no claimed flag, usable credential, session, profile sync or success response);
- recovery from corrupt primary, missing primary, valid backup, invalid backup and multiple candidate generations.

**Acceptance criteria:** every injected pre-commit failure leaves the prior committed generation recoverable; no uncommitted candidate becomes authoritative; no remote side effect occurs before commit; restart chooses only a fully verified committed generation; success responses correspond to a verified commit receipt; audit and retry behavior is idempotent.

## 4. Finding: backup archive input allocation and verification/restore race

### Evidence in PR #120

- The output decompressor has a 128 MiB plaintext ceiling.
- `verifyBackupRestorability()` still calls `fs.readFileSync(archivePath)` before bounded decompression.
- `readVerifiedBackupState()` performs a separate verification pass, then reopens and reads the archive again. Hash checks on the second read are useful, but they do not prove the bytes restored are the same open file object inspected during verification if the path is replaced between operations.
- `archiveDisplacedCheckpointRecords()` also reads the archive fully before decompression.
- Current tests prove a lowered decompressed-output cap and normal archive round-trip; they do not prove oversized compressed-input rejection before allocation, sparse-file handling, one-open identity, or replacement-race resistance.

### Required design

1. Establish a maximum compressed archive size from measured legitimate backup sizes and an explicit operational headroom policy. Do not guess a production limit. Record the chosen limit, expected largest legitimate backup, memory budget and compatibility implications.
2. Open the archive once. Use the opened descriptor's metadata (`fstat`) to require a regular file and reject an over-limit size before allocating or reading the full content. Avoid relying on a prior `existsSync/stat(path)` check.
3. Prefer bounded streaming: hash the exact compressed byte stream while passing it through a decompressor with a hard plaintext ceiling and a parser/validator with bounded input. Enforce both compressed and decompressed limits.
4. Use the same opened object and verified stream for checksum validation and restore. Do not verify by path and then reopen by path. Where supported, use no-follow/open flags and verify file identity/type from the descriptor; document platform-specific limitations.
5. Apply the same shared reader to backup verification, state restoration, displaced-checkpoint archive inspection and any other archive consumer. Avoid parallel code paths with different safety ceilings.
6. Treat manifest identity, expected archive filename, archive digest, plaintext digest, schema and state invariants as one verification result tied to the exact bytes consumed.
7. Fail closed with a structured invalid/oversized/changed-during-read result. Never silently fall back to a different path or a newer unverified file.

## 5. Archive fault-injection acceptance suite

- compressed file exactly at the configured limit;
- compressed file one byte above the limit;
- sparse file with logical size above the limit;
- regular file whose path is replaced after open;
- symlink or non-regular file where supported;
- file truncated or appended during read;
- manifest/archive mismatch;
- valid gzip with plaintext exactly at the output ceiling and one byte above;
- corrupt/truncated gzip;
- archive inspection and restore use the same bounded reader;
- process restart during streaming verification does not alter the source archive.

**Acceptance criteria:** oversized input is rejected before full allocation; memory use is bounded by documented limits; hash and decompression cover the same byte stream; replacement of the pathname cannot redirect an already-open reader; restore accepts only the exact verified bytes; all consumers enforce identical limits.

## 6. Implementation sequence and approval gates

1. Complete the persistence caller matrix from the exact current source and add deterministic fault-injection tests in an isolated branch.
2. Implement the transaction primitive behind a test-only seam; prove crash recovery and old-generation preservation before migrating callers.
3. Migrate the highest-risk callers first: Owner claim, audit, governance, Supabase hydration and startup recovery. Then migrate remaining callers in reviewed groups.
4. Implement the one-open bounded archive reader and route all archive consumers through it.
5. Run targeted tests, full repository tests, both TypeScript checks, production build, and restart/recovery tests on the exact final commit.
6. Perform independent review of the diff and test evidence. Keep PRs draft until Owner review and approval.

No production rollout, merge, database change, backup rewrite/pruning, credential or permission change, canonical-root/descendant change, external sync activation or deployment is authorized by this document.

## 7. Current disposition

- **PR #124:** pre-operation backup gates are useful and tested, but the persistence commit contract, complete caller matrix, recovery gating and side-effect ordering remain open.
- **PR #120:** output decompression limit is useful, but compressed-input allocation and same-open-object verification remain open.
- **Cycle/ledger:** this document does not create a new numbered cycle or RE issue ID and does not change the canonical 500-cycle acceptance count.


## 8. Source-derived persistence caller inventory (PR #124 exact head)

The following is a mechanical first-pass grouping of the 71 direct `this.persistToDisk(...)` calls in `server/store.ts` at `e8809a30dca2cffd4d4e2eee88bb8663aa069fac`. Counts are direct call statements grouped by their enclosing method; they are not a count of unique vulnerabilities. Each group still requires review of the complete method, its callers and side effects.

| Enclosing method | Direct calls | Initial review priority |
|---|---:|---|
| `createPreOperationBackup` | 1 | High: failure-audit persistence must not recurse or conceal backup failure |
| `loadFromDisk` | 4 | Critical: recovery, migration and fresh-state startup must not serve uncommitted state |
| `claimOwnerPassword` | 1 | Critical: Owner claim and profile sync require verified commit |
| `revokeSession` | 1 | High: session revocation must not report durable success on failed write |
| `createLoveUser` | 1 | High: account creation and downstream notifications/sync |
| `updateUserGovernance` | 1 | Critical: Owner-controlled role/permission changes |
| `updatePolicies` | 1 | Critical: policy changes and integrations |
| `createSector` | 1 | High: sector registry mutation |
| `updateSector` | 1 | High: sector lifecycle/governance |
| `createDescendant` | 1 | Critical: protected descendant lineage and registry integrity |
| `evolveDescendantVersion` | 1 | High: version lineage and release state |
| `addReverseEngineeringCase` | 1 | High: clearance/case records |
| `addQuantumExperiment` | 1 | Medium: experiment record durability |
| `addAfekayeSession` | 1 | High: owner-only session record |
| `updateDescendantPolicy` | 1 | Critical: descendant permissions/policy |
| `registerConnectionChannel` | 1 | High: integration registry |
| `updateConnectionChannelStatus` | 1 | High: integration activation/deactivation |
| `invokeGovernedChannelProbe` | 8 | Critical: repeated persistence points around governed external probes; inspect each branch and network ordering |
| `updateDesktopPreferences` | 1 | Medium: user preference durability |
| `resolveHydrationConflict` | 1 | High: reconciliation and conflict-resolution integrity |
| `recordAudit` | 1 | Critical: audit append plus remote audit sync ordering |
| `hydrateAndSyncSupabase` | 1 | Critical: publish candidate state and remote write-back only after verified commit |
| `updateAntiRePolicy` | 1 | Critical: security policy changes |
| `getActiveActorIsolation` | 1 | High: method name suggests read path; verify why it persists and whether access mutates state |
| `clearActorIsolation` | 1 | Critical: security isolation release |
| `recordSecurityIncident` | 1 | High: incident evidence must be durably recorded |
| `grantIpException` | 1 | Critical: network access exception |
| `revokeIpException` | 1 | Critical: network access revocation |
| `updateEcosystemConfig` | 1 | High: ecosystem configuration |
| `runNegativeSandboxSimulation` | 1 | Medium: simulation result durability |
| `createBalanceComparison` | 1 | Medium: comparison record durability |
| `createEcosystemCheckpoint` | 1 | High: checkpoint metadata and state identity |
| `restoreEcosystemCheckpoint` | 1 | Critical: restore candidate must be verified before publish |
| `updateRecoinPolicy` | 1 | Critical: financial policy integrity; no issuance/transfer authorization implied |
| `awardVerifiedRecoin` | 1 | Critical: financial ledger mutation and idempotency |
| `awardLoginCoin` | 1 | Critical: financial reward and replay protection |
| `addWillSession` | 1 | Medium: session record |
| `createGameModule` | 1 | Medium: module registry |
| `recordGamePlay` | 1 | Medium: gameplay event durability |
| `updateGameModuleGovernance` | 1 | High: module governance |
| `registerOsProfile` | 1 | High: OS profile registry |
| `updateOsProfileStatus` | 1 | High: OS profile lifecycle |
| `createSocialCommunity` | 1 | Medium: community registry |
| `postSocialMessage` | 1 | High: user content and moderation/sync ordering |
| `moderateSocialMessage` | 1 | High: moderation decision durability |
| `declareLaunchStatus` | 1 | Critical: release/launch state |
| `createSponsorshipRequest` | 1 | Medium: sponsorship workflow record |
| `updateSponsorshipStatus` | 1 | High: sponsorship decision and downstream effects |
| `updateCreationLifecycle` | 1 | Critical: creation lifecycle and irreversible-looking state transitions |
| `reconcileOfflineMutations` | 1 | Critical: replay/idempotency and acknowledgement ordering |
| `createUcreRecord` | 1 | High: creation registry record |
| `executeNegativeChallenge` | 1 | High: governed challenge execution and result |
| `submitLoveContribution` | 1 | High: contribution record and possible downstream accounting |
| `registerValueAsset` | 1 | High: asset registry |
| `transferRecoin` | 1 | Critical: transfer atomicity, ledger and idempotency |
| `createAtomicProject` | 1 | Medium: project registry |
| `advanceAtomicLifecycle` | 1 | High: lifecycle transition |
| `recordReinvestment` | 1 | Critical: financial/accounting record |
| `registerOwnerPasskeyMeta` | 1 | Critical: authentication metadata |
| `removeOwnerPasskeyMeta` | 1 | Critical: authentication metadata removal |
| `confirmEncryptedBackupRestore` | 1 | Critical: restore confirmation and commit gating |

**Inventory caveats and required next pass**

- The 71 count is source-derived and reconciles to the enclosing-method counts above (including eight calls in `invokeGovernedChannelProbe` and four in `loadFromDisk`).
- This grouping does not prove that every listed method has a persistence bug. It identifies the full direct-call review surface.
- The next pass must inspect each method's mutation point, return type, all return branches, audit staging, awaited and fire-and-forget remote effects, queue acknowledgements, route response mapping and recovery behavior.
- Indirect persistence through helpers (for example, methods that call `recordAudit()`) is not represented by this direct-call count and must be separately mapped to avoid double-counting.
- Prioritize Owner/authentication, permissions, descendants, financial/RECOIN, offline replay, restore/recovery and all network-connected paths before ordinary preference or simulation records.

## 9. Source-derived archive read inventory (PR #120 exact head)

The reviewed `server/backupManager.ts` has four relevant full-file read sites in the archive-processing area:

| Approx. source line | Consumer | Risk / required action |
|---:|---|---|
| 475 | `verifyBackupRestorability` | Full compressed archive is allocated before the plaintext output cap; replace with the shared bounded descriptor reader |
| 693 | `readVerifiedBackupState` | Restore reads archive separately after verification; consume one verified stream/open file object |
| 1792 | `archiveDisplacedCheckpointRecords` | Full read before bounded decompression; use the same shared reader and limits |
| 377 | Manifest directory entry read | This reads a manifest JSON file rather than a gzip archive; still add a small manifest byte ceiling and regular-file/symlink policy, but do not misclassify it as a compressed archive read |

This inventory is limited to the fetched PR #120 file and the listed patterns. Before implementation, search the complete repository for every backup/archive gzip consumer and confirm no additional paths bypass the shared reader.


## 10. Focused high-risk method review

A focused read of the complete enclosing method boundaries at the same PR #124 source head confirms the following priority details. These are method-level observations, not claims about every downstream route.

### Owner claim — `claimOwnerPassword`

- Mutates the live Owner password hash and `owner_claimed` flag.
- Calls `recordAudit`, then calls `persistToDisk` again.
- Starts `syncProfileToSupabase` fire-and-forget and returns `ok: true`.
- Neither the direct persist call nor the audit helper exposes a verified durable commit result.
- **Remedy:** one candidate transaction containing credential and audit changes; commit and verify; only then publish state, issue a session/response and enqueue profile sync. Persistence failure must leave the prior claim state authoritative.

### Audit — `recordAudit`

- Mutates the live audit array and enforces retention before calling persistence.
- Starts `syncAuditLogToSupabase` fire-and-forget regardless of persistence result.
- **Remedy:** stage audit in the same transaction as the triggering operation, or use a separately committed audit transaction with explicit failure semantics. Remote audit delivery must be queued only after local commit.

### Supabase hydration — `hydrateAndSyncSupabase`

- Creates a pre-sync backup and aborts if backup creation returns null.
- When a remote snapshot exists, calls `mergeHydratedStateSafely(this.state, remote)`, assigns the result to `this.state`, clears/rebuilds descendant seals, and only then calls `persistToDisk()`.
- Continues with remote write-back after that call without checking a commit result.
- **Remedy:** merge into a detached candidate, validate and commit it; only then publish state/seals and begin outbound synchronization. If commit is failed or indeterminate, retain the old state and enter recovery-required mode.

### Offline reconciliation — `reconcileOfflineMutations`

- This path has a partial safeguard absent from many other callers: it snapshots state before descendant create/evolve operations, persists after adding the processed transaction ID, and checks `lastPersistError`; on error it restores the in-memory snapshot and rebuilds seals.
- The current approach still depends on a mutable side-channel error field and per-branch rollback. It does not establish a general transaction result for all possible batch mutations or process-crash boundaries.
- **Remedy:** preserve the existing idempotency behavior but move batch candidate state, revision changes and processed transaction receipts into a single verified commit. Return per-mutation `applied` only after commit; leave failed/uncommitted mutations retryable.

### RECOIN transfer — `transferRecoin`

- Mutates source and destination wallet balances and appends a ledger record before calling `recordAudit`.
- `recordAudit` itself attempts persistence and remote audit sync; the transfer then calls `persistToDisk()` again and returns `ok: true` without checking a structured result.
- **Remedy:** ledger debit, credit, transfer event and audit record must be one atomic idempotent candidate transaction. Do not report success or permit downstream effects until the transaction receipt is verified. This finding is about durability/atomicity, not authorization to activate transfers or change RECOIN policy.

### Checkpoint restore — `restoreEcosystemCheckpoint`

- The method contains lineage/conflict checks and requires a pre-operation backup before proceeding.
- It also calls audit helpers on refusal/force-denial paths, which means audit persistence behavior is part of the restore operation's observable outcome.
- **Remedy:** retain all lineage protections and explicit Owner confirmation. Build the complete restored candidate without mutating live state; commit it as a distinct verified generation; preserve the pre-restore state and all displaced records. A failed commit must not publish the candidate or return success.

### Encrypted backup restore — `confirmEncryptedBackupRestore`

- This method has a more developed staged restore protocol: it snapshots in-memory state and exact primary/last-good bytes, validates the staged payload, writes the candidate primary, independently checks its digest and structural counts, and only then promotes last-good and in-memory state.
- It still uses the void `persistToDisk` method plus the mutable `lastPersistError` field, and its rollback/exception paths require full fault-injection validation. It also emits remote audit synchronization through audit helpers; remote effects must be reconciled with the final restore commit outcome.
- **Remedy:** retain the staged restore's independent verification and byte-preservation protections, but express each phase through an explicit commit state machine with crash-recovery tests. Do not replace this path with a simpler unverified write.

**Priority ordering for the first implementation slice:** Owner claim and authentication; `recordAudit`/audit outbox; Supabase hydration; RECOIN transfer and all financial ledger writers; checkpoint/encrypted restore; offline reconciliation; governance/security policy; remaining ordinary mutations. Existing authorization and lineage checks must remain intact.
