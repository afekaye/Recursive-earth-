# Separately authenticated Owner approval architecture

## Trust boundary

Only a signed Owner session verified by the server, a current Owner-record check, and a scoped one-use step-up proof can invoke the approval decision service. Request-supplied actor IDs, roles, session IDs, approval references, task status, or audit data are never trusted. Supabase identity fallback without verified per-session identity is not sufficient for this high-impact operation.

## Atomic persistence requirement

One authoritative transaction must persist:
1. immutable approval/rejection/revocation record;
2. task revision compare-and-swap and approval reference/status;
3. task event with authenticated actor provenance;
4. audit outbox record.

The repository adapter must provide committed, duplicate, conflict and commit-uncertain outcomes. An uncertain outcome must be resolved by idempotency-key read-back. Audit anchoring must be verified before any consequential action is activated.

## Worker separation

Worker lease/checkpoint/success APIs must not accept or write Owner approval fields. Approval is a separate command path, with a distinct capability and authorization policy. A worker cannot self-approve, replay an expired proof, or approve a changed task revision/payload.

## Current implementation status

The service module added in this branch defines the authentication and atomic-store contracts and command orchestration only. It does not add an HTTP route, create a production session verifier, or provide a database/filesystem transaction adapter. Until those are independently qualified, the feature remains disabled and no task can be treated as Owner-approved from this module alone.
