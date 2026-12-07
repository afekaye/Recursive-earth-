"""Isolated three-layer failover simulator for Recursive Earth architecture review.

This deterministic model tests design invariants only. It is not production consensus,
a distributed database, or evidence of live failover capability.
"""
from dataclasses import dataclass, field
from collections import deque
import unittest


@dataclass
class Node:
    name: str
    online: bool = True
    epoch: int = 1
    state: str = "READY_STANDBY"
    log: dict = field(default_factory=dict)


class ThreeLayerSimulator:
    """Model quorum certificates, fencing, replay protection and safe rejoin."""

    def __init__(self):
        self.nodes = {("L" + str(i)): Node(("L" + str(i)), epoch=1) for i in (1, 2, 3)}
        self.links = {n: set(self.nodes) - {n} for n in self.nodes}
        self.leader, self.epoch = "L1", 1

    def partition(self, groups):
        for name in self.nodes:
            self.links[name].clear()
        for group in groups:
            for name in group:
                self.links[name].update(set(group) - {name})

    def heal_network(self):
        for name in self.nodes:
            self.links[name] = set(self.nodes) - {name}

    def component(self, start):
        if not self.nodes[start].online:
            return set()
        seen, queue = {start}, deque([start])
        while queue:
            current = queue.popleft()
            for peer in self.links[current]:
                if self.nodes[peer].online and peer not in seen:
                    seen.add(peer)
                    queue.append(peer)
        return seen

    @staticmethod
    def _has_quorum_certificate(record, operation_id=None):
        """Validate the simulator's explicit 2-of-3 acknowledgement contract.

        This is model-level validation only, not cryptographic authentication.
        """
        if not record or not record.get("committed"):
            return False
        voters = record.get("voters", [])
        acknowledgements = record.get("quorum_acks", [])
        if (
            len(voters) != 3
            or len(set(voters)) != 3
            or len(acknowledgements) < 2
            or len(set(acknowledgements)) < 2
            or not set(acknowledgements).issubset(set(voters))
        ):
            return False
        if operation_id is not None and record.get("operation_id") != operation_id:
            return False
        if not isinstance(record.get("epoch"), int) or record["epoch"] < 1:
            return False
        return True

    def _certified_record(self, operation_id, members):
        candidates = []
        for name in members:
            record = self.nodes[name].log.get(operation_id)
            if self._has_quorum_certificate(record, operation_id):
                candidates.append(record)
        if not candidates:
            return None
        payload_hashes = {record["payload_hash"] for record in candidates}
        if len(payload_hashes) != 1:
            raise RuntimeError("Conflicting certified records: quarantine required")
        return candidates[0]

    def elect(self, candidate):
        members = self.component(candidate)
        if len(members) < 2:
            raise RuntimeError("No quorum: election denied")
        if candidate not in members:
            raise RuntimeError("Candidate unreachable")
        self.epoch = max(
            [self.epoch] + [self.nodes[name].epoch for name in members]
        ) + 1
        self.leader = candidate
        for name in members:
            self.nodes[name].epoch = self.epoch
            self.nodes[name].state = (
                "ACTIVE_LEADER" if name == candidate else "READY_STANDBY"
            )

        # Recover only operations carrying proof of a prior 2-of-3 durable commit.
        operation_ids = set()
        for name in members:
            operation_ids.update(self.nodes[name].log)
        for operation_id in operation_ids:
            record = self._certified_record(operation_id, members)
            if record:
                for name in members:
                    self.nodes[name].log[operation_id] = dict(record)
        return self.epoch

    def append_uncommitted(self, operation_id, payload_hash):
        node = self.nodes[self.leader]
        if not node.online or node.epoch != self.epoch:
            raise RuntimeError("Leader fenced/offline")
        node.log[operation_id] = {
            "payload_hash": payload_hash,
            "committed": False,
            "quorum_acks": [],
        }

    def commit_as(self, actor, operation_id, payload_hash):
        node = self.nodes[actor]
        if actor != self.leader or not node.online or node.epoch != self.epoch:
            raise RuntimeError("Stale or fenced writer")
        members = self.component(actor)
        if len(members) < 2:
            raise RuntimeError("No quorum: commit denied")

        existing = self._certified_record(operation_id, members)
        if existing:
            if existing["payload_hash"] != payload_hash:
                raise ValueError("Idempotency key reused with different payload")
            return {
                "operation_id": operation_id,
                "payload_hash": payload_hash,
                "replayed": True,
            }

        recipients = [actor] + sorted(members - {actor})[:1]
        certificate = {
            "operation_id": operation_id,
            "payload_hash": payload_hash,
            "epoch": self.epoch,
            "voters": sorted(self.nodes),
            "committed": True,
            "quorum_acks": recipients,
        }
        for name in recipients:
            self.nodes[name].log[operation_id] = dict(certificate)
        return {
            "operation_id": operation_id,
            "payload_hash": payload_hash,
            "replayed": False,
        }

    def commit(self, operation_id, payload_hash):
        return self.commit_as(self.leader, operation_id, payload_hash)

    def crash(self, name):
        self.nodes[name].online = False
        self.nodes[name].state = "OFFLINE"

    def rejoin(self, name):
        self.heal_network()
        node = self.nodes[name]
        node.online = True
        node.state = "CATCHING_UP"
        source = self.nodes[self.leader]
        if not source.online:
            raise RuntimeError("No healthy rejoin source")
        node.log = {
            operation_id: dict(record)
            for operation_id, record in source.log.items()
            if self._has_quorum_certificate(record, operation_id)
        }
        node.epoch = source.epoch
        node.state = "READY_STANDBY"
        return len(node.log)

    def rotate(self, candidate):
        members = self.component(self.leader)
        if (
            len(members) < 2
            or candidate not in members
            or candidate == self.leader
        ):
            raise RuntimeError("Rotation paused: no healthy handoff target/quorum")
        return self.elect(candidate)


