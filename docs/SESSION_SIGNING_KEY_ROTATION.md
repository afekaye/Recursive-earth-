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
