# Completion-agent lock ownership and recovery protocol (Agent 1)

Status: design-only. This document specifies the required lock contract and deterministic adversarial tests. It does not change the journal implementation, add a native locking dependency, reclaim locks, or qualify any OS/filesystem.

Implementation target at authoring: PR #230 head 678321d7374cab8cd612b0526dabf179deb1aeba. Re-fetch the live branch before implementation. Main baseline: 334de7caccfa906218dd23c9cd58f4ea2849d126.

## 1. Problem statement

The current development journal creates a lock pathname with exclusive-create, writes a random token, closes the descriptor, and later reads the token by pathname before unlinking the pathname. Its failed-acquisition cleanup also closes the descriptor and then unlinks by pathname.

Those are two distinct check/use races:

- Normal release: another object can replace the lock pathname after the token is read but before unlink.
- Failed-acquisition cleanup: another object can replace the lock pathname after the original descriptor is closed but before cleanup unlinks it.

An inode comparison immediately before unlink is not a complete fix. The comparison and unlink are separate pathname operations, so replacement can occur between them. Re-reading the token by pathname does not bind the subsequent unlink to the object that was read.

No exploit has been reproduced. These are source-level race findings requiring deterministic tests.

## 2. Non-negotiable invariants

1. Lock ownership is bound to a stable kernel object/handle and an OS-enforced lock primitive, not merely to a token stored at a pathname.
2. Release operates on the acquired handle/descriptor. It must never perform an ownership-check-then-pathname-unlink sequence.
3. Failed-acquisition cleanup may close only resources acquired by that attempt. It must never unlink or overwrite an object by pathname.
4. The lock object is persistent. Normal release unlocks/closes the handle; it does not unlink the lock file.
5. The lock namespace and its parent directory are established as a trusted capability. Untrusted principals must not be able to rename, replace, or delete the lock object or its parent.
6. Every open is relative to the retained trusted directory capability where the platform supports it. Pathname resolution must not silently substitute a different parent directory.
7. If lock-object identity, parent-directory identity, permissions/ACLs, or primitive semantics cannot be established, fail closed. Do not fall back to exclusive-create plus pathname unlink.
8. A lock token is diagnostic/correlation metadata, not the synchronization primitive and not proof of process liveness.
9. COMMIT_UNCERTAIN remains a durable recovery fence. No writer may proceed until exact generation reconciliation has been recorded and verified.
10. An ordinary operation error and a lock-release error must both remain machine-readable. A release failure must never be hidden by the primary error.
11. No automatic stale-lock reclamation, PID/age takeover, or lock deletion is permitted.
12. Local-filesystem qualification does not imply network, synchronized-folder, multi-host, container-shared, or removable-media safety.

## 3. Candidate implementation architecture

### 3.1 Persistent lock object

Create the lock object once during a trusted setup operation, with restrictive owner-only permissions/ACLs. Keep it present across normal transactions and process restarts. Do not rotate it by unlinking/recreating it during ordinary release.

The lock directory must be protected against untrusted rename/create/delete operations. Record its stable identity and the lock object's stable identity using the platform's handle metadata. Each transaction opens the expected object relative to the retained/validated directory capability and verifies that the opened handle refers to the expected object before attempting the OS lock.

If the object is missing, replaced, has unexpected ownership/ACLs, or has an identity mismatch, stop and require Owner-reviewed maintenance. Do not silently create a replacement lock object during ordinary journal access.

### 3.2 OS-enforced lock

Use a reviewed native adapter that locks the persistent object through its open handle and holds that lock for the entire transaction, including read, mutation, snapshot publication, read-back, and any required reconciliation.

Candidate primitives must be selected and qualified per platform; examples include an appropriate POSIX advisory lock on Linux/macOS and a Windows handle-based locking primitive. These are candidates, not a claim of equivalence or current implementation. The adapter must specify blocking/nonblocking behavior, process/thread semantics, close semantics, interruption behavior, and filesystem limitations.

