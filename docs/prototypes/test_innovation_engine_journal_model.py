import json
import unittest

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

    def test_restart_detects_tampered_event(self):
        self.transition("QUEUED", "queue")
        data = json.loads(self.journal.export_json())
        data["events"][1]["payload"]["tampered"] = True
        with self.assertRaisesRegex(JournalError, "payload/hash"):
            InnovationJournal.restore_json(json.dumps(data))


if __name__ == "__main__":
    unittest.main()
