# Native participant mount identity ABI v4

## Contract

`getMountIdentity()` reads `STATX_MNT_ID_UNIQUE` from the already-open directory descriptor with `statx(AT_EMPTY_PATH)`. It is an additional live mount-topology discriminator; it does not replace the exact descriptor-bound dev/inode/size/mode/timestamp identity already used by the native capability.

TypeScript code that depends on mount identity must call `requireNativeMountIdentityV4` and must fail closed when the adapter or kernel does not provide ABI v4.

## Snapshot and revalidation

`assertNativeMountIdentityV4Unchanged` re-reads the value from the retained descriptor and compares the full unsigned 64-bit value as a JavaScript `bigint`. A mismatch is a participant-identity failure. Never coerce this field to `number`.

The snapshot is valid only in the live mount namespace in which it was captured. `STATX_MNT_ID_UNIQUE` is **not a reboot-stable identifier** and must not be persisted as a cross-restart identity. Recovery must reopen each participant through its trusted root, validate the durable participant identity and policy, then capture a new live mount identity before admitting the participant into a newly recovered transaction epoch. A stale journal mount ID must never be compared as if it were stable across restart.

## Required acceptance tests before coordinator use

1. In a capability-qualified mount namespace, create two distinct directories on one filesystem, bind-mount one over the other, and prove that separately opened descriptors report distinct unique mount IDs even when device/inode observations alone would not distinguish the mount attachment.
2. Open a participant descriptor, capture its mount identity, replace the pathname with a bind-mounted alias, and prove that pathname re-resolution cannot substitute the already-pinned descriptor; opening the alias must produce a different live mount identity.
3. Exercise participant open/assert and journal recovery with a deliberately substituted mount attachment. Recovery must stop before publication, preserve global intent and participant evidence, and report a deterministic identity mismatch.
4. Restart the process and establish a new recovery epoch. Prove that recovery reopens and requalifies participants rather than trusting a persisted mount ID.
5. The privileged bind-mount test must run on a runner with the required mount-namespace and mount capabilities. An unsupported, skipped, or merely same-mount repeatability test is not acceptance. CI must expose the privileged qualification as a required check before multi-directory coordinator activation.

## Current boundary

The ABI v4 getter and live TypeScript snapshot revalidation helper are implemented. The ordinary native test covers BigInt fidelity, repeatability and same-mount child behavior. The privileged bind-mount substitution test, restart-epoch recovery qualification, journal integration and multi-directory transaction coordinator are **not implemented or accepted yet**. Do not activate cross-directory backup/checkpoint effects until those gates and the complete crash-recovery matrix pass.
