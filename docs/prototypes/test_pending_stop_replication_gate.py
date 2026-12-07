import json
import unittest

from innovation_engine_control_events import (
    ControlError,
    DenyAllApprovalVerifier,
    DenyAllQuorumVerifier,
    OwnerControlJournal,
)
from pending_stop_replication_gate import (
    DenyAllReplicationReceiptVerifier,
    PendingStopReplicationGate,
)


class TestApprovalVerifier:
    def verify(self, receipt, intent_hash, actor, now):
        return (
            isinstance(receipt, dict)
            and receipt.get("intent_hash") == intent_hash
            and receipt.get("actor") == actor
            and receipt.get("expires_at", 0) > now
            and receipt.get("valid") is True
        )


class TestQuorumVerifier:
    def verify(self, certificate, intent_hash, sequence, now):
        return (
            isinstance(certificate, dict)
            and certificate.get("intent_hash") == intent_hash
            and certificate.get("sequence") == sequence
            and certificate.get("at") == now
            and certificate.get("valid") is True
        )


class TestReplicationVerifier:
    def verify(self, certificate, context):
        return (
            isinstance(certificate, dict)
            and certificate.get("context_hash") == PendingStopReplicationGate.digest(context)
            and certificate.get("valid") is True
        )


class PendingStopReplicationGateTests(unittest.TestCase):
    def setUp(self):
        self.approval = TestApprovalVerifier()
        self.quorum = TestQuorumVerifier()
        self.replication = TestReplicationVerifier()
        self.journal = OwnerControlJournal(self.approval, self.quorum)
        self.gate = PendingStopReplicationGate(self.journal, self.replication)

    def receipts(self, action, operation, now, quorum_available=True, extra=None):
        actor = "owner:owner-1"
        reason = "test control action"
        intent = {
            "version": 1, "action": action, "actor": actor, "reason": reason,
            "operation_id": operation, "at": now, "health_ok": True,
            "quorum_available": quorum_available,
        }
        intent_hash = OwnerControlJournal.digest(intent)
        sequence = len(self.journal.events) + 1
        approval = {
            "intent_hash": intent_hash, "actor": actor,
            "expires_at": now + 100, "valid": True,
        }
        quorum = {
            "intent_hash": intent_hash, "sequence": sequence,
            "at": now, "valid": True,
        }
        quorum.update(extra or {})
        return actor, reason, approval, quorum

    def act(self, action, operation, now, quorum_available=True, extra=None):
        actor, reason, approval, quorum = self.receipts(
            action, operation, now, quorum_available, extra
        )
        return self.gate.append_control(
            action, actor, reason, operation, approval,
            None if action == "EMERGENCY_STOP" and not quorum_available else quorum,
            now, health_ok=True, quorum_available=quorum_available,
        )

    def pending_stop(self):
        self.act("EMERGENCY_STOP", "stop-1", 10, quorum_available=False)
        return self.journal.events[-1]

    def confirm_stop(self, event, operation="replicate-1", now=12):
        context = self.gate.replication_context(event["sequence"], operation, now)
        certificate = {
            "context_hash": PendingStopReplicationGate.digest(context),
            "valid": True,
        }
        return self.gate.confirm_pending_stop_replication(
            event["sequence"], event["event_hash"], operation, certificate, now
        )

    def test_quorum_available_alone_does_not_clear_pending_stop(self):
        self.pending_stop()
        with self.assertRaisesRegex(ControlError, "Pending emergency-stop replication"):
            self.act("CLEAR_EMERGENCY_STOP", "clear-without-receipt", 13)

    def test_pending_stop_blocks_resume_and_other_control_actions(self):
        self.pending_stop()
        with self.assertRaisesRegex(ControlError, "Pending emergency-stop replication"):
            self.act("RESUME", "resume-pending", 13)
        with self.assertRaisesRegex(ControlError, "Pending emergency-stop replication"):
            self.act("PAUSE", "pause-pending", 14)

    def test_wrong_event_hash_cannot_be_confirmed(self):
        event = self.pending_stop()
        context = self.gate.replication_context(event["sequence"], "replicate-wrong", 12)
        cert = {"context_hash": PendingStopReplicationGate.digest(context), "valid": True}
        with self.assertRaisesRegex(ControlError, "exact pending stop"):
            self.gate.confirm_pending_stop_replication(
                event["sequence"], "f" * 64, "replicate-wrong", cert, 12
            )

    def test_invalid_replication_certificate_is_rejected(self):
        event = self.pending_stop()
        context = self.gate.replication_context(event["sequence"], "replicate-bad", 12)
        cert = {"context_hash": "0" * 64, "valid": True}
        with self.assertRaisesRegex(ControlError, "failed verification"):
            self.gate.confirm_pending_stop_replication(
                event["sequence"], event["event_hash"], "replicate-bad", cert, 12
            )

    def test_confirmed_replication_allows_bound_clear_then_resume(self):
        event = self.pending_stop()
        receipt = self.confirm_stop(event)
        self.assertEqual(self.gate.pending_stops, [])
        self.act(
            "CLEAR_EMERGENCY_STOP", "clear-1", 13,
            extra={
                "pending_event_hash": event["event_hash"],
                "replication_receipt_hash": receipt["receipt_hash"],
            },
        )
        self.act("RESUME", "resume-1", 14)
        self.assertFalse(self.journal.emergency_stopped)
        self.assertFalse(self.journal.paused)

    def test_clear_certificate_must_reference_exact_replication_receipt(self):
        event = self.pending_stop()
        self.confirm_stop(event)
        with self.assertRaisesRegex(ControlError, "not bound"):
            self.act(
                "CLEAR_EMERGENCY_STOP", "clear-wrong-receipt", 13,
                extra={
                    "pending_event_hash": event["event_hash"],
                    "replication_receipt_hash": "0" * 64,
                },
            )

    def test_pending_state_survives_restart_and_remains_blocked(self):
        self.pending_stop()
        restored = PendingStopReplicationGate.restore_json(
            self.gate.export_json(), self.approval, self.quorum, self.replication
        )
        self.assertEqual(len(restored.pending_stops), 1)
        with self.assertRaisesRegex(ControlError, "Pending emergency-stop replication"):
            actor, reason, approval, quorum = self.receipts("CLEAR_EMERGENCY_STOP", "clear-restored", 13)
            restored.append_control(
                "CLEAR_EMERGENCY_STOP", actor, reason, "clear-restored",
                approval, quorum, 13, health_ok=True, quorum_available=True,
            )

    def test_replicated_state_and_clear_survive_restart(self):
        event = self.pending_stop()
        receipt = self.confirm_stop(event)
        self.act(
            "CLEAR_EMERGENCY_STOP", "clear-1", 13,
            extra={
                "pending_event_hash": event["event_hash"],
                "replication_receipt_hash": receipt["receipt_hash"],
            },
        )
        self.act("RESUME", "resume-1", 14)
        restored = PendingStopReplicationGate.restore_json(
            self.gate.export_json(), self.approval, self.quorum, self.replication
        )
        self.assertFalse(restored.journal.emergency_stopped)
        self.assertFalse(restored.journal.paused)
        self.assertEqual(len(restored.receipts), 1)

    def test_restore_rejects_tampered_replication_receipt(self):
        event = self.pending_stop()
        self.confirm_stop(event)
        data = json.loads(self.gate.export_json())
        data["replication_receipts"][0]["pending_event_hash"] = "f" * 64
        with self.assertRaisesRegex(ControlError, "does not match a pending stop"):
            PendingStopReplicationGate.restore_json(
                json.dumps(data), self.approval, self.quorum, self.replication
            )

    def test_restore_rejects_clear_that_bypassed_replication_gate(self):
        event = self.pending_stop()
        actor, reason, approval, quorum = self.receipts("CLEAR_EMERGENCY_STOP", "bypass-clear", 13)
        self.journal.append(
            "CLEAR_EMERGENCY_STOP", actor, reason, "bypass-clear",
            approval, quorum, 13, health_ok=True, quorum_available=True,
        )
        with self.assertRaisesRegex(ControlError, "bypasses pending emergency-stop replication"):
            PendingStopReplicationGate.restore_json(
                self.gate.export_json(), self.approval, self.quorum, self.replication
            )

    def test_restore_rejects_duplicate_emergency_stop_before_prior_stop_clears(self):
        self.pending_stop()
        actor, reason, approval, quorum = self.receipts("EMERGENCY_STOP", "bypass-stop", 11)
        self.journal.append(
            "EMERGENCY_STOP", actor, reason, "bypass-stop",
            approval, quorum, 11, health_ok=True, quorum_available=True,
        )
        with self.assertRaisesRegex(ControlError, "duplicated before the prior stop cleared"):
            PendingStopReplicationGate.restore_json(
                self.gate.export_json(), self.approval, self.quorum, self.replication
            )

    def test_restore_rejects_boolean_sequence_metadata(self):
        event = self.pending_stop()
        self.confirm_stop(event)
        data = json.loads(self.gate.export_json())
        data["replication_receipts"][0]["pending_event_sequence"] = True
        with self.assertRaisesRegex(ControlError, "metadata"):
            PendingStopReplicationGate.restore_json(
                json.dumps(data), self.approval, self.quorum, self.replication
            )

    def test_committed_stop_does_not_need_local_replication_receipt(self):
        self.act("EMERGENCY_STOP", "committed-stop", 10, quorum_available=True)
        self.act("CLEAR_EMERGENCY_STOP", "clear-committed", 11)
        self.act("RESUME", "resume-committed", 12)
        self.assertFalse(self.journal.emergency_stopped)
        self.assertEqual(self.gate.receipts, [])

    def test_default_replication_verifier_denies_confirmation(self):
        event = self.pending_stop()
        gate = PendingStopReplicationGate(
            self.journal, DenyAllReplicationReceiptVerifier()
        )
        context = gate.replication_context(event["sequence"], "replicate-denied", 12)
        cert = {"context_hash": PendingStopReplicationGate.digest(context), "valid": True}
        with self.assertRaisesRegex(ControlError, "failed verification"):
            gate.confirm_pending_stop_replication(
                event["sequence"], event["event_hash"], "replicate-denied", cert, 12
            )

    def test_duplicate_confirmation_is_idempotent(self):
        event = self.pending_stop()
        first = self.confirm_stop(event)
        second = self.gate.confirm_pending_stop_replication(
            event["sequence"], event["event_hash"], "replicate-1",
            first["certificate"], 12,
        )
        self.assertEqual(first, second)
        self.assertEqual(len(self.gate.receipts), 1)


if __name__ == "__main__":
    unittest.main()
