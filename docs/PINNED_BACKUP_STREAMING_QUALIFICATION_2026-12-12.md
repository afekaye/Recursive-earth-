# Streaming pinned backup and restore copy qualification

This test-only increment adds a bounded 64 KiB streaming copy operation over separately pinned source and destination directory capabilities.

- Source leaf is opened with the pinned directory adapter's no-follow regular-file checks.
- Destination staging is created exclusively.
- SHA-256 is computed while copying; partial writes and zero-progress writes are handled explicitly.
- Staging data is flushed before no-replace publication.
- Destination directory sync follows publication.
- Restore is modeled as a second independent pinned copy and digest comparison.
- A deterministic pre-publication interruption verifies that only the operation's own staging file is removed and an unrelated sentinel is preserved.

This remains a filesystem protocol test, not yet an integration into `SyntheticReceiptArchive.exportBackup()` or `restoreBackup()`. It does not yet cover manifest construction/validation, multi-segment generation consistency, source-manifest snapshot pinning, cross-process locking, or all failure points. No production code is changed.
