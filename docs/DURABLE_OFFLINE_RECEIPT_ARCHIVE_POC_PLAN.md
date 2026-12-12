# Durable Offline Receipt Archive — Isolated POC Design

Status: design checkpoint only; not production integration.
Parent: PR #156, head `a5c571d0fa4ac76e54875fe5ef20cfe9b8d82db7`.
Scope: synthetic archive protocol and failure-injection qualification. No live store, queue, RECOIN ledger, database, Supabase, backup, permission, protected root, or descendant is modified.

## 0A. Current isolated prototype status — 2026-12-12

The test-only adapter has moved to manifest format version 2 and newline-delimited JSON (NDJSON) immutable receipt segments.

- Segment verification, historical lookup, backup export/restore copying, and compaction process stream chunks/records rather than materializing the complete receipt archive.
- A single receipt record is capped at 64 KiB; the manifest is capped at 64 KiB and at eight referenced segments.
- The adapter automatically streams compaction when the segment-reference threshold is reached. The old segment files remain untouched; only the newly published manifest determines the committed set.
- The LRU cache remains bounded by both entry count and bytes.
- Exact duplicate detection uses bounded-memory rescanning rather than a resident all-history ID map. This trades CPU time for memory: worst-case duplicate verification is quadratic in receipt count. A production design should use a qualified disk-backed index or another bounded-memory exact index.
- RAR-23 has a synthetic transaction-envelope test only. It is not evidence that the production store commits mutation, receipt, revision, and sync-outbox intent atomically.
- Restore imports use unique temporary segment files, digest readback, atomic rename, and directory sync before manifest publication. Failure-injection tests cover partial-copy interruption/retry, post-rename interruption/retry, manifestless first-restore recovery after both partial staging writes and final-segment rename, pre-manifest-rename failure, and lost acknowledgement after manifest rename. Missing-manifest recovery accepts only the writer lock, recognized restore temp files (discarded on retry), and digest-matching segments referenced by the verified backup; unrelated or conflicting files fail closed.
- A filesystem writer fence now uses atomic lock-directory creation to serialize mutations across independent archive instances and OS processes. It wraps append, compaction, and restore; nested compaction stays inside the existing lock.
- Lock ownership is token-checked on release. A held or abandoned lock times out fail-closed; automatic stale-lock reclamation is deliberately disabled because PID reuse and cross-platform process-liveness checks are not yet qualified. Recovery requires an operator to verify that no writer remains before manual lock cleanup.
- Tests now exercise independent archive instances and spawn a separate OS process to verify lock serialization. This does not yet qualify network filesystems, Android/Windows semantics, or crash recovery of lock ownership.

- Cache hits now run archive verification before returning; cached receipts are immutable snapshots and callers receive copies. Each cache is bound to the SHA-256 fingerprint of the manifest it was populated against, so a restore or manifest change observed by another archive instance invalidates stale cached receipts before lookup returns. Cache-miss lookup drains the matching segment to EOF before returning, so its digest check cannot be skipped by early consumer termination.
- Runtime schema checks reject null/non-object records, missing or unknown receipt fields, negative revisions, non-canonical timestamps, malformed manifest references, duplicate segment filenames, unsafe segment basenames, and malformed SHA-256 references. A duplicate-key-aware JSON scanner runs after JSON.parse grammar validation and before manifest/receipt acceptance; it compares decoded property names, so escaped-equivalent spellings are rejected with `duplicate_json_object_key` rather than silently accepting JSON.parse last-key-wins behavior.
- A shared writeAll primitive retries short writes with the correct file offset until the complete buffer is written, and rejects zero-progress or invalid byte counts. Streaming compaction and backup copying use it.
- Manifest and segment reads use no-follow regular-file opens with lstat/fstat identity checks. Reads consume bounded chunks from the same open file handle; backup source reads use the same path protection. This protects leaf files but does not yet qualify hostile replacement of the archive parent directory.

