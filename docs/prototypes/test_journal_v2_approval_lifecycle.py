import copy
import unittest

from journal_v2_approval_lifecycle import (
    LifecycleError, NonceLedger, SyntheticKeyTrustLedger, SyntheticReceiptVerifier,
    digest, issue_permit, revalidate_permit,
)


class ApprovalLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.key = b"synthetic-cycle-228-key"
        self.trust = SyntheticKeyTrustLedger({"owner-key": {"owner_id": "owner-1", "version": 1}})
        self.signer = SyntheticReceiptVerifier({"owner-key": self.key})
        self.nonces = NonceLedger()
        self.candidate = {"version": 2, "events": [{"seq": 1}], "migration": {
            "source_sha256": "a" * 64, "lease_history_hash": "b" * 64,
            "migration_id": "mig-228", "source_schema_version": 1, "target_schema_version": 2}}
        self.receipt = {"owner_id": "owner-1", "actor": "owner:owner-1", "key_id": "owner-key",
            "key_version": 1, "scope": "apply-migration", "source_sha256": "a" * 64,
            "candidate_sha256": self._digest(self.candidate), "lease_history_hash": "b" * 64,
            "migration_id": "mig-228", "source_schema_version": 1, "target_schema_version": 2,
            "issued_at": 100, "expires_at": 300, "nonce": "nonce-228", "signature": ""}
        self.receipt["signature"] = self.signer.sign(self.receipt)

    @staticmethod
    def _digest(value):
        import hashlib, json
        raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
        return hashlib.sha256(raw).hexdigest()

    def issue(self, receipt=None, now=120):
        return issue_permit(self.receipt if receipt is None else receipt, self.candidate,
                            self.trust, self.signer, self.nonces, expected_owner_id="owner-1", now=now)

    def test_valid_version_bound_receipt_issues_short_lived_permit(self):
        permit = self.issue()
        self.assertEqual(permit["status"], "PERMIT_ISSUED_IN_MEMORY")
        self.assertEqual(permit["expires_at"], 150)
        self.assertFalse(permit["writes_performed"])

    def test_valid_permit_revalidates_without_authorizing_execution(self):
        permit = self.issue()
        result = revalidate_permit(permit, self.candidate, self.trust, now=130)
        self.assertEqual(result["status"], "PERMIT_REVALIDATED_IN_MEMORY")
        self.assertFalse(result["execution_authorized"])

    def test_revocation_between_issue_and_revalidation_blocks_permit(self):
        permit = self.issue()
        self.trust.revoke("owner-key", "owner-1")
        with self.assertRaisesRegex(LifecycleError, "revoked after approval"):
            revalidate_permit(permit, self.candidate, self.trust, now=130)

    def test_rotation_between_issue_and_revalidation_blocks_old_permit(self):
        permit = self.issue()
        self.trust.rotate("owner-key", "owner-1", 2)
        with self.assertRaisesRegex(LifecycleError, "rotated after approval"):
            revalidate_permit(permit, self.candidate, self.trust, now=130)

    def test_old_receipt_rejected_after_rotation(self):
        self.trust.rotate("owner-key", "owner-1", 2)
        with self.assertRaisesRegex(LifecycleError, "has been rotated"):
            self.issue()

    def test_already_revoked_key_cannot_issue_permit(self):
        self.trust.revoke("owner-key", "owner-1")
        with self.assertRaisesRegex(LifecycleError, "not active"):
            self.issue()

    def test_receipt_key_version_is_signature_bound(self):
        receipt = copy.deepcopy(self.receipt)
        receipt["key_version"] = 2
        with self.assertRaisesRegex(LifecycleError, "signature verification"):
            self.issue(receipt)

    def test_candidate_change_after_issue_blocks_revalidation(self):
        permit = self.issue()
        changed = copy.deepcopy(self.candidate); changed["events"].append({"seq": 2})
        with self.assertRaisesRegex(LifecycleError, "Candidate changed"):
            revalidate_permit(permit, changed, self.trust, now=130)

    def test_permit_expiry_blocks_revalidation(self):
        permit = self.issue()
        with self.assertRaisesRegex(LifecycleError, "expired"):
            revalidate_permit(permit, self.candidate, self.trust, now=150)

    def test_nonce_replay_blocks_second_permit(self):
        self.issue()
        receipt = copy.deepcopy(self.receipt); receipt["nonce"] = "nonce-228"; receipt["signature"] = self.signer.sign(receipt)
        with self.assertRaisesRegex(LifecycleError, "replay"):
            self.issue(receipt)

    def test_trust_history_tampering_detected(self):
        self.trust.events[0]["owner_id"] = "attacker"
        with self.assertRaisesRegex(LifecycleError, "integrity failure"):
            self.trust.verify_history()

    def test_wrong_owner_cannot_rotate_or_revoke_key(self):
        with self.assertRaisesRegex(LifecycleError, "owner mismatch"):
            self.trust.revoke("owner-key", "owner-2")
        with self.assertRaisesRegex(LifecycleError, "owner mismatch"):
            self.trust.rotate("owner-key", "owner-2", 2)

    def test_key_version_must_increase(self):
        with self.assertRaisesRegex(LifecycleError, "increase monotonically"):
            self.trust.rotate("owner-key", "owner-1", 1)


    def test_legal_key_history_replays_enrollment_rotation_and_revocation(self):
        self.trust.rotate("owner-key", "owner-1", 2)
        self.trust.revoke("owner-key", "owner-1")
        self.assertTrue(self.trust.verify_history())

    def test_current_status_projection_tampering_detected(self):
        self.trust.keys["owner-key"]["status"] = "REVOKED"
        with self.assertRaisesRegex(LifecycleError, "projection"):
            self.trust.verify_history()

    def test_current_owner_projection_tampering_detected(self):
        self.trust.keys["owner-key"]["owner_id"] = "attacker"
        with self.assertRaisesRegex(LifecycleError, "projection"):
            self.trust.verify_history()

    def test_current_version_projection_tampering_detected(self):
        self.trust.keys["owner-key"]["version"] = 99
        with self.assertRaisesRegex(LifecycleError, "projection"):
            self.trust.verify_history()

    def test_current_event_coordinate_projection_tampering_detected(self):
        self.trust.keys["owner-key"]["event_seq"] = 99
        with self.assertRaisesRegex(LifecycleError, "projection"):
            self.trust.verify_history()

    def test_rehashed_semantic_history_tampering_detected_by_replay(self):
        event = self.trust.events[0]
        event["version"] = 9
        unsigned = {key: value for key, value in event.items() if key != "event_hash"}
        event["event_hash"] = digest(unsigned)
        with self.assertRaisesRegex(LifecycleError, "projection"):
            self.trust.verify_history()


if __name__ == "__main__":
    unittest.main()
