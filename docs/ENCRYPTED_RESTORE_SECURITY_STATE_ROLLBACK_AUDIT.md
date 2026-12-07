# Recursive Earth — Encrypted Restore Security-State and Credential Rollback Audit

**Cycle:** 112  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only restore-flow review. No import/restore, login, credential or session operation performed.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3: confirmEncryptedBackupRestore() replaces this.state with restoredCandidate after validation; it merges current audit_logs and appends a restore completion event.
- RecursiveEarthState contains owner_claimed, owner_email, users (including password_hash), and revoked_session_ids.
- isSessionRevoked() reads revoked_session_ids from current store state.
- claimOwnerPassword() permits first-run claim only when owner_claimed is false and configured claim secret matches.
- server/backupManager.ts encrypted export sanitizer does not remove password_hash; encrypted backups preserve password verifiers for account continuity.

The inspected restore merge explicitly preserves audit history, but does not merge current revoked_session_ids, owner_claimed, current Owner identity, current user password hashes or current role/permission revocations into the restored candidate.

## 2. RE-163 — Restore of an older backup can remove newer session revocations

### Root cause/evidence
confirmEncryptedBackupRestore() sets this.state = restoredCandidate after merging audit_logs only. It does not union current revoked_session_ids with the backup's revoked_session_ids. A backup created before a session was revoked will not contain that later revocation.

### Impact
A bearer token revoked after the backup was created may become valid again after restoring the older snapshot, until its expiry. This can re-enable a stolen or compromised session.

### Solution
Security revocations must be monotonic and independent of ordinary state rollback:
- union current and backup revoked session IDs;
- maintain a monotonic session_revocation_epoch;
- invalidate all sessions issued before the restore epoch when required;
- store revocation state in a durable shared registry across all layers;
- require step-up Owner approval for restore and record the epoch in the restore receipt.

### Alternative
Revoke every session on successful restore and require all users, including Owner, to reauthenticate through the approved recovery flow.

### Dependencies/security/data
RE-138/140/142 durable shared revocation, RE-134/137 step-up, three-layer identity registry and typed persistence.

### Verification
Create backup, issue session, revoke it after backup, restore the older backup in isolated fixture, restart and replay token on every layer. It must remain rejected. Test global epoch invalidation.

**Approval:** session/restore security changes require Owner review.  
**Exact next action:** add monotonic revocation merge to the restore design and test matrix.

## 3. RE-164 — Restore can roll owner_claimed back to false

### Root cause/evidence
owner_claimed is part of RecursiveEarthState. The restore candidate replaces current state and the restore flow does not preserve current owner_claimed. isValidLoadedState/hasValidBackupStructure do not require that a previously claimed Owner remains claimed. An older backup can therefore restore owner_claimed=false.

claimOwnerPassword() allows first-run claim when owner_claimed is false, subject to the configured claim secret.

### Impact
An ordinary backup restore can reopen the first-run Owner claim pathway. If the claim secret is exposed or misconfigured, another claimant may attempt to reset Owner credentials. Even without secret exposure, it can lock out the original Owner or create recovery ambiguity.

### Solution
Treat owner_claimed as a monotonic security state. If current owner_claimed=true, normal restore must preserve true. A transition to false is forbidden outside a separate audited Owner recovery procedure requiring step-up, out-of-band proof and explicit confirmation. Bind Owner ID/email to immutable project identity.

### Alternative
Never store first-run claim state inside restorable application snapshots; keep it in a separate protected identity registry.

### Dependencies/security/data
Owner identity registry, RE-141 backup-gated claim, RE-142 recovery, RE-158 project identity binding and step-up authentication.

### Verification
Create backup before Owner claim, then claim Owner and restore old backup. owner_claimed remains true and claim route rejects re-claim. Test wrong Owner identity/project ID.

**Approval:** Owner claim and identity transitions are strictly Owner-reserved.  
**Exact next action:** make owner_claimed monotonic in the restore contract.

## 4. RE-165 — Restore can roll back password hashes, user roles and permission revocations

### Root cause/evidence
The encrypted backup preserves password_hash fields. confirmEncryptedBackupRestore() replaces the current users array with the backup's users and does not reconcile current password changes, role changes, suspension state or permission revocations. It merges audit history only.

### Impact
Restoring an older backup can:
- restore an old password hash after a more recent password reset;
- resurrect a deleted/disabled/suspended user;
- restore permissions or roles revoked after the backup;
- re-enable capabilities that Owner removed for security reasons.

This can undermine Owner authority and account isolation even when the restore is performed by an authenticated Owner.

### Solution
Implement a monotonic security-state merge:
1. Bind current Owner identity and immutable project ID.
2. Preserve current password hashes for existing identities, or force credential reset after restore; never silently roll back a password change.
3. Preserve current disabled/suspended/deleted states and permission revocations.
4. Treat any backup-only role/permission elevation as a staged diff requiring explicit Owner approval.
5. Preserve current security incidents, session revocations and credential-change epochs.
6. Restore non-security business data separately from identity/authorization state.

### Alternative
Restore all data into a quarantined staging project and require an explicit Owner-approved identity/access reconciliation before activation.

### Dependencies/security/data
Identity registry, role/permission audit trail, RE-134/137 step-up, RE-138–142 session/recovery and RE-158 immutable project identity.

### Verification
Create backup, then change Owner password, suspend user, revoke permission and revoke sessions. Restore backup in isolated test. No password, role, suspension or permission revocation may roll back. Every proposed difference must be visible and require explicit approval.

**Approval:** identity/permission/password merge requires explicit Owner approval.  
**Exact next action:** create a security-state restore diff and monotonic merge specification.

## 5. Cycle acceptance and preservation

Read-only restore-flow inspection. No import/restore, login, credential, session, password, permission, database, backup, secret, canonical root or protected descendant changed. No runtime test performed.

RE-163–RE-165 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. These are critical blockers for safe encrypted restore activation.

**Next cycle:** Cycle 113 — inspect cross-layer identity, session, authorization and state-replication requirements for the proposed three-layer architecture; define which security state must be strongly consistent and how split-brain is prevented. No runtime implementation.