Verification history:
- Writer-fence baseline: commit `2a0716b55b90b0201316ddafdc749e3789898a67`, Actions run [#48966234503](https://github.com/afekaye/Recursive-earth-/actions/runs/48966234503): 248 tests passed, 0 failed, 0 skipped; all four CI jobs passed.
- Authenticated-anchor type validation: commit `3d5e7857ed37728c69cc40932b009790964ea1ae` passed TypeScript checks, but its first test run exposed seven failures in the anchor initializer. The helper was corrected to explicitly open, write, sync, and close the key file.
- Cache/schema/short-write hardening: commit `7ec3c28e428a1812b4799ed819ff3c4bc6380cee`, Actions run [#48966821772](https://github.com/afekaye/Recursive-earth-/actions/runs/48966821772): 264 tests passed, 0 failed, 0 skipped; all four CI jobs passed.
- The first no-follow stream implementation failed because the stream and FileHandle both attempted descriptor closure. It was replaced with bounded chunk reads directly from the same open FileHandle.
- Latest no-follow code verification: commit `2aef90cd5f866df53afa26ab24130361f0c143fe`, Actions run [#48967016251](https://github.com/afekaye/Recursive-earth-/actions/runs/48967016251): 265 tests passed, 0 failed, 0 skipped; all four CI jobs passed.
- Trust-anchor directory-flush correction: commit `934b13a35e6499e624cef92af4b5285f5bff7d9d`, Actions run [#48968369972](https://github.com/afekaye/Recursive-earth-/actions/runs/48968369972): 269 tests passed, 0 failed, 0 skipped; all four CI jobs passed. The immediately preceding run exposed accidental self-recursion in `flushDirectory`; the helper now opens, syncs, and closes the directory handle.
- Duplicate-key parser first run: Actions run [#48968479988](https://github.com/afekaye/Recursive-earth-/actions/runs/48968479988) exposed two test failures because the caller normalized the typed duplicate-key error to generic invalid JSON. The error propagation was corrected.
- Duplicate-key parser exact code verification: commit `8ecbcb8edad2ee3b503b5f8c2a765dfc42273f86`, Actions run [#48968555889](https://github.com/afekaye/Recursive-earth-/actions/runs/48968555889): 271 tests passed, 0 failed, 0 skipped; all four CI jobs passed. The subsequent documentation-only head `c2e9af888ac43eeae896f03f4fccad6d9d5e8797` also passed all four jobs in run [#48968579002](https://github.com/afekaye/Recursive-earth-/actions/runs/48968579002), with the same 271/0/0 test result.

This remains a Linux-CI synthetic prototype. Full restore-boundary coverage, Windows/Android/network-filesystem qualification, robust stale-lock recovery, parent-directory substitution protection, and production integration remain open.
## 0B. Authenticated anti-rollback trust-anchor model — test-only

A new isolated helper models an external monotonic trust anchor. It stores an HMAC key and monotonic generation/digest state in a separate trust directory, outside the receipt archive. Each manifest envelope authenticates its generation, canonical payload digest, and previous-manifest digest. Verification accepts only the currently anchored generation or exactly the next generation linked to the anchored digest. Compare-and-advance is serialized with the test-only filesystem lock so concurrent, competing manifests cannot fork one generation. A valid next-generation manifest can advance the anchor after a crash between archive-manifest publication and trust-anchor publication. An older, correctly authenticated manifest is rejected once the external generation has advanced; payload tampering and missing trust state fail closed.

Threat-model boundary: this is a test model, not a production trust service. The archive rollback actor is assumed unable to modify or roll back the external trust directory or obtain its HMAC key. If an attacker can roll back both archive and trust-anchor state, a file-backed anchor alone cannot detect that rollback. Production requires an independently protected monotonic witness (for example, hardware-backed monotonic storage or a remote append-only service), authenticated key provisioning/rotation, access control, and recovery policy. Twelve synthetic cases cover next-generation advancement, canonical key-order stability, prototype-named keys, rejection of non-JSON values, historical rollback rejection, equal-generation tampering, persisted-manifest crash recovery, generation gaps, missing trust state, concurrent same-generation fork attempts, separation from archive-local copies, and the explicit co-rollback limitation (the test demonstrates that rolling back the file-backed trust state defeats this model). The prototype helper is not imported by production code and must not be described as production anti-rollback protection.

## 1. Problem and invariants

The durable `offline_tx_receipts` map in PR #156 fixes replay after eviction from the 2,000-ID hot window, but it is still embedded in the main JSON state and grows without bound. The archive must bound resident memory without forgetting transaction identities.

Required invariants:

1. A receipt is acknowledged only after its durable commit point is independently readable.
2. Transaction identity is immutable: transaction ID binds actor, endpoint, method, base revision, and canonical request fingerprint.
3. Exact historical replay returns the original committed outcome; any identity mismatch returns `conflict_review`.
4. Compaction changes physical layout, never logical receipt membership or identity.
5. An incomplete, corrupt, missing, or unverifiable archive fails closed for reconciliation; it must not be interpreted as an empty archive.
6. A bounded hot cache is an optimization only. A cache miss always consults the durable index/archive.
7. Backup and restore include the manifest, every referenced segment, sequence/checkpoint metadata, and integrity anchors as one verified set.
8. No archive format change is connected to production until Owner-approved migration, recovery, concurrency, and rollback qualification.

## 2. Proposed storage model

### A. Bounded hot lookup cache

- LRU cache with a configurable hard entry and byte limit.
- Cache values are immutable receipt summaries.
- Cache eviction never deletes durable records.
- Metrics expose hit, miss, archive lookup, corruption, and cache-eviction counts without exposing payloads or secrets.

### B. Immutable receipt segments

- Append-only, immutable segment files with monotonically increasing logical sequence ranges.
- Each record contains transaction ID, actor ID, request fingerprint, base revision, endpoint, method, committed timestamp, resulting revision, and an outcome reference.
- Segment metadata contains format version, record count, first/last sequence, previous-segment digest, and segment digest.
- Segment records are canonicalized and validated on read. Duplicate transaction IDs with different fingerprints are archive corruption, not last-write-wins.
- Exact transaction lookup must use a disk-backed index or bounded-memory scan strategy; loading all historical IDs into an unbounded Map is prohibited.

### C. Atomic manifest and compaction

- The manifest is the authoritative committed-segment set and records generation, format version, sequence high-water mark, segment hashes, and prior-manifest digest.
- Publish new segment bytes to a unique temporary file; flush file contents; rename to immutable segment name; flush containing directory where supported.
- Publish a new manifest via temporary file, file flush, atomic rename, and directory flush.
- The commit acknowledgement boundary is after the new manifest is read back and verified.
- Compaction writes a new immutable compacted segment while all old segments remain intact. Only after the replacement manifest is durably published and verified may obsolete segments be considered for garbage collection.
- A crash before manifest publication leaves an unreferenced orphan; it is never silently treated as committed. Recovery validates and quarantines or safely removes an orphan only under an explicit recovery rule.
- A crash after manifest publication but before response is an ambiguous client outcome; retry with the same transaction ID must discover the committed receipt and return idempotent success.

### D. Synchronization outbox

Local durable mutation and its receipt must have one authoritative commit boundary. External Supabase synchronization is a separate retryable outbox item created in that same local commit. A crash after local commit but before remote sync must leave a durable pending outbox record. Remote sync must be idempotent and must never cause a second local mutation.

This POC must not claim that a receipt archive alone makes the existing state mutation atomic. Production integration requires a transaction/journal boundary covering mutation, receipt, revision, and sync-outbox intent.

## 3. Failure-injection matrix

| ID | Injection point | Required invariant |
|---|---|---|
| RAR-01 | Short write while creating segment | No manifest reference; no success acknowledgement |
| RAR-02 | File flush/fsync failure | Commit fails closed; prior manifest remains valid |
| RAR-03 | Rename failure before segment publication | Temporary file is ignored/quarantined; no receipt acknowledged |
| RAR-04 | Crash after segment rename, before manifest | Orphan is not reported as committed; retry commits at most once |
| RAR-05 | Manifest temporary write failure | Prior manifest and segments remain readable |
| RAR-06 | Manifest flush/fsync failure | Prior manifest remains authoritative |
| RAR-07 | Manifest rename failure | No false success; prior generation remains authoritative |
| RAR-08 | Crash after manifest rename, before response | Restart finds receipt; exact retry is idempotent |
| RAR-09 | Directory fsync unsupported | Only explicitly recognized platform limitation is recorded; other errors fail closed |
| RAR-10 | Compaction crash before replacement manifest | All old segments remain authoritative |
| RAR-11 | Compaction crash after replacement manifest | New segment is authoritative; old segments may remain as harmless garbage |
| RAR-12 | Disk full during compaction | No old segment is deleted; old manifest remains usable |
| RAR-13 | Segment digest mismatch | Archive marked unhealthy; reconciliation blocked |
| RAR-14 | Manifest tampering or generation rollback | Integrity verification fails; no empty-ledger fallback |
| RAR-15 | Missing referenced segment | Archive marked incomplete; restore/replay blocked |
| RAR-16 | Duplicate ID with changed fingerprint across segments | Integrity conflict; never last-write-wins |
| RAR-17 | Exact ID/fingerprint after compaction | Original committed receipt is returned |
| RAR-18 | Same ID with changed actor/payload/endpoint/method/base revision | `conflict_review`; no mutation |
| RAR-19 | More records than hot-cache capacity | Cache remains bounded; evicted receipt remains discoverable on disk |
| RAR-20 | Backup omits a referenced segment | Backup verification rejects the set |
| RAR-21 | Backup manifest/segment bytes modified | Hash-chain verification rejects the set |
| RAR-22 | Restore from older generation | Reconciliation fences writes until archive generation is reconciled; no history rollback |
| RAR-23 | Crash after local mutation+receipt commit before remote sync | Pending sync outbox survives restart and retries idempotently |
| RAR-24 | Concurrent writers attempt same ID | Exactly one identity wins; other request receives exact replay or conflict |
| RAR-25 | Process restart during recovery | Recovery is repeatable and idempotent; no segment is silently dropped |

## 4. Test implementation sequence

1. Implement a filesystem-backed synthetic adapter in a test-only module. Do not import it from `server/store.ts` or production routes.
2. Inject filesystem operations through a narrow adapter interface (`write`, `flushFile`, `rename`, `flushDirectory`, `read`, `list`, `remove`). Tests must inject failures deterministically at each boundary.
3. Test each failure point against both disk state and externally observable result; checking only thrown errors is insufficient.
4. Restart a fresh archive instance after every crash simulation and verify manifest generation, segment hashes, receipt lookup, and retry outcome.
5. Run compaction with failures before and after manifest publication; prove old data remains available until the new generation is authoritative.
6. Exercise backup/restore against complete, missing, corrupted, and stale-generation archives.
7. Run bounded-cache tests with a small cache limit and a large synthetic receipt set; assert cache size and byte usage never exceed configured bounds while historical lookup remains exact.
8. Add a test-only CI command and require exact-head test, server/test TypeScript, canonical TypeScript, and production build results before treating the POC as qualified.

## 5. Acceptance gates

- Zero lost acknowledged receipts across all crash points.
- Zero duplicate mutation application across retry/restart/compaction.
- Zero false idempotent acknowledgements for a changed request identity.
- No unbounded in-memory receipt map or full-history materialization.
- Corrupt or incomplete history never degrades to an empty ledger.
- Compaction and restore preserve the full logical receipt set and monotonic generation.
- Remote sync intent survives the local-commit/remote-sync crash window.
- Test results are tied to the exact commit and independently inspected.
- Production integration, schema changes, SQL/Supabase changes, deployment, and release remain separately Owner-approval gated.

## 6. Explicit unresolved engineering decisions

Before implementing a production format, compare:
- embedded transactional index (e.g. SQLite) versus immutable segments plus a disk-backed index;
- cross-process writer fencing and OS-level locking semantics on supported platforms;
- key management and authenticated integrity anchors for manifests;
- retention/legal deletion requirements versus permanent replay identity;
- migration treatment for legacy IDs already evicted before structured receipts existed.

Do not solve these by silently expiring transaction IDs. If a retention policy is ever required, it must define an explicit replay horizon and a separate cryptographic or server-authoritative tombstone mechanism; it cannot be represented as ordinary receipt deletion.

## 7. Safety boundary

This document is an isolated design artifact. PR #156 remains the verified draft baseline. This branch must remain draft and unmerged. No production state, live offline queue, wallet, ledger, SQL/Supabase, backup, permissions, canonical roots, `re_descendants`, deployment, or release may be changed by this work.


- Anti-rollback follow-up: after the initial fixture failure (the test removed the lock directory's parent rather than only the anchor files), the missing-anchor test now preserves an empty trust directory. Canonical hashing now recursively sorts object keys, rejects non-JSON values, and preserves prototype-named own properties. The crash-recovery fixture now writes and rereads the signed archive manifest before advancing the separate witness. Latest code commit: `47faa564962f576d4af679030f63bfe03fdc70fb`. CI for this exact head has not yet been observed; do not count the anti-rollback additions as verified until the exact-head run passes.

- Co-rollback threat-model test added at commit `cd4de087584f9e26b705c371fb3b9a5c371fc61c`: it deliberately restores an older trust-state file and demonstrates that an older signed manifest is then accepted. This is an expected limitation, not a passing security guarantee.
- Anchor initialization now flushes the trust directory after creating and syncing the key and genesis state files; subsequent anchor replacement also flushes the directory. Latest code commit: `1712c5b2c1b8f4e3b46c85fa991c2b1b37a242e6`. Exact-head CI has not yet been reported.
- Directory-flush refactor verification: Actions run [#48968328247](https://github.com/afekaye/Recursive-earth-/actions/runs/48968328247) passed build and both TypeScript jobs but the persistence job failed because the helper called itself recursively. The helper was corrected at code commit `26a50f937891aed18be9f689d79e89d15331fecb`; exact-head CI for the correction is pending/not yet reported.
- The corrected directory-flush run [#48968479988](https://github.com/afekaye/Recursive-earth-/actions/runs/48968479988) passed build and both TypeScript jobs, but persistence tests exposed two duplicate-JSON-key assertions being masked as generic invalid-JSON errors. The archive parser already detected duplicate keys; the callers now preserve the specific `duplicate_json_object_key` integrity error. Fix commit: `1a4fa8cb382be53eabe2f10d925aab374a980452`. Exact-head CI is pending.
- Exact-head verification after the directory-flush and duplicate-key error-propagation fixes: commit `c2e9af888ac43eeae896f03f4fccad6d9d5e8797`, Actions run [#48968579002](https://github.com/afekaye/Recursive-earth-/actions/runs/48968579002): 271 tests passed, 0 failed, 0 skipped; all four jobs passed (persistence/authorization, production build, server/test TypeScript, canonical application/server TypeScript).
## 0C. Restore publication boundary hardening — 2026-12-12

The isolated restore adapter now copies each missing backup segment to a unique temporary file instead of writing directly to the final segment filename. It then verifies the copied digest, renames the complete segment into its immutable final name, and flushes the archive directory before publishing the backup manifest. The manifest remains the sole committed-set authority throughout.

- Restore/cache follow-up: cache entries are now tied to the verified manifest fingerprint. A manifest change observed by another archive instance invalidates the old instance's cache; this also covers the ambiguous case where manifest rename succeeds but acknowledgement is lost.
- A missing-manifest first restore can now resume after interruption. Recovery permits only the writer lock, recognized restore staging files (which are discarded), and final segment files whose names and digests exactly match the verified backup. Unrelated files or mismatched segment contents fail closed.
- Exact-head verification: commit `0135c4030880ba220191248230fbcb60c7d1e7b8`, Actions run [#48969930154](https://github.com/afekaye/Recursive-earth-/actions/runs/48969930154): **276 passed, 0 failed, 0 skipped**; all four jobs passed (persistence/authorization, production build, server/test TypeScript, canonical application/server TypeScript).
- Follow-up exact-head verification: commit `baa89952ccf79d0b7b005dd7144aa6ae243ea40d`, Actions run [#48970110776](https://github.com/afekaye/Recursive-earth-/actions/runs/48970110776): **277 passed, 0 failed, 0 skipped**; all four jobs passed. Adds a first-restore retry test proving an interrupted partial staging file is safely discarded when the target has no manifest.

Two deterministic restart/retry cases were added:

- Crash after a partial temporary segment write: the final segment filename remains absent and the target generation-zero manifest remains unchanged. A fresh archive instance retries from the backup and restores the receipt.
- Crash after the complete segment has been renamed but before directory sync/manifest publication: the complete segment is an unreferenced orphan, the prior manifest still reports no imported receipt, and a fresh archive instance validates/reuses the segment and completes restore idempotently.

Exact verification for source commit `58626250eb20c248256cb63bf9afbfd3bc4cf79b`:
- Actions run [#48969707591](https://github.com/afekaye/Recursive-earth-/actions/runs/48969707591): **273 passed, 0 failed, 0 skipped**.
- All four jobs passed: persistence/authorization tests, production build, server/test TypeScript validation, and canonical application/server TypeScript validation.
- The first run for the preceding test edit caught a missing `access` import in the new assertion; that exact compiler error was fixed before this successful run.

This improves the tested restore adapter's interruption/retry behavior but does not establish production restore safety. Parent-directory substitution remains unprotected; the path-based lock and leaf-file no-follow checks do not eliminate a hostile concurrent replacement of the archive's parent directory. Platform-specific filesystem durability, network filesystems, Android/Windows behavior, stale-lock recovery, and production integration remain unqualified.

## 0D. Parent-directory substitution and path-race qualification — 2026-12-12

This remains a test-only threat qualification, not a production mitigation.

Deterministic Linux CI tests now establish the following:

- `PATH-RACE-01`: replacing the archive parent after `.receipt-writer.lock` is created redirects the lock helper's error cleanup through the replacement pathname. The test demonstrates that recursive cleanup can delete an attacker-owned lock directory and its sentinel outside the displaced archive. This is a confirmed path-based cleanup vulnerability in the synthetic lock helper; the test is intentionally an exploit demonstration, not a passing safety guarantee.
- `PATH-RACE-02`: `O_NOFOLLOW` applies to the final path component, not every parent component. A symlinked parent can therefore resolve to an outside regular file while leaf `lstat`, `open(O_NOFOLLOW)`, and leaf `fstat` identity checks all agree.
- `PDR-01`: a deterministic parent replacement between leaf `lstat` and `open` resolves the path to the substituted directory. Comparing the opened file's device/inode to the pre-open leaf identity detects this particular replacement when the replacement file has a different identity. A descriptor opened on the original directory continues to address the original file.
- `PDR-02`: a path-based create with leaf `O_NOFOLLOW` is redirected into the substituted parent; resolving the child through `/proc/self/fd/<directory-fd>/` instead creates it in the directory pinned by the already-open descriptor.
- `PDR-03`: merely retaining a directory handle is not protection if later operations continue to use the mutable pathname.

The `/proc/self/fd/<fd>/<child>` experiment is Linux-specific and depends on procfs being mounted and accessible. It is not a portable Node.js `openat(2)` implementation and has not been wired into the archive or lock helper. It does not establish protection for Windows, Android, macOS, network filesystems, unusual mount namespaces, or hostile changes to the pinned directory's contents. A future adapter must pin the trusted directory once, validate every child name as a single safe component, and perform every read/create/rename/unlink/stat/directory-sync relative to that pinned directory; mixing descriptor-relative operations with mutable absolute paths reintroduces the race. Where the required primitive is unavailable, the adapter must fail closed rather than silently fall back to path-based operations.

Exact-head verification for commit `8e0282ef84c4479f460e526f1e7098f45dca1e1d`, Actions run [#48970788800](https://github.com/afekaye/Recursive-earth-/actions/runs/48970788800):
- **282 passed, 0 failed, 0 skipped**.
- All four CI jobs passed: persistence/authorization tests, production build, server/test TypeScript validation, and canonical application/server TypeScript validation.
- The three `PDR` experiments and two `PATH-RACE` exploit tests all passed as expected.

No production lock/archive code was changed by this qualification. The demonstrated lock-cleanup issue remains open and must be fixed in the isolated prototype before any claim of parent-directory race resistance. No production integration, SQL/Supabase changes, deployment, merge, protected-root changes, or `re_descendants` changes were made.


### 0D follow-up — pinned lock-directory operations

The isolated test-only `withReceiptWriterLock` helper has now been changed to open and identity-check the supplied archive directory, then route lock creation, owner-file access, and cleanup through `/proc/self/fd/<directory-fd>/`. It fails closed when Linux/procfs pinning is unavailable; it no longer falls back to the mutable archive pathname. The lock helper still assumes the supplied archive directory's ancestor chain is trusted at the point the directory handle is opened.

The race tests now separate the vulnerable algorithm from the mitigation regression:
- `PATH-RACE-01` reproduces the old path-based cleanup algorithm and proves it can delete an outside lock directory after parent substitution.
- `PATH-RACE-03` performs the same parent substitution while using the pinned helper and proves the outside sentinel survives, the lock work completes, and cleanup removes the lock from the displaced original archive directory.
- `PATH-RACE-02` and `PDR-01` through `PDR-03` continue to demonstrate leaf-only no-follow limits, pinned directory behavior, and the requirement that every sensitive operation use the pinned reference.

Exact-head verification for commit `4a8c62f81f1b63fa5d3d7615bb5419a2da9718ad`, Actions run [#48970975969](https://github.com/afekaye/Recursive-earth-/actions/runs/48970975969):
- **283 passed, 0 failed, 0 skipped**.
- All four CI jobs passed: persistence/authorization tests, production build, server/test TypeScript validation, and canonical application/server TypeScript validation.

Qualification limits remain: this is a Linux/procfs-specific test helper, not a portable `openat`/directory-capability abstraction. It does not yet pin the full ancestor chain before the archive directory is opened, nor does it protect against an attacker who can replace children inside the pinned archive directory. Windows, Android variants without accessible procfs, macOS, network filesystems, and other filesystem/mount configurations remain unqualified. The archive implementation's other path-based reads, writes, renames, deletes, restore operations, and directory syncs have not been converted to this pinned-directory model. Therefore parent-directory race resistance is demonstrated only for this isolated lock-helper path, not for the receipt archive as a whole.

### 0D follow-up — ancestor-symlink boundary test

- `PINNED-FS-04` exercises the actual test-only `openPinnedDirectory` adapter using a pre-existing symlink in an ancestor component. It confirms the adapter follows that ancestor while opening the final archive directory, then pins the resolved target. The final-component `O_NOFOLLOW` check therefore does not establish that the entire supplied path chain was trusted.
- This is an expected limitation test, not a mitigation claim. A future portable implementation must establish the trusted root/ancestor chain from a trusted directory handle and traverse each component without following symlinks; otherwise the caller must supply a path whose ancestors are already trusted.
- Added at commit `bf151e2de54cc8c1420c59006bd0230e781e44d6`. Exact-head verification for commit `4303872b9ab3db19f6c79d2cd979234dd387b40b`, Actions run [#48971888480](https://github.com/afekaye/Recursive-earth-/actions/runs/48971888480): 288 passed, 0 failed, 0 skipped; all four CI jobs passed.


## 0E. Pinned archive filesystem lifecycle adapter — 2026-12-12

A separate test-only adapter prototype now exercises the operations needed by the archive against a single pinned directory descriptor:

- Open and identity-check the archive directory (lstat then open with O_DIRECTORY and O_NOFOLLOW, followed by fstat device/inode comparison).
- Resolve each child as one validated basename only; reject traversal, separators, absolute paths, empty names, and dot components.
- Open regular files with leaf O_NOFOLLOW and pre-open/post-open identity comparison.
- Create files exclusively, create child directories, enumerate the pinned directory, rename between two children of that same pinned directory, unlink a single child, and sync the opened directory handle.
- Fail closed off Linux or when /proc/self/fd is unavailable; operations after descriptor close fail closed.

Deterministic tests replace the archive pathname with a symlink after the directory descriptor has been opened, then prove that reads, creates, atomic same-directory replacement, enumeration, unlink, and directory sync remain anchored to the original directory. A separate test proves traversal names and symlink leaves are rejected. The original outside sentinel remains unchanged.

Exact-head verification for commit 4303872b9ab3db19f6c79d2cd979234dd387b40b, Actions run [#48971888480](https://github.com/afekaye/Recursive-earth-/actions/runs/48971888480):
- **288 passed, 0 failed, 0 skipped**.
- All four CI jobs passed: persistence/authorization tests, production build, server/test TypeScript validation, and canonical application/server TypeScript validation.

This adapter is a qualification prototype only. It is not integrated into SyntheticReceiptArchive and is not imported by production. It pins only the directory object after opening it; the path's ancestor chain remains a trust assumption. PINNED-FS-04 explicitly demonstrates that an existing symlink in an ancestor component is followed before the final directory is pinned. It does not provide portable openat/directory-capability semantics, no-replace rename, cross-directory atomic rename, or a complete defense against hostile mutation of child entries. Same-directory rename uses the platform's ordinary rename semantics and may replace an existing destination. Directory sync() success on this CI filesystem is not proof of power-loss durability on all devices or filesystems. The archive's current operations have not yet been migrated to this adapter, so the archive as a whole remains unqualified against parent-directory substitution.

### 0D follow-up — archive-level ancestor substitution exploit

- `ARCHIVE-PATH-01` exercises `SyntheticReceiptArchive.append` itself: the archive object is created against a legitimate parent, that parent is then renamed and replaced with a symlink to an attacker-controlled parent containing a real `archive/` directory, and append is invoked.
- The test demonstrates the append is redirected into the attacker-controlled archive while the displaced original archive remains at generation zero. The final archive directory is not itself a symlink, so final-component `O_NOFOLLOW` and device/inode checks do not catch the ancestor substitution. The lock helper pins the already-redirected final directory; the archive's other path-based operations then continue against the substituted pathname.
- This is an expected exploit reproduction, not a safety test. It confirms that the current test-only lock mitigation is insufficient for whole-archive protection. The next implementation step is to route *all* archive reads, writes, renames, unlinks, listings, and directory syncs through one pinned directory capability, and separately establish that the initial ancestor chain is trusted.
- Added at commit `b6e3ea0956c43581b59184fd60251b41fd747455`. Exact-head CI is pending.
