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


    def test_swap_refuses_to_overwrite_a_newer_active_commit(self):
        import copy
        from crash_safe_snapshot_install import canonical, sha
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        for item in ch: i.add_chunk(*item)
        i.verify()
        newer=canonical({"concurrent_commit":{"preserve":True}})
        newer_manifest={"sequence":8,"head_hash":"b"*64,"state_digest":sha(newer)}
        s.active_bytes=newer
        s.active_manifest=copy.deepcopy(newer_manifest)
        s.committed_manifest=copy.deepcopy(newer_manifest)
        with self.assertRaisesRegex(InstallError,"base committed snapshot changed"):
            i.swap()
        self.assertEqual(s.active_bytes,newer)
        self.assertEqual(s.active_manifest,newer_manifest)
        self.assertEqual(s.committed_manifest,newer_manifest)
        self.assertEqual(s.marker["phase"],"VERIFIED")
        self.assertIsNotNone(s.staging)

    def test_commit_rehashes_active_bytes_and_recovers_tampering(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); previous=s.active_bytes
        i.begin(m)
        for item in ch: i.add_chunk(*item)
        i.verify()
        i.swap()
        s.active_bytes=b"tampered-after-swap"
        with self.assertRaisesRegex(InstallError,"changed after swap"):
            i.commit()
        self.assertEqual(s.committed_manifest["sequence"],0)
        self.assertEqual(s.marker["phase"],"SWAPPED")
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
        self.assertEqual(s.active_bytes,previous)
        self.assertEqual(s.committed_manifest["sequence"],0)

    def test_commit_revalidates_active_pointer_coordinates(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); previous=s.active_bytes
        i.begin(m)
        for item in ch: i.add_chunk(*item)
        i.verify()
        i.swap()
        s.active_manifest["sequence"]=99
        with self.assertRaisesRegex(InstallError,"changed after swap"):
            i.commit()
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
        self.assertEqual(s.active_bytes,previous)
        self.assertEqual(s.committed_manifest["sequence"],0)


    def test_snapshot_builder_rejects_invalid_numeric_and_hash_coordinates(self):
        from crash_safe_snapshot_install import MAX_SEQUENCE
        for sequence in (True, 1.5, 0, MAX_SEQUENCE + 1):
            with self.subTest(sequence=sequence):
                with self.assertRaisesRegex(InstallError,"coordinates"):
                    SnapshotInstaller.make_snapshot({"x":1},sequence=sequence,head_hash="a"*64)
        with self.assertRaisesRegex(InstallError,"coordinates"):
            SnapshotInstaller.make_snapshot({"x":1},sequence=1,head_hash="z"*64)
        for chunk_size in (True, 0, 1.5, 1024*1024+1):
            with self.subTest(chunk_size=chunk_size):
                with self.assertRaisesRegex(InstallError,"coordinates"):
                    SnapshotInstaller.make_snapshot({"x":1},sequence=1,head_hash="a"*64,chunk_size=chunk_size)
        with self.assertRaisesRegex(InstallError,"canonical JSON"):
            SnapshotInstaller.make_snapshot({"not_finite":float("nan")},sequence=1,head_hash="a"*64)

    def test_begin_rejects_self_hashed_malformed_manifest_before_staging(self):
        from crash_safe_snapshot_install import canonical, sha, MAX_SNAPSHOT_BYTES, MAX_CHUNKS
        _,manifest,_=fixture()
        invalid_manifests=[]
        for key,value in [
            ("sequence",True),
            ("sequence",1.5),
            ("head_hash","z"*64),
            ("state_digest","g"*64),
            ("total_bytes",MAX_SNAPSHOT_BYTES+1),
            ("chunk_count",True),
            ("chunk_count",0),
            ("chunk_count",MAX_CHUNKS+1),
        ]:
            candidate=dict(manifest); candidate[key]=value
            payload={k:v for k,v in candidate.items() if k!="manifest_digest"}
            candidate["manifest_digest"]=sha(canonical(payload))
            invalid_manifests.append(candidate)
        candidate=dict(manifest); candidate["extra"]="unexpected"
        payload={k:v for k,v in candidate.items() if k!="manifest_digest"}
        candidate["manifest_digest"]=sha(canonical(payload))
        invalid_manifests.append(candidate)
        for bad in invalid_manifests:
            s=InstallStore({"old":True}); i=SnapshotInstaller(s)
            with self.subTest(manifest=bad):
                with self.assertRaises(InstallError):
                    i.begin(bad)
                self.assertIsNone(s.marker)
                self.assertIsNone(s.staging)

    def test_chunk_index_type_size_and_declared_total_are_enforced(self):
        from crash_safe_snapshot_install import sha, MAX_CHUNK_BYTES
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        index,data,digest_value=ch[0]
        with self.assertRaisesRegex(InstallError,"order/count"):
            i.add_chunk(False,data,digest_value)
        with self.assertRaisesRegex(InstallError,"size"):
            i.add_chunk(index,b"x"*(MAX_CHUNK_BYTES+1),sha(b"x"*(MAX_CHUNK_BYTES+1)))
        with self.assertRaisesRegex(InstallError,"exceed declared"):
            i.add_chunk(index,b"x"*(m["total_bytes"]+1),sha(b"x"*(m["total_bytes"]+1)))
        self.assertEqual(len(s.staging["chunks"]),0)
        self.assertEqual(s.staging["bytes_received"],0)


    def test_recovery_never_overwrites_an_unrelated_committed_pointer(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        candidate_bytes=s.active_bytes
        advanced={"sequence":8,"head_hash":"b"*64,"state_digest":"c"*64}
        s.committed_manifest=dict(advanced)
        with self.assertRaisesRegex(InstallError,"cannot prove candidate or previous"):
            recover_store(s)
        self.assertTrue(s.quarantined)
        self.assertEqual(s.active_bytes,candidate_bytes)
        self.assertEqual(s.committed_manifest,advanced)
        self.assertIsNotNone(s.marker)

    def test_recovery_is_idempotent_if_candidate_pointer_was_already_committed(self):
        import copy
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.committed_manifest=copy.deepcopy(s.active_manifest)
        self.assertEqual(recover_store(s),"FINALIZED_VERIFIED_SWAP")
        self.assertEqual(s.committed_manifest,s.active_manifest)
        self.assertIsNone(s.marker)
        self.assertIsNone(s.staging)


    def test_recovery_revalidates_manifest_and_candidate_digest_before_finalize(self):
        import copy
        from crash_safe_snapshot_install import canonical, sha
        mutations = [
            ("manifest_digest", lambda m: m.__setitem__("manifest_digest","0"*64)),
            ("state_digest", lambda m: (m.__setitem__("state_digest","f"*64),
                m.__setitem__("manifest_digest",sha(canonical({k:v for k,v in m.items() if k!="manifest_digest"}))))),
            ("total_bytes", lambda m: (m.__setitem__("total_bytes",m["total_bytes"]+1),
                m.__setitem__("manifest_digest",sha(canonical({k:v for k,v in m.items() if k!="manifest_digest"}))))),
            ("head_hash", lambda m: (m.__setitem__("head_hash","e"*64),
                m.__setitem__("manifest_digest",sha(canonical({k:v for k,v in m.items() if k!="manifest_digest"}))))),
        ]
        for name, mutate in mutations:
            with self.subTest(field=name):
                s,m,ch=fixture(); i=SnapshotInstaller(s); previous=s.active_bytes
                with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
                mutate(s.marker["manifest"])
                self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
                self.assertEqual(s.active_bytes,previous)
                self.assertEqual(s.committed_manifest["sequence"],0)
                self.assertIsNone(s.marker)
                self.assertFalse(s.quarantined)

    def test_recovery_rejects_tampered_candidate_state_digest(self):
        s,m,ch=fixture(); i=SnapshotInstaller(s); previous=s.active_bytes
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        s.marker["candidate_state_digest"]="0"*64
        self.assertEqual(recover_store(s),"ROLLED_BACK_TO_PREVIOUS_COMMIT")
        self.assertEqual(s.active_bytes,previous)
        self.assertEqual(s.committed_manifest["sequence"],0)
        self.assertFalse(s.quarantined)


    def test_begin_refuses_corrupt_active_committed_snapshot(self):
        from crash_safe_snapshot_install import sha
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        s.active_bytes=b"not-json"
        s.active_manifest["state_digest"]=sha(s.active_bytes)
        s.committed_manifest=dict(s.active_manifest)
        with self.assertRaisesRegex(InstallError,"active committed snapshot is invalid"):
            i.begin(m)
        self.assertTrue(s.quarantined)
        self.assertIsNone(s.marker)
        self.assertIsNone(s.staging)
        self.assertEqual(s.active_bytes,b"not-json")

    def test_recovery_quarantines_if_previous_manifest_metadata_is_tampered(self):
        import copy
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        bad_previous=copy.deepcopy(s.marker["previous_manifest"])
        bad_previous["head_hash"]="z"*64
        s.marker["previous_manifest"]=bad_previous
        s.committed_manifest=copy.deepcopy(bad_previous)
        s.marker["candidate_state_digest"]="0"*64
        candidate_bytes=s.active_bytes
        with self.assertRaisesRegex(InstallError,"cannot prove candidate or previous"):
            recover_store(s)
        self.assertTrue(s.quarantined)
        self.assertEqual(s.active_bytes,candidate_bytes)
        self.assertEqual(s.committed_manifest,bad_previous)
        self.assertIsNotNone(s.marker)

    def test_recovery_does_not_restore_noncanonical_previous_bytes(self):
        from crash_safe_snapshot_install import sha
        s,m,ch=fixture(); i=SnapshotInstaller(s)
        with self.assertRaises(SimulatedCrash): i.install(m,ch,crash_at="swapped")
        noncanonical=b'{"old": true}'
        previous=dict(s.marker["previous_manifest"])
        previous["state_digest"]=sha(noncanonical)
        s.marker["previous_bytes"]=noncanonical
        s.marker["previous_manifest"]=previous
        s.committed_manifest=dict(previous)
        s.marker["candidate_state_digest"]="0"*64
        candidate_bytes=s.active_bytes
        with self.assertRaisesRegex(InstallError,"cannot prove candidate or previous"):
            recover_store(s)
        self.assertTrue(s.quarantined)
        self.assertEqual(s.active_bytes,candidate_bytes)
        self.assertEqual(s.committed_manifest,previous)


    def test_staging_recovery_quarantines_if_previous_snapshot_is_invalid(self):
        import copy
        s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
        bad=copy.deepcopy(s.marker["previous_manifest"])
        bad["head_hash"]="z"*64
        s.marker["previous_manifest"]=bad
        s.active_manifest=copy.deepcopy(bad)
        s.committed_manifest=copy.deepcopy(bad)
        active=s.active_bytes
        with self.assertRaisesRegex(InstallError,"active state changed before swap"):
            recover_store(s)
        self.assertTrue(s.quarantined)
        self.assertEqual(s.active_bytes,active)
        self.assertIsNotNone(s.marker)
        self.assertIsNotNone(s.staging)

    def test_malformed_recovery_marker_quarantines_without_mutating_evidence(self):
        import copy
        for malformed in ([], "not-a-marker", 17, True):
            with self.subTest(marker=malformed):
                s,m,ch=fixture(); i=SnapshotInstaller(s); i.begin(m)
                s.marker=malformed
                active_before=s.active_bytes
                active_manifest_before=copy.deepcopy(s.active_manifest)
                committed_before=copy.deepcopy(s.committed_manifest)
                staging_before=copy.deepcopy(s.staging)
                with self.assertRaisesRegex(InstallError,"invalid install recovery marker"):
                    recover_store(s)
                self.assertTrue(s.quarantined)
                self.assertEqual(s.marker,malformed)
                self.assertEqual(s.active_bytes,active_before)
                self.assertEqual(s.active_manifest,active_manifest_before)
                self.assertEqual(s.committed_manifest,committed_before)
                self.assertEqual(s.staging,staging_before)

if __name__=="__main__": unittest.main()
