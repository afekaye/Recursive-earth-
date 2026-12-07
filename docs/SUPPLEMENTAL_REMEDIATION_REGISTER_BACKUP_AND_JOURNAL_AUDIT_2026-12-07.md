# Recursive Earth — Supplemental Remediation Register
## Backup Preservation, Recovery Integrity and Ledger Reconciliation

**Date:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Base checkpoint:** `05f67a81688df12b2f554e13b0a95a89b25917ab`  
**Base ledger blob:** `32ea6c0168bb7396f7632330436a6d375ccac280`  
**Branch:** `audit/backup-preservation-and-journal-recovery-2026-12-07`  
**Status:** Read-only inspection and remediation design. No application code, production state, backup, database, Supabase, permission, canonical root, descendant, or historical report was changed. No tests were executed in this audit. This supplemental register is not a numbered progress cycle and does not increment the 500-cycle tally.

## 1. Scope and evidence

The following files were fetched from the repository at application baseline `b26e12c1ec15377759ac540bac60be9c15c77473`:

| File | Git blob |
|---|---|
| `server/backupManager.ts` | `9d104e748da7a49322f725c874537427a22600b8` |
| `server/store.ts` | `030aee399229c5a0a5975eac80343fec101173f3` |
| `docs/prototypes/innovation_engine_journal_model.py` | `1dccee3f92bfd200285eef2ee331980826bcd132` |
| `docs/prototypes/test_innovation_engine_journal_model.py` | `c69f70798ceddb5699f8fdbd011e8c59db32b81d` |

The ledger branch was compared with the recorded head. GitHub compare returned `identical`, ahead 0, behind 0 for `05f67a81688df12b2f554e13b0a95a89b25917ab` versus `docs/recursive-earth-500-cycle-ledger-2026-12-06`. The ledger file blob re-fetched as `32ea6c0168bb7396f7632330436a6d375ccac280`.

## 2. Findings and mandatory remediation paths

### R-01 — Automatic backup deletion and manifest-controlled path traversal

**Status:** Identified; source evidence inspected; remediation designed; not implemented; Owner approval required for production-source change.

**Root cause and evidence:** `server/backupManager.ts` defines `pruneBackups()`. It reads manifests through `listBackupManifests()`, then calls `fs.unlinkSync()` on both `path.join(backupDir, m.archive_filename)` and `path.join(backupDir, `${m.id}.manifest.json`)`. `listBackupManifests()` accepts parsed string `id` and `archive_filename` fields without independently constraining them to safe basenames. `createBackupBundle()` invokes `pruneBackups(backupDir)` after writing a new archive and manifest.

**Impact:** routine backup creation can delete older backups, contrary to the Owner's explicit no-deletion preservation rule. If a crafted or tampered manifest reaches the backup directory and is selected for pruning, untrusted `id` or `archive_filename` values can escape the backup directory through path traversal and target unrelated files.

**Primary solution:** remove automatic pruning/deletion from the backup-creation path. Preserve every existing archive and manifest. Replace retention deletion with non-destructive capacity reporting, storage-growth warnings, and storage expansion. Do not implement a delete operation while the Owner's no-backup-deletion rule remains in force.

**Alternative:** if storage is constrained, use a separate append-only archive volume or content-addressed storage with integrity manifests; keep all original copies intact.

**Dependencies/resources:** production-source change approval; isolated backupManager test harness; filesystem fault-injection fixtures; sufficient storage/monitoring.

**Security/data implications:** prevents silent loss of recovery points and blocks manifest-controlled filesystem deletion. No existing backup should be renamed, pruned, overwritten, or removed as part of remediation.

**Implementation steps:** (1) prepare a minimal patch removing the pruning call and deletion helper; (2) validate every manifest ID and archive name as a strict basename even though no deletion path remains; (3) make backup inventory report malformed entries rather than acting on them; (4) add regression tests for backup counts above configured thresholds and traversal payloads; (5) review the diff and verify the pre-existing backup directory remains byte-for-byte unchanged.

