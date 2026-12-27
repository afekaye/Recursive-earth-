import json
import unittest
from unittest.mock import patch

import innovation_engine_journal_model as journal_model
from innovation_engine_journal_model import ConflictError, InnovationJournal, JournalError


class InnovationJournalTests(unittest.TestCase):
    def setUp(self):
        self.journal = InnovationJournal()
        self.journal.grant_lease("task-1", "L1", 1, 1000, "lease-1", ["L1", "L2"])
        self.journal.create_task("task-1", "research", "a" * 64, "owner-1",
                                 "create-1", "idem-create-1", "L1", 1, 10)

    def transition(self, state, op, payload=None, actor="engine", now=20):
        return self.journal.transition("task-1", state, op, "idem-" + op,
                                       "L1", 1, now, actor, payload or {})

    def reach_owner_review(self):
        for state, op in [
            ("QUEUED", "q"), ("TRIAGED", "t"), ("RESEARCHING", "r"),
            ("EVIDENCE_REVIEW", "e"), ("HYPOTHESIS", "h"), ("PROPOSED", "p"),
        ]:
            payload = {"proposal_hash": "b" * 64} if state == "PROPOSED" else {}
            self.transition(state, op, payload)
        self.transition("OWNER_REVIEW", "review")

    def owner_receipt(self, **overrides):
        receipt = {"approved_by": "owner-1", "proposal_hash": "b" * 64,
                   "allowed_action": "implement", "expires_at": 500,
                   "revoked": False, "signature_verified": True}
        receipt.update(overrides)
        return receipt

    def test_invalid_transition_is_rejected(self):
        with self.assertRaisesRegex(JournalError, "Invalid task state"):
            self.transition("IMPLEMENTING", "skip-review")

    def test_duplicate_operation_is_idempotent(self):
        first = self.transition("QUEUED", "queue")
        second = self.transition("QUEUED", "queue")
        self.assertEqual(first, second)
        self.assertEqual(len(self.journal.events), 2)

    def test_reused_idempotency_key_with_different_payload_conflicts(self):
        self.transition("QUEUED", "queue")
        with self.assertRaises(ConflictError):
            self.journal.transition("task-1", "TRIAGED", "other-op", "idem-queue",
                                    "L1", 1, 21, "engine", {"changed": True})

    def test_expired_lease_blocks_new_transition(self):
        with self.assertRaisesRegex(JournalError, "expired"):
            self.journal.transition("task-1", "QUEUED", "expired", "idem-expired",
                                    "L1", 1, 1000)

    def test_stale_epoch_is_fenced_after_new_lease(self):
        self.journal.grant_lease("task-1", "L2", 2, 2000, "lease-2", ["L2", "L3"])
        with self.assertRaisesRegex(JournalError, "fenced"):
            self.journal.transition("task-1", "QUEUED", "stale", "idem-stale",
                                    "L1", 1, 30)

    def test_quorum_rejects_duplicate_and_unknown_members(self):
        with self.assertRaisesRegex(JournalError, "distinct"):
            self.journal.grant_lease("x", "L1", 1, 100, "bad-1", ["L1", "L1"])
        with self.assertRaisesRegex(JournalError, "Unknown"):
            self.journal.grant_lease("x", "L1", 1, 100, "bad-2", ["L1", "outsider"])

    def test_pause_resume_requires_health_and_quorum(self):
        self.journal.pause()
        with self.assertRaisesRegex(JournalError, "paused"):
            self.transition("QUEUED", "paused")
        with self.assertRaisesRegex(JournalError, "healthy runtime"):
            self.journal.resume(False, True)
        self.journal.resume(True, True)
        self.transition("QUEUED", "resumed")
        self.assertEqual(self.journal.tasks["task-1"]["status"], "QUEUED")

    def test_pause_state_survives_restart(self):
        self.journal.pause()
        restored = InnovationJournal.restore_json(self.journal.export_json())
        with self.assertRaisesRegex(JournalError, "paused"):
            restored.transition("task-1", "QUEUED", "paused-after-restart",
                                "idem-paused-after-restart", "L1", 1, 30)
        restored.resume(True, True)
        restored.transition("task-1", "QUEUED", "resume-after-restart",
                            "idem-resume-after-restart", "L1", 1, 31)

    def test_engine_cannot_self_approve(self):
        self.reach_owner_review()
        receipt = self.owner_receipt(approved_by="innovation-engine")
        with self.assertRaisesRegex(JournalError, "verified Owner"):
            self.transition("APPROVED", "self-approve", {"approval_receipt": receipt})

    def test_owner_approval_must_match_exact_proposal(self):
        self.reach_owner_review()
        receipt = self.owner_receipt(proposal_hash="c" * 64)
        with self.assertRaisesRegex(JournalError, "exact proposal"):
            self.transition("APPROVED", "wrong-hash", {"approval_receipt": receipt},
                            "owner:owner-1")

    def test_unverified_or_expired_receipt_is_rejected(self):
        self.reach_owner_review()
        with self.assertRaisesRegex(JournalError, "not been verified"):
            self.transition("APPROVED", "unverified",
                            {"approval_receipt": self.owner_receipt(signature_verified=False)},
                            "owner:owner-1")
        with self.assertRaisesRegex(JournalError, "revoked or expired"):
            self.transition("APPROVED", "expired",
                            {"approval_receipt": self.owner_receipt(expires_at=10)},
                            "owner:owner-1")

    def test_valid_owner_approval_allows_implementation(self):
        self.reach_owner_review()
        self.transition("APPROVED", "approve",
                        {"approval_receipt": self.owner_receipt()}, "owner:owner-1")
        self.transition("IMPLEMENTING", "implement")
        self.assertEqual(self.journal.tasks["task-1"]["status"], "IMPLEMENTING")

    def test_expired_approval_cannot_be_used_later(self):
        self.reach_owner_review()
        self.transition("APPROVED", "approve", {"approval_receipt": self.owner_receipt(expires_at=25)},
                        "owner:owner-1", 20)
        with self.assertRaisesRegex(JournalError, "revoked or expired"):
            self.transition("IMPLEMENTING", "late-implement", now=26)

    def test_restart_replays_events_and_verifies_checkpoint(self):
        self.transition("QUEUED", "queue")
        self.transition("TRIAGED", "triage")
        checkpoint = self.journal.checkpoint()
        self.assertTrue(self.journal.verify_checkpoint())
        restored = InnovationJournal.restore_json(self.journal.export_json())
        self.assertEqual(restored.tasks["task-1"]["status"], "TRIAGED")
        self.assertTrue(restored.verify_checkpoint())
        self.assertEqual(restored.events[-1]["event_hash"], checkpoint["last_hash"])

    def test_approved_proposal_survives_restart(self):
        self.reach_owner_review()
        self.transition("APPROVED", "approve-before-restart",
                        {"approval_receipt": self.owner_receipt()}, "owner:owner-1")
        restored = InnovationJournal.restore_json(self.journal.export_json())
        restored.grant_lease("task-1", "L2", 2, 900, "lease-after-restart", ["L2", "L3"])
        restored.transition("task-1", "IMPLEMENTING", "implement-after-restart",
                            "idem-implement-after-restart", "L2", 2, 40)
        self.assertEqual(restored.tasks["task-1"]["status"], "IMPLEMENTING")

    def test_restart_rejects_invalid_restored_quorum_lease(self):
        data = json.loads(self.journal.export_json())
        data["leases"]["task-1"]["acknowledgements"] = ["L1", "L1"]
        with self.assertRaisesRegex(JournalError, "Invalid restored quorum"):
            InnovationJournal.restore_json(json.dumps(data))


    def test_checkpoint_snapshot_is_immutable_after_later_task_changes(self):
        checkpoint = self.journal.checkpoint()
        original_status = checkpoint["tasks"][0]["status"]
        self.transition("QUEUED", "queue")
        self.assertEqual(checkpoint["tasks"][0]["status"], original_status)
        self.assertEqual(checkpoint["state_hash"], InnovationJournal.digest(
            {k: v for k, v in checkpoint.items() if k != "state_hash"}))

    def test_restore_validates_every_checkpoint_prefix(self):
        self.journal.checkpoint()  # sequence 1: task creation
        self.transition("QUEUED", "queue")
        self.journal.checkpoint()  # sequence 2
        self.transition("TRIAGED", "triage")
        self.journal.checkpoint()  # sequence 3
        restored = InnovationJournal.restore_json(self.journal.export_json())
        self.assertEqual(len(restored.checkpoints), 3)
        self.assertEqual(restored.tasks["task-1"]["status"], "TRIAGED")

    def test_restore_rejects_checkpoint_ahead_of_truncated_event_stream(self):
        self.transition("QUEUED", "queue")
        self.journal.checkpoint()
        data = json.loads(self.journal.export_json())
        data["events"].pop()
        with self.assertRaisesRegex(JournalError, "ahead of the event stream"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_checkpoint_state_not_matching_its_prefix(self):
        self.journal.checkpoint()
        self.transition("QUEUED", "queue")
        data = json.loads(self.journal.export_json())
        cp = data["checkpoints"][0]
        cp["tasks"][0]["status"] = "QUEUED"
        snapshot = {k: v for k, v in cp.items() if k != "state_hash"}
        cp["state_hash"] = InnovationJournal.digest(snapshot)
        with self.assertRaisesRegex(JournalError, "Checkpoint does not match"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_reordered_checkpoint_history(self):
        self.journal.checkpoint()
        self.transition("QUEUED", "queue")
        self.journal.checkpoint()
        data = json.loads(self.journal.export_json())
        data["checkpoints"].reverse()
        with self.assertRaisesRegex(JournalError, "Checkpoint history is reordered"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_accepts_valid_historical_checkpoint_before_final_event(self):
        self.journal.checkpoint()
        self.transition("QUEUED", "queue")
        restored = InnovationJournal.restore_json(self.journal.export_json())
        self.assertEqual(restored.tasks["task-1"]["status"], "QUEUED")
        self.assertEqual(restored.checkpoints[0]["global_seq"], 1)

    def test_restore_rejects_checkpoint_sequence_boolean(self):
        self.journal.checkpoint()
        data = json.loads(self.journal.export_json())
        data["checkpoints"][0]["global_seq"] = True
        with self.assertRaisesRegex(JournalError, "Invalid checkpoint sequence"):
            InnovationJournal.restore_json(json.dumps(data))


    def test_restore_rejects_input_byte_limit_before_json_parse(self):
        with patch.object(journal_model, "MAX_JOURNAL_BYTES", 8):
            with self.assertRaisesRegex(JournalError, "input size limit"):
                InnovationJournal.restore_json(" " * 9)

    def test_restore_rejects_excessive_json_nesting(self):
        raw = '{"a":{"b":{"c":{"d":{"e":1}}}}}'
        with patch.object(journal_model, "MAX_JSON_DEPTH", 4):
            with self.assertRaisesRegex(JournalError, "nesting limit"):
                InnovationJournal.restore_json(raw)

    def test_restore_rejects_event_count_limit(self):
        with patch.object(journal_model, "MAX_EVENTS", 0):
            with self.assertRaisesRegex(JournalError, "event count limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_restore_rejects_checkpoint_count_limit(self):
        self.journal.checkpoint()
        with patch.object(journal_model, "MAX_CHECKPOINTS", 0):
            with self.assertRaisesRegex(JournalError, "checkpoint count limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_restore_rejects_oversized_event_payload(self):
        with patch.object(journal_model, "MAX_PAYLOAD_BYTES", 1):
            with self.assertRaisesRegex(JournalError, "payload size limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_restore_rejects_oversized_event_record(self):
        with patch.object(journal_model, "MAX_EVENT_BYTES", 1):
            with self.assertRaisesRegex(JournalError, "event size limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_restore_rejects_oversized_checkpoint(self):
        self.journal.checkpoint()
        with patch.object(journal_model, "MAX_CHECKPOINT_BYTES", 1):
            with self.assertRaisesRegex(JournalError, "checkpoint size limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_restore_rejects_task_count_limit(self):
        with patch.object(journal_model, "MAX_TASKS", 0):
            with self.assertRaisesRegex(JournalError, "task count limit"):
                InnovationJournal.restore_json(self.journal.export_json())

    def test_append_enforces_event_and_checkpoint_limits_without_partial_write(self):
        before = len(self.journal.events)
        with patch.object(journal_model, "MAX_EVENTS", before):
            with self.assertRaisesRegex(JournalError, "event limit"):
                self.transition("QUEUED", "over-limit")
        self.assertEqual(len(self.journal.events), before)
        with patch.object(journal_model, "MAX_CHECKPOINTS", 0):
            with self.assertRaisesRegex(JournalError, "checkpoint limit"):
                self.journal.checkpoint()
        self.assertEqual(len(self.journal.events), before)

    def test_idempotent_retry_still_returns_receipt_at_event_limit(self):
        self.transition("QUEUED", "queue-at-limit")
        expected = self.journal.events[-1]
        with patch.object(journal_model, "MAX_EVENTS", len(self.journal.events)):
            actual = self.transition("QUEUED", "queue-at-limit")
        self.assertEqual(actual, expected)
        self.assertEqual(len(self.journal.events), 2)

    def test_export_enforces_total_journal_size_limit(self):
        with patch.object(journal_model, "MAX_JOURNAL_BYTES", 1):
            with self.assertRaisesRegex(JournalError, "export size limit"):
                self.journal.export_json()


    def _rehash_event(self, event):
        event["payload_hash"] = InnovationJournal.digest(event["payload"])
        event["request_hash"] = InnovationJournal.digest({
            "task_id": event["task_id"], "to": event["to"],
            "payload": event["payload"], "actor": event["actor"],
        })
        unsigned = {k: v for k, v in event.items() if k != "event_hash"}
        event["event_hash"] = InnovationJournal.digest(unsigned)

    def test_restore_rejects_unknown_root_field(self):
        data = json.loads(self.journal.export_json())
        data["unexpected"] = True
        with self.assertRaisesRegex(JournalError, "root schema"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_missing_root_field(self):
        data = json.loads(self.journal.export_json())
        del data["leases"]
        with self.assertRaisesRegex(JournalError, "root schema"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_boolean_quorum(self):
        data = json.loads(self.journal.export_json())
        data["quorum"] = True
        with self.assertRaisesRegex(JournalError, "Invalid journal quorum"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_duplicate_voters(self):
        data = json.loads(self.journal.export_json())
        data["members"] = ["L1", "L1"]
        with self.assertRaisesRegex(JournalError, "voter membership"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_malformed_lease_epoch(self):
        data = json.loads(self.journal.export_json())
        data["leases"]["task-1"]["epoch"] = True
        with self.assertRaisesRegex(JournalError, "Invalid restored quorum lease"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_non_string_lease_acknowledgement(self):
        data = json.loads(self.journal.export_json())
        data["leases"]["task-1"]["acknowledgements"] = ["L1", 7]
        with self.assertRaisesRegex(JournalError, "Invalid restored quorum lease"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_unknown_event_field(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["unexpected"] = "field"
        with self.assertRaisesRegex(JournalError, "event schema"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_boolean_event_sequence(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["global_seq"] = True
        with self.assertRaisesRegex(JournalError, "event sequence or version"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_boolean_event_epoch(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["epoch"] = True
        with self.assertRaisesRegex(JournalError, "Malformed or unsafe journal JSON|event identity or metadata"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_event_layer_outside_voter_set(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["layer"] = "outsider"
        with self.assertRaisesRegex(JournalError, "Malformed or unsafe journal JSON|event identity or metadata"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_non_finite_event_timestamp(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["at"] = float("nan")
        with self.assertRaisesRegex(JournalError, "Malformed or unsafe journal JSON|event identity or metadata"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_request_hash_mismatch_even_with_rehashed_event(self):
        data = json.loads(self.journal.export_json())
        event = data["events"][0]
        event["request_hash"] = "a" * 64
        unsigned = {k: v for k, v in event.items() if k != "event_hash"}
        event["event_hash"] = InnovationJournal.digest(unsigned)
        with self.assertRaisesRegex(JournalError, "request hash mismatch"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_extra_task_creation_payload_field(self):
        data = json.loads(self.journal.export_json())
        event = data["events"][0]
        event["payload"]["unexpected"] = True
        self._rehash_event(event)
        with self.assertRaisesRegex(JournalError, "creation payload schema"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_checkpoint_unknown_field(self):
        self.journal.checkpoint()
        data = json.loads(self.journal.export_json())
        data["checkpoints"][0]["unknown"] = 1
        with self.assertRaisesRegex(JournalError, "Checkpoint does not match"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_non_boolean_pause_state(self):
        data = json.loads(self.journal.export_json())
        data["paused"] = "false"
        with self.assertRaisesRegex(JournalError, "Invalid pause state"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restore_rejects_non_string_task_state(self):
        data = json.loads(self.journal.export_json())
        data["events"][0]["to"] = ["CREATED"]
        with self.assertRaisesRegex(JournalError, "Unknown journal task state"):
            InnovationJournal.restore_json(json.dumps(data))

    def test_restart_detects_tampered_event(self):
        self.transition("QUEUED", "queue")
        data = json.loads(self.journal.export_json())
        data["events"][1]["payload"]["tampered"] = True
        with self.assertRaisesRegex(JournalError, "payload/hash"):
            InnovationJournal.restore_json(json.dumps(data))


if __name__ == "__main__":
    unittest.main()
