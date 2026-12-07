import json
import unittest

from innovation_engine_journal_model import InnovationJournal
from lease_history_validator import LeaseHistoryLedger
from journal_v2_migration import (
    MigrationError, prepare_v1_to_v2, validate_v2_candidate,
)


class TestLeaseCertificateVerifier:
    def verify(self, certificate, intent_hash):
        return (isinstance(certificate, dict) and certificate.get("intent_hash") == intent_hash
                and certificate.get("valid") is True)


class JournalV2MigrationTests(unittest.TestCase):
    def setUp(self):
        self.verifier = TestLeaseCertificateVerifier()
        self.journal = InnovationJournal()
        self.journal.grant_lease("task-1", "L1", 1, 1000, "cert-1", ["L1", "L2"])
        self.journal.create_task("task-1", "research", "a" * 64, "owner-1",
                                 "create-1", "idem-create-1", "L1", 1, 10)
        self.journal.checkpoint()
        self.raw_v1 = self.journal.export_json()
        self.history = LeaseHistoryLedger(["L1", "L2", "L3"], 2, self.verifier)
        intent = {"version": 1, "task_id": "task-1", "holder": "L1", "epoch": 1,
                  "issued_at": 5, "expires_at": 1000, "certificate_id": "cert-1",
                  "acknowledgements": ["L1", "L2"]}
        cert = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        self.history.grant("task-1", "L1", 1, 5, 1000, "cert-1", ["L1", "L2"], cert)
        self.history_raw = self.history.export_json()

    def prepare(self, raw=None, evidence=None):
        return prepare_v1_to_v2(raw or self.raw_v1,
                                self.history_raw if evidence is None else evidence,
                                self.verifier, "migration-test-1", 200)

    def test_valid_source_and_complete_evidence_produce_awaiting_approval_candidate(self):
        result = self.prepare()
        self.assertEqual(result["status"], "CANDIDATE_AWAITING_OWNER_APPROVAL")
        self.assertTrue(result["approval_required"])
        self.assertFalse(result["writes_performed"])
        self.assertEqual(result["candidate"]["version"], 2)
        self.assertTrue(validate_v2_candidate(result["candidate"], self.verifier))

    def test_missing_lease_history_quarantines_legacy_source_read_only(self):
        result = self.prepare(evidence=None)
        self.assertEqual(result["status"], "CANDIDATE_AWAITING_OWNER_APPROVAL")
        missing = prepare_v1_to_v2(self.raw_v1, "", self.verifier, "migration-2", 200)
        self.assertEqual(missing["status"], "QUARANTINED_LEGACY_READ_ONLY")
        self.assertIsNone(missing["candidate"])
        self.assertFalse(missing["writes_performed"])

    def test_invalid_source_quarantines_without_writes(self):
        result = self.prepare(raw="{bad json")
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")
        self.assertFalse(result["writes_performed"])

    def test_wrong_lease_evidence_quarantines(self):
        bad = LeaseHistoryLedger(["L1", "L2", "L3"], 2, self.verifier)
        intent = {"version": 1, "task_id": "other-task", "holder": "L1", "epoch": 1,
                  "issued_at": 5, "expires_at": 1000, "certificate_id": "cert-other",
                  "acknowledgements": ["L1", "L2"]}
        cert = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        bad.grant("other-task", "L1", 1, 5, 1000, "cert-other", ["L1", "L2"], cert)
        result = self.prepare(evidence=bad.export_json())
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")

    def test_current_lease_mismatch_quarantines(self):
        data = json.loads(self.raw_v1)
        data["leases"]["task-1"]["epoch"] = 2
        result = self.prepare(raw=json.dumps(data))
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")

    def test_event_without_matching_historical_lease_quarantines(self):
        data = json.loads(self.raw_v1)
        data["events"][0]["epoch"] = 2
        event = data["events"][0]
        event["event_hash"] = InnovationJournal.digest({k: v for k, v in event.items() if k != "event_hash"})
        result = self.prepare(raw=json.dumps(data))
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")

    def test_candidate_preserves_all_v1_semantic_fields(self):
        result = self.prepare()
        candidate = result["candidate"]
        reconstructed = {"version": 1, **{k: candidate[k] for k in
                         ("members", "quorum", "events", "leases", "checkpoints", "paused")}}
        self.assertEqual(reconstructed, json.loads(self.raw_v1))

    def test_candidate_tampering_is_detected(self):
        candidate = self.prepare()["candidate"]
        candidate["events"].append({"unexpected": True})
        with self.assertRaisesRegex(MigrationError, "source semantic digest"):
            validate_v2_candidate(candidate, self.verifier)

    def test_candidate_lease_history_tampering_is_detected(self):
        candidate = self.prepare()["candidate"]
        candidate["lease_history"][0]["holder"] = "L3"
        with self.assertRaisesRegex(MigrationError, "Lease history digest"):
            validate_v2_candidate(candidate, self.verifier)

    def test_invalid_migration_timestamp_quarantines(self):
        result = prepare_v1_to_v2(self.raw_v1, self.history_raw, self.verifier, "migration-3", float("nan"))
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")

    def test_missing_migration_id_quarantines(self):
        result = prepare_v1_to_v2(self.raw_v1, self.history_raw, self.verifier, "", 200)
        self.assertEqual(result["status"], "QUARANTINED_LEGACY_READ_ONLY")

    def test_v2_migration_status_cannot_claim_applied(self):
        candidate = self.prepare()["candidate"]
        candidate["migration"]["status"] = "APPLIED"
        with self.assertRaisesRegex(MigrationError, "Invalid V2 migration metadata"):
            validate_v2_candidate(candidate, self.verifier)

    def test_migration_id_tampering_is_detected(self):
        candidate = self.prepare()["candidate"]
        candidate["migration"]["migration_id"] = "tampered-id"
        with self.assertRaisesRegex(MigrationError, "Migration metadata digest"):
            validate_v2_candidate(candidate, self.verifier)


if __name__ == "__main__":
    unittest.main()
