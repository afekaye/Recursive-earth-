# Real-Store Persistence Fault-Injection Plan

**Status:** design-only, isolated from production.  
**Source baseline reviewed:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`.  
**Reviewed source blob:** `server/store.ts` blob `030aee399229c5a0a5975eac80343fec101173f3`.  
**Related work:** PR #124 (persistence hardening), PR #146 (remediation contract), PR #147 (synthetic protocol and outbox models).

## 1. Purpose and limits

The synthetic models in PR #147 establish useful protocol invariants, but they do not execute `RecursiveEarthStore`, its filesystem writes, backup creation, or Supabase effects. This plan defines the next safe verification layer: instantiate the real store against isolated temporary paths, inject deterministic failures through narrow test-only adapters, and assert that real methods do not report success or publish side effects after failed persistence.

This document does not implement or authorize production changes. No live state, database, backup, canonical root, descendant, Owner credential, RECOIN balance, or external integration is to be touched by these tests.

## 2. Source observations confirmed on the reviewed main revision

### 2.1 Existing test isolation seam

`RecursiveEarthStore` already accepts constructor options `{ dataFile?, backupRoot? }`. The constructor resolves these paths, derives the last-good path, loads state from disk, rebuilds descendant seals, and cleans abandoned staging directories. This provides a practical basis for temporary-directory tests, but does not by itself provide deterministic failure injection.

### 2.2 Persistence contract is currently implicit

`persistToDisk(targetState, options)` returns `void`. It serializes the target, atomically writes the primary file, then writes the last-good file unless skipped. It updates `lastPersistAt` and clears `lastPersistError` after both writes. Its catch path records an error and emits a non-persisted audit event, but does not propagate a structured commit result to callers.

The primary and last-good writes are separate operations. A failure during the second write can leave the primary and last-good generations divergent. A caught failure is observable only through mutable internal status, not through the method's return contract.

### 2.3 Owner claim ordering

`claimOwnerPassword`:
1. Validates environment passcode policy, unclaimed state, configured claim secret, timing-safe secret equality, Owner email, password length, and Owner profile.
2. Calls `createPreOperationBackup` but does not check its nullable result.
3. Mutates the live Owner profile password hash and `owner_claimed`.
4. Calls `recordAudit`.
5. Calls `persistToDisk` again.
6. Starts `syncProfileToSupabase` without awaiting it.
7. Returns `{ ok: true }`.

`recordAudit` itself mutates the live audit array, calls `persistToDisk`, starts `syncAuditLogToSupabase` without awaiting it, and returns the event. Thus Owner claim and audit currently have nested persistence and external-effect paths. A correct fix must preserve all claim validation and security behavior while making the Owner credential and its audit event one durable transaction.

### 2.4 Backup helper has its own side effects

`createPreOperationBackup` writes a backup bundle, then calls `recordAudit` to record backup creation. If backup creation throws, it calls `recordAudit` for the failure and returns `null`. Because audit recording itself persists and may sync remotely, this helper is not a side-effect-free boolean gate. Tests must distinguish backup artifact creation, backup audit persistence, and the protected operation's commit.

Callers that require a pre-operation backup must stop before mutating protected state when the backup result is null or unverified. The failure audit must not accidentally imply that the protected operation proceeded.

### 2.5 Supabase hydration ordering

`hydrateAndSyncSupabase` probes status and fetches a remote snapshot. When a snapshot exists, it calls `createPreOperationBackup` but does not check the result, computes `mergeHydratedStateSafely`, assigns the merged candidate directly to `this.state`, rebuilds descendant seals, appends conflict audit entries, and calls `persistToDisk`. It then iterates through local users, policies, sectors, descendants, cases, experiments, sessions, and audit logs for outbound Supabase synchronization.

The key invariant for a future fix: merge into detached candidate state; verify the pre-operation backup; durably commit the candidate; publish the candidate and rebuild seals only after commit; only then schedule outbound remote synchronization. On failed or indeterminate commit, retain the previous in-memory state and suppress all dependent outbound writes.

### 2.6 RECOIN transfer ordering

`transferRecoin` validates access, amount, destination, wallet type, frozen status, and transferable earned balance. It calls `ensureWallet`, mutates source and destination balances, appends a transfer ledger entry, calls `recordAudit`, calls `persistToDisk` again, and returns success.

The existing restrictions on peer-to-peer transfers, Owner-only destinations, frozen wallets, and earned-vs-generosity balances must remain unchanged. The durability fix must make debit, credit, transfer ledger entry, and audit record one atomic, idempotent state transaction. These tests must use synthetic wallet fixtures only; they must not issue or transfer real RECOIN.

## 3. Required test-only adapter design

The existing constructor path options should remain supported without behavior changes. If deterministic injection cannot be achieved cleanly with temporary directories alone, introduce a narrowly scoped internal dependency bundle for tests only:

- **Filesystem persistence adapter:** atomic-write, read, rename/replace, flush/sync and existence operations used by the store. Production defaults must call the current implementations. Tests may fail a selected operation by path and ordinal call.
- **Backup adapter:** create and verify backup bundles; allow a deterministic backup failure or corrupted receipt result without touching the user's backup directory.
- **Remote-effect adapter:** profile/audit/policy/sector/descendant and other Supabase sync functions. Production defaults call the existing functions. Tests record calls and can reject or pause them.
- **Clock/ID seam only if required:** deterministic timestamps and IDs for assertions; production defaults remain cryptographically/randomly generated as today.

Guardrails:
- Do not expose adapter selection through HTTP routes, client payloads, environment variables, normal Owner settings, or runtime feature flags.
- Keep test adapter types internal to server test modules or a clearly test-only factory. Do not permit caller-controlled filesystem paths, backup destinations, remote functions, or identities.
- Tests must assert that production defaults are used when no test adapter is supplied.
- No adapter may bypass Owner authorization or alter policy decisions.
- Avoid broad refactors to the persistence implementation before baseline fault tests exist.

## 4. Real-store test matrix

### A. Owner claim

| Injected condition | Required observable result |
|---|---|
| Pre-operation backup creation fails | Claim is denied; Owner hash and claimed flag unchanged; no profile sync |
| Backup artifact succeeds but backup receipt/verification fails | Claim denied; state unchanged; no profile sync |
| Primary state write fails | Claim not successful; prior state remains authoritative; no profile sync |
| Last-good write fails after primary write | Explicit not-committed or indeterminate result; no success response; no profile sync; restart enters defined recovery path |
| Audit staging/commit fails | Owner credential and claim flag do not partially commit |
| Process restart after a confirmed commit | Owner claim and matching audit event both present exactly once |
| Retry after uncertain outcome | Idempotent claim handling; never create duplicate claim audit or silently overwrite credentials |

### B. Audit and outbox

- Failed local audit commit must not trigger remote audit sync.
- Successful local commit must durably enqueue remote audit delivery.
- Simulate remote acceptance followed by acknowledgement failure; retry uses the same stable event ID/idempotency key.
- Repeated retry must not duplicate receiver-side event.
- Audit retention/archive failure must preserve the original audit history and report a blocked operation where policy requires archival.

### C. Supabase hydration

- Pre-sync backup failure leaves local state, seals, and remote rows untouched.
- Merge validation failure leaves local state and seals untouched.
- Primary or last-good commit failure leaves the previous in-memory state authoritative.
- No outbound profile/policy/sector/descendant/case/experiment/session/audit calls occur before verified local commit.
- Successful merge publishes state and rebuilt seals only after durable commit.
- Restart after success restores the exact committed merge; restart after failure restores the previous committed state.

### D. RECOIN transfer (synthetic fixtures only)

- All existing permission, destination, freeze, and balance restrictions remain unchanged.
- Inject failure at each persistence stage; source debit, destination credit, ledger entry, and audit entry must either all commit or none commit.
- Retry with the same transaction idempotency key must not debit or credit twice.
- No real wallets, balances, transfers, issuance, or Supabase data are used.


### E. Session revocation and security-sensitive authorization mutations

- Successful SID revocation survives a fresh RecursiveEarthStore instance and rejects the same signed token when the stable signing secret is unchanged.
- Inject revocation persistence failure before any bytes are written; the logout handler must not return success, the SID must remain denied in the current process, and the failure must be explicit.
- Inject failure between primary and last-good writes and at commit-pointer/flush verification; no success-shaped logout response is allowed.
- Verify the project archive cookie/bearer authentication path and normal requireAuth path both consult the same durable revocation authority.
- Demonstrate the residual limitation explicitly: if the only durable revocation write fails and the process then terminates, a process-local deny overlay is lost. The production design must use an independent durable revocation authority or a separately verified global invalidation/recovery procedure; do not claim cross-restart revocation from an uncommitted tombstone.
- Password reset/change with an active token must advance a durable per-user auth generation or revoke all active sessions according to the approved policy. A failed credential commit must not publish the new credential, invalidate only some sessions, or sync a profile remotely.
- Owner user provisioning and sector access-policy changes, POSITIVE/NEGATIVE face isolation or pause, destructive-sandbox/autonomous-experiment restrictions, role suspension, permission removal, descendant access/export/share policy changes, GAME-SECTOR module pause/lock, creation-registry pause/retire/restore/quarantine, IP-exception revocation, connection-channel revocation/block/suspension, governed-channel usage counter increments, OS-profile revocation, Anti-RE policy tightening, RECOIN policy tightening/disablement, and actor-isolation changes must not report success until required backup receipts, candidate state, derived seals where applicable, and audit/outbox data are committed.
- For each injected failure, assert no dependent profile/policy/audit/descendant remote call occurs before the local commit; test the exact HTTP response and fresh-store restart behavior. Include POST /api/owner/users, PATCH /api/owner/sectors/:id, PATCH /api/owner/ecosystems/:face, PATCH /api/descendants/:id/policy, Owner GAME-SECTOR module governance, creation-registry lifecycle actions, RECOIN policy updates and successful governed-channel probes. Inject pre-operation backup failure separately from state-commit failure; prove usage counters do not reset or double-count across restart/retry.
- Use synthetic users, random synthetic SIDs and isolated temporary directories only. Never use real Owner credentials, live bearer tokens, production IP exceptions, live connection channels, production OS profiles, or real Supabase rows.


### F. RECOIN, value registry and LOVE contribution transactions (synthetic only)

- Award and login reward: fail primary and last-good writes independently; assert wallet balance, ledger, login-session dedupe, cooldown and audit are all-or-none. A method must not return an effective awarded amount when commit is not verified.
- Transfer: assert source debit, destination credit, transfer ledger entry, audit and idempotency receipt commit as one transaction; inject failure at each write boundary and restart a fresh store.
- Retry an ambiguous transfer result with the same synthetic transaction ID; assert no duplicate debit/credit/ledger event.
- LOVE contribution: inject failure in the nested reward and final contribution write. Assert no reward-only or contribution-only partial state; the linked wallet, RECOIN ledger, value registry, ULVEES exchange, LOVE contribution and audit are one committed unit.
- Keep peer-transfer, Owner authorization, frozen wallet, earned-vs-generosity, daily cap, anti-gaming and approval policies unchanged. Use synthetic fixtures only; never issue or transfer production RECOIN.

### G. Checkpoint restore and displaced-record archive

- Mandatory pre-restore backup failure means no state, seal, revision, wallet, UCRE or descendant mutation.
- On forced restore, inject displaced-archive creation failure and each subsequent state commit failure.
- If the displaced archive was durably written but the state commit fails, preserve it as a discoverable orphan with operation ID and reconciliation evidence; do not delete it automatically and do not report restore success.
- Inject primary/last-good split failure; a fresh store must select only a verified committed generation.
- Verify detached candidate state and descendant seals are published only after commit; ensure protected root/descendant fixtures are excluded from mutation.

### H. Offline reconciliation partial-batch and replay behavior

- Use two eligible synthetic mutations with the first commit succeeding and the second failing. Assert explicit per-item applied/error outcomes and no false all-batch success.
- Retry the batch: the first item is recognized as already committed; only the failed item is eligible to apply.
- Ensure each committed mutation and its processed transaction receipt are one durable transaction; no remote acknowledgement or applied result before commit.
- Assert final audit counts and summaries describe committed outcomes, not merely attempted result count.
- Test processed-receipt retention against configured maximum offline queue age and retry horizon; do not prune receipts until the horizon is proven safe.

### I. Encrypted restore, creation lifecycle and passkey metadata

- Encrypted restore: inject primary write, primary readback, last-good write, last-good readback, memory publication and rollback failures. Verify exact original bytes or recovery-required mode; no success-shaped result on uncertainty.
- Verify the promoted last-good file by independent readback and digest before success. Confirm failure audit is locally committed/outboxed before any remote audit delivery.
- Creation lifecycle: fail mandatory pre-operation backup and assert zero creation override, game module, OS profile or descendant-policy mutation.
- Owner passkey metadata registration/removal: inject persistence failure and assert no success result; removal must have a durable audit event. Confirm tests never use raw biometric material and metadata operations are not treated as WebAuthn enrollment.


### J. Composite aggregate workflows and RECOIN issuance

Use synthetic state and a single test transaction. Preserve all current Owner, policy, freeze, anti-gaming, dedupe and peer-transfer restrictions.

- `awardVerifiedRecoin`: fail the only candidate commit and assert no wallet credit, optional intelligence-pool credit or ledger entry becomes durable and no caller receives an awarded result.
- `awardLoginCoin`: test wallet credit, ledger entry, awarded-session idempotency marker, cooldown timestamp and audit event as one commit; restart and retry must not issue twice.
- `transferRecoin`: inject failure before commit and between current primary/last-good boundaries; source debit, destination credit, transfer ledger and audit must either all commit or none commit. Retry uses the same stable idempotency key.
- `submitLoveContribution`: fail at the aggregate boundary and assert no partial award without its value-registry, ULVEES and LOVE contribution records; success commits all records in one generation.
- `createAtomicProject`: fail after candidate construction and assert no orphan UCRE record, project or digital twin is published; success commits all linked records together.
- `restoreEcosystemCheckpoint`: inject state-commit failure after a forced displaced-record archive succeeds; retain prior published state, preserve the archive and mark it for reconciliation without auto-deleting it.
- `reconcileOfflineMutations`: test per-mutation primary/last-good failure, fresh-store restart, processed transaction receipts and final batch-audit failure; response must distinguish exactly which mutation receipts committed.
- Owner passkey metadata registration/removal: failure must not return success or alter the durable metadata list.
- Simulate more than 300 award entries and prove that an old dedupe key and same-day amount remain visible to the authoritative accounting/index even when a reader requests a bounded page. Test a 300-entry legacy window that would otherwise drop this evidence.
- Use only synthetic wallet IDs, synthetic actors, synthetic checkpoints and temporary directories. Do not enable issuance/transfers, access real balances or use real backups/credentials.


### K. Descendant, OS, game, social, UCRE and launch-governance callers

- Descendant create/evolve/policy: inject failure in nested RECOIN award, nested audit write, final state write and outbox enqueue. For offline `skipPersist` create/evolve, assert that nested awards do not write independently and no Supabase sync occurs before the outer mutation plus replay receipt commits. Assert descendant seals/revisions, UCRE and wallets remain consistent after restart.
- Descendant policy and OS/game governance: verify changed access/export policy, seal, OS profile status, game module status, plays count and sessions are committed with their audit/outbox event as one unit. A nested audit commit followed by final state failure must not yield success or a remote audit delivery for an uncommitted aggregate.
- Social community/message/moderation: inject persistence failures and assert no success-shaped result; moderation and community audit state must agree. Verify local message creation does not imply an external bridge send.
- UCRE/Atomic Earth: inject failure after UCRE construction but before project/twin commit; assert no orphan UCRE is published. Lifecycle advance must commit project, UCRE and twin telemetry together. Reinvestment and provenance/audit data must be committed atomically.
- Launch/sponsorship sunset: inject failure after sponsorship records are paused but before the complete launch-governance commit; assert the published state remains the previous generation and no remote audit event is delivered.
- Read-side UCRE initialization: call the list path against an empty synthetic registry and assert it does not silently mutate canonical state; if seeding is retained, it must be an explicit idempotent initialization transaction.
- Use synthetic IDs, actors, wallets, communities, modules, projects and temporary directories only. Do not modify real descendants, Owner policy, launch status, RECOIN balances or external bridge settings.

## 5. Crash and durability boundaries

Test separately:
1. Failure before any bytes are written.
2. Failure after a temporary generation is written but before its durable flush.
3. Failure after generation durability but before commit pointer update.
4. Failure while writing or flushing the commit pointer.
5. Crash after pointer durability but before in-memory publication.
6. Crash after local commit but before remote delivery.
7. Remote acceptance followed by lost acknowledgement.
8. Crash after acknowledgement is received but before its durable local record.

The real adapter must model the filesystem guarantees actually supported by the platform. An in-memory fake can validate ordering but cannot prove power-loss durability, directory-entry fsync semantics, hardware write-cache behavior, or cross-platform atomic replacement. Those require platform-specific integration tests and documented limitations.

## 6. Acceptance criteria

A real-store test slice is acceptable only when:
- All tests use isolated temporary directories and synthetic data.
- The previous committed state remains readable after every pre-commit failure.
- No public method reports success unless its required durable commit has been verified.
- No dependent remote effect occurs before local commit; committed remote work is durably queued.
- An indeterminate commit forces a recovery-required/read-only state until verified recovery.
- Owner claim, audit and RECOIN ledger invariants are preserved without weakening authorization.
- Tests cover primary/last-good split writes, backup failures, recovery, retries and restart.
- Existing repository tests, both TypeScript checks and production build pass on the exact tested commit.
- A reviewer inspects the diff and confirms that only test adapters and tests changed in the first integration slice.

## 7. Implementation sequence and approval gates

1. **Read-only baseline (safe):** add no production code; inspect the current constructor, write helpers, backup creation and remote sync imports. This document records the baseline observations above.
2. **Test harness (approval required before source edits):** implement temporary-directory fixtures and narrow internal adapters; add tests only.
3. **Owner claim + audit fix (separate approval required):** design and implement one candidate-state transaction with durable audit/outbox commit. Preserve claim-secret checks and existing Owner identity.
4. **Hydration fix (separate approval required):** candidate merge, verified commit, state publication and remote effect ordering.
5. **RECOIN transaction fix (separate approval required):** atomic synthetic-tested ledger transaction; no issuance/transfer activation.
6. **Archive reader hardening (separate approval required):** separate workstream; determine compressed-input ceiling from measured legitimate backups before selecting a limit.

Do not combine these stages into one large patch. Do not merge or deploy without explicit Owner authorization.

## 8. Resolution register updates

- **Persistence success can be falsely reported:** source-confirmed; concrete remedy and acceptance tests defined; production fix not implemented.
- **Owner claim can mutate and sync after failed persistence:** source-confirmed ordering risk; remediation test matrix defined; production fix not implemented.
- **Backup failure can be ignored by protected callers:** source-confirmed nullable backup result and ignored call results in reviewed methods; production fix not implemented.
- **Hydration can publish candidate state and perform remote writes without verified commit:** source-confirmed; remediation tests defined; production fix not implemented.
- **RECOIN transfer can split wallet/ledger/audit durability:** source-confirmed; synthetic-only test plan defined; production fix not implemented.
- **Outbox delivery crash windows:** protocol-level synthetic model exists in PR #147; real store integration remains outstanding.

No new RE issue ID or numbered cycle is assigned by this supplemental plan.

### L. Connection governance, security state, checkpoints and remaining callers

- Channel creation/update/revocation/probes: inject persistence failure after configuration changes, before and after usage-counter increment, and between audit and final state writes. Verify no allowed operation is acknowledged without commit; revocation/expiry remains fail-closed; usage counts and retry outcomes remain correct after restart. Include process restart for the in-memory RPM limiter.
- Security incident and IP exception paths: inject failures in incident persistence, temporary isolation application, isolation release, exception grant/revoke and Anti-RE/face policy update. Verify durable enforcement and audit agree; no failed revocation is treated as committed.
- Checkpoint creation and hydration-conflict resolution: fail after audit commit but before checkpoint/state commit. Verify no success-shaped response and no published seal/revision change; preserve displaced archives and conflict evidence.
- RECOIN policy update: fail pre-operation backup creation and assert zero policy mutation; fail final commit and assert no remote audit sync. Negative sandbox, BALANCE report and negative challenge: fail aggregate commit after nested reward construction and assert no orphan reward.
- Sponsorship create/status and WILL session / desktop preference writes: verify common commit result semantics and correct full-launch sunset enforcement.
- Read-side initialization: call each lazy default getter/list method with absent optional state; assert it is pure, or that an explicit versioned startup migration durably commits defaults before writable operation.
- Use isolated temporary directories and synthetic records only. Do not touch production channel grants, IP exceptions, security incidents, RECOIN policy, sponsorship records, checkpoints or Owner settings.
