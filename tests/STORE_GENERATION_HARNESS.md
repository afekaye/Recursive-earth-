# Isolated store lock and generation-recovery harness

**Status: test-only qualification harness. Not production code.**

This proposal is independent of RecursiveEarthStore, PR #220 and PR #221. It
does not import the application store, alter application persistence, or
activate a production caller.

## Run

On Linux or macOS with Node.js and the flock utility installed:

    node --test tests/store-generation-harness.test.mjs

The lock test uses the operating system flock utility to prove that two
independent processes cannot simultaneously own the same lock file, and that
kernel ownership is released when the owner process is killed. Unsupported
platforms or missing flock are reported as skipped, not passed.

The epoch test demonstrates rejection of a stale writer token before it can
publish a generation. This is a protocol-level fencing test; it is not a claim
that the application has implemented durable writer epochs.

The three injected crash boundaries are:
1. Generation durable, before a commit marker is published.
2. Commit-marker temporary file flushed, before atomic rename/publication.
3. Commit marker published and directory-flushed, before compatibility mirrors
   are refreshed.

Recovery selects only the contiguous, digest-verified commit-marker chain.
Uncommitted generation files and temporary marker files do not become the tip.

## Qualification limits

- The harness uses flock; Windows support and native cross-platform lock
  semantics are not qualified.
- It exercises real temporary directories and child processes, but process
  termination is not equivalent to physical power loss or storage-controller
  cache-loss testing.
- Directory fsync behaviour is exercised on the runner filesystem only.
- The writer epoch is a test fixture, not a production lease or fencing service.
- Receipt ledger/outbox compare-and-swap and restore-specific tests are
  deliberately deferred until this first gate passes.
- No changes are made to the application store, backup manager, server startup,
  production callers, Supabase, deployments, permissions, or RECOIN state.

A passing run is evidence only for these harness behaviours on the exact CI
runner and commit. It does not qualify production integration.
