# Cycle 289 — recovery must not overwrite an unrelated committed pointer

**Status:** isolated in-memory prototype correction; not production persistence.

## Finding

During recovery from a crash after snapshot swap, the Cycle 236 installer finalized the candidate when active bytes, state digest, sequence and head hash matched the candidate marker. It did not also require the committed manifest pointer to be either the captured previous committed manifest (commit not yet completed) or the exact candidate active manifest (commit pointer already advanced before a crash).

If the committed pointer had independently advanced to a different manifest while the candidate remained marked SWAPPED, recovery could overwrite that unrelated committed pointer with the older candidate.

## Root cause

The recovery decision validated candidate bytes and active metadata but omitted the committed-pointer state from its finalization predicate.

## Implemented isolated correction

- Finalize a verified swapped candidate only when the committed pointer is exactly the captured previous manifest or exactly the candidate active manifest.
- Preserve idempotent recovery when the candidate pointer was already advanced before interruption.
- If the committed pointer is unrelated, do not overwrite it; quarantine and preserve active bytes, marker, staging and pointer evidence.
- Add regression tests for unrelated pointer advancement and the legitimate already-committed crash window.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, snapshot-install unit tests and repository verification suite. No pass is claimed until final checks complete.

## Production blockers

The model is in-memory and does not prove filesystem durability, atomic pointer publication, cross-process writer fencing or power-loss recovery. Production requires a durable transactional commit pointer, journaled recovery protocol, crash/restore tests and Owner approval.

No production state, database/Supabase, backups, credentials, permissions, external infrastructure, deployment, canonical roots or protected descendants changed.
