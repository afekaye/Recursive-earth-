import copy
import unittest

from authorization_fence_recovery import (
    CrashRecoverableAuthorizationFence, RecoveryError, SimulatedCrash, SimulatedDurableJournal,
)


class CrashRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.journal = SimulatedDurableJournal()
        self.key_state = {"owner_id": "owner-1", "version": 4, "status": "ACTIVE"}
        self.candidate = {"migration_id": "m230", "events": [1, 2], "schema": 2}
        self.permit = {"owner_id": "owner-1", "key_id": "key-1", "key_version": 4,
                       "candidate_digest": self._digest(self.candidate), "expires_at": 999}
        self.fence = CrashRecoverableAuthorizationFence(self.journal, self.key_state)

    @staticmethod
    def _digest(value):
        import hashlib, json
        raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
        return hashlib.sha256(raw).hexdigest()

    def restart(self):
        return CrashRecoverableAuthorizationFence(self.journal, self.key_state)

    def test_normal_authorization_commits_without_execution(self):
        result = self.fence.authorize("op1", self.permit, self.candidate)
        self.assertEqual(result["status"], "COMMITTED")
        self.assertFalse(result["execution_authorized"])

    def test_crash_after_intent_recovers_as_aborted(self):
        with self.assertRaises(SimulatedCrash):
            self.fence.authorize("op1", self.permit, self.candidate, crash_at="after_intent")
        recovered = self.restart()
        self.assertEqual(recovered.operation("op1")["status"], "ABORTED")
        self.assertEqual(recovered.journal.snapshot()[-1]["type"], "AUTHORIZATION_RECOVERY_ABORTED")

    def test_crash_after_commit_recovers_as_committed(self):
        with self.assertRaises(SimulatedCrash):
            self.fence.authorize("op1", self.permit, self.candidate, crash_at="after_commit")
        recovered = self.restart()
        self.assertEqual(recovered.operation("op1")["status"], "COMMITTED")

    def test_retry_after_committed_crash_is_idempotent(self):
        with self.assertRaises(SimulatedCrash):
            self.fence.authorize("op1", self.permit, self.candidate, crash_at="after_commit")
        recovered = self.restart()
        result = recovered.authorize("op1", self.permit, self.candidate)
        self.assertEqual(result["status"], "ALREADY_COMMITTED")
        self.assertEqual(len(self.journal.snapshot()), 2)

    def test_retry_after_recovery_abort_is_denied(self):
        with self.assertRaises(SimulatedCrash):
            self.fence.authorize("op1", self.permit, self.candidate, crash_at="after_intent")
        recovered = self.restart()
        with self.assertRaisesRegex(RecoveryError, "not eligible for retry"):
            recovered.authorize("op1", self.permit, self.candidate)

    def test_operation_id_cannot_be_reused_for_other_candidate(self):
        self.fence.authorize("op1", self.permit, self.candidate)
        other = {"migration_id": "different"}
        with self.assertRaisesRegex(RecoveryError, "different candidate"):
            self.fence.authorize("op1", self.permit, other)

    def test_key_revoked_before_authorization_is_denied(self):
        self.fence.revoke_key()
        with self.assertRaisesRegex(RecoveryError, "trust state mismatch"):
            self.fence.authorize("op1", self.permit, self.candidate)

    def test_incomplete_intent_does_not_become_commit(self):
        self.journal.append("AUTHORIZATION_INTENT", "orphan", {"candidate_digest": "a"})
        recovered = self.restart()
        self.assertEqual(recovered.operation("orphan")["status"], "ABORTED")

    def test_hash_chain_corruption_quarantines_and_disables_authorization(self):
        self.fence.authorize("op1", self.permit, self.candidate)
        self.journal.events[0]["payload"]["owner_id"] = "attacker"
        quarantined = CrashRecoverableAuthorizationFence.__new__(CrashRecoverableAuthorizationFence)
        quarantined.journal = self.journal
        quarantined.key_state = copy.deepcopy(self.key_state)
        quarantined.lock = __import__("threading").RLock()
        quarantined.operations = {}
        quarantined.quarantined = False
        with self.assertRaisesRegex(RecoveryError, "hash chain"):
            quarantined.recover()
        with self.assertRaisesRegex(RecoveryError, "quarantined"):
            quarantined.authorize("op2", self.permit, self.candidate)

    def test_duplicate_intent_quarantines(self):
        self.journal.append("AUTHORIZATION_INTENT", "dup", {"x": 1})
        self.journal.append("AUTHORIZATION_INTENT", "dup", {"x": 1})
        with self.assertRaisesRegex(RecoveryError, "Duplicate authorization intent"):
            self.restart()

    def test_commit_payload_mismatch_quarantines(self):
        self.journal.append("AUTHORIZATION_INTENT", "op", {"candidate_digest": "a"})
        self.journal.append("AUTHORIZATION_COMMITTED", "op", {"candidate_digest": "b"})
        with self.assertRaisesRegex(RecoveryError, "differs from intent"):
            self.restart()

    def test_consecutive_restart_is_stable(self):
        with self.assertRaises(SimulatedCrash):
            self.fence.authorize("op1", self.permit, self.candidate, crash_at="after_intent")
        first = self.restart()
        snapshot = first.journal.snapshot()
        second = self.restart()
        self.assertEqual(second.operation("op1")["status"], "ABORTED")
        self.assertEqual(second.journal.snapshot(), snapshot)

    def test_recovery_never_executes_migration(self):
        result = self.fence.authorize("op1", self.permit, self.candidate)
        self.assertFalse(result["writes_performed"])
        self.assertFalse(result["execution_authorized"])
        self.assertTrue(all("MIGRATION_EXECUTED" != e["type"] for e in self.journal.snapshot()))


if __name__ == "__main__":
    unittest.main()
