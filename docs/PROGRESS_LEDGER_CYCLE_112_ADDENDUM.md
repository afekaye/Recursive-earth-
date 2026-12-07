# Progress Ledger Addendum — Cycle 112

**Repository:** afekaye/Recursive-earth-  
**Ledger branch:** docs/recursive-earth-500-cycle-ledger-2026-12-06

## Cycle 112 — Encrypted restore security-state and credential rollback audit

**Objective:** inspect whether restore can re-enable revoked sessions, reset Owner claim or roll back passwords/permissions.

### Evidence
- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3: confirmEncryptedBackupRestore replaces this.state with restoredCandidate and explicitly merges audit_logs only.
- RecursiveEarthState includes owner_claimed, owner_email, users/password_hash and revoked_session_ids.
- isSessionRevoked reads revoked_session_ids; claimOwnerPassword permits first-run claim when owner_claimed=false.
- encrypted export preserves password_hash; restore replaces users array from backup.

### Findings
- **RE-163:** restoring an older backup does not union current revoked_session_ids; a session revoked after backup can become valid again.
- **RE-164:** restore can roll owner_claimed back to false, reopening first-run claim pathway.
- **RE-165:** restore can roll back password hashes, resurrect disabled/suspended users and restore revoked roles/permissions.
- Current restore merges audit logs but not monotonic security state.

### Deliverable
Created docs/ENCRYPTED_RESTORE_SECURITY_STATE_ROLLBACK_AUDIT.md, commit 3aa14eb75645238c0e46540b913f7d239267fe2a. Full remediation, alternatives, dependencies, security/data implications, verification and Owner approval recorded.

### Preservation
Read-only restore-flow review. No import/restore, login, credential, session, password, permission, database, backup, secret, canonical root or protected descendant changed. No runtime test performed.

### Next checkpoint
Cycle 113 — define cross-layer identity/session/authorization/state consistency requirements for three-layer operation, including strong consistency and split-brain fencing.

### Ledger synchronization
Main ledger update remains subject to blob-SHA conflicts; preserve this addendum until safe merge.
