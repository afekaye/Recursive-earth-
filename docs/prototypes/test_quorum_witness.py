import unittest
from quorum_witness import QuorumWitnessCluster, QuorumError

class QuorumWitnessTests(unittest.TestCase):
    def setUp(self):
        self.c = QuorumWitnessCluster(["a","b","c","d","e"])
        self.c.grant_leader_lease("leader-1",1,now=0,duration=10)

    def test_quorum_commit_and_history_verify(self):
        item=self.c.propose({"event":"x"},epoch=1,holder="leader-1",now=1)
        self.assertEqual(item["proposal"]["sequence"],1)
        self.assertTrue(self.c.verify_history())

    def test_minority_partition_cannot_prepare_or_commit(self):
        with self.assertRaisesRegex(QuorumError,"prepare quorum"):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,reachable=["a","b"])
        self.assertEqual(self.c.sequence,0)

    def test_majority_partition_can_commit(self):
        self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,reachable=["a","b","c"])
        self.assertEqual(self.c.sequence,1)

    def test_two_conflicting_leader_views_cannot_form_quorums(self):
        self.c.propose({"x":"A"},epoch=1,holder="leader-1",now=1,reachable=["a","b","c"])
        fork=QuorumWitnessCluster(["a","b","c","d","e"])
        fork.replicas=self.c.replicas
        fork.epoch=1
        fork.leader_holder="leader-1"
        fork.lease_until=10
        with self.assertRaisesRegex(QuorumError,"prepare quorum"):
            fork.propose({"x":"B"},epoch=1,holder="leader-1",now=1,reachable=["c","d","e"])

    def test_retry_same_proposal_after_minority_prepare(self):
        with self.assertRaises(QuorumError):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,reachable=["a","b"])
        self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,reachable=["a","b","c"])
        self.assertEqual(self.c.sequence,1)

    def test_unknown_reachable_voter_rejected(self):
        with self.assertRaisesRegex(QuorumError,"unknown voter"):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,reachable=["a","b","z"])

    def test_membership_requires_unique_minimum_three(self):
        with self.assertRaisesRegex(QuorumError,"at least three"):
            QuorumWitnessCluster(["a","b"])
        with self.assertRaisesRegex(QuorumError,"unique"):
            QuorumWitnessCluster(["a","a","b"])

    def test_distinct_voter_quorum_is_majority(self):
        self.assertEqual(self.c.quorum,3)

    def test_old_epoch_proposal_rejected_after_failover(self):
        self.c.grant_leader_lease("leader-2",2,now=10,duration=10)
        with self.assertRaisesRegex(QuorumError,"current fenced"):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=11)

    def test_new_leader_can_continue_after_lease_expiry(self):
        self.c.propose({"x":1},epoch=1,holder="leader-1",now=1)
        self.c.grant_leader_lease("leader-2",2,now=10,duration=10)
        self.c.propose({"x":2},epoch=2,holder="leader-2",now=11)
        self.assertEqual(self.c.sequence,2)
        self.assertTrue(self.c.verify_history())

    def test_live_lease_blocks_different_leader(self):
        with self.assertRaisesRegex(QuorumError,"lease quorum"):
            self.c.grant_leader_lease("leader-2",2,now=5,duration=10)

    def test_lease_requires_majority(self):
        c=QuorumWitnessCluster(["a","b","c","d","e"])
        with self.assertRaisesRegex(QuorumError,"lease quorum"):
            c.grant_leader_lease("leader",1,now=0,duration=10,reachable=["a","b"])
        self.assertEqual(c.epoch,0)

    def test_history_tamper_detected(self):
        self.c.propose({"x":1},epoch=1,holder="leader-1",now=1)
        self.c.history[0]["certificate"]["voters"]=("a","b")
        with self.assertRaises(QuorumError): self.c.verify_history()


    def test_expired_leader_cannot_propose_before_failover(self):
        with self.assertRaisesRegex(QuorumError,"lease expired"):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=10)

    def test_wrong_holder_cannot_use_current_epoch(self):
        with self.assertRaisesRegex(QuorumError,"leader identity/epoch"):
            self.c.propose({"x":1},epoch=1,holder="impostor",now=1)

    def test_proposal_requires_live_lease_quorum(self):
        with self.assertRaisesRegex(QuorumError,"live leader lease quorum"):
            self.c.propose({"x":1},epoch=1,holder="leader-1",now=1,lease_reachable=["a","b"])

    def test_old_epoch_cannot_obtain_new_lease(self):
        self.c.grant_leader_lease("leader-2",2,now=10,duration=10)
        with self.assertRaisesRegex(QuorumError,"must increase"):
            self.c.grant_leader_lease("leader-1",1,now=20,duration=10)

if __name__ == "__main__": unittest.main()
