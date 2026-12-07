# Interrupted Session Commit Marker — Operator Recovery Gap and Safe Procedure

**Cycle:** 143  
**Scope:** fail-closed recovery after SessionRepository creates a durable .recovery-required marker.  
**Exact inspected PR head:** 10257a9be088905968bbc89062aea0d87f4677ce.  
**Method:** read-only inspection of SessionRepository marker creation/consumption, crash-injection tests and session/key recovery runbook. No marker, session file, lock, key or backup was accessed or changed.

## Finding RE-230 — durable recovery marker blocks authentication, but no complete operator recovery procedure/tool is defined

### Evidence

- server/sessionRepository.ts blob 015583e1d3b528b03bff60d9cd43152acff7006c, lines 50–60: assertNoRecoveryMarker() treats any existing marker as an integrity failure, sets the repository blocked and throws. It does not parse marker contents or offer an operator recovery mode.
- The same file, lines 152–210: persist() creates a marker containing schemaVersion, PID and createdAt; fsyncs it and the parent directory; then writes/fsyncs a temp file, renames it over the session file, fsyncs the directory, removes the marker and fsyncs again. If rename was attempted and any later step fails, the repository remains blocked because the new file may or may not be durably committed.
- tests/sessionRepositoryRecovery.test.ts blob c94917427385ee5e5312a66187b47d52c6e4e503 includes ambiguous rename, directory-fsync failure and killed-writer cases; restart is expected to fail closed while the marker remains. The tests intentionally do not auto-clear the marker.
- docs/SESSION_SIGNING_KEY_ROTATION.md gives general session-store loss/corruption guidance but does not define an exact marker-specific procedure for preserving artifacts, moving the marker out of the active path, establishing a new empty repository, validating key invalidation and restarting safely.
- No dedicated operator CLI/command or reviewed recovery API was found in the inspected SessionRepository or runbook.

### Root cause

The marker protocol correctly refuses to guess whether a session-file rename committed. However, the recovery design stops at “operator recovery required.” The marker contains no old/new file hashes, transaction ID, staged-file hash or commit phase, and the repository has no safe recovery command. The generic “create a fresh empty repository” guidance does not explain how to do so while an active marker itself blocks repository initialization.

### Impact

After an ambiguous write or process crash, authentication remains unavailable indefinitely until an operator performs an out-of-band intervention. An improvised marker deletion or restoration of an old session file could erase revocations and re-enable a still-unexpired stolen token. This is a recovery/availability gap with security consequences, not evidence that the fail-closed marker itself is defective.

## Safe default recovery solution

Because the marker cannot prove which session-file generation is authoritative, the safest default is **preserve all evidence, invalidate every old application token, and start a new empty session repository**. Do not try to salvage or merge the uncertain session records.

### Controlled operator procedure (runbook only; not executed)

1. **Stop and isolate:** stop every Recursive Earth server process/replica that can access the session path. Confirm no process is writing the session file, marker, temp files or lock artifacts. Do not attempt recovery while another writer may be active.
2. **Preserve evidence:** copy the exact session file, .recovery-required marker, temp files, lock artifacts and relevant non-secret configuration metadata into a restricted incident-evidence directory. Record SHA-256 hashes, byte sizes, ownership, modes, timestamps and filesystem identity. Do not copy signing-key values into the evidence archive.
3. **Record state:** identify the configured session path, current/previous key identifiers (not secret values), process/runtime versions, filesystem and last known successful session operation. Preserve all original bytes read-only.
4. **Invalidate old tokens:** generate a new cryptographically random SESSION_SECRET through the approved secret manager. Remove SESSION_SECRET_PREVIOUS from every instance. Never use an overlap key for this loss-recovery path. Do not log or write secret values to files.
5. **Quarantine, do not delete:** after all writers are stopped and evidence hashes verified, move the active session file, recovery marker, stale lock artifacts and temp files to a unique restricted quarantine directory on the same filesystem where possible. Preserve their bytes and metadata; do not overwrite any prior quarantine. If the move cannot be completed and verified, stop.
6. **Create a new empty repository:** configure the approved session path so no prior marker or session file exists at the active path. Start one isolated instance only. With no session file, SessionRepository should initialize an empty in-memory record set. Verify that no legacy session adoption setting is enabled.
7. **Verify invalidation:** before enabling normal traffic, present representative pre-incident tokens in an isolated test request and confirm signature verification fails under the new key. Confirm the new repository contains no old session records. Issue a fresh test session and verify it after a process restart.
8. **Re-enable carefully:** only after all checks pass, deploy the same new key and authoritative repository configuration consistently to the intended single-host instance. Do not scale to multiple hosts until the shared session authority and distributed-lock design are separately approved and verified.
9. **Audit and retain:** record operator, approval, timestamps, evidence hashes, new key identifier, test outcomes and restart result in the security incident log. Retain quarantined artifacts under the approved retention policy; never restore them automatically.

