# Descendant Creation Atomicity, Lineage Seal and Verification-Status Audit

**Cycle:** 195  
**Scope:** descendant create/evolve persistence boundaries, offline transaction commit ordering, HMAC seal persistence, canonical digest coverage, UCRE test status and post-commit audit evidence.  
**Baseline:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`; read-only source review.  
**Method:** inspected `createDescendant()`, `evolveDescendantVersion()`, `awardVerifiedRecoin()`, `reconcileOfflineMutations()`, `descendantSeals`, `signDescendantManifest()`, `verifyDescendantIntegrity()` and UCRE creation. No descendant was created/evolved, no signature was tested against live state, and no persistence failure was injected.

## Positive controls confirmed

- Descendant creation/evolution checks current actor role, sector visibility, ownership and policy.
- Offline create payload is server-restricted; export, reverse engineering, commercialization and external sharing are disabled.
- Evolution updates the descendant revision and refreshes the in-memory seal.
- The HMAC verification uses constant-time comparison.
- Offline reconciliation snapshots state before mutation and rolls back in-memory state if its final persistence attempt reports failure.
- These controls do not cover the nested persistence call in positive descendant creation or durable seal storage.

## Finding RE-306 — descendant HMAC seals are memory-only and are regenerated from loaded data on startup

**Root cause:** `descendantSeals` is a private in-memory `Map`. `DescendantApp` contains no persisted seal field. On every store startup, the constructor calls `signDescendantManifest(d)` for each descendant loaded from disk and stores the newly generated seal in memory. It does not load and verify a previously persisted seal before re-signing the record.

**Impact/evidence:** an alteration to a descendant record on disk before process startup is accepted as the new source content and receives a fresh HMAC seal during startup. The current verification can detect in-process mutation after startup, but it cannot prove that the persisted record has remained unchanged since its original Owner-authorized signing. This defeats tamper evidence across restarts and can make a modified lineage appear newly signed. No live record was altered.

**Preferred solution:** persist an immutable seal envelope with each descendant or in an append-only lineage registry: descendant ID, canonical digest, HMAC, signing key ID/version, signed-at, signer/Owner identity and schema version. On startup, verify the stored seal before loading the descendant as trusted. Missing/invalid seals must be quarantined or marked unverified and require Owner review; never silently re-sign untrusted loaded content. Key rotation must preserve verifiable historical key versions.

**Alternative:** store signed descendant manifests in a separate append-only, access-controlled registry with a stable record ID and hash chain. The local state may cache the seal but cannot be its only copy.

**Dependencies/resources:** Owner-approved lineage trust model; key-management/rotation policy; persistent seal schema; RE-282 archive integrity/recovery; non-destructive migration and backup gate from RE-283.

**Security/data implications:** do not re-sign, overwrite or quarantine existing descendant records during remediation without Owner approval. Preserve the original content and any available historical evidence. A record without a verifiable seal must not be described as trusted.

**Verification criteria:** mutate a synthetic descendant record on disk before restart; startup detects mismatch against the persisted seal and does not silently bless it; valid historical seals verify across restart/key rotation; missing/corrupt seal remains untrusted; Owner-approved re-sign creates a new versioned audit event without erasing prior evidence; independent verifier reproduces digest and HMAC.

**Approval/status:** persistent seal schema/key lifecycle requires explicit Owner approval. Inspected; memory-only seal and startup re-sign behavior confirmed statically; preferred/alternative solutions designed; no live signature test or source/state change; not independently verified.

## Finding RE-307 — canonical descendant digest omits security-critical permissions and lineage fields

**Root cause:** `computeDescendantCanonicalDigest()` covers selected fields (ID, slug, name, owner ID, sector ID, generation, version, access policy, export lock, runtime, modules and protected resources). It omits granular `permissions` flags (fork, export, reverse engineering, commercialization, external sharing), `parent_descendant_id`, `lineage_path`, `version_history`, purpose and other manifest fields.

**Impact/evidence:** changing an omitted field does not change the digest. In particular, a change to the granular permission flags or parent/lineage relationship can evade `verifyDescendantIntegrity()` even during the same process, because the computed digest remains unchanged. These fields affect access boundaries and lineage trust. No field was modified.

**Preferred solution:** define a versioned canonical manifest schema that includes every security-relevant field and all lineage/permission state. Canonicalize deterministically (stable key ordering, normalized arrays/strings, explicit nulls), hash the complete manifest, and sign the digest. Any field excluded must be explicitly documented as non-authoritative and must not influence authorization or lineage.

**Alternative:** split the manifest into signed subdocuments (identity/lineage, permissions, runtime/modules, version history) with a signed Merkle root. This supports scoped updates but adds implementation complexity.

**Dependencies/resources:** Owner-approved canonical manifest contract; RE-306 persisted seal; schema migration; tests for every field and nested object; authorization review.

**Security/data implications:** do not alter current permission/lineage fields as part of this audit. Existing signatures cannot be assumed to cover omitted fields. Any migration must preserve historical values and clearly mark old seals as legacy/incomplete rather than silently upgrading them.

**Verification criteria:** mutate each field individually in a synthetic fixture; every security-relevant change causes verification failure; canonicalization is deterministic across platforms; array order is normalized only where semantics permit; tests cover parent ID, lineage path, permission booleans, access policy, export lock, modules and version history; independent verifier reproduces results.

**Approval/status:** manifest schema and migration require explicit Owner approval. Inspected; omitted security-critical fields confirmed statically; preferred/alternative solutions designed; no runtime test or source change; not independently verified.

## Finding RE-308 — UCRE creation records are marked “tested” without any test execution or evidence

**Root cause:** `createDescendant()` automatically creates a UCRE record with `lifecycle_stage: 'tested'`, `testing_status: 'tested'` and `physical_validation_required: false` as part of record construction. The inspected creation path builds the descendant, signs an in-memory seal, creates the UCRE record and wallet, and optionally awards RECOIN; it does not invoke a test runner or attach test results, execution logs, environment, test suite/version or independent validator receipt.

**Impact/evidence:** a newly created descendant can be represented in UCRE as tested despite no test execution in this path. Downstream reports and reward/evaluation workflows may treat this status as evidence of validation when it is only a default label. This conflicts with the rule that attempted or assumed tests cannot establish verified success. No descendant was created.

**Preferred solution:** default new UCRE records to `created` or `pending_validation`. Transition to `tested` only after an isolated test runner returns a verifiable receipt bound to the descendant manifest hash, test suite version, environment, result summary, timestamp and validator identity. Keep physical validation as a separate field/state and require evidence for any claim that it is unnecessary.

**Alternative:** if no test runner exists, label the record `not_tested` or `validation_not_run` and keep the descendant usable only under its existing access policy; do not claim test completion or award verification rewards based on this status.

**Dependencies/resources:** Owner-approved lifecycle states; isolated test runner; evidence registry; RE-289 reward evidence gate; RE-306/307 manifest integrity.

**Security/data implications:** do not rewrite historical UCRE records as tested or untested without an auditable correction record. Preserve all provenance hashes and lineage references. No production code or test was executed.

**Verification criteria:** creating a descendant produces `pending_validation`/not-tested status; only a successful test receipt matching the current manifest hash transitions to tested; any later manifest change invalidates prior test status; failed/skipped tests cannot earn verification rewards; independent reviewer can reproduce the status from attached evidence.

**Approval/status:** UCRE lifecycle and validation workflow require explicit Owner approval. Inspected; unconditional tested status confirmed statically; preferred/alternative solutions designed; no source/test/state changes; not independently verified.

## Finding RE-309 — positive offline descendant creation persists reward/state before its idempotency receipt

**Root cause:** offline reconciliation calls `createDescendant(..., { skipPersist: true })`, intending one final commit after adding the processed transaction ID. However, for a POSITIVE descendant, `createDescendant()` calls `awardVerifiedRecoin()`, which independently calls `persistToDisk()` and does not accept or honor the caller's `skipPersist` option. The order is: create descendant/UCRE/wallet → award reward and persist → append `DESCENDANT_CREATED` audit entry → return → reconciliation adds `processed_tx_ids` and persists again.

**Impact/evidence:** the nested reward persistence can durably write the descendant and reward before the offline transaction ID is stored. If the process stops or the second persistence fails after the first commit, disk can contain the descendant/reward but not the processed transaction ID or final audit entry. The client retains the queue on final persistence failure and may retry; the server can then create another descendant/reward because the idempotency receipt was not committed with the first partial state. The reconciliation's in-memory rollback does not undo the earlier already-written disk snapshot. Direct online positive creation also performs a nested reward persistence before the `DESCENDANT_CREATED` audit append, creating duplicate write amplification and a possible audit gap if the second write fails. No failure was injected.

**Preferred solution:** make descendant creation, UCRE record, wallet/reward legs, audit event and offline processed-mutation receipt one staged transaction with exactly one durable commit. Add a transaction context passed through all nested helpers so `awardVerifiedRecoin()` can stage changes without persisting independently. Return a typed commit result; the client clears its queue only after the complete transaction and receipt are durably committed. On failure, no partial disk state is left.

**Alternative:** make reward issuance an explicit post-commit event with a deterministic idempotency key tied to the descendant creation transaction. The descendant creation+receipt commit first; reward is then a separate idempotent transaction that can be retried safely. This avoids nested writes but requires a clear pending-reward state and reconciliation.

**Dependencies/resources:** RE-160 durable commit result; RE-286 immutable ledger; RE-287 idempotent transfer/transaction service; RE-288 accounting model; RE-305 processed-mutation receipt; fault-injection tests and Owner approval.

**Security/data implications:** do not alter the current transaction path or issue compensating rewards without Owner approval. Preserve every existing descendant, UCRE record, wallet and ledger entry. No live transaction or persistence operation occurred.

**Verification criteria:** inject process termination/failure after each stage; descendant, UCRE, wallet, reward, audit and processed ID are either all committed once or none are; replay after uncertain response returns original receipt; no duplicate descendant/reward; audit event is committed with the operation; direct online and offline create share the same transaction contract; independent file/state comparison proves atomicity.

**Approval/status:** transaction-boundary changes require explicit Owner approval. Inspected; nested persistence before idempotency receipt confirmed statically; preferred/post-commit alternatives designed; no source/state/fault-injection/runtime test; not independently verified.

## Remediation register and cycle acceptance

- RE-306: inspected; descendant seals exist only in memory and are regenerated from loaded data at startup; persistent seal/verify-before-trust solution designed; Owner approval required.
- RE-307: inspected; canonical digest omits permission and lineage fields; complete versioned manifest solution designed; Owner approval required.
- RE-308: inspected; UCRE marks records tested without test execution; evidence-bound lifecycle solution designed; Owner approval required.
- RE-309: inspected; positive offline descendant creation can persist reward/state before processed transaction receipt; one-commit/post-commit alternatives designed; Owner approval required.
- RE-300/304/305 offline identity/retry/idempotency findings remain open.
- No descendants were created/evolved, no HMAC tests or persistence fault injection were run, and no source/state/database/Supabase/production changes occurred.
- **Exact next action:** Cycle 196 — audit descendant authorization changes, parent/child lineage invariants, ownership transfer, permission updates and export/reverse-engineering gates for complete enforcement and seal refresh. Read-only; do not change descendant permissions or ownership.
- **Meaningful cycles completed:** 136
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** four distinct descendant lineage, validation and transaction-integrity defects have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No signature, test or atomic commit is claimed as independently verified.
