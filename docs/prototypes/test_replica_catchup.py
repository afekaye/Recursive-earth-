import copy
import unittest
from replica_catchup import Replica, CatchupError, build_checkpoint, build_certificate, install_checkpoint, ZERO

MEMBERS=("a","b","c","d","e")
def setup_snapshot():
    state={"balances":{"x":12},"cursor":9}
    head="a"*64
    cp=build_checkpoint(state,9,head,epoch=3)
    cert=build_certificate(cp,("a","b","c"),MEMBERS)
    return state,head,cp,cert,{"sequence":9,"head_hash":head,"epoch":3}

class ReplicaCatchupTests(unittest.TestCase):
    def test_valid_snapshot_rejoins_and_becomes_eligible(self):
        state,head,cp,cert,quorum=setup_snapshot()
        r=Replica("d"); r.mark_stale_for_rejoin()
        result=install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertEqual(result["status"],"CAUGHT_UP")
        self.assertEqual(r.state,state); self.assertEqual(r.epoch,3); self.assertEqual(r.highest_seen_epoch,3); self.assertTrue(r.voting_eligible(quorum))
    def test_stale_replica_cannot_vote_before_catchup(self):
        _,_,_,_,quorum=setup_snapshot()
        r=Replica("d",sequence=4,head_hash="b"*64); r.mark_stale_for_rejoin()
        self.assertFalse(r.voting_eligible(quorum))
    def test_minority_certificate_rejected(self):
        _,_,cp,_,quorum=setup_snapshot()
        cert={"checkpoint_digest":__import__("replica_catchup").digest(cp),"epoch":cp["epoch"],"sequence":cp["sequence"],"voters":("a","b")}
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
        cert={"checkpoint_digest":__import__("replica_catchup").digest(cp),"epoch":cp["epoch"],"sequence":cp["sequence"],"voters":("a","b","z")}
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
        bad={"sequence":9,"head_hash":"c"*64,"epoch":3}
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
        bad={"sequence":10,"head_hash":"e"*64,"epoch":3}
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
        with self.assertRaises(CatchupError): install_checkpoint(r,cp,cert,MEMBERS,{"sequence":9,"head_hash":"f"*64,"epoch":3})
        self.assertTrue(r.quarantined); self.assertFalse(r.eligible_to_vote)
    def test_successful_catchup_updates_monotonic_high_water(self):
        _,_,cp,cert,quorum=setup_snapshot()
        r=Replica("d",sequence=2,head_hash=ZERO); install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertEqual(r.highest_seen_sequence,9)
    def test_membership_requires_three_unique_members(self):
        _,_,cp,_,quorum=setup_snapshot()
        with self.assertRaisesRegex(CatchupError,"fixed membership"): build_certificate(cp,("a","b"),("a","b"))
        with self.assertRaisesRegex(CatchupError,"fixed membership"): build_certificate(cp,("a","b","c"),("a","a","b"))


    def test_checkpoint_epoch_must_match_trusted_quorum_head(self):
        state,head,_,_,_ = setup_snapshot()
        future = build_checkpoint(state,9,head,epoch=4)
        cert = build_certificate(future,("a","b","c"),MEMBERS)
        r = Replica("d"); r.mark_stale_for_rejoin()
        with self.assertRaisesRegex(CatchupError,"trusted quorum head"):
            install_checkpoint(r,future,cert,MEMBERS,{"sequence":9,"head_hash":head,"epoch":3})
        self.assertTrue(r.quarantined)
        self.assertFalse(r.eligible_to_vote)

    def test_replica_epoch_high_water_prevents_epoch_rollback(self):
        _,head,cp,cert,quorum = setup_snapshot()
        r = Replica("d",sequence=9,head_hash=head,epoch=4)
        with self.assertRaisesRegex(CatchupError,"epoch rollback"):
            install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertTrue(r.quarantined)
        self.assertEqual(r.highest_seen_epoch,4)

    def test_replica_with_stale_epoch_cannot_vote_on_matching_state_head(self):
        _,head,_,_,quorum = setup_snapshot()
        r = Replica("d",sequence=9,head_hash=head,epoch=2)
        self.assertFalse(r.voting_eligible(quorum))

    def test_install_rejects_missing_epoch_in_trusted_quorum_head(self):
        _,_,cp,cert,_ = setup_snapshot()
        r = Replica("d"); r.mark_stale_for_rejoin()
        with self.assertRaisesRegex(CatchupError,"trusted quorum head coordinates"):
            install_checkpoint(r,cp,cert,MEMBERS,{"sequence":9,"head_hash":cp["head_hash"]})
        self.assertTrue(r.quarantined)
        self.assertFalse(r.eligible_to_vote)

    def test_malformed_certificate_and_noncanonical_state_quarantine_replica(self):
        _,_,cp,_,quorum = setup_snapshot()
        r = Replica("d"); r.mark_stale_for_rejoin()
        with self.assertRaisesRegex(CatchupError,"invalid checkpoint certificate"):
            install_checkpoint(r,cp,None,MEMBERS,quorum)
        self.assertTrue(r.quarantined)
        self.assertFalse(r.eligible_to_vote)

        _,_,cp,cert,quorum = setup_snapshot()
        cp["state"]["bad"] = float("nan")
        r = Replica("e"); r.mark_stale_for_rejoin()
        with self.assertRaisesRegex(CatchupError,"canonical JSON"):
            install_checkpoint(r,cp,cert,MEMBERS,quorum)
        self.assertTrue(r.quarantined)
        self.assertFalse(r.eligible_to_vote)

    def test_checkpoint_builder_rejects_invalid_epoch_and_coordinates(self):
        with self.assertRaisesRegex(CatchupError,"coordinates"):
            build_checkpoint({"x":1},9,"a"*64,epoch=3.5)
        with self.assertRaisesRegex(CatchupError,"coordinates"):
            build_checkpoint({"x":1},True,"a"*64,epoch=3)
        with self.assertRaisesRegex(CatchupError,"coordinates"):
            build_checkpoint({"x":1},9,"z"*64,epoch=3)

if __name__=="__main__": unittest.main()
