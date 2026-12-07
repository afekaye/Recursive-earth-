import unittest
from independent_anti_rollback_anchor import (
    AnchorConflict, AnchorUnavailable, AntiRollbackGate, MemoryAnchorForTests,
    RollbackDetected, AnchorRecord, RecoveryRequired,
)

D0 = "0" * 64
D1 = "1" * 64
D2 = "2" * 64

class AntiRollbackAnchorTests(unittest.TestCase):
    def setUp(self):
        self.anchor = MemoryAnchorForTests(7, D0)
        self.gate = AntiRollbackGate(self.anchor)

    def test_matching_local_state_is_authorized(self):
        record = self.gate.authorize(7, D0)
        self.assertEqual(record.epoch, 7)

    def test_restored_older_filesystem_epoch_is_rejected(self):
        with self.assertRaises(RollbackDetected):
            self.gate.authorize(4, D0)

    def test_local_epoch_ahead_cannot_self_authorize(self):
        with self.assertRaises(RollbackDetected):
            self.gate.authorize(8, D1)

    def test_same_epoch_but_different_state_is_rejected(self):
        with self.assertRaises(RollbackDetected):
            self.gate.authorize(7, D1)

    def test_anchor_unavailable_denies_admission(self):
        self.anchor.available = False
        with self.assertRaises(AnchorUnavailable):
            self.gate.authorize(7, D0)

    def test_invalid_anchor_advance_receipt_is_rejected(self):
        class BadReceiptAnchor(MemoryAnchorForTests):
            def compare_and_advance(self, expected_generation, next_epoch, state_digest):
                super().compare_and_advance(expected_generation, next_epoch, state_digest)
                return AnchorRecord(next_epoch - 1, state_digest, expected_generation + 1)
        gate = AntiRollbackGate(BadReceiptAnchor(7, D0))
        current = gate.authorize(7, D0)
        with self.assertRaises(AnchorUnavailable):
            gate.commit(current, 8, D1)

    def test_anchor_ahead_after_crash_recovers_only_matching_staged_candidate(self):
        current = self.gate.authorize(7, D0)
        self.gate.commit(current, 8, D1)
        with self.assertRaises(RecoveryRequired):
            self.gate.authorize(7, D0)
        recovered = self.gate.recover_candidate(7, D0, 8, D1)
        self.assertEqual(recovered.epoch, 8)

    def test_anchor_ahead_without_matching_candidate_requires_quarantine(self):
        current = self.gate.authorize(7, D0)
        self.gate.commit(current, 8, D1)
        with self.assertRaises(RecoveryRequired):
            self.gate.recover_candidate(7, D0, 8, D2)

    def test_commit_advances_anchor_exactly_one_epoch(self):
        current = self.gate.authorize(7, D0)
        updated = self.gate.commit(current, 8, D1)
        self.assertEqual((updated.epoch, updated.state_digest, updated.generation), (8, D1, 1))
        self.assertEqual(self.gate.authorize(8, D1), updated)

    def test_stale_generation_cannot_overwrite_newer_anchor(self):
        stale = self.gate.authorize(7, D0)
        self.gate.commit(stale, 8, D1)
        with self.assertRaises(AnchorConflict):
            self.gate.commit(stale, 8, D2)
        self.assertEqual(self.anchor.read().state_digest, D1)

    def test_epoch_skip_and_invalid_digest_are_rejected(self):
        current = self.gate.authorize(7, D0)
        with self.assertRaises(RollbackDetected):
            self.gate.commit(current, 9, D1)
        with self.assertRaises(RollbackDetected):
            self.gate.commit(current, 8, "not-a-digest")

    def test_corrupt_local_metadata_fails_closed(self):
        for epoch, digest in [(-1, D0), (7, "bad"), (True, D0)]:
            with self.subTest(epoch=epoch, digest=digest):
                with self.assertRaises(RollbackDetected):
                    self.gate.authorize(epoch, digest)

if __name__ == "__main__":
    unittest.main()
