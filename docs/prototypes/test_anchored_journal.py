import unittest
from anchored_journal import AnchoredJournal,MemoryStore,HighWaterWitness,AnchorError,SimulatedCrash

class AnchoredJournalTests(unittest.TestCase):
    def test_normal_append_and_recovery(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); j.append({"x":2})
        self.assertEqual(len(AnchoredJournal(s,w).snapshot()),2)
    def test_torn_tail_after_committed_prefix_is_truncated(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1})
        with self.assertRaises(SimulatedCrash): j.append({"x":2},crash_at=1)
        r=AnchoredJournal(s,w); self.assertEqual(len(r.snapshot()),1); self.assertEqual(len(s.snapshot()),w.snapshot()[1])
    def test_partial_payload_tail_is_truncated(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"x":"long"},crash_at=2)
        self.assertEqual(AnchoredJournal(s,w).snapshot(),[])
    def test_partial_checksum_tail_is_truncated(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"x":1},crash_at=3)
        self.assertEqual(AnchoredJournal(s,w).snapshot(),[])
    def test_complete_unanchored_frame_quarantines(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w)
        with self.assertRaises(SimulatedCrash): j.append({"x":1},crash_before_anchor=True)
        with self.assertRaisesRegex(AnchorError,"unanchored"): AnchoredJournal(s,w)
    def test_committed_tail_truncation_detected(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); s.data.clear()
        with self.assertRaisesRegex(AnchorError,"shorter than committed"): AnchoredJournal(s,w)
    def test_truncation_of_second_committed_record_detected(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); j.append({"x":2})
        s.data=s.data[:w.snapshot()[1]-1]
        with self.assertRaisesRegex(AnchorError,"shorter than committed"): AnchoredJournal(s,w)
    def test_anchor_hash_mismatch_detected(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); w.frame_hash="f"*64
        with self.assertRaisesRegex(AnchorError,"does not match"): AnchoredJournal(s,w)
    def test_anchor_sequence_ahead_detected(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); w.sequence=2
        with self.assertRaisesRegex(AnchorError,"ends before"): AnchoredJournal(s,w)
    def test_complete_frame_corruption_quarantines(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); s.data[-1]^=1
        with self.assertRaisesRegex(AnchorError,"checksum"): j.recover()
        with self.assertRaisesRegex(AnchorError,"quarantined"): j.append({"x":2})
    def test_witness_cas_rejects_stale_writer(self):
        w=HighWaterWitness(); w.advance(0,1,20,"a"*64)
        with self.assertRaisesRegex(AnchorError,"compare-and-swap"): w.advance(0,1,40,"b"*64)
    def test_witness_length_must_increase(self):
        w=HighWaterWitness()
        with self.assertRaisesRegex(AnchorError,"byte length"): w.advance(0,1,0,"a"*64)
    def test_chain_reordering_detected(self):
        s=MemoryStore(); w=HighWaterWitness(); j=AnchoredJournal(s,w); j.append({"x":1}); j.append({"x":2})
        raw=bytes(s.data)
        import struct
        h=struct.Struct(">4sI"); n1=h.unpack(raw[:8])[1]; end1=8+n1+32
        s.data=bytearray(raw[end1:]+raw[:end1])
        with self.assertRaises(AnchorError): AnchoredJournal(s,w)
    def test_empty_journal_matches_empty_witness(self):
        self.assertEqual(AnchoredJournal(MemoryStore(),HighWaterWitness()).snapshot(),[])

if __name__=='__main__': unittest.main()
