# Cycle 287 — revalidate staged snapshot base at promotion and commit

**Status:** isolated in-memory prototype correction; not production persistence.

## Finding

The Cycle 236 staged snapshot installer releases its lock between begin, chunk writes, verification, swap and commit. The original base snapshot is captured at begin, but the installer did not re-check that the active bytes, active manifest and committed manifest still matched that captured base immediately before swap. A concurrent commit between verification and swap could therefore be overwritten by the staged candidate.

After swap, commit checked the active manifest's state digest but did not re-hash the active bytes or re-check sequence/head coordinates and the previous committed pointer. Bytes or pointer metadata changed between swap and commit could therefore be incorrectly marked committed.

## Root cause

The multi-step staged installation protocol did not revalidate the compare-and-swap base and final active bytes at the two authoritative promotion boundaries.

## Implemented isolated correction

- Before swap, require active bytes, active manifest and committed manifest to exactly match the captured previous committed snapshot. If changed, refuse promotion and preserve candidate/staging evidence.
- Before commit, re-hash active bytes and verify candidate digest, sequence, head hash and unchanged previous committed manifest.
- On mismatch, refuse commit and leave the marker intact so recovery can either restore the previous proven commit or quarantine when proof is unavailable.
- Add regression tests for concurrent active commit between verify/swap, active-byte tampering after swap and active-pointer coordinate tampering after swap.

## Verification

Await exact-head GitHub Actions: Python syntax compilation, focused crash-safe snapshot-install tests and repository verification suite. No passing result is claimed until final checks pass.

## Production blockers

This remains an in-memory test-double model. It does not prove filesystem durability, fsync ordering, atomic pointer replacement, cross-process fencing, authenticated quorum authority or power-loss recovery. Production requires a durable adapter with compare-and-swap enforced at the actual commit boundary, strict fsync/error semantics, crash/torn-write tests and explicit Owner approval.

No production state, database/Supabase, backups, credentials, permissions, external services, deployment, canonical roots or protected descendants changed.
