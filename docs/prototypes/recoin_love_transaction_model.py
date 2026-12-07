"""Isolated RECOIN/LOVE transaction contract model.

This is a deterministic design fixture only. It does not access Recursive Earth
production state, credentials, databases, wallets, or live financial services.
"""
from copy import deepcopy
import hashlib
import json
import unittest


class RecoinContractModel:
    def __init__(self):
        self.state = {
            "wallets": {"alice": 0, "treasury": 1000},
            "contributions": {},
            "registry": {},
            "ulvees": {},
            "ledger": [],
            "idempotency": {},
            "approvals": {},
        }
        self.durable_state = deepcopy(self.state)
        self.fail_primary = False
        self.fail_secondary = False
        self.corruption_blocked = False
        self.crash_after_primary_commit = False

    def restart(self):
        """Simulate process restart from the last durable committed snapshot."""
        self.state = deepcopy(self.durable_state)

    @staticmethod
    def payload_hash(payload):
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(raw).hexdigest()

    def submit(self, actor, role, key, payload, reward=10, owner_approval_required=False):
        digest = self.payload_hash(payload)
        existing = self.state["idempotency"].get(key)
        if existing:
            if existing["payload_hash"] != digest or existing["actor"] != actor:
                raise ValueError("idempotency key reused with different actor or payload")
            return dict(existing["receipt"])
        if not key or not actor or reward < 0:
            raise ValueError("invalid operation")
        pending = self.state["approvals"].get(key)
        if pending and (pending["actor"] != actor or pending["payload_hash"] != digest):
            raise ValueError("pending approval key reused with different actor or payload")
        if pending:
            return {"status": "pending_owner_approval", "committed": False}
        if owner_approval_required and role != "owner":
            self.state["approvals"][key] = {
                "status": "pending", "actor": actor, "payload_hash": digest,
                "owner_approved": False,
            }
            self.durable_state = deepcopy(self.state)
            return {"status": "pending_owner_approval", "committed": False}
        return self._commit(actor, key, payload, digest, reward, role == "owner")

    def approve(self, owner_role, key):
        if owner_role != "owner":
            raise PermissionError("Owner authority required")
        approval = self.state["approvals"].get(key)
        if not approval or approval["status"] != "pending":
            raise ValueError("no pending approval")
        approval["status"] = "approved"
        approval["owner_approved"] = True
        self.durable_state = deepcopy(self.state)

    def commit_approved(self, actor, key, payload, reward):
        approval = self.state["approvals"].get(key)
        digest = self.payload_hash(payload)
        if not approval or approval["status"] != "approved":
            raise PermissionError("Owner approval required")
        if approval["actor"] != actor or approval["payload_hash"] != digest:
            raise ValueError("approval does not match actor/payload")
        return self._commit(actor, key, payload, digest, reward, True)

    def _commit(self, actor, key, payload, digest, reward, owner_approved):
        prior = self.state["idempotency"].get(key)
        if prior:
            if prior["payload_hash"] != digest or prior["actor"] != actor:
                raise ValueError("idempotency key reused with different actor or payload")
            return dict(prior["receipt"])
        if self.corruption_blocked or self.fail_primary:
            return {"status": "failed", "committed": False}
        candidate = deepcopy(self.state)
        candidate["wallets"]["alice"] += reward
        candidate["wallets"]["treasury"] -= reward
        contribution_id = "love-" + key
        registry_id = "value-" + key
        exchange_id = "ulvees-" + key
        journal_id = "recoin-" + key
        candidate["contributions"][contribution_id] = {
            "actor": actor, "review_status": "internally_validated",
            "reward_status": "committed", "owner_approved": owner_approved,
        }
        candidate["registry"][registry_id] = {
            "contribution_id": contribution_id, "owner_approved": owner_approved,
        }
        candidate["ulvees"][exchange_id] = {
            "contribution_id": contribution_id, "status": "settled",
        }
        candidate["ledger"].append({
            "id": journal_id, "actor": actor, "amount": reward,
            "event_id": key, "status": "committed",
        })
        receipt = {
            "operation_id": key, "payload_hash": digest, "journal_id": journal_id,
            "contribution_id": contribution_id, "registry_id": registry_id,
            "exchange_id": exchange_id, "status": "committed", "committed": True,
            "redundancy": "degraded" if self.fail_secondary else "healthy",
        }
        candidate["idempotency"][key] = {
            "actor": actor, "payload_hash": digest, "receipt": receipt,
        }
        self.durable_state = deepcopy(candidate)
        if self.crash_after_primary_commit:
            raise TimeoutError("simulated response/process loss after durable primary commit")
        self.state = candidate
        return dict(receipt)


