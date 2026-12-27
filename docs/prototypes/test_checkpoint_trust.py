import copy
import unittest

from checkpoint_trust import (
    CheckpointTrustError, DenyAllCheckpointVerifier, SyntheticHmacCheckpointVerifier,
    checkpoint_digest, make_synthetic_signature, verify_checkpoint_attestation,
)
from journal_v2_approval import InMemoryNonceRegistry


class CheckpointTrustTests(unittest.TestCase):
    def setUp(self):
        self.key = b"checkpoint-synthetic-test-key"
        self.verifier = SyntheticHmacCheckpointVerifier({"k1": self.key})
        self.nonces = InMemoryNonceRegistry()
        self.checkpoint = {"version": 1, "global_seq": 7, "last_hash": "a" * 64,
                           "tasks": [], "state_hash": "b" * 64}
        self.receipt = {
            "owner_id": "owner-1", "actor": "owner:owner-1", "key_id": "k1",
            "scope": "verify-checkpoint-prefix", "checkpoint_sha256": checkpoint_digest(self.checkpoint),
            "prefix_sequence": 7, "issued_at": 10, "expires_at": 100,
            "nonce": "checkpoint-nonce-1", "signature": "",
        }
        self.receipt["signature"] = make_synthetic_signature(self.receipt, self.key)

    def verify(self, checkpoint=None, receipt=None, verifier=None):
        return verify_checkpoint_attestation(
            self.checkpoint if checkpoint is None else checkpoint,
            self.receipt if receipt is None else receipt,
            expected_owner_id="owner-1", now=50,
            verifier=self.verifier if verifier is None else verifier,
            nonce_registry=self.nonces,
        )

    def test_valid_keyed_attestation_binds_exact_prefix(self):
        result = self.verify()
        self.assertEqual(result["status"], "KEYED_CHECKPOINT_PREFIX_VERIFIED_IN_MEMORY")
        self.assertFalse(result["writes_performed"])

    def test_changed_checkpoint_is_rejected(self):
        checkpoint = copy.deepcopy(self.checkpoint)
        checkpoint["tasks"].append({"id": "changed"})
        with self.assertRaisesRegex(CheckpointTrustError, "exact checkpoint"):
            self.verify(checkpoint=checkpoint)

    def test_default_verifier_denies(self):
        with self.assertRaisesRegex(CheckpointTrustError, "signature"):
            verify_checkpoint_attestation(self.checkpoint, self.receipt,
                expected_owner_id="owner-1", now=50, verifier=DenyAllCheckpointVerifier(),
                nonce_registry=InMemoryNonceRegistry())

    def test_replay_nonce_rejected(self):
        self.verify()
        with self.assertRaisesRegex(CheckpointTrustError, "already been used"):
            self.verify()

    def test_checkpoint_version_float_and_boolean_rejected(self):
        for value in (1.0, True):
            checkpoint = copy.deepcopy(self.checkpoint)
            checkpoint["version"] = value
            with self.subTest(value=value), self.assertRaises(CheckpointTrustError):
                checkpoint_digest(checkpoint)

    def test_receipt_scope_must_be_narrow(self):
        receipt = copy.deepcopy(self.receipt)
        receipt["scope"] = "apply-migration"
        receipt["signature"] = make_synthetic_signature(receipt, self.key)
        with self.assertRaisesRegex(CheckpointTrustError, "scope"):
            self.verify(receipt=receipt)


if __name__ == "__main__":
    unittest.main()
