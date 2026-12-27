# Recursive Earth Owner-proof v3 signing-key operations

## Scope and activation boundary

This document describes the explicit secret-backed Owner-proof signing-key lifecycle added in the PR #366 draft lineage. It does not provision secrets, enroll a key, enable any route, change a deployment, or activate restore confirmation.

The production signer is `SecretBackedOwnerProofSigner`. It reads private material only through an injected `OwnerProofSecretProvider`. The included environment adapter is intended to read deployment-injected secrets; the values must be populated by an approved secret manager outside GitHub. No key generation, key enrollment, key registry mutation, or default key is performed by loading the signer or constructing the store runtime.

## Secret contract

The environment adapter expects:

- `RE_OWNER_PROOF_ACTIVE_KEY_ID`: non-secret identifier for the one key allowed to sign now.
- `RE_OWNER_PROOF_PRIVATE_KEYS_JSON`: secret JSON object mapping key IDs to PKCS#8 Ed25519 private-key PEM. Keep this in the deployment secret manager only.
- `RE_OWNER_PROOF_PUBLIC_KEYS_JSON`: JSON object mapping key IDs to SPKI Ed25519 public-key PEM. Retain public keys for active and retired keys for verification; remove a public key only under a separately reviewed trust-retirement policy.

The signer pins the active key ID when loaded, verifies the configured private/public pair, rechecks the active ID before and after signing, and refuses to sign after rotation until a new signer instance is loaded. Verification uses public material only and supports retained retired keys. Revoked keys are rejected by the durable key registry, not by deleting public material.

Never commit secret values, log PEM material, put private keys in browser bundles, or pass private keys through issue/PR text or AI prompts.

## Explicit enrollment, rotation, retirement and revocation

All lifecycle mutations must be invoked through `OwnerAuthorizedProofKeyLifecycle` with a middleware-created `TrustedOwnerSessionContext`, a server-created operation scope, and the normal session adapter dependencies. The scope operation must exactly match one of:

- `owner_proof_key_enroll`
- `owner_proof_key_retire`
- `owner_proof_key_revoke`

Enrollment additionally requires the key ID to equal the configured active ID, both private and public material to exist, and an Ed25519 challenge signature to verify. It then calls the durable registry's explicit `registerActive` transition. There is no implicit registration in signer load, store factory creation, proof issue, or route setup.

Rotation is intentionally staged: provision the new key pair in the secret manager; switch the active key ID; load and verify the new signer; explicitly enroll the new key with Owner authorization; then explicitly retire the old key with a distinct Owner authorization. During the overlap, both keys may verify, but only the configured active key may sign. Do not retire the old key until the new key is enrolled and verified. Revocation is a separate explicit Owner-authorized operation and is irreversible in the registry history.

Each lifecycle transition first writes a durable intent, performs the append-only key-registry state transition, and then writes a durable outcome containing the registry record digest and Owner authorization binding. A crash between intent and outcome leaves a pending audit fence. New transitions fail closed until `reconcilePending()` proves the exact expected registry generation/state and writes a recovered outcome. An unresolved mismatch remains blocked for manual investigation.

## Store ownership

`RecursiveEarthStore.getNativeOwnerProofV3Runtime(signer, secrets)` constructs the v3 key registry, v3 nonce/issue/consume ledger, and authorized key lifecycle using the store's exact retained native directory descriptor and existing primary/.last-good transaction coordinator. It refuses a closed or unavailable store. It does not open a second directory, create a coordinator, register a key, provision a secret, or activate a route.

## Remaining integration gates

- A deployment owner must separately provision the secret-manager values and authorize initial key enrollment; neither has been done by this code change.
- The application startup path must explicitly load the secret-backed signer and retain it in the store runtime; this PR does not auto-configure or activate it.
- Real backup/checkpoint route integration still needs operation-specific canonical target sets, durable nonce reservation/issuance/consumption, current key-head preconditions, and atomic target-plus-receipt commits at each route.
- Restore-confirm remains fail-closed. No production deployment, secret change, permission change, migration, protected-record write, backup deletion, or RECOIN transaction is authorized by this work.
- Exact-head CI, genuine independent Agent 2 review and Owner acceptance remain required. PR remains draft/unmerged.
