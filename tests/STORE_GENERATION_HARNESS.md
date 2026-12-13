# Isolated store lock, generation, receipt-CAS and restore harness

**Status: test-only protocol qualification. Not production code.**

This branch is independent of RecursiveEarthStore, PR #220 and PR #221. It does
not import the application store, alter application persistence, or activate a
production caller.

## Run

On Linux with Node.js 22 and the `flock` utility:

    node --test tests/store-generation-harness.test.mjs tests/store-generation-receipt-restore.test.mjs

The lock tests use independent processes and the kernel flock utility. The
generation tests use real temporary directories, fsync, atomic rename and
child-process termination at the commit-marker boundaries.

## Covered protocol behaviours

- Exclusive lock ownership, lock release after owner termination and stale
  writer-epoch rejection (first harness).
- Crash before marker publication, marker temp fsync before rename, and after
  durable marker publication before compatibility mirrors.
- Receipt compare-and-swap against the exact authoritative receipt and outbox
  entry; changed receipt/outbox conflict without acknowledgement.
- Exact duplicate acknowledgement is idempotent only when the durable receipt
  and outbox digests match.
- Two independent acknowledgers contend for the same OS lock; at most one
  writes a generation, and the retry is recognized from exact durable evidence.
- Restore interruption before the marker retains the prior generation;
  interruption after the marker recovers the restored generation.
- Pending outbox receipts remain distinct from acknowledged receipt evidence.
- Corrupt markers, missing committed generations and digest mismatches fail
  closed; orphan generations and incomplete temporary markers do not become
  committed state.

## Qualification limits

- The native lock workflow is Linux-only; Windows and macOS lock semantics are
  not qualified by this CI job.
- Process termination is not equivalent to physical power loss or
  storage-controller cache-loss testing.
- The receipt CAS and restore scenarios are isolated protocol fixtures. They
  do not invoke RecursiveEarthStore, its actual receipt ledger, backup manager,
  production callers, or a production cross-process lease.
- Directory fsync behaviour is exercised only on the GitHub Actions runner
  filesystem.
- The writer epoch is a fixture, not a production fencing service.
- No changes are made to the application store, backup manager, server startup,
  production callers, Supabase, deployments, permissions, or RECOIN state.

Passing CI qualifies only these test-harness behaviours on the exact tested
commit. It does not qualify production integration or power-loss durability.
