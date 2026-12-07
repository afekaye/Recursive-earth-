"""Isolated typed persistence-result and candidate-state transaction model.

This is a deterministic in-memory contract fixture, not production filesystem
durability or a substitute for a transactional database.
"""
from copy import deepcopy
import hashlib
import json
import unittest


class SimulatedCrash(RuntimeError):
    pass


class TypedPersistenceModel:
    def __init__(self):
        initial = {"version": 0, "payload": {}, "receipts": {}}
        self.primary = self._seal(initial)
        self.last_good = deepcopy(self.primary)
        self.in_memory = deepcopy(self.primary)
        self.fail_primary = False
        self.fail_last_good = False
        self.corruption_blocked = False
        self.crash_after_primary = False
        self.redundancy_degraded = False

    @staticmethod
    def _hash(value):
        raw = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(raw).hexdigest()

    @classmethod
    def _seal(cls, value):
        envelope = deepcopy(value)
        envelope["sha256"] = cls._hash({k: v for k, v in envelope.items() if k != "sha256"})
        return envelope

    @classmethod
    def _valid(cls, envelope):
        if not isinstance(envelope, dict) or "sha256" not in envelope:
            return False
        return envelope["sha256"] == cls._hash({k: v for k, v in envelope.items() if k != "sha256"})

    def commit(self, operation_id, payload):
        digest = self._hash(payload)
        prior = self.primary["receipts"].get(operation_id)
        if prior:
            if prior["payload_hash"] != digest:
                raise ValueError("operation ID reused with different payload")
            return dict(prior["receipt"])
        if self.corruption_blocked or self.fail_primary:
            return {"status": "not_committed", "committed": False}
        candidate = deepcopy(self.primary)
        candidate["version"] += 1
        candidate["payload"] = {**candidate["payload"], **deepcopy(payload)}
        degraded = self.fail_last_good or self.crash_after_primary
        receipt = {
            "operation_id": operation_id,
            "payload_hash": digest,
            "version": candidate["version"],
            "status": "committed_degraded" if degraded else "committed",
            "committed": True,
            "redundancy": "degraded" if degraded else "healthy",
        }
        candidate["receipts"][operation_id] = {
            "payload_hash": digest,
            "receipt": receipt,
        }
        sealed = self._seal(candidate)
        self.primary = sealed
        if self.crash_after_primary:
            raise SimulatedCrash("process lost response after primary durable commit")
        self.in_memory = deepcopy(sealed)
        if self.fail_last_good:
            self.redundancy_degraded = True
            return dict(receipt)
        self.last_good = deepcopy(sealed)
        self.redundancy_degraded = False
        return dict(receipt)

    def restart(self):
        if self._valid(self.primary):
            self.in_memory = deepcopy(self.primary)
            return "primary"
        if self._valid(self.last_good):
            self.primary = deepcopy(self.last_good)
            self.in_memory = deepcopy(self.last_good)
            return "last_good"
        self.corruption_blocked = True
        return "blocked"


class TypedPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.store = TypedPersistenceModel()

    def test_primary_failure_does_not_publish_candidate(self):
        self.store.fail_primary = True
        result = self.store.commit("op-1", {"wallet": 10})
        self.assertFalse(result["committed"])
        self.assertEqual(self.store.primary["version"], 0)
        self.assertEqual(self.store.in_memory["payload"], {})

    def test_success_requires_primary_commit_and_updates_last_good(self):
        result = self.store.commit("op-2", {"profile": "updated"})
        self.assertTrue(result["committed"])
        self.assertEqual(result["redundancy"], "healthy")
        self.assertEqual(self.store.primary["version"], 1)
        self.assertEqual(self.store.last_good["version"], 1)
        self.assertTrue(self.store._valid(self.store.primary))

    def test_last_good_failure_is_committed_but_explicitly_degraded(self):
        self.store.fail_last_good = True
        result = self.store.commit("op-3", {"wallet": 5})
        self.assertTrue(result["committed"])
        self.assertEqual(result["status"], "committed_degraded")
        self.assertEqual(result["redundancy"], "degraded")
        self.assertEqual(self.store.primary["version"], 1)
        self.assertEqual(self.store.last_good["version"], 0)

    def test_corruption_blocked_state_never_commits(self):
        self.store.corruption_blocked = True
        result = self.store.commit("op-4", {"wallet": 5})
        self.assertFalse(result["committed"])
        self.assertEqual(self.store.primary["version"], 0)

    def test_crash_after_primary_commit_recovers_receipt_without_duplicate(self):
        self.store.crash_after_primary = True
        with self.assertRaises(SimulatedCrash):
            self.store.commit("op-5", {"wallet": 8})
        self.store.crash_after_primary = False
        self.assertEqual(self.store.restart(), "primary")
        result = self.store.commit("op-5", {"wallet": 8})
        self.assertTrue(result["committed"])
        self.assertEqual(self.store.primary["version"], 1)

    def test_same_operation_id_with_changed_payload_is_rejected(self):
        self.store.commit("op-6", {"wallet": 8})
        with self.assertRaises(ValueError):
            self.store.commit("op-6", {"wallet": 9})

    def test_candidate_payload_does_not_mutate_before_primary_commit(self):
        self.store.fail_primary = True
        result = self.store.commit("op-7", {"owner_policy": "new"})
        self.assertEqual(result["status"], "not_committed")
        self.assertNotIn("owner_policy", self.store.in_memory["payload"])
        self.assertNotIn("owner_policy", self.store.primary["payload"])

    def test_tampered_primary_is_rejected_and_valid_last_good_used(self):
        self.store.commit("op-8", {"workspace": "saved"})
        prior = deepcopy(self.store.last_good)
        self.store.primary["payload"]["workspace"] = "tampered"
        self.assertEqual(self.store.restart(), "last_good")
        self.assertEqual(self.store.in_memory, prior)

    def test_tampered_primary_and_last_good_fail_closed(self):
        self.store.primary["payload"]["x"] = "bad"
        self.store.last_good["payload"]["x"] = "bad"
        self.assertEqual(self.store.restart(), "blocked")
        self.assertTrue(self.store.corruption_blocked)

    def test_tampered_primary_recovery_restores_verified_primary_before_new_writes(self):
        self.store.commit("op-10", {"workspace": "saved"})
        self.store.primary["payload"]["workspace"] = "tampered"
        self.assertEqual(self.store.restart(), "last_good")
        self.assertTrue(self.store._valid(self.store.primary))
        result = self.store.commit("op-11", {"next": "write"})
        self.assertTrue(result["committed"])
        self.assertEqual(self.store.primary["version"], 2)

    def test_crash_replay_preserves_degraded_redundancy_status(self):
        self.store.crash_after_primary = True
        with self.assertRaises(SimulatedCrash):
            self.store.commit("op-12", {"wallet": 2})
        self.store.crash_after_primary = False
        self.store.restart()
        replay = self.store.commit("op-12", {"wallet": 2})
        self.assertEqual(replay["status"], "committed_degraded")
        self.assertEqual(replay["redundancy"], "degraded")

    def test_degraded_receipt_survives_restart_from_primary(self):
        self.store.fail_last_good = True
        result = self.store.commit("op-9", {"transaction": "committed"})
        self.assertEqual(result["status"], "committed_degraded")
        self.assertEqual(self.store.restart(), "primary")
        replay = self.store.commit("op-9", {"transaction": "committed"})
        self.assertTrue(replay["committed"])
        self.assertEqual(self.store.primary["version"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