The current Node/Bun openSync(..., 'wx') lock-file implementation does not provide this handle-bound release contract. Do not describe it as fixed by adding an inode check before unlink. If no reviewed native adapter is available, the durable journal remains disabled outside its explicitly limited development/test use.

### 3.3 Lock-object replacement threat boundary

An advisory lock is generally associated with an opened object, not with a pathname. If an actor can rename the persistent lock object and create a replacement at the same pathname, a second process may open and lock the replacement object independently.

Therefore handle-bound locking alone is insufficient against an actor who can mutate the lock directory. The trusted directory's owner and ACL/permissions are part of the security boundary. Tests must prove that untrusted principals cannot replace the lock object under the declared deployment permissions. If the platform cannot enforce this boundary, the platform is not qualified.

If an adversarial test harness forcibly substitutes the path despite the declared permission boundary, the adapter must detect the identity mismatch before any journal mutation and fail closed; it must not unlink either object or continue using a replacement. This test does not replace the OS permission test.

### 3.4 Release and failure behavior

- Release calls the OS unlock operation on the exact acquired handle, then closes that handle.
- The persistent lock file remains in place.
- If unlock or close fails, return a typed lock-release failure and retain all journal evidence. The adapter must not attempt pathname cleanup.
- If a transaction is already COMMIT_UNCERTAIN, preserve the lock/fence and return the uncertain outcome. Do not unlock merely because the JavaScript stack is unwinding.
- If a normal transaction error and unlock/close failure both occur, return a compound result preserving both errors.
- A process crash should cause the OS to release the process-held lock according to the qualified primitive semantics; this does not authorize deletion/recreation of the persistent lock object.
- Recovery of a durable uncertain generation is a separate authenticated maintenance operation. It must reconcile exact snapshot digest/revision and record an external recovery receipt before writers resume.

## 4. Deterministic adversarial test plan

Tests must use isolated temporary directories and independent processes where process semantics matter. Filesystem fault injection may use a Proxy, but a Proxy test alone does not prove kernel locking or permission behavior. Every test records the original lock object's identity and hashes of any evidence objects.

### LA-01 — normal release cannot unlink a replacement

1. Acquire the lock through the candidate native adapter and retain its handle.
2. In a privileged test harness, attempt to rename the lock pathname and create a different object at that pathname while the lock is held.
3. Verify the attempt is denied by the declared directory permission boundary. If a test-only forced substitution bypasses that boundary, the adapter must detect identity mismatch before mutation.
4. Release the original handle.
5. Assert release never unlinks the replacement or the original persistent lock object; the original handle is the only object unlocked.
6. Assert the next acquisition either locks the same expected object or fails closed on identity mismatch.

### LA-02 — failed acquisition cleanup cannot remove another owner's lock

1. Process A opens the persistent lock object and acquires the OS lock.
2. Process B opens the same object and attempts nonblocking acquisition; it must receive BUSY.
3. Inject metadata-write, validation, or cancellation failure in B after its open but before successful acquisition.
4. B closes only its own handle. It performs no unlink, rename, truncate, or metadata overwrite.
5. Assert A's handle and lock remain valid; the persistent object identity and bytes are unchanged.
6. Assert a third process still receives BUSY until A releases.

### LA-03 — pathname substitution before open

1. Capture the trusted directory and expected lock-object identities.
2. Replace the pathname before a new transaction opens it, using a privileged harness.
3. Assert the newly opened object's identity differs from the expected identity.
4. Assert the adapter returns a typed identity/capability failure before reading or writing the journal.
5. Assert neither original nor replacement object is removed or overwritten.

### LA-04 — replacement after open

1. Open the expected persistent lock object and acquire the native lock.
2. Attempt pathname replacement after open.
3. Verify directory permissions deny it. In a privileged forced-substitution variant, verify the adapter detects the namespace/object mismatch at the next required boundary and refuses further mutation.
4. Assert release acts only on the acquired handle and does not delete either object.

### LA-05 — concurrent release and acquisition

