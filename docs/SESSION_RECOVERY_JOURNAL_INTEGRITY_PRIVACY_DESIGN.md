# Session Recovery Journal — Durability, Integrity and Privacy Design

**Cycle:** 145  
**Scope:** operational journal required by the proposed SessionRepository recovery utility.  
**Baseline:** Cycle 144 state machine; PR #33 SessionRepository design.  
**Method:** design-only threat and data-governance review. No journal, session, marker, secret or backup was created or changed.

## Executive decision

The recovery journal must record only the progress and evidence of an approved recovery operation. It must never become a second authentication-session database, a source of session authorization, or a place where tokens, token fingerprints, passwords or key values are stored.

A plain append-only file or hash chain is not sufficient to claim tamper evidence against an actor who can rewrite the entire file. The preferred design uses a monotonic hash chain plus a cryptographic signature from a dedicated recovery-audit signing key held outside the recovery host/session directory, or an independently controlled append-only audit sink. If neither is available, the utility must label the journal as locally integrity-checked only and refuse high-risk recovery transitions that require tamper-evident evidence.

## Data classification

| Journal field | Allowed? | Rule |
|---|---|---|
| Incident UUID, sequence, state, event type | Yes | Monotonic and non-secret |
| Operator immutable ID, approval reference | Yes | Minimum identity needed for accountability |
| Artifact logical type, size, mode, owner, filesystem/device/inode metadata | Yes | Restricted access; path disclosure minimized |
| SHA-256 of preserved artifact bytes | Yes | Restricted; do not expose in ordinary telemetry |
| Secret-manager key version/fingerprint | Yes | Non-secret identifier only; no key value |
| Session IDs, token fingerprints, bearer tokens | No | Do not include; they can enable correlation or replay investigations outside the approved evidence store |
| Passwords, Supabase credentials, HMAC key material, recovery passphrases | No | Never journal, log or export |
| Full session JSON or marker contents | No | Preserve separately in restricted quarantine evidence; do not copy into journal |
| User email/profile/personal details | No | Use immutable operator ID and minimum necessary scope |

## Threats and failure modes

- An attacker rewrites the journal and recomputes an ordinary hash chain.
- A recovery process crashes between a filesystem action and journal checkpoint.
- Disk full or fsync failure makes a journal update uncertain.
- The signing service/key is unavailable, rotated or inconsistent.
- Two recovery utilities append concurrently or replay an old journal.
- A journal or quarantine directory is symlinked, replaced or group/world writable.
- Logs expose full paths, user IDs, session IDs or secret values.
- Retention cleanup deletes an active incident record or quarantine evidence.

## Recommended journal format

Each event is a canonical, versioned record:
- schema_version;
- incident_id;
- monotonically increasing sequence;
- previous_event_hash;
- event_type and state_before/state_after;
- timestamp (informational only; not a lock/ownership proof);
- operator ID and Owner approval reference;
- artifact descriptors (logical type, path identifier, size, mode, owner, filesystem ID, SHA-256);
- action result and independently verified postcondition;
- signer key version ID;
- event_hash and signature.

Canonical serialization must be deterministic (fixed field ordering/encoding and normalized numbers/strings). Reject duplicate keys, unknown required schema versions, invalid sequence progression and broken previous-hash links.

### Integrity model

1. Compute event hash over canonical event bytes excluding the hash/signature fields.
2. Link each event to the previous event hash.
3. Sign the event hash using a dedicated Ed25519 signing key or equivalent approved signing service. The private key must not be stored beside the journal, session file, marker or quarantine directory.
4. Pin the trusted public key/version in a separately controlled Owner-managed configuration or verification service.
5. Verify the full chain and signatures before resuming any non-read-only transition.
6. If signature verification is unavailable or fails, preserve all artifacts and halt. Do not regenerate a chain or accept a new key from the journal itself.

A plain SHA-256 chain without an external signature or independent append-only sink is only corruption detection, not strong tamper evidence. The UI/report must not overstate it.

## Durability and write protocol

