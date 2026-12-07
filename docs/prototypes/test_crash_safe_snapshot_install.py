import unittest
from crash_safe_snapshot_install import (
    InstallStore, SnapshotInstaller, InstallError, SimulatedCrash
)

def recover_store(store):
    installer=SnapshotInstaller.__new__(SnapshotInstaller)
    installer.store=store
    installer.lock=store.lock
    return installer.recover()

def fixture():
    store=InstallStore({"old":{"keep":True}})
    manifest,chunks=SnapshotInstaller.make_snapshot(
        {"new":{"value":123},"list":[1,2,3]},sequence=7,head_hash="a"*64,chunk_size=9)
    return store,manifest,chunks

class CrashSafeInstallTests(unittest.TestCase):
    def test_normal_install_commits_verified_snapshot(self):
        s,m,ch=fixture(); installer=SnapshotInstaller(s); installer.install(m,ch)
        self.assertEqual(s.active_manifest["sequence"],7)
        self.assertEqual(s.committed_manifest,s.active_manifest)
        self.assertIsNone(s.marker); self.assertIsNone(s.staging)

    def test_crash_during_first_chunk_discards_candidate(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        with self.assertRaises(SimulatedCrash): i.add_chunk(*ch[0],crash_after=True)
        self.assertEqual(SnapshotInstaller(s).recover(),"CLEAN")
        self.assertEqual(s.active_manifest["sequence"],0)

    def test_crash_after_verified_before_swap_discards_candidate(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        for item in ch: i.add_chunk(*item)
        with self.assertRaises(SimulatedCrash): i.verify(crash_after=True)
        self.assertEqual(SnapshotInstaller(s).recover(),"CLEAN")
        self.assertEqual(s.active_manifest["sequence"],0)

    def test_crash_after_swap_finalizes_verified_pointer(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        self.assertEqual(SnapshotInstaller(s).recover(),"CLEAN")
        self.assertEqual(s.committed_manifest["sequence"],7)

    def test_restart_constructor_recovers_swapped_state(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        recovered=SnapshotInstaller(s)
        self.assertEqual(recovered.store.committed_manifest["sequence"],7)

    def test_partial_chunk_set_cannot_verify(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        i.add_chunk(*ch[0])
        with self.assertRaisesRegex(InstallError,"incomplete"): i.verify()

    def test_chunk_digest_mismatch_rejected(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        idx,data,_=ch[0]
        with self.assertRaisesRegex(InstallError,"chunk digest"): i.add_chunk(idx,data,"0"*64)

    def test_out_of_order_chunk_rejected(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        with self.assertRaisesRegex(InstallError,"order/count"): i.add_chunk(*ch[1])

    def test_manifest_tampering_rejected(self):
        s,m,ch=fixture(); m["sequence"]=8
        i=SnapshotInstaller(s)
        with self.assertRaisesRegex(InstallError,"manifest digest"): i.begin(m)

    def test_new_install_blocked_while_transaction_pending(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        with self.assertRaisesRegex(InstallError,"another install"): i.begin(m)

    def test_active_corruption_after_swap_restores_previous_commit(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.active_bytes=b"corrupt"
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
        self.assertEqual(s.active_manifest["sequence"],0)
        self.assertFalse(s.quarantined)

    def test_unprovable_previous_state_quarantines(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.active_bytes=b"corrupt"; s.committed_manifest={"sequence":99,"state_digest":"x"}
        with self.assertRaisesRegex(InstallError,"cannot prove"): recover_store(s)
        self.assertTrue(s.quarantined)

    def test_active_state_change_before_swap_quarantines(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        s.active_bytes=b"unexpected"
        with self.assertRaisesRegex(InstallError,"active state changed"): SnapshotInstaller(s).recover()
        self.assertTrue(s.quarantined)

    def test_tampered_staging_after_verify_rejected(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        for item in ch: i.add_chunk(*item)
        i.verify()
        idx,data,d=s.staging["chunks"][0]
        s.staging["chunks"][0]=(idx,b"bad",d)
        with self.assertRaisesRegex(InstallError,"changed after verification"): i.swap()

    def test_install_sequence_must_increase(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.install(m,ch)
        m2,ch2=SnapshotInstaller.make_snapshot({"third":True},sequence=7,head_hash="b"*64)
        with self.assertRaisesRegex(InstallError,"not newer"): SnapshotInstaller(s).begin(m2)

    def test_unknown_marker_phase_quarantines(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        s.marker["phase"]="MYSTERY"
        with self.assertRaisesRegex(InstallError,"unknown install"): SnapshotInstaller(s).recover()
        self.assertTrue(s.quarantined)

    def test_commit_rehashes_active_bytes_after_swap(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.active_bytes=b"tampered-after-swap"
        with self.assertRaisesRegex(InstallError,"active snapshot bytes"):
            i.commit()
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
        self.assertEqual(s.active_manifest["sequence"],0)
        self.assertEqual(s.committed_manifest["sequence"],0)

    def test_commit_revalidates_manifest_digest_after_swap(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.marker["manifest"]["sequence"]=99
        with self.assertRaisesRegex(InstallError,"manifest changed"):
            i.commit()
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")

    def test_commit_rejects_active_manifest_coordinate_tampering(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.active_manifest["sequence"]=99
        with self.assertRaisesRegex(InstallError,"manifest differs"):
            i.commit()
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")


if __name__=="__main__": unittest.main()
