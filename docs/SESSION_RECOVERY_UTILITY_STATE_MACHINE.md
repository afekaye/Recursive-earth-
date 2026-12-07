# Session Recovery Utility — Threat Model, Idempotency and Failure State Machine

**Cycle:** 144  
**Scope:** proposed operator-only recovery utility for the PR #33 SessionRepository interrupted-commit marker and session-store-loss path.  
**Baseline:** PR #33 head 10257a9be088905968bbc89062aea0d87f4677ce; Cycle 143 runbook.  
**Method:** design-only threat-model and state-machine analysis. No utility code, session files, markers, keys, backups or deployment configuration were changed.

## Executive decision

A recovery utility must be a forward-only, fail-closed operator workflow, not a “clear marker” command. Its purpose is to preserve uncertain artifacts, quarantine them without overwriting, establish a new empty session repository at a new approved path, invalidate all old tokens by key rotation, and prove the new service can authenticate safely.

It must never infer whether an interrupted session-file rename committed from marker PID/time, file mtime, JSON parse success or temporary-file presence. It must never restore uncertain session records or silently delete evidence.

## Threat model

### Assets
- Session repository bytes, session IDs, token fingerprints and revocation tombstones.
- Recovery marker, temporary files and lock artifacts.
- Active/previous HMAC key configuration and key identifiers.
- Owner authority and server availability.
- Audit evidence proving which recovery actions were performed.

### Adversaries and failure modes
- Process crash or SIGKILL at any filesystem/key-rotation step.
- Power loss, ENOSPC, EIO, unsupported fsync or cross-device move.
- Two recovery operators/tools running concurrently.
- A live server process still writing the session store.
- Local actor able to create symlinks/reparse points or replace paths in an unsafe parent directory.
- Stale or malicious quarantine destination collision.
- Partial key rollout across multiple instances.
- Operator retries after a timeout without knowing whether the previous action committed.
- Incorrect clock, reused PID or stale metadata.

### Trust assumptions
- The utility is run only by an authorized recovery operator under explicit Owner approval.
- It uses a dedicated private directory and a verified OS-handle lock adapter. Until the lock adapter is implemented and verified, the utility must not execute destructive/quarantine steps.
- All application writers are stopped before recovery begins.
- Secret-manager operations are performed through an approved secret-management interface; secret values are never returned to the utility, logged, or written to the recovery journal.

## Recovery state machine

<CodeBlock language="mermaid" editable>
stateDiagram-v2
    [*] --> PRECHECK
    PRECHECK --> INVENTORY: all writers stopped; private paths verified
    PRECHECK --> HALTED: process, lock, path or approval uncertainty
    INVENTORY --> EVIDENCE_CAPTURE: artifact inventory and hashes recorded
    INVENTORY --> HALTED: unexpected artifact or filesystem
    EVIDENCE_CAPTURE --> OWNER_APPROVAL: evidence copies verified
    EVIDENCE_CAPTURE --> HALTED: copy/hash/fsync failure
    OWNER_APPROVAL --> KEY_PREPARED: explicit approval and new key staged
    OWNER_APPROVAL --> HALTED: approval absent
    KEY_PREPARED --> QUARANTINE: all instances stopped; previous key disabled plan confirmed
    QUARANTINE --> NEW_STORE: old artifacts preserved in unique quarantine
    QUARANTINE --> HALTED: ambiguous move or hash mismatch
    NEW_STORE --> KEY_VERIFY: new empty repository at approved new path
    NEW_STORE --> HALTED: repository creation or path validation fails
    KEY_VERIFY --> TOKEN_VERIFY: same active key ID across all intended instances; no previous key
    KEY_VERIFY --> HALTED: any key mismatch
    TOKEN_VERIFY --> FRESH_SESSION: old tokens rejected; no legacy adoption
    TOKEN_VERIFY --> HALTED: old token accepted or verification unavailable
    FRESH_SESSION --> COMPLETE: new session survives restart; audit finalized
    FRESH_SESSION --> HALTED: new session check fails
    HALTED --> INVENTORY: read-only retry after explicit operator review
    COMPLETE --> [*]
</CodeBlock>

## State contracts and idempotency

Every run has a cryptographically random incident ID and a durable, append-only recovery journal stored outside the active session directory in a verified restricted location. Each step records:
- incident ID and monotonic sequence number;
- state name and timestamp (timestamps are informational, not ownership proofs);
- operator identity and Owner approval reference;
- artifact path, type, size, SHA-256, mode, owner and filesystem identity;
- source/destination hash comparison and verified move/copy result;
- secret version identifiers/fingerprints only, never secret values;
- exact verification results and failure reason.

Journal writes use atomic write + file fsync + parent-directory fsync. If the journal itself cannot be made durable, the utility stops before the next destructive transition.

### Idempotent transition rules

