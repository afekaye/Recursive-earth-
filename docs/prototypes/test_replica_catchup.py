import copy
import unittest
from replica_catchup import Replica, CatchupError, build_checkpoint, build_certificate, install_checkpoint, ZERO

MEMBERS=("a","b","c","d","e")
def setup_snapshot():
    state={"balances":{"x":12},"cursor":9}
    head="a"*64
    cp=build_checkpoint(state,9,head,epoch=3)
    cert=build_certificate(cp,("a","b","c"),MEMBERS)
    return state,head,cp,cert,{"sequence":9,"head_hash":head}

class ReplicaCatchupTests(unittest.TestCase):
    def test_valid_snapshot_rejoins_and_becomes_eligible(self):
        state,head,cp,cert,quorum=setup_snapshot()
        r=Replica("d"); r.mark_stale_for_rejoin()
        result=install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertEqual(result["status"],"CAUGHT_UP")
        self.assertEqual(r.state,state); self.assertTrue(r.voting_eligible(quorum))
    def test_stale_replica_cannot_vote_before_catchup(self):
        _,_,_,_,quorum=setup_snapshot()
        r=Replica("d",sequence=4,head_hash="b"*64); r.mark_stale_for_rejoin()
        self.assertFalse(r.voting_eligible(quorum))
    def test_minority_certificate_rejected(self):
        _,_,cp,_,quorum=setup_snapshot()
        cert=build_certificate(cp,("a","b"),MEMBERS)
        r=Replica("d"); r.mark_stale_for_rejoin()
        with self.assertRaisesRegex(CatchupError,"distinct member quorum"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertFalse(r.eligible_to_vote)
    def test_duplicate_voters_do_not_count_twice(self):
        _,_,cp,_,quorum=setup_snapshot()
        cert={"checkpoint_digest":__import__("replica_catchup").digest(cp),"epoch":3,"sequence":9,"voters":("a","a","b")}
        r=Replica("d")
        with self.assertRaisesRegex(CatchupError,"distinct member quorum"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_unknown_voter_rejected(self):
        _,_,cp,_,quorum=setup_snapshot()
        cert=build_certificate(cp,("a","b","z"),MEMBERS)
        r=Replica("d")
        with self.assertRaisesRegex(CatchupError,"distinct member quorum"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_tampered_state_detected(self):
        _,_,cp,cert,quorum=setup_snapshot()
        cp["state"]["balances"]["x"]=999
        r=Replica("d")
        with self.assertRaisesRegex(CatchupError,"certificate digest mismatch|state digest"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_wrong_quorum_head_rejected(self):
        _,_,cp,cert,quorum=setup_snapshot()
        r=Replica("d")
        bad={"sequence":9,"head_hash":"c"*64}
        with self.assertRaisesRegex(CatchupError,"trusted quorum head"): install_checkpoint(r,cp,cert,MEMBERS,bad)
    def test_snapshot_rollback_below_local_high_water_rejected(self):
        state,head,cp,cert,quorum=setup_snapshot()
        r=Replica("d",sequence=10,head_hash="d"*64); r.highest_seen_sequence=10
        with self.assertRaisesRegex(CatchupError,"high-water"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_snapshot_older_than_current_state_rejected(self):
        _,_,cp,cert,quorum=setup_snapshot()
        r=Replica("d",sequence=10,head_hash="d"*64); r.highest_seen_sequence=9
        with self.assertRaisesRegex(CatchupError,"older than local"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_snapshot_ahead_of_quorum_head_rejected(self):
        _,_,cp,cert,quorum=setup_snapshot()
        bad={"sequence":10,"head_hash":"e"*64}
        r=Replica("d")
        with self.assertRaisesRegex(CatchupError,"trusted quorum head"): install_checkpoint(r,cp,cert,MEMBERS,bad)
    def test_certificate_coordinates_mismatch(self):
        _,_,cp,cert,quorum=setup_snapshot()
        cert["epoch"]=4
        r=Replica("d")
        with self.assertRaisesRegex(CatchupError,"coordinates"): install_checkpoint(r,cp,cert,MEMBERS,quorum)
    def test_failure_quarantines_and_disables_voting(self):
        _,_,cp,cert,quorum=setup_snapshot()
        r=Replica("d"); r.mark_stale_for_rejoin()
        with self.assertRaises(CatchupError): install_checkpoint(r,cp,cert,MEMBERS,{"sequence":9,"head_hash":"f"*64})
        self.assertTrue(r.quarantined); self.assertFalse(r.eligible_to_vote)
    def test_successful_catchup_updates_monotonic_high_water(self):
        _,_,cp,cert,quorum=setup_snapshot()
        r=Replica("d",sequence=2,head_hash=ZERO); install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertEqual(r.highest_seen_sequence,9)
    def test_membership_requires_three_unique_members(self):
        _,_,cp,_,quorum=setup_snapshot()
        with self.assertRaisesRegex(CatchupError,"fixed membership"): build_certificate(cp,("a","b"),("a","b"))
        with self.assertRaisesRegex(CatchupError,"fixed membership"): build_certificate(cp,("a","b","c"),("a","a","b"))

if __name__=="__main__": unittest.main()
