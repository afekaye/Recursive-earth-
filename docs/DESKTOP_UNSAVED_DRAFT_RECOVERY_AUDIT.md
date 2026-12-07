# Desktop Unsaved-Draft Recovery Boundary Audit — Cycle 133

**Finding:** RE-223 — desktop window metadata is recoverable, but the shared window-state mechanism does not persist or restore child-app draft contents. Its dirty flag is deliberately cleared both when writing a snapshot and when restoring one. A browser unload warning is only a graceful-navigation safeguard; it is not a crash-recovery mechanism.

## Objective

Trace the desktop window manager's persistence and dirty-work protection to determine whether unsaved work survives abrupt tab closure, browser/process crash, device restart, or power loss. This is a read-only audit. No application state, user draft, database, backup, permission, or source file was changed.

## Evidence and root cause

- `src/components/desktop/DesktopEnvironment.tsx`, blob `edf0466e844272e5d5706a2acba6a3163c30c905`, lines 359–379: the restore path loads a per-user window snapshot and restores window metadata, but maps every restored window to `isDirty: false`.
- The same file, lines 400–418: the persistence effect serializes window metadata after mapping every window to `isDirty: false`. The snapshot includes `windows` and `activeInstanceId`; it has no generic child-app draft payload or per-app recovery adapter contract.
- The same file, lines 662–678: child apps can report only a boolean dirty state through `handleSetWindowDirty`; the browser `beforeunload` handler requests a navigation warning while any window is dirty.
- `src/lib/useDirtySignal.ts`, blob `2c7db5ae2f47eec29b64d734c9f749d8921137f5`, lines 3–11: the shared hook forwards only a boolean to its parent; it does not capture or persist draft data.
- `src/lib/desktopWindowState.ts`, blob `92fe851441c5a7ba9431bbb26ed0495a82b82140`: snapshot validation covers window identifiers, bounds, flags, history and string params, not child-app document/form state.
- `tests/desktopWindowActions.test.ts`, blob `219effbbb94798725601a08c4ec26b8be0eaa277`: tests cover close/back/reset/sign-out dirty-window confirmation decisions. They do not test persistence and restoration of child drafts after abrupt termination.

The root cause is a boundary mismatch: the parent desktop knows whether a child is dirty, but receives no serializable draft, checkpoint, or recovery handle. The persisted snapshot therefore remembers which windows were open while intentionally erasing the dirty marker. If a child has unsaved in-memory state and the browser/process/device terminates before its own durable save, reopening the window cannot reconstruct that draft through this shared mechanism. This audit does **not** establish that every child app loses data; apps with their own durable save paths may recover independently. It establishes that the common desktop contract cannot guarantee recovery of unsaved child state.

## Impact and risk

- Potential irreversible loss of in-progress drafts on abrupt termination, beyond the normal close-confirmation flow.
- Restored windows may appear clean even though the prior session had unsaved work; the user is not told that a draft may be missing.
- The current tests can pass while the core unsaved-work recovery requirement remains unmet.
- Recovery storage must be user- and app-scoped, versioned, access-controlled and sensitive-data-aware; indiscriminate browser storage of arbitrary child state could create a confidentiality risk.

No actual data loss, crash, affected user session, or production incident was observed.

## Resolution options

**Preferred:** introduce a versioned per-app draft-recovery contract. Each app that supports editable work supplies a bounded, serializable checkpoint or durable recovery reference, a schema version, dirty state, last-saved timestamp and recovery policy. The desktop manager persists those records independently of window geometry and restores them only after validating user ownership, app identity, schema compatibility and integrity. A restored dirty draft must be explicitly identified to the user and offered for recovery; it must never be silently treated as saved.

**Alternative:** require each app to implement its own durable autosave/checkpoint path and expose a verified recovery-status interface to the desktop. The parent may continue persisting window metadata, but must not claim that generic window restoration preserves unsaved drafts. Apps without a durable draft mechanism should clearly warn users that abrupt termination can lose unsaved work.

Do not serialize arbitrary React component state, passwords, credentials, payment secrets, or unrestricted sensitive records into browser storage. Prefer app-owned, minimized draft schemas; use encryption and key handling appropriate to the threat model where sensitive drafts are permitted. Preserve existing per-app save flows and current IndexedDB records.

## Dependencies and approval

Owner approval is required before changing draft persistence formats, browser-storage contents, retention/cleanup behavior, encryption/key handling, or any app-specific data contract. Before implementation, inventory editable child apps and classify their draft data, existing save semantics, sensitivity, and recovery expectations. No SQL/Supabase migration or external sync is required for the first local-only design.

## Measurable acceptance criteria

1. A dirty child app can produce a bounded, versioned checkpoint without exposing credentials or unrelated user data.
2. A simulated abrupt termination after checkpoint creation restores the same draft content and app/window identity for the same user.
3. A dirty change occurring after the last checkpoint is clearly reported as potentially unrecovered; the system never falsely labels it saved.
4. Invalid, corrupt, stale-version, cross-user, or unauthorized checkpoints are rejected without overwriting the original recoverable record.
5. Clean drafts, explicit discard, and successful durable save follow documented cleanup rules; no cleanup occurs before verified commit.
6. Recovery handles multiple windows, duplicate app instances, offline mode, quota exhaustion, interrupted writes, migration and partial failures.
7. Tests prove no cross-user draft exposure, no credential persistence, no silent dirty-state clearing, and no regression to existing close/back/reset/sign-out confirmations.
8. Test crash/restart scenarios on supported desktop and mobile browsers; record exact browser/device matrix and results.

## Mandatory fix-or-solution status

- **Root cause/evidence:** documented above from current `main` source blobs.
- **Immediate fix:** not applied; changing persistence contracts and handling user drafts requires Owner approval.
- **Actionable alternative:** app-owned durable autosave/checkpoints with explicit recovery status, as described above.
- **Containment:** retain the current close and beforeunload warnings; add a truthful limitation notice before any release that represents generic window restoration as draft recovery. Do not change live UI without approval.
- **Approval blocker:** Owner decision on the draft persistence contract, data classification, local encryption requirements and retention policy.
- **Next action:** after approval, inventory each editable app and agree its checkpoint schema; then implement a local-only proof for one low-sensitivity app and independently test abrupt termination before expanding.
- **Verification:** static source inspection only. No runtime tests, browser crash simulations, builds, or device tests were executed.
- **Change boundary:** documentation only; no production source, SQL/Supabase, database, backups, permissions, canonical roots, descendants or RECOIN balances changed.

**Cycle acceptance:** distinct desktop data-recovery contract gap; root cause, evidence, risks, options, dependencies, approval blocker, measurable acceptance tests and next action recorded.
