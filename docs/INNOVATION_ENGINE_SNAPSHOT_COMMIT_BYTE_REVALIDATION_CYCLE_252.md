# Recursive Earth — Cycle 252: revalidate active snapshot bytes at commit

Date: 2026-12-07  
Base: `66b941445a1514112833e3830eac1257f36d5d02` (Cycle 236 prototype head)  
Branch: `prototype/cycle-252-snapshot-commit-active-byte-verification-2026-12-07`  
Scope: isolated in-memory snapshot-install model, synthetic tests and documentation only.

## Finding and root cause

Cycle 236 `SnapshotInstaller.commit()` compared only the active manifest's `state_digest` with the marker's `candidate_state_digest`. It did not re-hash the active bytes immediately before committing. A mutation after pointer swap but before final commit could therefore leave the active manifest claiming the expected digest while the active bytes had changed.

## Resolution implemented

At the final commit boundary the model now:
- Revalidates the full manifest digest.
- Confirms the marker candidate digest matches the manifest state digest.
- Checks active byte length against the manifest.
- Recomputes SHA-256 over the actual active bytes immediately before commit.
- Requires the active pointer metadata to equal the exact sequence, head hash and state digest derived from the verified manifest.
- Refuses commit on any mismatch, leaving recovery to restore the independently verified previous committed snapshot or quarantine if that prior state cannot be proven.

Three regression tests cover post-swap active-byte tampering, post-swap manifest mutation and active pointer coordinate tampering.

## Verification

The inherited Cycle 236 suite contained 16 tests. Three new adversarial tests were added. Exact-head CI and strict syntax compilation are pending; no passing result is claimed yet.

## Security and data-preservation boundaries

This is an in-memory synthetic reference model, not disk durability or production filesystem semantics. No production files, database, SQL/Supabase, backups, canonical roots, protected descendants, credentials, permissions, deployment or live snapshots were accessed or changed. No backup or historical snapshot was deleted.

Production still requires durable write-ahead markers, fsync ordering, atomic pointer replacement, signed quorum manifests, independent anti-rollback state and crash/power-loss tests. If the storage layer cannot prove the candidate bytes and previous commit, keep the replica non-voting and quarantine rather than activate uncertain state. Production integration requires explicit Owner approval.

## Next action

Run the updated suite on the exact branch head; inspect CI logs and the full diff; independently review rollback behavior after each injected commit-boundary mutation. Keep the PR Draft/unmerged until sequential review and Owner authorization.
