import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from durable_snapshot_filesystem import DurableSnapshotStore, SnapshotError, SnapshotQuarantined


class CrashAt:
    def __init__(self, target):
        self.target = target

    def __call__(self, point):
        if point == self.target:
            raise RuntimeError("simulated process interruption at " + point)


class DurableSnapshotFilesystemTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.store = DurableSnapshotStore(self.root)
        self.store.initialize(b"committed-v0")

    def test_normal_install_preserves_previous_immutable_snapshot(self):
        old = json.loads((self.root / "CURRENT.json").read_bytes())
        new_store = DurableSnapshotStore(self.root)
        new_store.install(b"committed-v1", 1)
        current, data = new_store.recover()
        self.assertEqual(data, b"committed-v1")
        self.assertEqual(current["sequence"], 1)
        self.assertTrue((self.root / old["snapshot"]).exists())

    def test_crash_after_transaction_fsync_keeps_old_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_transaction_fsync"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")

    def test_crash_after_snapshot_file_fsync_keeps_old_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_snapshot_file_fsync"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")

    def test_crash_after_snapshot_replace_keeps_old_commit_and_removes_candidate(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_snapshot_replace"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        candidate = list(self.root.glob("snapshot-1-*.bin"))[0]
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")
        self.assertFalse(candidate.exists())

    def test_crash_after_snapshot_directory_fsync_keeps_old_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_snapshot_directory_fsync"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")

    def test_crash_after_manifest_file_fsync_keeps_old_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_manifest_file_fsync"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")

    def test_crash_after_manifest_replace_recovers_new_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_manifest_replace"))
        with self.assertRaises(RuntimeError):
            store.install(b"committed-v1", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 1)
        self.assertEqual(data, b"committed-v1")
        self.assertFalse((self.root / "INSTALLING.json").exists())

    def test_crash_after_manifest_directory_fsync_recovers_new_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_manifest_directory_fsync"))
        with self.assertRaises(RuntimeError):
            store.install(b"committed-v1", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 1)
        self.assertEqual(data, b"committed-v1")

    def test_crash_after_transaction_cleanup_recovers_new_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_transaction_cleanup"))
        with self.assertRaises(RuntimeError):
            store.install(b"committed-v1", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 1)
        self.assertEqual(data, b"committed-v1")

    def test_tampered_snapshot_is_quarantined(self):
        current = json.loads((self.root / "CURRENT.json").read_bytes())
        (self.root / current["snapshot"]).write_bytes(b"tampered")
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()

    def test_tampered_manifest_is_quarantined(self):
        (self.root / "CURRENT.json").write_text('{"sequence":999}')
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()

    def test_sequence_rollback_and_concurrent_install_marker_are_blocked(self):
        with self.assertRaises(SnapshotError):
            self.store.install(b"rollback", 0)
        (self.root / "INSTALLING.json").write_text("{}")
        with self.assertRaises(SnapshotError):
            self.store.install(b"another", 1)

    def test_missing_committed_manifest_never_promotes_candidate(self):
        (self.root / "CURRENT.json").unlink()
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()


if __name__ == "__main__":
    unittest.main()
