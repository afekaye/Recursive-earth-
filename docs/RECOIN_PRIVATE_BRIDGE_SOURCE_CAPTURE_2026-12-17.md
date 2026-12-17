# RECOIN private bridge — live source capture

**Captured:** 2026-12-17 (read-only inspection)  
**Live Supabase project:** `nekhagvhliunivnqyeje` (Recursive app)  
**Function:** `recoin-private-bridge`  
**Live function version:** 2  
**Live status:** ACTIVE  
**JWT verification:** enabled  
**Live source SHA-256 metadata:** `401e1f1ec8c339f92ce56c637a4bb5da2ddb4eb604c1d428c339c8d8ec5ba574`

## Purpose and provenance

This file is a source-control capture of the active Supabase Edge Function returned by the connected Supabase project on the date above. It is intended to reduce live-source drift and make future review reproducible.

The capture is not a deployment instruction and does not prove that this repository version has been deployed. No Supabase function was redeployed, no secret was read, and no live database object or data was changed as part of this capture.

## Current behavior observed

- Accepts only POST (plus OPTIONS preflight).
- Requires a bearer token and verifies it with Supabase Auth `getUser`.
- Calls `is_recursive_earth_owner` using the user-scoped client and rejects non-Owner requests.
- Creates a separate server-side service client using the configured service key.
- Supports read via `read_recursive_earth_recoin_snapshot`.
- Supports revision-checked commit via `commit_recursive_earth_recoin_snapshot`, with mutation UUID validation and actor metadata.
- The function is configured with JWT verification enabled at the Supabase platform layer.

## Required review before any redeployment

1. **CORS:** The captured response currently uses `access-control-allow-origin: *`. Determine the real approved application origins and propose an explicit allow-list. CORS is not an authorization substitute; retain bearer-token validation and server-side Owner checks.
2. **Request size:** The captured code checks JavaScript string length (`raw.length`) against 10,000,000. This is not a UTF-8 byte-accurate limit. Replace with a bounded byte-aware request read before parsing, with explicit tests for multibyte input and oversized streaming bodies.
3. **Dependency reproducibility:** The import is `npm:@supabase/supabase-js@2`, a floating major range. Select and pin a reviewed version consistent with the repository lockfile and the supported Deno runtime before deployment.
4. **Actor identity semantics:** The current Edge Function passes the Supabase Auth UUID (`user.id`) as `p_actor_local_id`. The application bridge separately resolves Auth UUIDs to internal Recursive Earth identity UUIDs. Confirm the intended meaning of this text field and audit joins before changing it.
5. **Database contract:** Re-read the live definitions, grants and transaction semantics of `read_recursive_earth_recoin_snapshot` and `commit_recursive_earth_recoin_snapshot` before modifying this function. Preserve the private schema and service-role-only RPC boundary.
6. **Operational qualification:** Add reproducible local/Deno tests for authorization, malformed input, body limits, idempotency, revision conflicts, RPC failures, CORS, and lost acknowledgements. Add a deployment manifest and exact source-to-live digest verification.

## Safety boundary

- Do not deploy this capture automatically.
- Do not expose service-role or secret values.
- Do not change Auth, RLS, grants, private tables, migrations, RECOIN balances, or financial records in this source-capture task.
- Any runtime hardening or redeployment must be a separate reviewed PR with exact-head tests, rollback instructions, and the required Owner approval.
