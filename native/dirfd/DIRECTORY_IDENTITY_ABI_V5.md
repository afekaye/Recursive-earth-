# Native participant directory identity ABI v5

## Descriptor contract

`getDirectoryIdentity()` uses `fstat` on the already-open native directory descriptor. It returns ABI version 5, unsigned 64-bit device and inode values as Node-API BigInts, plus mode, UID and GID. It never resolves the original pathname.

The identity is intended as a durable participant-root locator for restart recovery on the same filesystem object. A coordinator must compare all returned fields after reopening a participant through its trusted root and fail closed on any mismatch. Filesystem/device implementations may change device numbering across environments; such a mismatch is a rejection, not permission to substitute another participant.

## Epoch separation

The ABI v5 root identity and ABI v4 `STATX_MNT_ID_UNIQUE` are separate:
- Persist ABI v5 device/inode/mode/owner fields as part of the participant's durable identity record.
- Capture ABI v4 mount ID only after reopening the participant in the current live mount namespace.
- Use that mount ID only for in-epoch substitution checks.
- Never persist or compare a prior boot's mount ID as a restart-stable value.

A future participant journal should also carry a durable random participant identifier and its journal digest; ABI v5 identity is not a cryptographic authenticator by itself. Recovery must validate the trusted root, the durable participant identifier, ABI v5 identity, policy and journal before admitting the participant into a new epoch.

## Current boundary

This change exposes the root descriptor identity and exact TypeScript validation helpers only. It does not implement participant journals, a global transaction coordinator, recovery gating, cross-directory publication or protected backup/checkpoint activation. Those effects remain fail-closed until the coordinator and fresh-process crash matrix are implemented and independently reviewed.
