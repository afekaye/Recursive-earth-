import hashlib
import threading
import unittest
from atomic_fenced_commit_authority import (
    AtomicCommitAuthorityModel, CommitConflict, CommitRejected,
    CommitState, WriterLease,
)

D0 = hashlib.sha256(b"initial").hexdigest()
D1 = hashlib.sha256(b"candidate-1").hexdigest()
D2 = hashlib.sha256(b"candidate-2").hexdigest()

class AtomicFencedCommitTests(unittest.TestCase):
    def setUp(self):
        self.lease = WriterLease(9, "lease-token-A", True)
        self.authority = AtomicCommitAuthorityModel(CommitState(4, 12, D0, 20), self.lease)

    def request(self, key, digest=D1, epoch=13, lease_epoch=9, token="lease-token-A",
                generation=4, version=20, current_epoch=12, current_digest=D0, durable=True):
        return self.authority.commit(
            idempotency_key=key, lease_epoch=lease_epoch, lease_token=token,
            expected_generation=generation, expected_manifest_version=version,
            expected_current_epoch=current_epoch, expected_current_digest=current_digest,
            candidate_epoch=epoch, candidate_digest=digest, candidate_durable=durable,
        )

    def test_atomic_commit_updates_generation_epoch_and_manifest(self):
        receipt = self.request("txn-1")
        self.assertEqual((receipt.generation, receipt.epoch, receipt.manifest_version), (5, 13, 21))
        self.assertEqual(self.authority.read_state().state_digest, D1)

    def test_revoked_or_replaced_lease_denies_old_writer(self):
        self.authority.replace_lease(WriterLease(10, "lease-token-B", True))
        with self.assertRaises(CommitRejected):
            self.request("old-writer")

    def test_revoked_lease_denies_commit(self):
        self.authority.replace_lease(WriterLease(9, "lease-token-A", False))
        with self.assertRaises(CommitRejected):
            self.request("revoked")

    def test_stale_generation_or_manifest_version_conflicts(self):
        self.request("first")
        with self.assertRaises(CommitConflict):
            self.request("stale-second")

    def test_non_durable_candidate_is_never_published(self):
        with self.assertRaises(CommitRejected):
            self.request("not-durable", durable=False)
        self.assertEqual(self.authority.read_state(), CommitState(4, 12, D0, 20))

    def test_epoch_skip_and_digest_invalid_are_rejected(self):
        with self.assertRaises(CommitRejected):
            self.request("skip", epoch=14)
        with self.assertRaises(CommitRejected):
            self.request("bad-digest", digest="bad")

    def test_non_hex_or_noncanonical_digest_is_rejected(self):
        for invalid in ("g" * 64, "A" * 64):
            with self.subTest(digest=invalid[:4]):
                with self.assertRaises(CommitRejected):
                    self.request("invalid-digest-" + invalid[0], digest=invalid)
        self.assertEqual(self.authority.read_state(), CommitState(4, 12, D0, 20))

    def test_idempotent_retry_returns_original_receipt(self):
        first = self.request("idempotent")
        second = self.request("idempotent")
        self.assertEqual(first, second)
        self.assertEqual(self.authority.read_state().generation, 5)

    def test_idempotency_key_cannot_be_reused_for_different_candidate(self):
        self.request("same-key")
        with self.assertRaises(CommitConflict):
            self.request("same-key", digest=D2)

    def test_revoked_writer_cannot_replay_old_idempotency_receipt(self):
        self.request("committed")
        self.authority.replace_lease(WriterLease(10, "lease-token-B", True))
        with self.assertRaises(CommitRejected):
            self.request("committed")

    def test_two_concurrent_writers_cannot_both_commit_same_expected_state(self):
        barrier = threading.Barrier(2)
        results = []
        def worker(key, digest):
            barrier.wait()
            try:
                results.append(("ok", self.request(key, digest=digest)))
            except Exception as exc:
                results.append(("error", type(exc).__name__))
        a = threading.Thread(target=worker, args=("race-A", D1))
        b = threading.Thread(target=worker, args=("race-B", D2))
        a.start(); b.start(); a.join(); b.join()
        self.assertEqual(sum(1 for kind, _ in results if kind == "ok"), 1)
        self.assertEqual(sum(1 for kind, _ in results if kind == "error"), 1)
        self.assertEqual(self.authority.read_state().generation, 5)

if __name__ == "__main__":
    unittest.main()
