"""Isolated 3-replica quorum/fencing model for Recursive Earth.

Design-only deterministic model. It is not production consensus, cryptographic
certification, durable storage, or proof of live failover capability.
"""
from dataclasses import dataclass, field
from collections import deque
import unittest


@dataclass
class Replica:
    name: str
    online: bool = True
    state: str = "READY_STANDBY"
    epoch: int = 1
    log: dict = field(default_factory=dict)


class ConsensusModel:
    def __init__(self):
        self.nodes = {f"L{i}": Replica(f"L{i}") for i in (1, 2, 3)}
        self.links = {name: set(self.nodes) - {name} for name in self.nodes}
        self.leader = "L1"
        self.epoch = 1
        self.nodes[self.leader].state = "ACTIVE_LEADER"

    def partition(self, groups):
        for name in self.nodes:
            self.links[name].clear()
        for group in groups:
            for name in group:
                self.links[name].update(set(group) - {name})

    def heal(self):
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
    def valid_cert(record, operation_id=None):
        if not record or not record.get("committed"):
            return False
        voters = record.get("voters", [])
        acknowledgements = record.get("acks", [])
        return (
            len(voters) == 3
            and len(set(voters)) == 3
            and len(acknowledgements) >= 2
            and len(set(acknowledgements)) >= 2
            and set(acknowledgements).issubset(set(voters))
            and isinstance(record.get("epoch"), int)
            and record["epoch"] >= 1
            and (operation_id is None or record.get("operation_id") == operation_id)
        )

    def certified(self, operation_id, members):
        records = [
            self.nodes[name].log.get(operation_id)
            for name in members
        ]
        records = [
            record for record in records
            if self.valid_cert(record, operation_id)
        ]
        if not records:
            return None
        if len({record["payload_hash"] for record in records}) != 1:
            raise RuntimeError("conflicting certified records; quarantine required")
        return records[0]

    def elect(self, candidate):
        members = self.component(candidate)
        if len(members) < 2:
            raise RuntimeError("no quorum")
        candidate_node = self.nodes[candidate]
        if candidate_node.state not in ("READY_STANDBY", "ACTIVE_LEADER"):
            raise RuntimeError("candidate not ready")

        certified_records = {}
        for name in members:
            for operation_id in self.nodes[name].log:
                record = self.certified(operation_id, members)
                if record:
                    certified_records[operation_id] = record

        # Reconcile committed records before promotion; never promote uncommitted entries.
        for name in members:
            self.nodes[name].log = {
                operation_id: dict(record)
                for operation_id, record in certified_records.items()
            }

        max_log_count = max(len(self.nodes[name].log) for name in members)
        if len(candidate_node.log) < max_log_count:
            raise RuntimeError("candidate log not caught up")

        self.epoch = max(
            [self.epoch] + [self.nodes[name].epoch for name in members]
        ) + 1
        self.leader = candidate
        for name in members:
            self.nodes[name].epoch = self.epoch
            self.nodes[name].state = (
                "ACTIVE_LEADER" if name == candidate else "READY_STANDBY"
            )
        return self.epoch

    def commit(self, operation_id, payload_hash):
        leader = self.nodes[self.leader]
        if (
            not leader.online
            or leader.epoch != self.epoch
            or leader.state != "ACTIVE_LEADER"
        ):
            raise RuntimeError("leader fenced")
        members = self.component(self.leader)
        if len(members) < 2:
            raise RuntimeError("no quorum")

        existing = self.certified(operation_id, members)
        if existing:
            if existing["payload_hash"] != payload_hash:
                raise ValueError("idempotency payload conflict")
            return {
                "operation_id": operation_id,
                "payload_hash": payload_hash,
                "replayed": True,
            }

        peer = sorted(members - {self.leader})[0]
        acknowledgements = [self.leader, peer]
        certificate = {
            "operation_id": operation_id,
            "payload_hash": payload_hash,
            "epoch": self.epoch,
            "voters": sorted(self.nodes),
            "acks": acknowledgements,
            "committed": True,
        }
        for name in acknowledgements:
            self.nodes[name].log[operation_id] = dict(certificate)
        return {
            "operation_id": operation_id,
            "payload_hash": payload_hash,
            "replayed": False,
        }

    def append_uncommitted(self, operation_id, payload_hash):
        leader = self.nodes[self.leader]
        if not leader.online or leader.epoch != self.epoch:
            raise RuntimeError("leader fenced")
        leader.log[operation_id] = {
            "operation_id": operation_id,
            "payload_hash": payload_hash,
            "epoch": self.epoch,
            "voters": sorted(self.nodes),
            "acks": [self.leader],
            "committed": False,
        }

    def crash(self, name):
        self.nodes[name].online = False
        self.nodes[name].state = "OFFLINE"

    def rejoin(self, name):
        if not self.nodes[self.leader].online:
            raise RuntimeError("no healthy rejoin source")
        self.heal()
        members = self.component(self.leader)
        if len(members) < 2:
            raise RuntimeError("no quorum for catch-up")
        node = self.nodes[name]
        node.state = "CATCHING_UP"
        records = {}
        for member in members:
            for operation_id in self.nodes[member].log:
                record = self.certified(operation_id, members)
                if record:
                    records[operation_id] = record
        node.log = {
            operation_id: dict(record)
            for operation_id, record in records.items()
        }
        node.epoch = self.epoch
        node.online = True
        node.state = "READY_STANDBY"
        return len(node.log)

    def rotate(self, candidate):
        members = self.component(self.leader)
        if candidate not in members or candidate == self.leader:
            raise RuntimeError("invalid handoff target")
        if self.nodes[candidate].state != "READY_STANDBY":
            raise RuntimeError("target not ready")
        return self.elect(candidate)


