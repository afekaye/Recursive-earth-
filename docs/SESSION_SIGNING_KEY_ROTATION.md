# Session signing-key rotation runbook

This applies only to Recursive Earth application-session HMAC keys. It does not rotate Supabase JWT signing keys or user passwords.

## Key rules

- `SESSION_SECRET` is the only signing key. New application sessions are always signed with it.
- `SESSION_SECRET_PREVIOUS` is optional and verification-only. It may contain one prior key during a controlled overlap.
- Both values must be distinct, non-placeholder secrets of at least 32 characters.
- Application session tokens expire after 12 hours. Keep the previous key available for at least 12 hours after the last instance stops issuing tokens with it, plus a clock-skew and rollout allowance.
- Do not put both values in source control, logs, build artifacts, or client configuration. Supply them through the deployment secret manager.

## Planned rotation

1. Generate a new cryptographically random secret (at least 32 bytes of entropy).
2. Deploy the new value as `SESSION_SECRET` and the current value as `SESSION_SECRET_PREVIOUS` to every server instance in the same coordinated rollout.
3. Verify all instances can validate new sessions and still validate sessions issued before the rotation. New sessions must be signed only with the new key.
4. After at least 12 hours from the last old-key signer being stopped, plus the chosen rollout/clock-skew allowance, remove `SESSION_SECRET_PREVIOUS` from every instance.
5. Verify old-key tokens are rejected and new-key tokens continue to work. Securely retire the old secret according to the organization's secret-management policy.

## Failure and rollback

- If any instance lacks the active key or has mismatched key configuration, session validation can fail. Stop the rollout and restore a consistent configuration.
- Do not set the previous key equal to the active key; verification fails closed.
- If the old key is compromised, do not use a compatibility overlap: remove it immediately, rotate the active key, and require affected users to sign in again.
- Do not delete or edit persisted session records as part of key rotation. Session revocation remains a separate lifecycle operation.

## Validation

The automated test covers old-key verification during overlap, active-key-only signing, old-key rejection after retirement, preservation of new tokens, and duplicate-key rejection. The CI workflow must pass before this runbook is treated as validated for the branch.

## Scope boundary

This runbook does not authorize production secret changes, live Supabase migration, deployment, PR merge, Supabase session adapter activation, or general application-state synchronization. Those remain separately gated.

## Authentication-session persistence backup and restore

The application-state backup manager deliberately excludes the separate SessionRepository file. Its restore operation must never overwrite, replace, or merge authentication-session records. A test in tests/backupManager.test.ts asserts that restoring an application-state backup leaves the authentication-session file byte-for-byte unchanged and that a revoked session remains revoked.

Treat the session repository as security state, not ordinary application data:

- Do not place the session file in general application-state archives, exports, or user-downloadable backups.
- If operational disaster-recovery policy requires a copy, encrypt it with a separately managed backup key, restrict access to recovery operators, record integrity metadata, and keep it out of the application backup/restore path.
- Never restore an older session-file snapshot over a newer live repository. Doing so can erase revocation tombstones and re-authorize a still-unexpired stolen token.
- The safe default after session-store loss or corruption is to fail closed and require users to authenticate again. Create a fresh empty session repository; do not reconstruct sessions from an application-state backup.
- If an incident requires restoring session records, first stop all application instances and perform a controlled security review. Reconcile all revocations newer than the snapshot, or rotate the active HMAC signing key and invalidate every token before bringing the restored repository online. Remove any previous verification key so old tokens cannot pass signature verification. Do not resume service until the restored store and key configuration are consistent across all instances.
- Keep signing keys in a secret manager, not beside the session file or in the backup archive. A database/session-store backup and its HMAC signing key are separate recovery assets and must not be restored independently without an explicit recovery plan.

### Backup/restore acceptance gate

Before production approval, test on a disposable environment that:

1. An application-state restore cannot modify authentication-session bytes or revive a revoked token.
2. A missing/corrupt session file blocks authorization rather than silently adopting existing tokens.
3. A session-store loss recovery starts with an empty repository and rejects old tokens after key rotation.
4. Restoring a deliberately stale session snapshot is rejected by the recovery procedure unless revocation reconciliation or full token invalidation has been completed.
5. Every server instance uses the same active key and the same authoritative session store; local file locking alone is not sufficient for a multi-instance deployment.

This runbook records the safe recovery design; it does not claim that production backup/restore drills or multi-instance recovery have been executed.