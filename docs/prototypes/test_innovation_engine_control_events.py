import json
import unittest

from innovation_engine_control_events import (
    ControlError, OwnerControlJournal, DenyAllApprovalVerifier,
    DenyAllQuorumVerifier,
)

class TestApprovalVerifier:
    def verify(self, receipt, intent_hash, actor, now):
        return (isinstance(receipt, dict) and receipt.get("intent_hash") == intent_hash
                and receipt.get("actor") == actor and receipt.get("expires_at", 0) > now
                and receipt.get("valid") is True)

class TestQuorumVerifier:
    def verify(self, certificate, intent_hash, sequence, now):
        return (isinstance(certificate, dict) and certificate.get("intent_hash") == intent_hash
                and certificate.get("sequence") == sequence and certificate.get("at") == now
                and certificate.get("valid") is True)

class OwnerControlJournalTests(unittest.TestCase):
    def setUp(self):
        self.approval = TestApprovalVerifier()
        self.quorum = TestQuorumVerifier()
        self.journal = OwnerControlJournal(self.approval, self.quorum)

    def receipts(self, action, operation, now, actor="owner:owner-1", health_ok=True,
                 quorum_available=True):
        intent = {"version": 1, "action": action, "actor": actor,
                  "reason": "test control action", "operation_id": operation, "at": now,
                  "health_ok": health_ok, "quorum_available": quorum_available}
        digest = OwnerControlJournal.digest(intent)
        seq = len(self.journal.events) + 1
        return ({"intent_hash": digest, "actor": actor, "expires_at": now + 100, "valid": True},
                {"intent_hash": digest, "sequence": seq, "at": now, "valid": True})

    def act(self, action, operation, now, **kwargs):
        approval, quorum = self.receipts(action, operation, now,
                                         health_ok=kwargs.get("health_ok", True),
                                         quorum_available=kwargs.get("quorum_available", True))
        return self.journal.append(action, "owner:owner-1", "test control action", operation,
                                   approval, quorum, now, **kwargs)

    def test_pause_and_resume_are_append_only_and_replayable(self):
        self.act("PAUSE", "op-pause", 10)
        self.assertTrue(self.journal.paused)
        self.act("RESUME", "op-resume", 11)
        self.assertFalse(self.journal.paused)
        restored = OwnerControlJournal.restore_json(self.journal.export_json(), self.approval, self.quorum)
        self.assertEqual([e["action"] for e in restored.events], ["PAUSE", "RESUME"])
        self.assertFalse(restored.paused)

    def test_emergency_stop_latches_until_explicit_clear_and_resume(self):
        self.act("EMERGENCY_STOP", "op-stop", 10)
        self.assertTrue(self.journal.emergency_stopped)
        self.assertTrue(self.journal.paused)
        with self.assertRaisesRegex(ControlError, "explicitly cleared"):
            self.act("RESUME", "op-resume-blocked", 11)
        self.act("CLEAR_EMERGENCY_STOP", "op-clear", 12)
        self.assertFalse(self.journal.emergency_stopped)
        self.assertTrue(self.journal.paused)
        self.act("RESUME", "op-resume", 13)
        self.assertFalse(self.journal.paused)

    def test_emergency_stop_can_latch_locally_without_quorum_and_replay_as_pending(self):
        event = self.act("EMERGENCY_STOP", "op-local-stop", 10, quorum_available=False)
        self.assertEqual(event["quorum_status"], "PENDING_REPLICATION")
        self.assertTrue(self.journal.emergency_stopped)
        self.assertTrue(self.journal.paused)
        restored = OwnerControlJournal.restore_json(self.journal.export_json(), self.approval, self.quorum)
        self.assertTrue(restored.emergency_stopped)
        self.assertTrue(restored.paused)
        with self.assertRaisesRegex(ControlError, "healthy runtime"):
            self.act("CLEAR_EMERGENCY_STOP", "op-clear-no-quorum", 11, quorum_available=False)

    def test_resume_requires_health_and_quorum(self):
        self.act("PAUSE", "op-pause", 10)
        with self.assertRaisesRegex(ControlError, "healthy runtime"):
            self.act("RESUME", "op-resume-bad-health", 11, health_ok=False)

    def test_expired_owner_receipt_is_rejected(self):
        approval, quorum = self.receipts("PAUSE", "expired-op", 10)
        approval["expires_at"] = 10
        with self.assertRaisesRegex(ControlError, "Owner approval"):
            self.journal.append("PAUSE", "owner:owner-1", "test control action", "expired-op",
                                approval, quorum, 10)

    def test_default_verifiers_fail_closed(self):
        j = OwnerControlJournal()
        with self.assertRaisesRegex(ControlError, "Owner approval"):
            j.append("PAUSE", "owner:owner-1", "reason", "op", {}, {}, 10)
        self.assertEqual(j.events, [])
        self.assertIsInstance(j.approval_verifier, DenyAllApprovalVerifier)
        self.assertIsInstance(j.quorum_verifier, DenyAllQuorumVerifier)

    def test_wrong_owner_actor_rejected(self):
        with self.assertRaisesRegex(ControlError, "Owner actor"):
            self.journal.append("PAUSE", "engine", "reason", "op", {}, {}, 10)

    def test_tampered_event_rejected_on_restore(self):
        self.act("PAUSE", "op-pause", 10)
        data = json.loads(self.journal.export_json())
        data["events"][0]["reason"] = "tampered"
        with self.assertRaisesRegex(ControlError, "event hash"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)

    def test_invalid_owner_receipt_rejected(self):
        approval, quorum = self.receipts("PAUSE", "op-pause", 10)
        approval["valid"] = False
        with self.assertRaisesRegex(ControlError, "Owner approval"):
            self.journal.append("PAUSE", "owner:owner-1", "test control action", "op-pause",
                                approval, quorum, 10)
        self.assertEqual(self.journal.events, [])

    def test_invalid_quorum_certificate_rejected(self):
        approval, quorum = self.receipts("PAUSE", "op-pause", 10)
        quorum["sequence"] = 2
        with self.assertRaisesRegex(ControlError, "Quorum certificate"):
            self.journal.append("PAUSE", "owner:owner-1", "test control action", "op-pause",
                                approval, quorum, 10)
        self.assertEqual(self.journal.events, [])

    def test_operation_id_cannot_be_reused_for_different_action(self):
        self.act("PAUSE", "same-op", 10)
        approval, quorum = self.receipts("RESUME", "same-op", 11)
        with self.assertRaisesRegex(ControlError, "reused with different"):
            self.journal.append("RESUME", "owner:owner-1", "test control action", "same-op",
                                approval, quorum, 11)

    def test_replay_rejects_duplicate_operation(self):
        self.act("PAUSE", "op-pause", 10)
        data = json.loads(self.journal.export_json())
        duplicate = dict(data["events"][0])
        duplicate["sequence"] = 2
        duplicate["quorum_certificate"] = dict(duplicate["quorum_certificate"], sequence=2)
        duplicate["previous_hash"] = data["events"][0]["event_hash"]
        unsigned = {k: v for k, v in duplicate.items() if k != "event_hash"}
        duplicate["event_hash"] = OwnerControlJournal.digest(unsigned)
        data["events"].append(duplicate)
        with self.assertRaisesRegex(ControlError, "Duplicate control operation"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)

    def test_replay_rejects_truncated_or_reordered_sequence(self):
        self.act("PAUSE", "op-pause", 10)
        self.act("RESUME", "op-resume", 11)
        data = json.loads(self.journal.export_json())
        data["events"].reverse()
        with self.assertRaisesRegex(ControlError, "sequence or hash-chain"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)


    def test_restore_rejects_duplicate_json_keys(self):
        with self.assertRaisesRegex(ControlError, "Duplicate JSON"):
            OwnerControlJournal.restore_json('{"version":1,"version":1,"events":[]}', self.approval, self.quorum)

    def test_restore_rejects_non_finite_json(self):
        with self.assertRaises(ControlError):
            OwnerControlJournal.restore_json('{"version":1,"events":[],"extra":NaN}', self.approval, self.quorum)

    def test_restore_rejects_unknown_root_and_event_fields(self):
        with self.assertRaisesRegex(ControlError, "root schema"):
            OwnerControlJournal.restore_json('{"version":1,"events":[],"extra":true}', self.approval, self.quorum)
        self.act("PAUSE", "strict-op", 10)
        data = json.loads(self.journal.export_json())
        data["events"][0]["extra"] = "unexpected"
        with self.assertRaisesRegex(ControlError, "event schema"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)

    def test_restore_rejects_boolean_version_and_timestamp(self):
        data = {"version": True, "events": []}
        with self.assertRaisesRegex(ControlError, "version"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)
        self.act("PAUSE", "strict-op", 10)
        data = json.loads(self.journal.export_json())
        data["events"][0]["at"] = True
        with self.assertRaisesRegex(ControlError, "timestamp"):
            OwnerControlJournal.restore_json(json.dumps(data), self.approval, self.quorum)

    def test_restore_rejects_oversized_and_deep_journals(self):
        with self.assertRaisesRegex(ControlError, "byte limit"):
            OwnerControlJournal.restore_json(" " * (1_048_577), self.approval, self.quorum)
        nested = 0
        for _ in range(34):
            nested = [nested]
        raw = json.dumps({"version": 1, "events": [], "padding": nested})
        with self.assertRaisesRegex(ControlError, "depth or node limit"):
            OwnerControlJournal.restore_json(raw, self.approval, self.quorum)

    def test_append_rejects_boolean_time_and_non_boolean_flags(self):
        with self.assertRaisesRegex(ControlError, "timestamp"):
            self.journal.append("PAUSE", "owner:owner-1", "reason", "bad-time", {}, {}, True)
        with self.assertRaisesRegex(ControlError, "flags must be booleans"):
            self.journal.append("PAUSE", "owner:owner-1", "reason", "bad-flags", {}, {}, 10, health_ok=1)

    def test_append_rejects_non_finite_receipt_claims(self):
        with self.assertRaisesRegex(ControlError, "Non-finite"):
            self.journal.append("PAUSE", "owner:owner-1", "reason", "bad-receipt",
                                {"x": float("nan")}, {}, 10)


if __name__ == "__main__":
    unittest.main()