**Verification criteria:** creating backups beyond former manual/pre-operation thresholds never removes or modifies any prior archive or manifest; traversal payloads cannot cause reads, writes, renames or deletes outside the backup directory; tests compare directory inventories and SHA-256 hashes before/after.

**Approval:** required before changing production application source. No production change is authorized by this audit.

**Exact next action:** prepare a review-only patch and test proposal; wait for the required production-change approval before applying it.

### R-02 — Quarantine fallback removes source without verifying destination

**Status:** Identified; source evidence inspected; remediation designed; not implemented.

**Root cause and evidence:** `quarantineCorruptFile()` reads and hashes the source, attempts `fs.renameSync()`, and on rename failure calls `atomicWriteFile(destPath, rawBuf)` followed immediately by `fs.unlinkSync(dataFile)`. The fallback does not read the destination back or compare its SHA-256 and byte length before deleting the source.

**Impact:** a partial, corrupted, or otherwise incorrect destination write could be followed by source deletion, losing the only original corrupt-state evidence.

**Primary solution:** after the copy, read the destination back, verify exact byte length and SHA-256 against the source digest, and verify the destination is a regular file within the intended quarantine directory. Only then may source removal be attempted. If any verification fails, retain the source and report failure. Preserve the original source on all uncertain outcomes.

**Alternative:** use a same-filesystem atomic rename where possible; for cross-device moves, use verified copy plus durable flush and only then remove the source.

**Dependencies/resources:** isolated filesystem test harness; injected rename, short-write, read-back, hash-mismatch and unlink failures.

**Security/data implications:** prevents loss of original state evidence during quarantine and preserves forensic integrity.

**Implementation steps:** (1) add destination containment and file-type checks; (2) copy; (3) read back and verify size/hash; (4) flush destination where supported; (5) only then unlink source; (6) return a typed failure while preserving the source if any step fails.

**Verification criteria:** injected copy corruption never removes the source; successful copy preserves identical bytes and SHA-256; failed metadata creation remains visible and does not misreport successful quarantine.

**Approval:** production-source change requires separate approval.

**Exact next action:** prepare the isolated fault-injection test matrix and patch for review.

### R-03 — Unbounded local gzip decompression in backup verification/recovery

**Status:** Identified; source evidence inspected; remediation designed; not implemented.

**Root cause and evidence:** `verifyBackupRestorability()` calls `zlib.gunzipSync(gzBuf)` without `maxOutputLength`. `readVerifiedBackupState()` then performs a second `gunzipSync()` on the archive without a decompressed-size bound. The encrypted-import path does use a configured `MAX_IMPORT_PLAINTEXT_BYTES` ceiling, so the local archive path is inconsistent.

**Impact:** an oversized or highly compressible local archive can consume excessive memory/CPU during verification or recovery, potentially exhausting the process.

**Primary solution:** use one shared, explicit maximum plaintext size for local and encrypted imports; reject manifest-declared sizes outside the bound; decompress with `maxOutputLength`; require the actual decompressed byte length to equal the manifest's declared `raw_bytes`; avoid a second unbounded decompression by passing the already verified buffer/state forward.

**Alternative:** bounded streaming decompression with an enforced byte counter and early abort.

**Dependencies/resources:** Node.js runtime compatibility check for `maxOutputLength`; synthetic gzip-bomb and boundary fixtures.

**Security/data implications:** limits resource exhaustion without weakening checksum, schema, or state validation. Rejected archives remain untouched.

**Implementation steps:** (1) define one local archive plaintext limit; (2) validate manifest size before decompression; (3) use bounded decompression; (4) check exact output length and SHA-256; (5) reuse the verified result; (6) preserve the original archive on every failure.

**Verification criteria:** exact-limit archive passes; limit-plus-one and compression-bomb fixtures fail closed; truncated/corrupt archives fail without state mutation; normal backup round-trip remains valid.

**Approval:** production-source change requires separate approval.

**Exact next action:** inspect existing backup tests and Node runtime support, then prepare the bounded-decompression patch and tests.

### R-04 — Encrypted-backup AAD is optional during import

**Status:** Identified; source evidence inspected; remediation designed; not implemented.