1. Start independent processes A and B behind a synchronization barrier.
2. A acquires the lock and pauses immediately before release.
3. B attempts acquisition and must remain BUSY.
4. A releases its handle.
5. B retries and may acquire only the same expected persistent lock object.
6. Assert no pathname deletion/recreation occurred and there was no overlap in critical sections.

### LA-06 — two recovery operators

1. Both operators read the same uncertain-generation receipt and request recovery.
2. Serialize recovery through a separate maintenance fence/Owner authorization.
3. Assert at most one recovery operation obtains the fence and consumes the one-time approval.
4. The losing operator receives conflict and changes no evidence.
5. Assert a replayed approval cannot authorize a different lock identity, journal path, or snapshot digest.

### LA-07 — COMMIT_UNCERTAIN fence survives process termination

1. Inject a post-rename read-back or directory-durability uncertainty.
2. Assert the transaction reports COMMIT_UNCERTAIN and leaves the writer fence held.
3. Terminate the process without orderly cleanup.
4. Reopen from a fresh process. The persistent OS lock may have been released by process death, so a separate durable uncertainty marker/activation state must continue to block ordinary writers.
5. Assert read-only inspection is available but mutation remains blocked.
6. Run explicit recovery against the exact generation digest/revision and a one-time Owner authorization.
7. Assert only a verified recovery receipt clears the durable uncertainty state.

This test is critical: an OS lock by itself is not a durable recovery fence after process death. The uncertainty marker must survive independently of the process-held lock.

### LA-08 — simultaneous transaction and unlock failure

1. Inject a primary transaction error.
2. Independently inject OS unlock or handle-close failure.
3. Assert the returned result preserves both errors and their order/identity.
4. Assert no pathname cleanup is attempted.
5. Assert subsequent writers fail closed until lock state is re-established safely.

### LA-09 — process crash and lock reacquisition

1. Process A acquires the OS lock and is terminated at controlled transaction boundaries.
2. Process B verifies the same persistent lock object identity and attempts acquisition.
3. B may acquire only after the OS primitive confirms A no longer holds the lock.
4. If primitive state is ambiguous, B returns BUSY/UNAVAILABLE; it must not infer staleness from PID or timestamp.
5. Verify all pre/post-commit outcomes against journal generation digests and the durable uncertainty marker.

### LA-10 — permissions and parent-directory protection

For each qualified OS/filesystem/runtime configuration:
- Verify untrusted principals cannot create, rename, replace, truncate, or delete the persistent lock object or its parent directory.
- Verify expected owner, mode/ACL inheritance, and handle identity.
- Test symlink, junction, reparse-point, bind-mount and parent-directory substitution as applicable.
- Repeat under the actual service identity, not only an administrator/test account.
- Fail qualification if the test cannot establish the trust boundary.

## 5. Required typed outcomes

The adapter should distinguish at least:
- ACQUIRED: expected persistent object locked by this handle.
- BUSY: another holder owns the OS lock.
- IDENTITY_MISMATCH: opened object or parent differs from the trusted capability.
- UNSUPPORTED: no reviewed primitive/semantics for this platform/filesystem.
- LOCK_RELEASE_FAILED: unlock/close failed; no pathname cleanup attempted.
- COMMIT_UNCERTAIN: generation activation or durability cannot be established; durable mutation fence remains.
- RECOVERY_REQUIRED: uncertainty marker exists and no valid recovery receipt clears it.

These are contract labels, not implemented API values.

## 6. Required implementation and qualification sequence

1. Establish deployment OS/version, filesystem/mount, storage type, runtime/version and service identity.
2. Select one platform/filesystem target; document the native locking and directory-capability APIs available in that runtime.
3. Prototype the native lock adapter in isolation. Do not connect it to production routes, stores, workers, Supabase or backup/restore.
4. Implement LA-01 through LA-10 with deterministic barriers, injected failures and independent processes.
5. Implement a durable uncertain-generation marker/receipt protocol that survives process termination and is bound to the exact journal generation.
6. Run the complete existing journal suite plus the adversarial suite on the exact target configuration.
7. Obtain independent security review of the source, test evidence, permission boundary and recovery protocol.
8. Only after all evidence passes may the Owner consider a separately authorized integration. No automatic lock recovery or production activation is implied.

