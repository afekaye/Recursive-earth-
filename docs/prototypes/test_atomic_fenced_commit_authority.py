import hashlib
import hmac
import threading
import unittest
from atomic_fenced_commit_authority import (
    AtomicCommitAuthorityModel, CommitConflict, CommitRejected,
    CommitState, StorageDurabilityReceipt, WriterLease,
    durability_receipt_payload,
)

D0 = hashlib.sha256(b"initial").hexdigest()
B1 = b"candidate-1"
B2 = b"candidate-2"
D1 = hashlib.sha256(B1).hexdigest()
D2 = hashlib.sha256(B2).hexdigest()
TEST_KEY = b"test-only-storage-receipt-key"

def make_receipt(data=B1, *, object_id="object-1", object_version="version-0001", retained_until=5000,
                 issuer="test-storage", key=TEST_KEY):
    unsigned = StorageDurabilityReceipt(
        object_id=object_id, object_version=object_version, digest=hashlib.sha256(data).hexdigest(),
        size_bytes=len(data), retained_until=retained_until,
        issuer=issuer, signature="0" * 64,
    )
    signature = hmac.new(key, durability_receipt_payload(unsigned), hashlib.sha256).hexdigest()
    return StorageDurabilityReceipt(
        object_id=unsigned.object_id, object_version=unsigned.object_version, digest=unsigned.digest,
        size_bytes=unsigned.size_bytes, retained_until=unsigned.retained_until,
        issuer=unsigned.issuer, signature=signature,
    )

class AtomicFencedCommitTests(unittest.TestCase):
    def setUp(self):
        self.lease = WriterLease(9, "lease-token-A", True)
        self.authority = AtomicCommitAuthorityModel(
            CommitState(4, 12, D0, 20), self.lease,
            trusted_receipt_keys={"test-storage": TEST_KEY},
            minimum_retention_seconds=3600, clock=lambda: 1000,
        )

    def request(self, key, data=B1, receipt=None, epoch=13, lease_epoch=9,
                token="lease-token-A", generation=4, version=20,
                current_epoch=12, current_digest=D0):
        return self.authority.commit(
            idempotency_key=key, lease_epoch=lease_epoch, lease_token=token,
            expected_generation=generation, expected_manifest_version=version,
            expected_current_epoch=current_epoch, expected_current_digest=current_digest,
            candidate_epoch=epoch, candidate_bytes=data,
            durability_receipt=receipt or make_receipt(data),
        )

    def test_atomic_commit_uses_digest_of_verified_bytes(self):
        receipt = self.request("txn-1")
        self.assertEqual((receipt.generation, receipt.epoch, receipt.manifest_version), (5, 13, 21))
        self.assertEqual(self.authority.read_state().state_digest, D1)

    def test_candidate_substitution_is_rejected(self):
        with self.assertRaisesRegex(CommitRejected, "do not match"):
            self.request("substitution", data=B2, receipt=make_receipt(B1))
        self.assertEqual(self.authority.read_state(), CommitState(4, 12, D0, 20))

    def test_forged_receipt_signature_is_rejected(self):
        valid = make_receipt()
        forged = StorageDurabilityReceipt(
            valid.object_id, valid.object_version, valid.digest, valid.size_bytes, valid.retained_until,
            valid.issuer, "f" * 64,
        )
        with self.assertRaisesRegex(CommitRejected, "signature invalid"):
            self.request("forged", receipt=forged)

    def test_untrusted_receipt_issuer_is_rejected(self):
        receipt = make_receipt(issuer="unknown-storage")
        with self.assertRaisesRegex(CommitRejected, "untrusted"):
            self.request("untrusted", receipt=receipt)

    def test_expired_or_short_retention_receipt_is_rejected(self):
        receipt = make_receipt(retained_until=3000)
        with self.assertRaisesRegex(CommitRejected, "retention"):
            self.request("short-retention", receipt=receipt)

    def test_receipt_size_mismatch_is_rejected(self):
        valid = make_receipt()
        bad = StorageDurabilityReceipt(
            valid.object_id, valid.object_version, valid.digest, valid.size_bytes + 1,
            valid.retained_until, valid.issuer, valid.signature,
        )
        with self.assertRaisesRegex(CommitRejected, "byte length"):
            self.request("size-mismatch", receipt=bad)

    def test_receipt_object_id_is_required(self):
        receipt = make_receipt(object_id="")
        with self.assertRaisesRegex(CommitRejected, "object identifier"):
            self.request("missing-object", receipt=receipt)

    def test_immutable_object_version_is_required(self):
        receipt = make_receipt(object_version="")
        with self.assertRaisesRegex(CommitRejected, "object version"):
            self.request("missing-object-version", receipt=receipt)

    def test_object_version_is_covered_by_receipt_signature(self):
        valid = make_receipt()
        tampered = StorageDurabilityReceipt(
            valid.object_id, "version-0002", valid.digest, valid.size_bytes,
            valid.retained_until, valid.issuer, valid.signature,
        )
        with self.assertRaisesRegex(CommitRejected, "signature invalid"):
            self.request("tampered-version", receipt=tampered)

    def test_malformed_receipt_field_types_are_rejected(self):
        valid = make_receipt()
        malformed = StorageDurabilityReceipt(
            valid.object_id, valid.object_version, valid.digest, "11", valid.retained_until,
            valid.issuer, valid.signature,
        )
        with self.assertRaisesRegex(CommitRejected, "byte length"):
            self.request("malformed-size", receipt=malformed)
        malformed_issuer = StorageDurabilityReceipt(
            valid.object_id, valid.object_version, valid.digest, valid.size_bytes, valid.retained_until,
            [], valid.signature,
        )
        with self.assertRaisesRegex(CommitRejected, "issuer"):
            self.request("malformed-issuer", receipt=malformed_issuer)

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

    def test_epoch_skip_is_rejected(self):
        with self.assertRaises(CommitRejected):
            self.request("skip", epoch=14)

    def test_idempotent_retry_revalidates_bytes_and_receipt(self):
        first = self.request("idempotent")
        second = self.request("idempotent")
        self.assertEqual(first, second)
        with self.assertRaises(CommitRejected):
            self.request("idempotent", data=B2, receipt=make_receipt(B1))
        self.assertEqual(self.authority.read_state().generation, 5)

    def test_idempotency_key_cannot_be_reused_for_different_candidate(self):
        self.request("same-key")
        with self.assertRaises(CommitConflict):
            self.request("same-key", data=B2)

    def test_revoked_writer_cannot_replay_old_idempotency_receipt(self):
        self.request("committed")
        self.authority.replace_lease(WriterLease(10, "lease-token-B", True))
        with self.assertRaises(CommitRejected):
            self.request("committed")

    def test_two_concurrent_writers_cannot_both_commit_same_expected_state(self):
        barrier = threading.Barrier(2)
        results = []
        def worker(key, data):
            barrier.wait()
            try:
                results.append(("ok", self.request(key, data=data)))
            except Exception as exc:
                results.append(("error", type(exc).__name__))
        a = threading.Thread(target=worker, args=("race-A", B1))
        b = threading.Thread(target=worker, args=("race-B", B2))
        a.start(); b.start(); a.join(); b.join()
        self.assertEqual(sum(1 for kind, _ in results if kind == "ok"), 1)
        self.assertEqual(sum(1 for kind, _ in results if kind == "error"), 1)
        self.assertEqual(self.authority.read_state().generation, 5)

if __name__ == "__main__":
    unittest.main()
