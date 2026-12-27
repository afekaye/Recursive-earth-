# Native participant mount identity ABI v4 prototype

**Status:** additive native/Node-API/TypeScript prototype; not yet wired into transaction journals or production root-gate call sites.  
**Parent:** PR #343 exact head dc007bb9b4000bed630882df3df779d722027d49.

## Implemented contract

The native C capability now exposes re_dir_get_mount_identity_v4().

- Queries statx on the already-open participant directory descriptor with AT_EMPTY_PATH and STATX_MNT_ID_UNIQUE.
- Requires the returned stx_mask to contain STATX_MNT_ID_UNIQUE.
- Returns ENOTSUP if the kernel/header/syscall does not support the unique mount ID; there is no fallback to st_dev, legacy STATX_MNT_ID, /proc parsing or pathname lookup.
- The returned C structure is explicitly versioned (identity_abi_version = 4) and carries an explicit RE_MOUNT_ID_UNIQUE_VALID flag.

The Node-API method getMountIdentity() serializes the unique ID as a JavaScript BigInt and returns:
- identityAbiVersion: 4
- mntIdUnique: bigint
- mntIdUniqueValid: true

TypeScript exposes NativeMountIdentityV4, an optional method on legacy directory capability adapters, a v4-specific capability type guard, and requireNativeMountIdentityV4() which rejects missing/invalid metadata and unsafe Number representations.

The Node-API integration test verifies the v4 version, explicit validity, BigInt type, stable repeated reads from the same descriptor and equal mount IDs for ordinary child directories on the same mount.

## Important limitations

- This is the participant-directory identity API only. It does not yet replace identityVersion v3 on per-entry file/directory metadata.
- The cross-directory transaction journal and receipt schemas are not yet migrated to persist and validate mnt_id_unique.
- Bind-mount distinctness and a capability-gated mount namespace integration test are not yet qualified.
- The unique mount ID is a live kernel/mount-namespace identity, not a reboot-stable identifier. A future journal migration must define restart/epoch semantics and must not compare stale IDs across reboot as if globally persistent.
- No production root gate, store, backup, archive, Owner proof or restore call site consumes this v4 value yet.
- Unsupported kernels fail closed for consumers that require v4; the old v3 API remains present for compatibility and must not be used where mount uniqueness is a security requirement.

## Acceptance gates still open

1. Propagate v4 mount identity into participant identity records and version the cross-directory journal/receipt schema.
2. Compare mount IDs as well as device/inode before participant locking and before cross-participant rename; reject different mount IDs even when st_dev matches.
3. Add bind-mount tests proving distinct IDs for two mounts of the same filesystem/device where supported; a skipped privileged test is not a pass.
4. Add restart/recovery tests for the mount-identity epoch policy.
5. Migrate all root-gated call sites and ensure no v3 fallback for strict mount-sensitive operations.
6. Obtain independent Agent 2 review of the exact final head.

No production changes, merge, deployment, DB/Supabase operation, backup deletion, protected-data change, RECOIN transaction, ledger append or cycle acceptance is part of this prototype.