**Root cause and evidence:** encrypted bundle creation writes `crypto.aad_bound: true`. Import parsing does not require this field to be exactly `true`; decryption calls `decipher.setAAD(...)` only when the supplied value is truthy.

**Impact:** the importer accepts an envelope that does not assert the expected metadata-binding mode. Compatibility handling is implicit rather than tied to a versioned legacy policy.

**Primary solution:** require `aad_bound === true` for the current encrypted-backup schema version and always set the expected canonical AAD before GCM finalization. If legacy unbound bundles must remain readable, define a separate explicit legacy schema/version path with restricted handling and clear verification status; never silently downgrade a current-format bundle.

**Alternative:** introduce a new schema version that mandates AAD while preserving a clearly isolated, read-only legacy decoder for known historical formats.

**Dependencies/resources:** compatibility inventory of existing Owner backups; test fixtures for current and historical bundle versions.

**Security/data implications:** binds format, version, backup ID, creation time, hashes and counts to the GCM authentication tag; avoids ambiguous downgrade behavior. Existing backups must not be rewritten.

**Implementation steps:** (1) inventory supported schema versions; (2) make AAD mandatory for the current version; (3) isolate any legacy branch; (4) add missing/false/tampered AAD tests; (5) confirm existing legitimate backups remain readable under their declared version.

**Verification criteria:** current schema missing or false AAD flag is rejected; metadata tampering fails GCM authentication; valid AAD-bound backups still verify; legacy compatibility is explicit and does not weaken current-version checks.

**Approval:** production-source change requires separate approval.

**Exact next action:** prepare a version-compatibility matrix and review-only patch.

### R-05 — Innovation journal restore can ignore stale/ahead checkpoints

**Status:** Identified by direct inspection of the isolated prototype; remediation designed; not implemented.

**Root cause and evidence:** `InnovationJournal.restore_json()` verifies a checkpoint only when the latest checkpoint's `global_seq` equals the replayed event count. If the checkpoint sequence is ahead of a truncated event stream, or behind the current event count, the current conditional can skip checkpoint verification.

**Impact:** checkpoint/event-stream divergence or truncation can be accepted without the expected checkpoint consistency failure.

**Primary solution:** validate every checkpoint in sequence against the exact event prefix, prefix hash and replayed materialized state. Reject checkpoint sequence values beyond the event count, non-monotonic checkpoint history, missing referenced events, hash mismatch and rollback/truncation. Define an explicit recovery mode if a valid earlier checkpoint is intentionally used; do not silently ignore the newer checkpoint.

**Alternative:** require a signed external checkpoint anchor and reject any stream whose final event sequence/hash cannot be reconciled with that anchor.

**Dependencies/resources:** isolated prototype only; synthetic tampering, truncation and sequence-rollback fixtures.

**Security/data implications:** protects recovery integrity. The current prototype remains a logical model, not production durability, cryptographic authentication or distributed consensus.

**Implementation steps:** (1) define checkpoint sequence invariants; (2) validate monotonic ordering; (3) replay and verify every event prefix referenced by a checkpoint; (4) verify materialized-state hash; (5) reject ahead/behind/truncated checkpoints unless an explicit, validated recovery policy applies; (6) add restart/tamper tests.

**Verification criteria:** valid multi-checkpoint stream restores; ahead checkpoint, stale checkpoint, reordered checkpoints, truncated event stream, modified state hash and rollback all fail closed; unchanged valid Cycle 219 fixtures continue to pass.

**Approval:** isolated synthetic prototype work is within the existing Cycle 220 task scope; production integration remains separately Owner-approved.

**Exact next action:** Cycle 220 prototype work, after confirming the canonical ledger checkpoint and preserving single-writer discipline.

### R-06 — Canonical ledger reconciliation note has a stale continuation hold

**Status:** Identified; ledger crosswalk inspected; formal PR/merge status unresolved.

