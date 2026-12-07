import unittest
from twophase_journal import TwoPhaseJournal,MemoryStore,TwoPhaseWitness,ProtocolError,SimulatedCrash

class TwoPhaseTests(unittest.TestCase):
    def test_normal_append_replay(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w); j.append({"v":1}); j.append({"v":2})
        self.assertEqual(len(TwoPhaseJournal(s,w).snapshot()),2)
    def test_crash_after_prepare_before_write_aborts(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_before_write=True)
        r=TwoPhaseJournal(s,w); self.assertEqual(r.snapshot(),[]); self.assertIsNone(w.snapshot()[3])
    def test_partial_header_aborts_pending(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_part=1)
        self.assertEqual(TwoPhaseJournal(s,w).snapshot(),[])
    def test_partial_payload_aborts_pending(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":"long"},crash_part=2)
        self.assertEqual(TwoPhaseJournal(s,w).snapshot(),[])
    def test_partial_checksum_aborts_pending(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_part=3)
        self.assertEqual(TwoPhaseJournal(s,w).snapshot(),[])
    def test_complete_frame_before_commit_is_finalized(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_before_commit=True)
        self.assertEqual(len(TwoPhaseJournal(s,w).snapshot()),1); self.assertEqual(w.snapshot()[0],1)
    def test_corrupt_prepared_frame_quarantines(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_before_commit=True)
        s.data[-1]^=1
        with self.assertRaisesRegex(ProtocolError,"digest mismatch|integrity mismatch"): TwoPhaseJournal(s,w)
    def test_bytes_after_prepared_boundary_quarantines(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_before_commit=True)
        s.data.extend(b"extra")
        with self.assertRaisesRegex(ProtocolError,"beyond prepared"): TwoPhaseJournal(s,w)
    def test_unprepared_bytes_quarantine(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w); s.data.extend(b"x")
        with self.assertRaisesRegex(ProtocolError,"unprepared bytes"): j.recover()
    def test_committed_prefix_loss_quarantines(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w); j.append({"v":1}); s.data.clear()
        with self.assertRaisesRegex(ProtocolError,"shorter than committed"): TwoPhaseJournal(s,w)
    def test_stale_pending_blocks_new_append(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_before_write=True)
        with self.assertRaisesRegex(ProtocolError,"requires recovery"): j.append({"v":2})
    def test_repeated_recovery_is_idempotent(self):
        s=MemoryStore(); w=TwoPhaseWitness(); j=TwoPhaseJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"v":1},crash_part=2)
        first=TwoPhaseJournal(s,w); self.assertEqual(first.snapshot(),[])
        second=TwoPhaseJournal(s,w); self.assertEqual(second.snapshot(),[])
    def test_witness_commit_requires_prepare(self):
        w=TwoPhaseWitness()
        with self.assertRaisesRegex(ProtocolError,"no pending"): w.commit()
    def test_witness_abort_requires_prepare(self):
        w=TwoPhaseWitness()
        with self.assertRaisesRegex(ProtocolError,"no pending"): w.abort()

if __name__=='__main__': unittest.main()
