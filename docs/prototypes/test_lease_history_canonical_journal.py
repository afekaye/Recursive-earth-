import json
import unittest

from innovation_engine_journal_model import InnovationJournal, JournalError
from lease_history_validator import LeaseHistoryLedger


class TestLeaseCertificateVerifier:
    def verify(self, certificate, intent_hash):
        return (isinstance(certificate, dict)
                and certificate.get("intent_hash") == intent_hash
                and certificate.get("valid") is True)


class CanonicalLeaseHistoryBindingTests(unittest.TestCase):
    def setUp(self):
        self.verifier = TestLeaseCertificateVerifier()
        self.history = LeaseHistoryLedger(["L1", "L2", "L3"], 2, self.verifier)
        self.journal = InnovationJournal()
        self.journal.bind_lease_history(self.history, self.verifier)

    def grant(self, task_id="task-1", holder="L1", epoch=1, issued_at=5, expires_at=100):
        intent = {
            "version": 1, "task_id": task_id, "holder": holder, "epoch": epoch,
            "issued_at": issued_at, "expires_at": expires_at,
            "certificate_id": f"cert-{epoch}", "acknowledgements": [holder, "L2"],
        }
        certificate = {"intent_hash": LeaseHistoryLedger.digest(intent), "valid": True}
        self.journal.grant_lease_with_history(
            task_id, holder, epoch, issued_at, expires_at, f"cert-{epoch}",
            [holder, "L2"], certificate,
        )

    def test_canonical_append_requires_matching_historical_lease(self):
        self.grant()
        event = self.journal.create_task(
            "task-1", "research", "a" * 64, "owner-1",
            "create-1", "idem-create-1", "L1", 1, 10,
        )
        self.assertEqual(event["epoch"], 1)
        self.assertEqual(len(self.journal.lease_history.records), 1)

    def test_append_before_lease_issue_is_rejected_before_event_mutation(self):
        self.grant(issued_at=20)
        with self.assertRaisesRegex(JournalError, "Canonical append rejected by lease history"):
            self.journal.create_task(
                "task-1", "research", "a" * 64, "owner-1",
                "create-1", "idem-create-1", "L1", 1, 10,
            )
        self.assertEqual(self.journal.events, [])
        self.assertEqual(self.journal.tasks, {})

    def test_bound_journal_rejects_untracked_direct_lease_grants(self):
        with self.assertRaisesRegex(JournalError, "grant_lease_with_history"):
            self.journal.grant_lease("task-1", "L1", 1, 100, "cert-1", ["L1", "L2"])

    def test_export_restore_revalidates_lease_chain_and_every_event(self):
        self.grant()
        self.journal.create_task(
            "task-1", "research", "a" * 64, "owner-1",
            "create-1", "idem-create-1", "L1", 1, 10,
        )
        raw = self.journal.export_json()
        restored = InnovationJournal.restore_json(raw, self.verifier)
        self.assertEqual(len(restored.events), 1)
        self.assertEqual(len(restored.lease_history.records), 1)
        self.assertEqual(restored.leases["task-1"]["epoch"], 1)

    def test_bound_journal_restore_requires_certificate_verifier(self):
        self.grant()
        raw = self.journal.export_json()
        with self.assertRaisesRegex(JournalError, "Lease-history verifier is required"):
            InnovationJournal.restore_json(raw)

    def test_restore_rejects_tampered_historical_lease_record(self):
        self.grant()
        self.journal.create_task(
            "task-1", "research", "a" * 64, "owner-1",
            "create-1", "idem-create-1", "L1", 1, 10,
        )
        data = json.loads(self.journal.export_json())
        data["lease_history"]["records"][0]["holder"] = "L3"
        with self.assertRaisesRegex(JournalError, "lease-history restore failed"):
            InnovationJournal.restore_json(json.dumps(data), self.verifier)

    def test_legacy_unbound_journal_schema_remains_readable(self):
        legacy = InnovationJournal()
        legacy.grant_lease("task-1", "L1", 1, 100, "lease-1", ["L1", "L2"])
        legacy.create_task("task-1", "research", "a" * 64, "owner-1",
                           "create-1", "idem-create-1", "L1", 1, 10)
        restored = InnovationJournal.restore_json(legacy.export_json())
        self.assertIsNone(restored.lease_history)
        self.assertEqual(len(restored.events), 1)


if __name__ == "__main__":
    unittest.main()