**Important:** this procedure requires explicit Owner/operator approval before moving or quarantining any live session artifact, changing secret configuration, invalidating sessions or restarting production. It is not an authorization to perform those actions in this cycle.

## Alternative where preserving active sessions is mandatory

A controlled forensic recovery may be considered only if an authoritative revocation source independent of the uncertain file exists and can prove every revocation after the candidate snapshot. It requires stopping all writers, reconciling every session/revocation record, verifying the candidate and signing-key lineage, and independent security review. If any record or revocation is uncertain, reject this alternative and use the empty-repository/key-invalidation procedure.

Never select “old” or “new” file based solely on modification time, PID, marker timestamp or whether the JSON parses. Never restore a backup that may predate a revocation without a complete independent reconciliation or full token invalidation.

## Required future engineering improvement

After Owner approval, implement a separate operator-only recovery utility, not a normal API route. It should:
- default to a read-only dry run;
- require stopped-writer confirmation and explicit Owner approval;
- hash and inventory every affected artifact;
- reject symlinks, reparse points, unexpected owners/modes and unsupported filesystems;
- move artifacts into a new non-overwriting quarantine location;
- verify source/destination hashes and permissions;
- require proof of new-key configuration and disabled previous-key verification;
- create an empty repository only after the active marker is absent from the new path;
- run token-invalidation and fresh-session smoke checks;
- produce a signed/audited recovery report;
- never restore, merge or delete session records automatically.

Do not add marker auto-expiry or PID-based marker deletion. The durable marker must continue to block normal authentication until an explicit recovery process completes.

## Acceptance and independent verification

- An interrupted commit at every phase leaves authentication blocked while the marker remains.
- The recovery dry run reports exact files/hashes without changing bytes.
- The approved quarantine operation preserves all original bytes and never overwrites prior evidence.
- The new repository is empty and legacy adoption is disabled.
- Old tokens fail signature verification after key rotation and previous-key retirement.
- New sessions issue, persist and authorize after restart.
- Any incomplete step leaves authentication blocked.
- Tests cover marker corruption, marker symlink, stale temp files, duplicate quarantine target, interrupted quarantine move, key mismatch, and restart at every recovery phase.
- The operator report contains no raw secrets or bearer tokens.

## Dependencies and status

Dependencies: Owner-approved recovery policy; secure secret manager; isolated test environment; filesystem-specific safe move/hash operations; incident audit mechanism; and the OS-handle lock adapter from the session-lock replacement design.

**Owner approval required:** any live session artifact movement, marker clearing/quarantine, key rotation, mass session invalidation, production restart or recovery-tool implementation.

**Status:** marker behavior inspected; operational recovery gap confirmed; safe empty-store/key-invalidation procedure designed; operator utility proposed; not implemented; not runtime-tested; not independently verified. No live artifact or secret changed.

**Exact next action:** Owner review of the empty-repository recovery policy and operator utility boundaries. After approval, implement and test the recovery utility only in a disposable environment before any live recovery is considered.
