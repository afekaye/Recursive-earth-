# Issue #223 — isolated stable-inode lock prototype

Status: implementation slice only; not a qualified store commit primitive.

Parent checkpoint: PR #222 at \`c289edf9e35afbef41d71e2144c9f181320c65d2\`.
Scope: synthetic native test code under \`tests/native/\` only.

## What this slice implements

\`native_state_commit_lock.c\` is a test-only Linux prototype. It accepts an already-open trusted state-directory descriptor and:

1. Opens one fixed lock basename relative to that descriptor with \`O_NOFOLLOW\`, close-on-exec, and restrictive permissions.
2. Validates the opened file and named directory entry as a regular file owned by the effective UID, mode-private, and single-linked.
3. Acquires advisory \`flock(LOCK_EX | LOCK_NB)\` with a bounded wait. It never steals a lock based on PID, age, or timeout.
4. Keeps the lock descriptor open for the lifetime of an opaque in-process capability. It never unlinks the stable lock inode on release.
5. Revalidates device/inode identity against the directory entry before exposing and validating the capability. Substitution is a fail-closed error.
6. Advances a durable fencing generation before returning the capability. The generation is stored in two alternating 16-byte slots with a CRC32 integrity check. A torn update leaves the prior valid slot available; an empty first-use file is generation zero; malformed state fails closed.
7. Calls \`fsync\` on the lock file and containing directory before returning the new generation.

The native test harness covers independent-process serialization, bounded contention, kernel lock release after SIGKILL, symlink rejection, malformed generation evidence, generation progression, and lock-inode substitution detection.

## What this slice does NOT implement

- It does not commit a primary state file and \`.last-good\` pair.
- It does not implement state generation/digest compare-and-swap.
- It does not provide atomic rollback, recovery markers, or crash/restart validation at each state-file replacement boundary.
- It does not modify \`RecursiveEarthStore\`, any production persistence caller, archive code, or the receipt drainer.
- It does not provide a Node-API binding or production runtime integration.
- It does not establish hard-power-loss safety.

The lock is advisory. Every writer must participate in the same protocol; a non-participating writer can ignore it. The trusted directory descriptor and service identity are part of the caller's security contract. Device/inode revalidation detects lock-path substitution at validation points but does not make a directory writable by an adversarial same-UID process safe.

## Platform and filesystem statement

This prototype is Linux-only and returns \`ENOTSUP\` on other operating systems. The use of \`flock\` does not establish generic Linux filesystem support. The current CI runner is a compile/test environment, not proof of a qualified filesystem. ext4 and XFS are candidate local filesystems for separate disposable-VM qualification. NFS, SMB, overlay/unknown filesystems, and all untested configurations remain unsupported and must fail closed in any future caller.

## Required next gates

1. Obtain exact-head CI for the native lock tests and all inherited PR #220/#222 checks.
2. Review the native implementation independently, especially generation-slot durability and lock-inode substitution behavior.
3. Add the isolated synthetic state-file transaction layer: exact base digest/generation comparison under the lock, typed stale conflict, byte-for-byte preservation of both files on conflict, primary/last-good commit and rollback.
4. Add failure injection after acquisition, each replacement, directory sync, rollback, and response; terminate and restart processes at each boundary.
5. Qualify supported filesystem/mount combinations in disposable environments. Do not infer ext4/XFS support from an Ubuntu runner without recording the actual filesystem and mount options.
6. Only after independent review and the complete failure matrix may a separate proposal address all production writers. No production activation is part of this issue.

## Safety boundary

No database, production state, protected root, \`re_descendants\`, RECOIN, permission, deployment, or merge action is performed by this prototype.