**Root cause and evidence:** `docs/PROGRESS_LEDGER_CANONICAL_RECONCILIATION.md` records 151/500 as the reconciliation checkpoint baseline and says Cycle 209 remains on hold pending merge. The current `docs/PROGRESS_LEDGER_500_CYCLES.md` at blob `32ea6c0168bb7396f7632330436a6d375ccac280` subsequently contains distinct accepted sections for Cycles 209–219, with explicit acceptance blocks and cumulative counts 152, 153, 154, 155, 156, 157, 158, 159, 160, 161 and 162. The arithmetic is therefore 151 baseline + 11 subsequent accepted records = 162. The 151 figure is a historical baseline, not itself a conflicting current tally.

**Impact:** the current ledger's 162 count is supported by its documented 209–219 progression, but the separate reconciliation memo's instruction that Cycle 209 remains on hold is stale or unresolved. The merge/PR status that would formally clear that hold was not available from the read-only evidence inspected here.

**Primary solution:** preserve the 151 reconciliation snapshot as historical. Append a dated, non-destructive reconciliation addendum mapping Cycles 209–219 to their acceptance blocks and counts, and verify the relevant PR/branch merge state before marking the Cycle 209 hold formally cleared. Do not rewrite original report bodies, fabricate evidence or claim uninterrupted numbering from Cycle 1.

**Alternative:** if PR/merge status cannot be established, retain 162 as the current ledger-reported count while explicitly marking the formal hold status unresolved; do not claim canonical reconciliation is complete.

**Dependencies/resources:** current ledger branch history, cycle reports 209–219, relevant PR/merge evidence, Owner-approved reconciliation decision, single-writer compare-and-swap.

**Security/data implications:** documentation-only; no application or user data changes. Avoid duplicate cycle IDs, issue IDs and false progress claims.

**Implementation steps:** (1) preserve the 151 checkpoint as a dated baseline; (2) retain the observed 209–219 cumulative progression; (3) retrieve the relevant PR/merge evidence; (4) prepare an append-only status addendum; (5) re-fetch head/blob immediately before any write and abort on mismatch.

**Verification criteria:** the baseline and subsequent count progression are both explained; each 209–219 count maps to one distinct accepted section; the PR/merge hold is explicitly cleared with evidence or remains visibly unresolved; no historical report body or missing cycle record is altered.

**Approval:** no historical heading, ID or accepted status was changed in this audit. Obtain explicit Owner confirmation before modifying protected historical records or formally clearing a hold without merge evidence.

**Exact next action:** obtain read-only PR/merge evidence for the reconciliation and then prepare an append-only status addendum if justified.

## 3. Positive control observed

The inspected encrypted-restore rollback path in `server/store.ts` snapshots the exact original primary and `.last-good` bytes, records their SHA-256 values, restores each file independently on failure, and verifies the restored bytes. This specific rollback path is materially safer than reserializing a candidate state. No new defect is asserted for that path from this inspection. Its regression behavior was not re-tested in this audit.

## 4. Execution and acceptance status

- Repository branch head comparison: verified identical to recorded checkpoint `05f67a81688df12b2f554e13b0a95a89b25917ab`.
- Canonical ledger blob: re-fetched and matched `32ea6c0168bb7396f7632330436a6d375ccac280`.
- Application source: inspected read-only at baseline `b26e12c1ec15377759ac540bac60be9c15c77473`.
- Prototype source and tests: inspected read-only; no tests run in this audit.
- Application changes: none.
- Database/Supabase/SQL/migrations: none.
- Production/deployment/permissions/financial operations: none.
- Backups, canonical roots, protected descendants and historical report bodies: untouched.
- Numbered cycles accepted by this supplemental report: **zero**.
- New remediation IDs reserved: **none**. Do not assign new RE IDs until the canonical register is reconciled.

## 5. Next safe sequence

1. Resolve R-06 with a read-only cycle crosswalk and preserve single-writer control.
2. Prepare the R-01 no-deletion production patch proposal; do not apply without the required approval.
3. Prepare R-02/R-03/R-04 backup recovery patch proposals and fault-injection tests.
4. Continue Cycle 220 on the isolated innovation prototype for R-05 and the already planned append-only controls/verifier interfaces.
5. Run tests only in an isolated environment; report exact commands and results. Do not claim a production fix or release readiness from prototype tests.
