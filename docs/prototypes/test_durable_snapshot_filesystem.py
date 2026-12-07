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

class CreateDestinationAt:
    def __init__(self, destination, payload):
        self.destination = destination
        self.payload = payload
    def __call__(self, point):
        if point == "after_snapshot_file_fsync":
            self.destination.write_bytes(self.payload)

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

    def _old_commit_survives(self, point):
        store = DurableSnapshotStore(self.root, CrashAt(point))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        reader = DurableSnapshotStore(self.root)
        with self.assertRaises(SnapshotQuarantined):
            reader.recover()
        recovered, data = reader._read_committed()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")
        self.assertTrue((self.root / "INSTALLING.json").exists())

    def test_crash_after_transaction_fsync_keeps_old_commit(self):
        self._old_commit_survives("after_transaction_fsync")

    def test_crash_after_snapshot_file_fsync_keeps_old_commit(self):
        self._old_commit_survives("after_snapshot_file_fsync")

    def test_crash_after_snapshot_replace_preserves_candidate_and_old_commit(self):
        store = DurableSnapshotStore(self.root, CrashAt("after_snapshot_replace"))
        with self.assertRaises(RuntimeError):
            store.install(b"candidate", 1)
        candidate = list(self.root.glob("snapshot-1-*.bin"))[0]
        reader = DurableSnapshotStore(self.root)
        with self.assertRaises(SnapshotQuarantined):
            reader.recover()
        recovered, data = reader._read_committed()
        self.assertEqual(recovered["sequence"], 0)
        self.assertEqual(data, b"committed-v0")
        self.assertTrue(candidate.exists())
        self.assertTrue((self.root / "INSTALLING.json").exists())

    def test_crash_after_snapshot_directory_fsync_keeps_old_commit(self):
        self._old_commit_survives("after_snapshot_directory_fsync")

    def test_crash_after_manifest_file_fsync_keeps_old_commit(self):
        self._old_commit_survives("after_manifest_file_fsync")

    def _new_commit_recovers(self, point):
        store = DurableSnapshotStore(self.root, CrashAt(point))
        with self.assertRaises(RuntimeError):
            store.install(b"committed-v1", 1)
        recovered, data = DurableSnapshotStore(self.root).recover()
        self.assertEqual(recovered["sequence"], 1)
        self.assertEqual(data, b"committed-v1")

    def test_crash_after_manifest_replace_recovers_new_commit(self):
        self._new_commit_recovers("after_manifest_replace")
        self.assertFalse((self.root / "INSTALLING.json").exists())

    def test_crash_after_manifest_directory_fsync_recovers_new_commit(self):
        self._new_commit_recovers("after_manifest_directory_fsync")

    def test_crash_after_transaction_cleanup_recovers_new_commit(self):
        self._new_commit_recovers("after_transaction_cleanup")

    def test_tampered_snapshot_is_quarantined(self):
        current = json.loads((self.root / "CURRENT.json").read_bytes())
        (self.root / current["snapshot"]).write_bytes(b"tampered")
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()

    def test_tampered_manifest_is_quarantined(self):
        (self.root / "CURRENT.json").write_text('{"sequence":999}')
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()

    def test_malformed_transaction_marker_is_quarantined_and_preserved(self):
        marker = self.root / "INSTALLING.json"
        marker.write_text("{}")
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()
        self.assertTrue(marker.exists())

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

    def test_marker_cannot_delete_retained_historical_snapshot(self):
        old_manifest = json.loads((self.root / "CURRENT.json").read_bytes())
        old_path = self.root / old_manifest["snapshot"]
        self.store.install(b"committed-v1", 1)
        marker = {"sequence": old_manifest["sequence"],
                  "snapshot": old_manifest["snapshot"],
                  "sha256": old_manifest["sha256"]}
        (self.root / "INSTALLING.json").write_bytes(
            json.dumps(marker, sort_keys=True, separators=(",", ":")).encode()
        )
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()
        self.assertTrue(old_path.exists())
        current, data = self.store._read_committed()
        self.assertEqual(current["sequence"], 1)
        self.assertEqual(data, b"committed-v1")
        self.assertTrue((self.root / "INSTALLING.json").exists())

    def test_marker_filename_must_bind_exact_sequence_and_digest(self):
        old_manifest = json.loads((self.root / "CURRENT.json").read_bytes())
        marker = {"sequence": 9, "snapshot": old_manifest["snapshot"],
                  "sha256": old_manifest["sha256"]}
        (self.root / "INSTALLING.json").write_text(json.dumps(marker))
        with self.assertRaises(SnapshotQuarantined):
            DurableSnapshotStore(self.root).recover()
        self.assertTrue((self.root / old_manifest["snapshot"]).exists())
        self.assertTrue((self.root / "INSTALLING.json").exists())

    def test_uncommitted_candidate_is_preserved_and_store_quarantined(self):
        candidate_data = b"uncommitted-candidate"
        candidate_digest = hashlib.sha256(candidate_data).hexdigest()
        candidate_name = f"snapshot-2-{candidate_digest}.bin"
        candidate_path = self.root / candidate_name
        candidate_path.write_bytes(candidate_data)
        marker = {"sequence": 2, "snapshot": candidate_name, "sha256": candidate_digest}
        (self.root / "INSTALLING.json").write_text(json.dumps(marker))
        reader = DurableSnapshotStore(self.root)
        with self.assertRaises(SnapshotQuarantined):
            reader.recover()
        self.assertTrue(candidate_path.exists())
        self.assertTrue((self.root / "INSTALLING.json").exists())
        current, data = reader._read_committed()
        self.assertEqual(current["sequence"], 0)
        self.assertEqual(data, b"committed-v0")

    def test_recovery_preserves_stale_manifest_temp_evidence(self):
        self.store.install(b"committed-v1", 1)
        current = json.loads((self.root / "CURRENT.json").read_bytes())
        marker = {"sequence": current["sequence"], "snapshot": current["snapshot"],
                  "sha256": current["sha256"]}
        (self.root / "INSTALLING.json").write_text(json.dumps(marker))
        temp_path = self.root / "CURRENT.json.tmp"
        temp_path.write_bytes(b"uncommitted manifest evidence")
        recovered, data = self.store.recover()
        self.assertEqual(recovered["sequence"], 1)
        self.assertEqual(data, b"committed-v1")
        self.assertTrue(temp_path.exists())

    def test_existing_candidate_path_is_never_overwritten(self):
        payload = b"candidate-v1"
        digest = hashlib.sha256(payload).hexdigest()
        destination = self.root / f"snapshot-1-{digest}.bin"
        preserved = b"pre-existing unowned snapshot evidence"
        destination.write_bytes(preserved)
        with self.assertRaisesRegex(SnapshotError, "pre-existing snapshot artifact"):
            self.store.install(payload, 1)
        self.assertEqual(destination.read_bytes(), preserved)
        self.assertFalse((self.root / "INSTALLING.json").exists())

    def test_destination_created_after_preflight_is_never_overwritten(self):
        payload = b"candidate-race"
        digest = hashlib.sha256(payload).hexdigest()
        destination = self.root / f"snapshot-1-{digest}.bin"
        preserved = b"racing unowned artifact"
        store = DurableSnapshotStore(self.root, CreateDestinationAt(destination, preserved))
        with self.assertRaisesRegex(SnapshotError, "refusing to overwrite"):
            store.install(payload, 1)
        self.assertEqual(destination.read_bytes(), preserved)
        self.assertTrue((self.root / "INSTALLING.json").exists())
        self.assertTrue((self.root / (destination.name + ".tmp")).exists())

if __name__ == "__main__":
    unittest.main()
