import copy
import unittest
from unittest.mock import patch

import innovation_engine_journal_model as journal_module
from innovation_engine_journal_model import InnovationJournal, JournalError
from lease_history_validator import LeaseHistoryLedger, LeaseHistoryError
from journal_v2_migration import MigrationError, validate_v2_candidate
from journal_v2_dual_read import prepare_dual_read_review
from journal_v2_approval import ApprovalError, candidate_bindings, approval_signing_bytes
from bounded_validation import BoundedJsonError, bounded_json_dumps, bounded_json_loads


class AllowLeaseCertificate:
    def verify(self, certificate, intent_hash):
        return True


class BoundedRemediationRegressionTests(unittest.TestCase):
    def _journal_with_lease(self):
        journal = InnovationJournal()
        journal.grant_lease("task-1", "L1", 1, 1000, "cert-1", ["L1", "L2"])
        return journal

    def _candidate(self):
        return {
            "version": 2, "members": ["L1", "L2"], "quorum": 2,
            "events": [], "leases": {}, "checkpoints": [], "paused": False,
            "lease_history": [],
            "migration": {
                "source_schema_version": 1, "target_schema_version": 2,
                "source_sha256": "a" * 64, "source_semantic_hash": "b" * 64,
                "lease_history_hash": "c" * 64, "migration_id": "mig-1",
                "migrated_at": 10, "status": "CANDIDATE_AWAITING_OWNER_APPROVAL",
                "manifest_hash": "d" * 64,
            },
        }

    def test_final_event_hash_bytes_are_included_in_event_limit(self):
        baseline = self._journal_with_lease()
        event = baseline.create_task("task-1", "research", "a" * 64, "owner-1",
                                     "op-1", "idem-1", "L1", 1, 10)
        final_size = len(baseline.canonical(event).encode("utf-8"))
        self.assertGreater(final_size, 80)
        constrained = self._journal_with_lease()
        with patch.object(journal_module, "MAX_EVENT_BYTES", final_size - 20):
            with self.assertRaisesRegex(JournalError, "final event size"):
                constrained.create_task("task-1", "research", "a" * 64, "owner-1",
                                         "op-1", "idem-1", "L1", 1, 10)
        self.assertEqual(constrained.events, [])

    def test_bounded_serializer_stops_before_materializing_oversize_output(self):
        with self.assertRaisesRegex(BoundedJsonError, "output byte limit"):
            bounded_json_dumps({"payload": "x" * 100_000}, max_bytes=128)

    def test_strict_parser_rejects_nan_and_infinity(self):
        for raw in ('{"value":NaN}', '{"value":Infinity}', '{"value":-Infinity}'):
            with self.subTest(raw=raw), self.assertRaises(BoundedJsonError):
                bounded_json_loads(raw)

    def test_strict_parser_rejects_duplicate_keys(self):
        with self.assertRaisesRegex(BoundedJsonError, "Duplicate"):
            bounded_json_loads('{"version":1,"version":1}')

    def test_journal_root_version_requires_actual_integer(self):
        raw = '{"version":1.0,"members":["L1"],"quorum":1,"events":[],"leases":{},"checkpoints":[],"paused":false}'
        with self.assertRaisesRegex(JournalError, "version"):
            InnovationJournal.restore_json(raw)

    def test_lease_history_sequence_requires_actual_integer(self):
        record = {
            "version": 1, "task_id": "t", "holder": "L1", "epoch": 1,
            "issued_at": 0, "expires_at": 10, "certificate_id": "c",
            "acknowledgements": ["L1"], "sequence": 1.0,
            "intent_hash": "0" * 64, "certificate": {},
            "previous_hash": "0" * 64, "record_hash": "0" * 64,
        }
        raw = __import__("json").dumps({"version": 1, "members": ["L1"],
                                        "quorum": 1, "records": [record]})
        with self.assertRaisesRegex(LeaseHistoryError, "sequence"):
            LeaseHistoryLedger.restore_json(raw, AllowLeaseCertificate())

    def test_lease_history_export_is_bounded(self):
        ledger = LeaseHistoryLedger(["L1"], 1, AllowLeaseCertificate())
        with patch.object(LeaseHistoryLedger, "MAX_HISTORY_BYTES", 8):
            with self.assertRaisesRegex(LeaseHistoryError, "export size"):
                ledger.export_json()

    def test_migration_candidate_version_rejects_float_and_boolean(self):
        for value in (2.0, True):
            candidate = self._candidate()
            candidate["version"] = value
            with self.subTest(value=value), self.assertRaisesRegex(MigrationError, "root schema"):
                validate_v2_candidate(candidate, AllowLeaseCertificate())

    def test_approval_candidate_schema_version_rejects_float_and_boolean(self):
        for value in (1.0, True):
            candidate = self._candidate()
            candidate["migration"]["source_schema_version"] = value
            with self.subTest(value=value), self.assertRaises(ApprovalError):
                candidate_bindings(candidate)

    def test_approval_signing_payload_has_hard_byte_cap(self):
        receipt = {
            "owner_id": "o" * 300_000, "actor": "owner:o", "key_id": "k", "scope": "apply-migration",
            "source_sha256": "a" * 64, "candidate_sha256": "b" * 64,
            "lease_history_hash": "c" * 64, "migration_id": "m",
            "source_schema_version": 1, "target_schema_version": 2,
            "issued_at": 1, "expires_at": 2, "nonce": "n", "signature": "x" * 300_000,
        }
        with self.assertRaisesRegex(ApprovalError, "size"):
            approval_signing_bytes(receipt)

    def test_dual_read_source_byte_limit_quarantines_before_parse(self):
        with patch.object(InnovationJournal, "MAX_JOURNAL_BYTES", 4):
            result = prepare_dual_read_review("12345", {}, AllowLeaseCertificate())
        self.assertEqual(result["status"], "QUARANTINED_NO_CUTOVER")
        self.assertFalse(result["cutover_performed"])


if __name__ == "__main__":
    unittest.main()
