import copy
import hashlib
import hmac
import unittest

from journal_v2_approval import (
    ApprovalError, DenyAllApprovalVerifier, InMemoryNonceRegistry,
    SyntheticHmacApprovalVerifier, approval_signing_bytes, candidate_bindings,
    verify_migration_approval,
)


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.candidate = {
            "version": 2, "members": ["L1", "L2", "L3"], "quorum": 2,
            "events": [{"id": "e1"}], "leases": {}, "checkpoints": [], "paused": False,
            "lease_history": [{"epoch": 1}],
            "migration": {
                "source_sha256": "a" * 64, "source_semantic_hash": "d" * 64,
                "lease_history_hash": "b" * 64, "migration_id": "mig-227",
                "source_schema_version": 1, "target_schema_version": 2,
                "migrated_at": 100, "status": "CANDIDATE_AWAITING_OWNER_APPROVAL",
                "manifest_hash": "e" * 64,
            },
        }
        self.key = b"synthetic-test-key-not-for-production"
        self.verifier = SyntheticHmacApprovalVerifier({"test-key-1": self.key})
        self.nonces = InMemoryNonceRegistry()
        bindings = candidate_bindings(self.candidate)
        self.receipt = {"owner_id": "owner-1", "actor": "owner:owner-1", "key_id": "test-key-1",
                        "scope": "apply-migration", **bindings,
                        "issued_at": 100, "expires_at": 200, "nonce": "unique-nonce-227",
                        "signature": ""}
        self.receipt["signature"] = hmac.new(self.key, approval_signing_bytes(self.receipt), hashlib.sha256).hexdigest()

    def verify(self, receipt=None, verifier=None, now=150, nonces=None):
        return verify_migration_approval(self.candidate, self.receipt if receipt is None else receipt,
                                         self.verifier if verifier is None else verifier,
                                         self.nonces if nonces is None else nonces,
                                         expected_owner_id="owner-1", now=now)

    def resign(self, receipt):
        receipt["signature"] = hmac.new(self.key, approval_signing_bytes(receipt), hashlib.sha256).hexdigest()
        return receipt

    def test_valid_receipt_verifies_and_consumes_nonce_without_writes(self):
        result = self.verify()
        self.assertEqual(result["status"], "APPROVAL_VERIFIED_IN_MEMORY")
        self.assertTrue(result["nonce_consumed"])
        self.assertFalse(result["writes_performed"])

    def test_default_verifier_denies(self):
        with self.assertRaisesRegex(ApprovalError, "signature verification"):
            self.verify(verifier=DenyAllApprovalVerifier())

    def test_bad_signature_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["signature"] = "0" * 64
        with self.assertRaisesRegex(ApprovalError, "signature verification"):
            self.verify(receipt)

    def test_source_digest_tampering_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["source_sha256"] = "c" * 64; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "source_sha256"):
            self.verify(receipt)

    def test_candidate_digest_tampering_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["candidate_sha256"] = "c" * 64; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "candidate_sha256"):
            self.verify(receipt)

    def test_lease_history_digest_tampering_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["lease_history_hash"] = "c" * 64; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "lease_history_hash"):
            self.verify(receipt)

    def test_candidate_mutation_invalidates_candidate_binding(self):
        self.candidate["events"].append({"id": "tampered"})
        with self.assertRaisesRegex(ApprovalError, "candidate_sha256"):
            self.verify()

    def test_wrong_owner_or_actor_rejected(self):
        for field, value in (("owner_id", "owner-2"), ("actor", "owner:owner-2")):
            receipt = copy.deepcopy(self.receipt); receipt[field] = value; self.resign(receipt)
            with self.subTest(field=field), self.assertRaisesRegex(ApprovalError, "Owner identity"):
                self.verify(receipt)

    def test_wrong_scope_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["scope"] = "read-only"; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "scope"):
            self.verify(receipt)

    def test_unknown_key_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["key_id"] = "unknown"; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "signature verification"):
            self.verify(receipt)

    def test_expired_receipt_rejected(self):
        with self.assertRaisesRegex(ApprovalError, "expired"):
            self.verify(now=200)

    def test_future_issued_receipt_rejected(self):
        with self.assertRaisesRegex(ApprovalError, "not yet valid"):
            self.verify(now=99)

    def test_excessive_lifetime_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["expires_at"] = 2000; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "lifetime"):
            self.verify(receipt)

    def test_replay_same_nonce_rejected(self):
        self.verify()
        with self.assertRaisesRegex(ApprovalError, "already been used"):
            self.verify()

    def test_same_nonce_across_different_migration_rejected(self):
        self.verify()
        other_candidate = copy.deepcopy(self.candidate); other_candidate["migration"]["migration_id"] = "mig-other"
        bindings = candidate_bindings(other_candidate)
        receipt = {**self.receipt, **bindings, "signature": ""}; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "already been used"):
            verify_migration_approval(other_candidate, receipt, self.verifier, self.nonces,
                                      expected_owner_id="owner-1", now=150)

    def test_missing_claim_rejected(self):
        receipt = copy.deepcopy(self.receipt); del receipt["nonce"]
        with self.assertRaisesRegex(ApprovalError, "schema mismatch"):
            self.verify(receipt)

    def test_wrong_schema_version_rejected_by_binding(self):
        receipt = copy.deepcopy(self.receipt); receipt["target_schema_version"] = 3; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "target_schema_version"):
            self.verify(receipt)


if __name__ == "__main__":
    unittest.main()
