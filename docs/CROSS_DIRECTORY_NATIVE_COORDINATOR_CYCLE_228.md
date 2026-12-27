# Cycle 228 — Durable cross-directory root transaction coordinator

Status: implementation branch; not accepted; not production-authorized.

This branch adds a Linux/POSIX Node-API C adapter for descriptor-relative atomic file publication, directory-entry flush, an inter-process flock coordinator lease, and a TypeScript transaction protocol. It is separate from PRs #320–#333.

## Protocol

1. Participant roots are canonicalized and registered; the journal lives in a separate control directory.
2. Every transaction takes the same OS-backed exclusive lock. Readers using read() take that lock and run recovery before returning bytes.
3. The transaction compares the global root generation and each predecessor's device, inode, size and SHA-256 identity.
4. New bytes are written to same-directory stage files through openat with O_NOFOLLOW and O_EXCL, complete write loops, file fsync, renameat and parent-directory fsync.
5. A PREPARED journal is durable before a COMMIT_DECIDED journal. The latter is the point of no return.
6. After commit decision, recovery only completes publication. It never rolls back or overwrites a third-state target.
7. The root-generation receipt is published only after all participants match committed digests. Readers are gated on lock and recovery.

## Review blockers and limits

- Linux/POSIX only; Windows and macOS adapters are not supplied.
- Not yet integrated into RecursiveEarthStore mutation routes, backup/restore, or every application reader. Callers bypassing read() are outside the reader gate.
- Journal and receipt are hash-integrity records, not signed Owner authorization. Owner proof reservation/consumption is not integrated.
- Emergency-stop replication is still a local pending-replication model; durable outbox and real remote quorum transport/verifier are outstanding.
- Lease-history validation remains a separate prototype and is not called at the canonical task-journal append/restore boundary.
- Tests inject a failure between directory publications and reinstantiate the coordinator. Hard-kill subprocess/power-loss matrix, fsync fault injection, hostile directory replacement and native ABI lifecycle tests remain required.
- Existing production start/build scripts do not yet compile or bundle the addon.
- No production Supabase, database, protected record, credential, secret, backup, deployment, permission or RECOIN operation is performed.