class ThreeLayerAcceptanceTests(unittest.TestCase):
    def test_quorum_certificate_rejects_duplicate_acknowledgements(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-cert", "sha-a")
        record = cluster.nodes["L1"].log["tx-cert"]
        record["quorum_acks"] = ["L1", "L1"]
        self.assertFalse(cluster._has_quorum_certificate(record, "tx-cert"))

    def test_quorum_certificate_rejects_nonmember_acknowledgement(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-cert", "sha-a")
        record = cluster.nodes["L1"].log["tx-cert"]
        record["quorum_acks"] = ["L1", "outsider"]
        self.assertFalse(cluster._has_quorum_certificate(record, "tx-cert"))

    def test_quorum_certificate_is_bound_to_operation_id(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-cert", "sha-a")
        record = cluster.nodes["L1"].log["tx-cert"]
        self.assertFalse(cluster._has_quorum_certificate(record, "tx-other"))

    def test_quorum_certificate_requires_positive_epoch(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-cert", "sha-a")
        record = cluster.nodes["L1"].log["tx-cert"]
        record["epoch"] = 0
        self.assertFalse(cluster._has_quorum_certificate(record, "tx-cert"))

    def test_quorum_commit_survives_leader_crash(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-1", "sha-a")
        cluster.crash("L1")
        cluster.elect("L2")
        record = cluster._certified_record("tx-1", cluster.component("L2"))
        self.assertEqual(record["payload_hash"], "sha-a")

    def test_minority_old_leader_is_fenced(self):
        cluster = ThreeLayerSimulator()
        cluster.partition([{"L1"}, {"L2", "L3"}])
        cluster.elect("L2")
        with self.assertRaises(RuntimeError):
            cluster.commit_as("L1", "tx-minority", "sha-x")

    def test_two_node_outage_denies_authoritative_commit(self):
        cluster = ThreeLayerSimulator()
        cluster.crash("L2")
        cluster.crash("L3")
        with self.assertRaises(RuntimeError):
            cluster.commit("tx-no-quorum", "sha-x")

    def test_ambiguous_response_retry_is_idempotent(self):
        cluster = ThreeLayerSimulator()
        first = cluster.commit("tx-retry", "sha-a")
        second = cluster.commit("tx-retry", "sha-a")
        self.assertFalse(first["replayed"])
        self.assertTrue(second["replayed"])
        with self.assertRaises(ValueError):
            cluster.commit("tx-retry", "sha-different")

    def test_uncommitted_single_node_append_is_not_promoted(self):
        cluster = ThreeLayerSimulator()
        cluster.append_uncommitted("tx-pending", "sha-p")
        cluster.crash("L1")
        cluster.elect("L2")
        self.assertIsNone(
            cluster._certified_record("tx-pending", cluster.component("L2"))
        )
        cluster.commit("tx-pending", "sha-p")
        record = cluster._certified_record(
            "tx-pending", cluster.component("L2")
        )
        self.assertEqual(record["payload_hash"], "sha-p")

    def test_rotation_and_rejoin_catch_up(self):
        cluster = ThreeLayerSimulator()
        cluster.commit("tx-catchup", "sha-a")
        cluster.crash("L3")
        cluster.rotate("L2")
        cluster.rejoin("L3")
        self.assertEqual(cluster.nodes["L3"].state, "READY_STANDBY")
        self.assertTrue(cluster.nodes["L3"].log["tx-catchup"]["committed"])

    def test_new_leader_keeps_a_replica_of_its_own_commit(self):
        cluster = ThreeLayerSimulator()
        cluster.rotate("L2")
        cluster.rotate("L3")
        cluster.commit("tx-leader-l3", "sha-l3")
        self.assertIn("tx-leader-l3", cluster.nodes["L3"].log)
        self.assertTrue(cluster.nodes["L3"].log["tx-leader-l3"]["committed"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