class RecoinContractTests(unittest.TestCase):
    def setUp(self):
        self.model = RecoinContractModel()
        self.payload = {"title": "A verified contribution", "category": "idea"}

    def test_pending_approval_survives_restart_without_financial_posting(self):
        self.model.submit("alice", "love", "k15", self.payload, owner_approval_required=True)
        self.model.restart()
        self.assertEqual(self.model.state["approvals"]["k15"]["status"], "pending")
        self.assertEqual(self.model.state["wallets"]["alice"], 0)
        self.assertEqual(self.model.state["ledger"], [])

    def test_owner_approval_survives_restart(self):
        self.model.submit("alice", "love", "k16", self.payload, owner_approval_required=True)
        self.model.approve("owner", "k16")
        self.model.restart()
        receipt = self.model.commit_approved("alice", "k16", self.payload, 10)
        self.assertTrue(receipt["committed"])

    def test_crash_after_durable_commit_before_response_recovers_same_receipt(self):
        self.model.crash_after_primary_commit = True
        with self.assertRaises(TimeoutError):
            self.model.submit("alice", "love", "k17", self.payload, reward=10)
        self.model.restart()
        self.model.crash_after_primary_commit = False
        receipt = self.model.submit("alice", "love", "k17", self.payload, reward=10)
        self.assertTrue(receipt["committed"])
        self.assertEqual(self.model.state["wallets"]["alice"], 10)
        self.assertEqual(len(self.model.state["ledger"]), 1)

    def test_non_owner_reward_does_not_imply_owner_approval(self):
        receipt = self.model.submit("alice", "love", "k1", self.payload, reward=10)
        self.assertTrue(receipt["committed"])
        self.assertFalse(self.model.state["registry"]["value-k1"]["owner_approved"])

    def test_owner_approval_is_required_before_reward_commit(self):
        result = self.model.submit("alice", "love", "k2", self.payload, owner_approval_required=True)
        self.assertEqual(result["status"], "pending_owner_approval")
        self.assertEqual(self.model.state["wallets"]["alice"], 0)
        with self.assertRaises(PermissionError):
            self.model.commit_approved("alice", "k2", self.payload, 10)
        self.model.approve("owner", "k2")
        receipt = self.model.commit_approved("alice", "k2", self.payload, 10)
        self.assertTrue(receipt["committed"])
        self.assertTrue(self.model.state["registry"]["value-k2"]["owner_approved"])

    def test_pending_approval_key_cannot_be_rebound_to_changed_payload(self):
        self.model.submit("alice", "love", "k14", self.payload, owner_approval_required=True)
        with self.assertRaises(ValueError):
            self.model.submit("alice", "love", "k14", {"title": "substituted"}, owner_approval_required=True)

    def test_non_owner_cannot_approve(self):
        self.model.submit("alice", "love", "k3", self.payload, owner_approval_required=True)
        with self.assertRaises(PermissionError):
            self.model.approve("alice", "k3")

    def test_primary_failure_has_no_authoritative_mutation(self):
        self.model.fail_primary = True
        result = self.model.submit("alice", "love", "k4", self.payload, reward=10)
        self.assertFalse(result["committed"])
        self.assertEqual(self.model.state["wallets"]["alice"], 0)
        self.assertEqual(self.model.state["ledger"], [])
        self.assertEqual(self.model.state["contributions"], {})

    def test_composite_commit_creates_all_records_once(self):
        receipt = self.model.submit("alice", "love", "k5", self.payload, reward=10)
        self.assertEqual(len(self.model.state["ledger"]), 1)
        self.assertIn(receipt["contribution_id"], self.model.state["contributions"])
        self.assertIn(receipt["registry_id"], self.model.state["registry"])
        self.assertIn(receipt["exchange_id"], self.model.state["ulvees"])
        self.assertEqual(self.model.state["wallets"]["alice"], 10)
        self.assertEqual(self.model.state["wallets"]["treasury"], 990)

    def test_same_key_same_payload_returns_original_receipt(self):
        first = self.model.submit("alice", "love", "k6", self.payload, reward=10)
        second = self.model.submit("alice", "love", "k6", self.payload, reward=10)
        self.assertEqual(first, second)
        self.assertEqual(len(self.model.state["ledger"]), 1)

    def test_same_key_different_payload_is_rejected(self):
        self.model.submit("alice", "love", "k7", self.payload, reward=10)
        with self.assertRaises(ValueError):
            self.model.submit("alice", "love", "k7", {"title": "changed"}, reward=10)

    def test_same_key_different_actor_is_rejected(self):
        self.model.submit("alice", "love", "k8", self.payload, reward=10)
        with self.assertRaises(ValueError):
            self.model.submit("bob", "love", "k8", self.payload, reward=10)

    def test_ambiguous_response_retry_does_not_duplicate_commit(self):
        first = self.model.submit("alice", "love", "k9", self.payload, reward=10)
        retry = self.model.submit("alice", "love", "k9", self.payload, reward=10)
        self.assertEqual(first["journal_id"], retry["journal_id"])
        self.assertEqual(len(self.model.state["ledger"]), 1)

    def test_secondary_replica_failure_is_committed_but_degraded(self):
        self.model.fail_secondary = True
        receipt = self.model.submit("alice", "love", "k10", self.payload, reward=10)
        self.assertTrue(receipt["committed"])
        self.assertEqual(receipt["redundancy"], "degraded")
        self.assertEqual(self.model.state["wallets"]["alice"], 10)

    def test_corruption_blocked_state_never_returns_commit(self):
        self.model.corruption_blocked = True
        receipt = self.model.submit("alice", "love", "k11", self.payload, reward=10)
        self.assertFalse(receipt["committed"])
        self.assertEqual(self.model.state["wallets"]["alice"], 0)
        self.assertEqual(self.model.state["ledger"], [])

    def test_approval_is_bound_to_actor_and_payload(self):
        self.model.submit("alice", "love", "k12", self.payload, owner_approval_required=True)
        self.model.approve("owner", "k12")
        with self.assertRaises(ValueError):
            self.model.commit_approved("alice", "k12", {"title": "different"}, 10)

    def test_reward_zero_still_does_not_claim_external_value(self):
        receipt = self.model.submit("alice", "love", "k13", self.payload, reward=0)
        self.assertTrue(receipt["committed"])
        self.assertEqual(self.model.state["wallets"]["alice"], 0)
        self.assertEqual(self.model.state["registry"]["value-k13"]["owner_approved"], False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
