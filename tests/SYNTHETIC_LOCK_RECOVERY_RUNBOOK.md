# Synthetic process-safe lock recovery runbook

**Status: fail-closed escalation procedure for disposable test fixtures only. Not a production recovery procedure.**

## Scope

This document covers the test-only lock directory and recovery marker created by
`tests/helpers/syntheticProcessSafeStateCommit.mjs`. It does not authorize
changes to RecursiveEarthStore, production state, protected paths, backups,
permissions, Supabase, deployments, or any user data.

## Evidence conditions

The following states are intentionally ambiguous and must remain fail-closed:

- `.state-commit.lock/` exists but `owner.json` is missing, malformed, unreadable,
  oversized, or cannot be validated against the process boot ID and start time.
- `.state-commit.recovery/` exists when a new process attempts lock acquisition.
- The recovery marker exists after a process was killed while abandoned-lock
  recovery was in progress.
- Lock ownership changes while recovery is being considered.
- Process identity cannot be read or the filesystem operation returns an
  unexpected error.

A timeout is not proof that a lock owner is dead. PID absence alone is not
sufficient. Never infer ownership from timestamps, delete a lock directory,
delete a recovery marker, recreate owner metadata, or bypass the lock.

## Required response

1. Stop the synthetic test and do not retry with automatic cleanup enabled.
2. Preserve the entire disposable fixture directory and all files as evidence.
3. Record the exact test name, process exit signal, phase/failpoint, operating
   system, runtime version, filesystem and mount details, and exact commit SHA.
4. Make a byte-for-byte copy of the fixture for offline inspection. Do not
   mutate the original evidence copy.
5. Inspect lock metadata, recovery marker, journal, primary and last-good
   images together. Verify hashes and process identity evidence independently.
6. If any evidence is missing, contradictory, unreadable, or cannot be tied to
   a single completed recovery operation, classify the fixture as **unresolved**
   and discard it only as part of ordinary disposable test-fixture teardown
   after evidence has been retained. Do not present that teardown as a recovery.
7. Record the failure as an open qualification finding. The implementation
   needs a separately reviewed, crash-safe recovery protocol before automatic
   continuation can be claimed.

## Explicit non-goals

This runbook does not provide a safe way to clear a stale marker or ownerless
lock in a persistent store. No such persistent-store recovery is implemented
or authorized by this test prototype. A future production design requires
separate Owner approval, independent review, durable evidence preservation,
and tests for interruption during the recovery procedure itself.
