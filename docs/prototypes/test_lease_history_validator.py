import json
import unittest

from lease_history_validator import (
    DenyAllLeaseCertificateVerifier, LeaseHistoryError, LeaseHistoryLedger,
)


class TestLeaseCertificateVerifier:
    def verify(self, certificate, intent_hash):
        return (isinstance(certificate, dict) and certificate.get("intent_hash") == intent_hash
                and certificate.get("valid") is True)


class LeaseHistoryTests(unittest.TestCase):
    def setUp(self):
        self.verifier = TestLeaseCertificateVerifier()
        self.ledger = LeaseHistoryLedger(["L1", "L2", "L3"], 2, self.verifier)

    def grant(self, task="task-1", holder="L1", epoch=1, start=10, end=100,
              acks=None, cert_id="cert-1"):
        acks = acks or [holder, "L2"]
        intent = {"version": 1, "task_id": task, "holder": holder, "epoch": epoch,
                  "issued_at": start, "expires_at": end, "certificate_id": cert_id,
                  "acknowledgements": acks}
        certificate = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        return self.ledger.grant(task, holder, epoch, start, end, cert_id, acks, certificate)

    def event(self, task="task-1", layer="L1", epoch=1, at=20):
        return {"task_id": task, "layer": layer, "epoch": epoch, "at": at}

    def test_valid_lease_grant_and_event_reference(self):
        self.grant()
        self.assertEqual(self.ledger.validate_event_lease(self.event())["epoch"], 1)

    def test_fencing_epoch_must_increase(self):
        self.grant()
        with self.assertRaisesRegex(LeaseHistoryError, "strictly increase"):
            self.grant(epoch=1, start=30, cert_id="cert-duplicate")

    def test_duplicate_quorum_acknowledgements_rejected(self):
        with self.assertRaisesRegex(LeaseHistoryError, "quorum acknowledgements"):
            self.grant(acks=["L1", "L1"])

    def test_unknown_quorum_member_rejected(self):
        with self.assertRaisesRegex(LeaseHistoryError, "quorum acknowledgements"):
            self.grant(acks=["L1", "outsider"])

    def test_holder_must_be_in_quorum_acknowledgements(self):
        with self.assertRaisesRegex(LeaseHistoryError, "quorum acknowledgements"):
            self.grant(acks=["L2", "L3"])

    def test_invalid_certificate_rejected(self):
        intent = {"version": 1, "task_id": "task-1", "holder": "L1", "epoch": 1,
                  "issued_at": 10, "expires_at": 100, "certificate_id": "cert-1",
                  "acknowledgements": ["L1", "L2"]}
        bad = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": False}
        with self.assertRaisesRegex(LeaseHistoryError, "certificate failed"):
            self.ledger.grant("task-1", "L1", 1, 10, 100, "cert-1", ["L1", "L2"], bad)

    def test_default_verifier_fails_closed(self):
        ledger = LeaseHistoryLedger(["L1", "L2"], 2)
        with self.assertRaisesRegex(LeaseHistoryError, "certificate failed"):
            ledger.grant("task-1", "L1", 1, 10, 100, "cert-1", ["L1", "L2"], {})
        self.assertIsInstance(ledger.verifier, DenyAllLeaseCertificateVerifier)

    def test_event_without_matching_lease_rejected(self):
        with self.assertRaisesRegex(LeaseHistoryError, "exactly one"):
            self.ledger.validate_event_lease(self.event())

    def test_event_wrong_epoch_or_layer_rejected(self):
        self.grant()
        with self.assertRaisesRegex(LeaseHistoryError, "exactly one"):
            self.ledger.validate_event_lease(self.event(epoch=2))
        with self.assertRaisesRegex(LeaseHistoryError, "exactly one"):
            self.ledger.validate_event_lease(self.event(layer="L2"))

    def test_event_before_issue_or_after_expiry_rejected(self):
        self.grant()
        with self.assertRaisesRegex(LeaseHistoryError, "outside lease validity"):
            self.ledger.validate_event_lease(self.event(at=9))
        with self.assertRaisesRegex(LeaseHistoryError, "outside lease validity"):
            self.ledger.validate_event_lease(self.event(at=100))

    def test_rotation_fences_old_epoch_but_preserves_prior_valid_events(self):
        self.grant(start=10, end=200)
        self.ledger.validate_event_lease(self.event(at=20))
        self.grant(holder="L2", epoch=2, start=50, end=300, acks=["L2", "L3"], cert_id="cert-2")
        self.ledger.validate_event_lease(self.event(at=49))
        with self.assertRaisesRegex(LeaseHistoryError, "after fencing rotation"):
            self.ledger.validate_event_lease(self.event(at=50))
        self.assertEqual(self.ledger.validate_event_lease(self.event(layer="L2", epoch=2, at=60))["epoch"], 2)

    def test_history_export_restore_preserves_lease_chain(self):
        self.grant()
        self.grant(holder="L2", epoch=2, start=50, end=300, acks=["L2", "L3"], cert_id="cert-2")
        restored = LeaseHistoryLedger.restore_json(self.ledger.export_json(), self.verifier)
        self.assertEqual([r["epoch"] for r in restored.records], [1, 2])
        self.assertEqual(restored.current["task-1"]["holder"], "L2")

    def test_restore_rejects_tampered_lease_record(self):
        self.grant()
        data = json.loads(self.ledger.export_json())
        data["records"][0]["holder"] = "L3"
        with self.assertRaisesRegex(LeaseHistoryError, "hash-chain mismatch"):
            LeaseHistoryLedger.restore_json(json.dumps(data), self.verifier)

    def test_restore_rejects_reordered_lease_sequence(self):
        self.grant()
        self.grant(holder="L2", epoch=2, start=50, end=300, acks=["L2", "L3"], cert_id="cert-2")
        data = json.loads(self.ledger.export_json())
        data["records"].reverse()
        with self.assertRaisesRegex(LeaseHistoryError, "sequence or hash-chain"):
            LeaseHistoryLedger.restore_json(json.dumps(data), self.verifier)

    def test_grant_record_is_immutable_from_caller_mutations(self):
        acknowledgements = ["L1", "L2"]
        intent = {"version": 1, "task_id": "task-1", "holder": "L1", "epoch": 1,
                  "issued_at": 10, "expires_at": 100, "certificate_id": "cert-1",
                  "acknowledgements": acknowledgements}
        certificate = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        returned = self.ledger.grant("task-1", "L1", 1, 10, 100, "cert-1", acknowledgements, certificate)
        acknowledgements.append("L3")
        certificate["valid"] = False
        returned["holder"] = "L3"
        self.assertEqual(self.ledger.records[0]["acknowledgements"], ["L1", "L2"])
        self.assertEqual(self.ledger.records[0]["holder"], "L1")
        self.assertTrue(self.ledger.records[0]["certificate"]["valid"])

    def test_restore_rejects_boolean_version(self):
        self.grant()
        data = json.loads(self.ledger.export_json())
        data["version"] = True
        with self.assertRaisesRegex(LeaseHistoryError, "version"):
            LeaseHistoryLedger.restore_json(json.dumps(data), self.verifier)

    def test_invalid_event_reference_types_rejected(self):
        self.grant()
        with self.assertRaisesRegex(LeaseHistoryError, "Invalid event lease reference"):
            self.ledger.validate_event_lease(self.event(epoch=True))


if __name__ == "__main__":
    unittest.main()