class ConsensusAcceptanceTests(unittest.TestCase):
    def test_majority_partition_elects_and_commits(self):
        cluster = ConsensusModel()
        cluster.partition([{"L1"}, {"L2", "L3"}])
        cluster.elect("L2")
        self.assertFalse(cluster.commit("a", "hash-a")["replayed"])

    def test_minority_partition_cannot_elect(self):
        cluster = ConsensusModel()
        cluster.partition([{"L1"}, {"L2", "L3"}])
        with self.assertRaises(RuntimeError):
            cluster.elect("L1")

    def test_stale_leader_is_fenced(self):
        cluster = ConsensusModel()
        cluster.partition([{"L1"}, {"L2", "L3"}])
        cluster.elect("L2")
        cluster.leader = "L1"
        with self.assertRaises(RuntimeError):
            cluster.commit("a", "hash-a")

    def test_two_nodes_down_no_commit(self):
        cluster = ConsensusModel()
        cluster.crash("L2")
        cluster.crash("L3")
        with self.assertRaises(RuntimeError):
            cluster.commit("a", "hash-a")

    def test_uncommitted_record_not_promoted(self):
        cluster = ConsensusModel()
        cluster.append_uncommitted("pending", "hash-p")
        cluster.crash("L1")
        cluster.elect("L2")
        self.assertIsNone(cluster.certified("pending", cluster.component("L2")))

    def test_quorum_commit_survives_leader_crash(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        cluster.crash("L1")
        cluster.elect("L2")
        record = cluster.certified("tx", cluster.component("L2"))
        self.assertEqual(record["payload_hash"], "hash-a")

    def test_idempotent_retry(self):
        cluster = ConsensusModel()
        self.assertFalse(cluster.commit("tx", "hash-a")["replayed"])
        self.assertTrue(cluster.commit("tx", "hash-a")["replayed"])

    def test_same_key_different_payload_conflicts(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        with self.assertRaises(ValueError):
            cluster.commit("tx", "different")

    def test_rotation_requires_ready_standby(self):
        cluster = ConsensusModel()
        cluster.nodes["L2"].state = "CATCHING_UP"
        with self.assertRaises(RuntimeError):
            cluster.rotate("L2")

    def test_rejoin_catches_up(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        cluster.crash("L3")
        cluster.rotate("L2")
        cluster.rejoin("L3")
        self.assertEqual(cluster.nodes["L3"].log["tx"]["payload_hash"], "hash-a")
        self.assertEqual(cluster.nodes["L3"].state, "READY_STANDBY")

    def test_rejoin_fails_without_source_and_keeps_offline(self):
        cluster = ConsensusModel()
        cluster.crash("L1")
        with self.assertRaises(RuntimeError):
            cluster.rejoin("L1")
        self.assertFalse(cluster.nodes["L1"].online)

    def test_certificate_rejects_one_ack(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        record = cluster.nodes["L1"].log["tx"]
        record["acks"] = ["L1"]
        self.assertFalse(cluster.valid_cert(record, "tx"))

    def test_conflicting_certificates_are_quarantined(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        cluster.nodes["L2"].log["tx"]["payload_hash"] = "different"
        with self.assertRaises(RuntimeError):
            cluster.certified("tx", {"L1", "L2", "L3"})

    def test_certificate_rejects_nonmember_ack(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        record = cluster.nodes["L1"].log["tx"]
        record["acks"] = ["L1", "outsider"]
        self.assertFalse(cluster.valid_cert(record, "tx"))

    def test_certificate_is_bound_to_operation_id(self):
        cluster = ConsensusModel()
        cluster.commit("tx", "hash-a")
        record = cluster.nodes["L1"].log["tx"]
        self.assertFalse(cluster.valid_cert(record, "other"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