| Transition | Idempotency rule |
|---|---|
| PRECHECK → INVENTORY | Read-only; repeatable. Any live writer or unverified lock blocks. |
| INVENTORY → EVIDENCE_CAPTURE | Inventory is immutable for an incident; repeat verifies the same file identities/hashes. Changed files require a new incident. |
| EVIDENCE_CAPTURE → OWNER_APPROVAL | Evidence copy is created with exclusive no-overwrite semantics; existing copy is accepted only if hash and metadata match exactly. |
| OWNER_APPROVAL → KEY_PREPARED | Approval reference is bound to the incident and scope; no key value is journaled. A repeated key stage must resolve to the same secret-manager version identifier. |
| KEY_PREPARED → QUARANTINE | No move begins until all writers are confirmed stopped and the new key is available. |
| QUARANTINE → NEW_STORE | Each artifact move is recorded separately. If source is absent and destination hash matches journal, mark moved. If both exist, preserve both and require review. If neither exists or hashes differ, halt. Never overwrite destination. |
| NEW_STORE → KEY_VERIFY | New session repository uses a unique approved path; existing path or marker collision blocks. The old path is never reused during the same recovery. |
| KEY_VERIFY → TOKEN_VERIFY | Verify non-secret key version/fingerprint equality across all intended instances. No previous key is configured. Partial rollout keeps all instances offline. |
| TOKEN_VERIFY → FRESH_SESSION | Old token rejection and no legacy adoption are mandatory before new session issue. |
| FRESH_SESSION → COMPLETE | Fresh session must survive repository restart; repeated verification is read-only. |

The utility never “rolls back” by restoring old session bytes. It resumes forward from the last durable journal state or halts for human review.

## Critical failure handling

### Quarantine move interrupted
- Capture source hash before move and destination hash after move.
- Prefer same-filesystem atomic rename into a unique, non-existing quarantine directory.
- If cross-device copy is unavoidable, copy to a unique temporary destination, fsync it, verify hash and metadata, atomically promote it, fsync destination directory, then retain the source until the promoted copy is independently verified.
- If the process dies after move but before journal update, retry detects the source absent and destination hash equal to the recorded source hash; it records the move as complete without moving again.
- If both source and destination exist, do not delete either; compare hashes and stop for review.
- If destination exists with different bytes, never overwrite it.
- If source and destination are both missing, stop and raise a critical evidence-integrity incident.

### Key rotation partially applied
- All server instances remain stopped during the transition.
- Stage a new key version in the approved secret manager; only a non-secret version ID/fingerprint is recorded.
- Remove the previous-key verification setting from every instance; do not use an overlap window for session-store-loss recovery.
- If any instance has mismatched key version or retains the previous key, keep all instances offline. Do not bring up a subset.
- After session-store loss, do not roll back to the old key. Continue forward with the same staged new key or stop. Old key restoration could validate old signed tokens if any session adoption or store configuration is accidentally re-enabled.
- If the secret manager cannot prove a consistent new key version, halt and require a new approved recovery incident.

### New repository initialization interrupted
- Use a new unique path rather than reusing the uncertain path containing the marker.
- If the new path contains any file, marker, lock or symlink, halt; do not initialize over it.
- Preserve the previous path and artifacts in quarantine.
- Re-run only after verifying the new path is empty and the recovery journal is durable.

### Lock/parent path uncertainty
- Require the approved OS-handle lock adapter and verified private directory.
- Reject symlinks, reparse points, hard links, unexpected file types and unverified filesystems.
- Do not rely on PID/timestamp stale-lock cleanup.
- If another recovery process owns the lock or ownership is uncertain, halt.

## Security and data-preservation controls

- No raw bearer token, HMAC key value, password, Supabase service key or secret-manager payload may appear in the journal, logs, error messages or report.
- Quarantine is preservation, not deletion. It must be access-restricted, non-overwriting and integrity-verified.
- Do not include session files in ordinary application backups or user exports.
- Do not restore old session records after a loss/ambiguous commit; use an empty repository and token invalidation.
- Do not modify canonical roots, descendants, application-state files, database, RECOIN, backups or permissions as part of session recovery.
- All ordinary authentication remains blocked until COMPLETE.
- The recovery utility is not an API endpoint and cannot be invoked by an ordinary Owner web session; it requires a separate controlled operator process and explicit approval.

## Alternative: manual two-person recovery

If a recovery utility is not approved, use the Cycle 143 runbook with two authorized operators: one performs the documented steps and the second independently verifies hashes, key version, absence of previous key, old-token rejection and new-session restart. Both sign the incident report. This is slower but avoids unreviewed recovery code. It does not authorize a live operation without Owner approval.

## Verification matrix

- Crash before and after every journal write.
- Crash during evidence copy, after copy but before journal update, during rename, after rename before fsync, after fsync before journal update.
- Destination collision with same hash and with different hash.
- Source and destination both present; both absent.
- Symlink/reparse-point substitution before open and between inventory and open.
- Live server writer, stale lock, second recovery utility process.
- Secret manager unavailable, key version mismatch, previous key still configured on one instance.
- Old token under old key, old token under new key, old token under new key with previous key set, new token after restart.
- Fresh repository path already exists, contains marker, contains lock or is a symlink.
- Journal write failure and parent-directory fsync failure.
- Full process restart after every state transition.

Acceptance: no artifact is overwritten/deleted; each transition is repeatable or halts safely; any uncertainty leaves all servers offline; old tokens fail; new sessions work only after all recovery gates pass; report contains hashes and key identifiers but no secrets.

## Approval and status

**Owner approval required:** recovery utility implementation, operator authorization model, secret-manager interaction, live artifact quarantine, key rotation, session invalidation, new session path/configuration and any production restart.

**Status:** state machine and threat model designed; no utility implemented; no tests executed; not independently verified. The utility is explicitly blocked until the OS-handle lock adapter and private-directory validation are implemented and approved.

**Exact next action:** Owner review of the forward-only recovery state machine. After approval, build a test-only simulator that injects crashes at every transition using disposable files and generated keys; do not connect it to live session or secret storage.
