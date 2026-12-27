import unittest

from innovation_engine_control_events import OwnerControlJournal
from emergency_stop_replication import (
    EmergencyStopReplicationLedger, ReplicationEvidenceError,
)


class TestApproval:
    def verify(self, receipt, intent_hash, actor, now):
        return receipt.get("intent_hash") == intent_hash and receipt.get("actor") == actor


class TestQuorum:
    def verify(self, certificate, intent_hash, sequence, now):
        return (certificate.get("intent_hash") == intent_hash
                and certificate.get("sequence") == sequence
                and certificate.get("at") == now)


class EmergencyStopReplicationTests(unittest.TestCase):
    def setUp(self):
        self.journal = OwnerControlJournal(TestApproval(), TestQuorum())
        intent = {"version": 1, "action": "EMERGENCY_STOP", "actor": "owner:owner-1",
                  "reason": "local emergency", "operation_id": "stop-1", "at": 10,
                  "health_ok": True, "quorum_available": False}
        digest = OwnerControlJournal.digest(intent)
        approval = {"intent_hash": digest, "actor": "owner:owner-1"}
        quorum = {}
        self.stop = self.journal.append("EMERGENCY_STOP", "owner:owner-1", "local emergency",
                                        "stop-1", approval, quorum, 10, quorum_available=False)
        self.verifier = TestQuorum()
        self.ledger = EmergencyStopReplicationLedger(self.verifier)

    def cert(self, event, at):
        intent = {"version": 1, "stop_operation_id": event["operation_id"],
                  "stop_sequence": event["sequence"], "stop_event_hash": event["event_hash"],
                  "replicated_at": at}
        return {"intent_hash": self.ledger.digest(intent),
                "sequence": event["sequence"], "at": at}

    def test_replication_requires_certificate_bound_to_exact_stop(self):
        receipt = self.ledger.record_replication(self.stop, self.cert(self.stop, 12), 12)
        self.assertEqual(receipt["stop_event_hash"], self.stop["event_hash"])
        self.assertTrue(self.ledger.is_replicated(self.stop["event_hash"]))

    def test_replication_recomputes_immutable_stop_event_hash(self):
        altered = dict(self.stop, reason="tampered after local latch")
        with self.assertRaisesRegex(ReplicationEvidenceError, "event hash"):
            self.ledger.record_replication(altered, self.cert(self.stop, 12), 12)

    def test_invalid_certificate_does_not_mark_stop_replicated(self):
        with self.assertRaisesRegex(ReplicationEvidenceError, "certificate"):
            self.ledger.record_replication(self.stop, {}, 12)
        self.assertFalse(self.ledger.is_replicated(self.stop["event_hash"]))

    def test_receipt_survives_strict_replay(self):
        self.ledger.record_replication(self.stop, self.cert(self.stop, 12), 12)
        restored = EmergencyStopReplicationLedger.restore_json(self.ledger.export_json(), self.verifier)
        self.assertTrue(restored.is_replicated(self.stop["event_hash"]))

    def test_non_pending_event_cannot_be_marked_replicated(self):
        committed = dict(self.stop, quorum_status="COMMITTED")
        with self.assertRaisesRegex(ReplicationEvidenceError, "pending emergency stop"):
            self.ledger.record_replication(committed, self.cert(self.stop, 12), 12)


if __name__ == "__main__":
    unittest.main()
