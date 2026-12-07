import copy
import json
import unittest

from innovation_engine_journal_model import InnovationJournal
from lease_history_validator import LeaseHistoryLedger
from journal_v2_migration import prepare_v1_to_v2
from journal_v2_dual_read import (
    DualReadError, prepare_dual_read_review, verify_rollback_source,
)


class TestLeaseCertificateVerifier:
    def verify(self, certificate, intent_hash):
        return (isinstance(certificate, dict) and certificate.get("intent_hash") == intent_hash
                and certificate.get("valid") is True)


class JournalV2DualReadTests(unittest.TestCase):
    def setUp(self):
        self.verifier = TestLeaseCertificateVerifier()
        journal = InnovationJournal()
        journal.grant_lease("task-1", "L1", 1, 1000, "cert-1", ["L1", "L2"])
        journal.create_task("task-1", "research", "a" * 64, "owner-1",
                            "create-1", "idem-create-1", "L1", 1, 10)
        journal.checkpoint()
        self.raw_v1 = journal.export_json()
        history = LeaseHistoryLedger(["L1", "L2", "L3"], 2, self.verifier)
        intent = {"version": 1, "task_id": "task-1", "holder": "L1", "epoch": 1,
                  "issued_at": 5, "expires_at": 1000, "certificate_id": "cert-1",
                  "acknowledgements": ["L1", "L2"]}
        cert = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        history.grant("task-1", "L1", 1, 5, 1000, "cert-1", ["L1", "L2"], cert)
        result = prepare_v1_to_v2(self.raw_v1, history.export_json(), self.verifier, "mig-1", 200)
        self.candidate = result["candidate"]

    def test_matching_dual_read_produces_review_manifest_without_cutover(self):
        result = prepare_dual_read_review(self.raw_v1, self.candidate, self.verifier)
        self.assertEqual(result["status"], "DUAL_READ_MATCH_AWAITING_OWNER_APPROVAL")
        self.assertFalse(result["cutover_performed"])
        self.assertFalse(result["writes_performed"])
        self.assertEqual(result["manifest"]["cutover_status"], "NOT_PERFORMED")

    def test_rollback_returns_original_bytes_unchanged(self):
        result = prepare_dual_read_review(self.raw_v1, self.candidate, self.verifier)
        restored = verify_rollback_source(self.raw_v1, result["manifest"])
        self.assertEqual(restored.encode("utf-8"), self.raw_v1.encode("utf-8"))

    def test_candidate_event_divergence_quarantines_without_cutover(self):
        candidate = copy.deepcopy(self.candidate)
        candidate["events"][0]["payload"]["changed"] = True
        result = prepare_dual_read_review(self.raw_v1, candidate, self.verifier)
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")
        self.assertFalse(result["cutover_performed"])

    def test_candidate_checkpoint_divergence_quarantines(self):
        candidate = copy.deepcopy(self.candidate)
        candidate["checkpoints"][0]["tasks"][0]["status"] = "QUEUED"
        result = prepare_dual_read_review(self.raw_v1, candidate, self.verifier)
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")

    def test_candidate_current_lease_divergence_quarantines(self):
        candidate = copy.deepcopy(self.candidate)
        candidate["leases"]["task-1"]["epoch"] = 2
        result = prepare_dual_read_review(self.raw_v1, candidate, self.verifier)
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")

    def test_different_source_bytes_rejected_even_if_semantically_equal(self):
        raw_with_whitespace = self.raw_v1 + " "
        result = prepare_dual_read_review(raw_with_whitespace, self.candidate, self.verifier)
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")

    def test_rollback_manifest_rejects_changed_source_bytes(self):
        result = prepare_dual_read_review(self.raw_v1, self.candidate, self.verifier)
        with self.assertRaisesRegex(DualReadError, "source bytes changed"):
            verify_rollback_source(self.raw_v1 + "x", result["manifest"])

    def test_candidate_migration_metadata_divergence_quarantines(self):
        candidate = copy.deepcopy(self.candidate)
        candidate["migration"]["migration_id"] = "other"
        result = prepare_dual_read_review(self.raw_v1, candidate, self.verifier)
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")


if __name__ == "__main__":
    unittest.main()
