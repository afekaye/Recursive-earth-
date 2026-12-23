# RECOIN Private Bridge — Deployment Preflight

Date: 2026-12-23
Repository: `afekaye/Recursive-earth-`
Prepared source checkpoint: PR #295 exact head `c927561f55610f3c4a0e34af9fcc8667be1d7e34`
Mode: preparation and read-only reconciliation only. This document does not authorize deployment.

## Live deployment observed

Supabase project: `nekhagvhliunivnqyeje`
Function: `recoin-private-bridge`
Status: `ACTIVE`
Version: `2`
JWT verification: `true`
Deployed source digest: `401e1f1ec8c339f92ce56c637a4bb5da2ddb4eb604c1d428c339c8d8ec5ba574`

The deployed v2 source:
- calls `req.text()` and checks JavaScript string length after the full body has already been buffered;
- supplies Supabase Auth `user.id` directly as `p_actor_local_id`, conflating Auth and Recursive Earth internal identity namespaces.

The reviewed PR #295 source adds:
- `readBoundedJsonObject`: actual streamed-byte cap of 10,000,000 bytes, strict UTF-8 decoding, bounded geometrically-grown buffer, and a total 30-second read deadline;
- `resolveInternalActorIdentity`: maps the verified Auth UUID through `resolve_recursive_earth_sync_identity`, validates the returned internal UUID, and fails closed when mapping is missing, malformed or errors;
- unchanged owner authorization gate, JWT verification expectation, and existing read/commit RPC contract.

## Source files in the prepared PR #295 head

- `supabase/functions/recoin-private-bridge/index.ts`
- `supabase/functions/recoin-private-bridge/body.ts`
- `supabase/functions/recoin-private-bridge/body_test.ts`
- `supabase/functions/recoin-private-bridge/identity.ts`
- `supabase/functions/recoin-private-bridge/identity_test.ts`

The bounded-body tests cover exact byte boundaries, multibyte UTF-8, absent/misleading Content-Length, chunk boundaries, malformed UTF-8/JSON, non-object JSON, stream read errors, slow-trickle timeout and cancellation. Identity tests are dependency-injected and do not require production credentials.

## Database and configuration reconciliation

The live migration inventory contains seven entries, latest:
`20261206131355_complete_child_creation_foreign_key_indexes`.

This source change does not require a new migration. It calls the already-present RPC name `resolve_recursive_earth_sync_identity`; before any deployment, independently verify that the live RPC exists, its exact argument and return types match the source, and its grants/authorization are restricted as intended. Do not infer that from the Edge Function source alone.

Required environment values remain:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (or the explicitly supported `SUPABASE_SECRET_KEY` fallback)

No secret values should be placed in Git, logs, comments or this document.

## Pre-deployment gates

1. Preserve and independently review PR #295 exact source head and all its tests.
2. Verify the live identity-resolution RPC signature, ownership checks and execute grants using read-only catalog inspection.
3. Confirm `verify_jwt=true` remains enabled.
4. Build the Edge Function from the exact reviewed PR head; record immutable source digest and build output.
5. Run local/Deno tests for both body and identity modules.
6. Prepare rollback material: exact current v2 source snapshot and digest above; verify it is restorable before any change.
7. Obtain explicit Owner authorization for a production deployment in a separate instruction. Current scope expressly prohibits deployment.
8. After separately authorized deployment only, verify function version/digest, JWT gate, bounded-body behavior, identity-mapping fail-closed behavior, and read-only snapshot access. Do not issue a live commit/RECOIN mutation as a smoke test.

## Rollback and incident handling

If an authorized deployment fails validation, restore the exact recorded v2 source as a new deployment version, not by mutating database state. Preserve logs and both source digests. Disable no grants, change no secrets, and run no schema/data rollback unless separately authorized.

## Current disposition

`PREPARED / NOT DEPLOYED / NOT APPROVED FOR PRODUCTION`.

This preflight records the source/deployment gap and the checks needed to close it. It does not establish that the live RPC signature or grants have been verified, and it does not assert that deployment is safe.
