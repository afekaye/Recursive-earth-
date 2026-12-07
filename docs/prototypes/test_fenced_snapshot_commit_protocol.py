import hashlib
import unittest
from independent_anti_rollback_anchor import (
    AnchorRecord, AnchorUnavailable, AntiRollbackGate, MemoryAnchorForTests,
    RecoveryRequired, RollbackDetected,
)
from fenced_snapshot_commit_protocol import CommitDenied, FencedSnapshotCommit

D0 = hashlib.sha256(b"old").hexdigest()
class FakeFence:
    def __init__(self): self.current = True
    def assert_current(self):
        if not self.current: raise RuntimeError("stale fence")

class Harness:
    def __init__(self):
        self.anchor = MemoryAnchorForTests(3, D0)
        self.gate = AntiRollbackGate(self.anchor)
        self.fence = FakeFence()
        self.staged = {}
        self.published = (3, D0)
        self.fail_publish = False
        self.coordinator = FencedSnapshotCommit(
            self.gate, self.fence, self.stage, self.verify, self.publish
        )
    def stage(self, epoch, payload, digest):
        self.staged[epoch] = (payload, digest)
    def verify(self, epoch, digest):
        entry = self.staged.get(epoch)
        return bool(entry and hashlib.sha256(entry[0]).hexdigest() == digest == entry[1])
    def publish(self, epoch, digest):
        if self.fail_publish: raise OSError("simulated manifest publish failure")
        if not self.verify(epoch, digest): raise ValueError("candidate mismatch")
        self.published = (epoch, digest)

class FencedSnapshotCommitTests(unittest.TestCase):
    def setUp(self): self.h = Harness()

    def test_normal_commit_stages_anchors_then_publishes(self):
        result = self.h.coordinator.commit(3, D0, b"new-state")
        self.assertEqual(result.epoch, 4)
        self.assertEqual(self.h.published, (4, hashlib.sha256(b"new-state").hexdigest()))

    def test_stale_writer_is_denied_before_staging(self):
        self.h.fence.current = False
        with self.assertRaises(CommitDenied):
            self.h.coordinator.commit(3, D0, b"candidate")
        self.assertEqual(self.h.staged, {})

    def test_unavailable_anchor_does_not_publish(self):
        self.h.anchor.available = False
        with self.assertRaises(AnchorUnavailable):
            self.h.coordinator.commit(3, D0, b"candidate")
        self.assertEqual(self.h.published, (3, D0))

    def test_unverified_candidate_does_not_advance_anchor(self):
        self.h.coordinator.verify_staged = lambda _e, _d: False
        with self.assertRaises(CommitDenied):
            self.h.coordinator.commit(3, D0, b"candidate")
        self.assertEqual(self.h.anchor.read().epoch, 3)
        self.assertEqual(self.h.published, (3, D0))

    def test_anchor_advance_then_publish_failure_is_recoverable(self):
        payload = b"durable-candidate"
        digest = hashlib.sha256(payload).hexdigest()
        self.h.fail_publish = True
        with self.assertRaises(RecoveryRequired):
            self.h.coordinator.commit(3, D0, payload)
        self.assertEqual(self.h.anchor.read().epoch, 4)
        self.assertEqual(self.h.published, (3, D0))
        self.h.fail_publish = False
        self.h.coordinator.recover(3, D0, 4, digest)
        self.assertEqual(self.h.published, (4, digest))

    def test_recovery_refuses_missing_or_corrupt_candidate(self):
        payload = b"valid"
        digest = hashlib.sha256(payload).hexdigest()
        self.h.anchor.compare_and_advance(0, 4, digest)
        with self.assertRaises(RecoveryRequired):
            self.h.coordinator.recover(3, D0, 4, digest)

    def test_fence_loss_after_anchor_advance_prevents_publish(self):
        original = self.h.gate.commit
        def advance_then_lose_fence(expected, epoch, digest):
            record = original(expected, epoch, digest)
            self.h.fence.current = False
            return record
        self.h.gate.commit = advance_then_lose_fence
        with self.assertRaises(CommitDenied):
            self.h.coordinator.commit(3, D0, b"new")
        self.assertEqual(self.h.anchor.read().epoch, 4)
        self.assertEqual(self.h.published, (3, D0))

    def test_payload_must_be_bytes(self):
        with self.assertRaises(TypeError):
            self.h.coordinator.commit(3, D0, "not-bytes")

if __name__ == "__main__":
    unittest.main()