- Journal lives in a dedicated, service/operator-owned directory with restrictive permissions and no symlink/reparse-point traversal.
- Use a verified OS-handle lock for one writer; do not use a PID/timestamp lock directory.
- Append a new event using an exclusive temporary file or append-safe transactional journal implementation; fsync the file and parent directory before any dependent destructive action.
- Write-ahead rule: record intent and fsync before moving/quarantining an artifact; perform action; verify postcondition; then append/fsync completion event.
- If the process crashes after action but before completion event, recovery re-inventories source and destination hashes and reconciles against the intent. It never repeats a move blindly.
- If journal append/fsync outcome is uncertain, stop. Preserve both source and destination artifacts and require manual review.
- Do not mutate or truncate previous journal events. Any correction is a new signed event referencing the earlier event and reason.

## Avoid becoming a second source of truth

The journal is authoritative only for recovery workflow progress and evidence references. It must not store or decide:
- whether a session is valid/revoked;
- which session records are current;
- which HMAC key signs or verifies application tokens;
- whether a user is Owner or has application permissions;
- whether a session file should be restored.

The SessionRepository and active secret manager remain the only authorities for their respective domains. The recovery utility uses the journal to resume its workflow, but it must re-read and verify actual filesystem artifacts and secret-manager state before each transition. A journal entry saying “quarantined” is not proof unless destination hash and source absence are rechecked.

## Privacy, access and retention

- Journal contains no session record content, token fingerprints, raw tokens, key values, passwords or user profile data.
- Keep artifact hashes and path metadata restricted to recovery operators; do not send them to analytics or ordinary application telemetry.
- Prefer opaque path IDs in general events; store exact paths only in a separately restricted encrypted incident attachment if necessary.
- Encrypt the journal at rest where the platform supports a separately managed recovery-audit key. Encryption is separate from integrity signatures and does not replace access controls.
- Active incident journal and quarantine evidence cannot be pruned automatically.
- After incident closure and independent review, retain the signed summary and evidence according to an Owner-approved security incident retention schedule. Any deletion requires explicit policy/approval and an audit event.
- Keep recovery journal/quarantine separate from application-state backups and user exports. Back up the journal only through the restricted incident-evidence system, not the ordinary Recursive Earth state archive.

## Alternatives

1. **External append-only audit sink:** send signed event hashes to an independently controlled append-only service. This provides stronger tamper evidence but adds availability/network dependencies; if unavailable, keep recovery halted before irreversible actions.
2. **Two-person manual evidence log:** if no dedicated signing service/key exists, use two authorized operators, independently recorded artifact hashes and signed approvals. Treat it as manual evidence, not automated tamper-proof storage.
3. **Local hash chain only:** acceptable for accidental-corruption detection in a disposable test environment only. It is not sufficient for live recovery authorization.

## Acceptance and test matrix

- Canonical serialization produces deterministic hashes across supported platforms.
- Any modified event, reordered event, missing sequence, duplicate event or broken previous hash is rejected.
- Replacing the entire journal and recomputing hashes fails external signature verification.
- Wrong/retired signer key fails closed; public-key trust cannot be changed by journal content.
- Crash before intent fsync prevents dependent action.
- Crash after intent but before filesystem action is safely repeatable after re-inventory.
- Crash after filesystem action but before completion event reconciles by exact source/destination hashes.
- Journal fsync failure prevents next action.
- Concurrent writer is rejected by verified OS lock.
- Symlink/reparse point, unsafe directory ownership or permission change blocks.
- No raw session data, token fingerprints, keys or personal profile data appears in journal/log/report.
- Active incident retention prevents automated cleanup; signed summary retention and deletion require policy.
- Journal tampering never changes SessionRepository authorization outcome or session validity.

## Dependencies and approval

Dependencies: Owner-approved incident retention policy; dedicated signing key or independent append-only audit sink; secret manager; canonical serialization implementation; verified OS-handle lock adapter; private storage path; security review; and crash-injection test harness.

**Owner approval required:** journal format, signing key/service, incident retention, external audit sink, encryption at rest, operator identities and production use.

**Status:** design completed; no code or journal implementation; no tests executed; not independently verified. No secret, session, marker, backup, database or deployment changed.

**Exact next action:** Owner review of the journal's signer/retention model. After approval, prototype only in a disposable environment and prove that full-file journal replacement is detected and that no journal event can alter session authorization.