## 7. Current disposition

- Current wx lock file remains as implemented; no code change is made by this document.
- Pathname token-check/unlink races remain unresolved in source.
- No stable-object/native lock adapter is implemented or selected.
- No durable uncertainty marker independent of a process-held lock is established by this design.
- COMMIT_UNCERTAIN currently retains the lock during the live process; process termination releases OS resources, so durable post-crash fencing still needs an explicit persistent protocol.
- Linux, macOS and Windows remain NOT QUALIFIED.
- No backup inventory, live backup inspection, lock recovery, deletion, production integration, deployment, permission change, or independent security review has occurred.


## 8. Source-grounded checkpoint and implementation test seams (2026-12-17)

This section records a fresh read-only review of PR #230 head 892a83196d4fd1daea94bdd6515e558ccd9f284e. It supersedes the old “Implementation target at authoring” as the latest reviewed source checkpoint; it does not assert that the earlier design was revalidated on any host OS.

### 8.1 Exact source behavior at this head

server/completionAgentJournal.ts still implements lock acquisition with openSync(lockPath, 'wx', 0o600), writes token/PID/timestamp metadata, fsyncs and closes the descriptor. If metadata write or fsync throws, it closes the descriptor and attempts unlinkSync(lockPath) by pathname. Normal release reads and parses the lock pathname, compares the token, and then calls unlinkSync(lockPath).

Consequently:
- failed-acquisition cleanup remains vulnerable to pathname substitution between close and unlink;
- normal release remains vulnerable to pathname substitution between token read and unlink;
- no native stable-object lock is held through the transaction;
- COMMIT_UNCERTAIN retains the pathname lock during the live process, but there is no independent durable uncertainty marker/anchor in this implementation.

These are source-level findings. No exploit, kernel primitive behavior, or production incident is claimed.

### 8.2 Existing injectable filesystem seam

The journal constructor accepts an injectable fs implementation. Existing tests use Proxy(fs, { get(...) { ... } }) to deterministically inject failures into openSync, writeSync, fsyncSync, renameSync, and related operations. This is a useful seam for deterministic pathname-race regression tests, but it does not simulate kernel lock semantics or prove OS permission boundaries.

A future regression test may pause the injected readFileSync after it has returned the original token, replace the lock pathname with a different file, then resume unlinkSync. The expected test outcome for the current implementation is that it demonstrates deletion of the replacement object. That is a vulnerability-reproduction test only; it must not be mistaken for an acceptable passing security test. After a stable-object adapter exists, the accepted test must instead prove that release never removes the replacement and that the persistent lock object remains present.

For failed-acquisition cleanup, an injected closeSync barrier can pause after the original descriptor is closed but before the cleanup unlink. A privileged fixture can replace the pathname during that pause. The current implementation is expected to demonstrate that cleanup removes the replacement. The corrected adapter must close only resources acquired by that attempt and must never issue a pathname unlink.

### 8.3 Test implementation ordering

1. Add the two vulnerability-reproduction tests as explicitly marked expected-failure/security-regression demonstrations only if the test runner can prevent them from being misreported as a passing security control; otherwise keep them as a separate non-default diagnostic harness.
2. Implement a selected native adapter in an isolated module only after the host OS, filesystem, runtime and service identity are established.
3. Add the accepted LA-01/LA-02 tests against the corrected adapter; do not count the current vulnerable behavior as passing.
4. Add independent-process and permission-boundary coverage for LA-03 through LA-10 on the declared target.
5. Do not weaken or rewrite existing journal tests to make the new adapter appear conformant. Preserve their original evidence and report any behavior changes explicitly.

### 8.4 Current disposition reaffirmed

- No source implementation or test files were changed by this review.
- No LA test is implemented or passed by this documentation update.
- No OS/filesystem/runtime target is selected or qualified.
- No marker/anchor, backup inventory, production integration, deployment, permission change, recovery or independent security review is completed.
