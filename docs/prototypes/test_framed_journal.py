import unittest
from framed_journal import FramedJournal, MemoryByteStore, InjectedWriteCrash, JournalError, HEADER, MAGIC

class FramedJournalTests(unittest.TestCase):
    def test_round_trip_multiple_records(self):
        s=MemoryByteStore(); j=FramedJournal(s); j.append({"n":1}); j.append({"n":2})
        self.assertEqual(FramedJournal(s).snapshot(), [{"n":1},{"n":2}])
    def test_crash_after_partial_header_truncates_tail(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1})
        with self.assertRaises(InjectedWriteCrash): s.append_parts([h[:2]], crash_after=1)
        r=FramedJournal(s); self.assertEqual(r.snapshot(), []); self.assertEqual(s.snapshot(), b"")
    def test_crash_after_full_header_truncates_tail(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1})
        with self.assertRaises(InjectedWriteCrash): s.append_parts([h], crash_after=1)
        self.assertEqual(FramedJournal(s).snapshot(), [])
    def test_crash_after_partial_payload_truncates_tail(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1})
        with self.assertRaises(InjectedWriteCrash): s.append_parts([h,p[:2]], crash_after=2)
        self.assertEqual(FramedJournal(s).snapshot(), [])
    def test_crash_after_complete_payload_before_checksum_truncates_tail(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1})
        with self.assertRaises(InjectedWriteCrash): s.append_parts([h,p], crash_after=2)
        self.assertEqual(FramedJournal(s).snapshot(), [])
    def test_crash_inside_checksum_truncates_tail(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1})
        with self.assertRaises(InjectedWriteCrash): s.append_parts([h,p,c[:7]], crash_after=3)
        self.assertEqual(FramedJournal(s).snapshot(), [])
    def test_complete_checksum_recovers_record(self):
        s=MemoryByteStore(); j=FramedJournal(s); h,p,c=j.encode({"n":1}); s.append_parts([h,p,c])
        self.assertEqual(FramedJournal(s).snapshot(), [{"n":1}])
    def test_torn_second_record_preserves_first(self):
        s=MemoryByteStore(); j=FramedJournal(s); j.append({"n":1}); h,p,c=j.encode({"n":2}); s.append_parts([h,p[:3]])
        self.assertEqual(FramedJournal(s).snapshot(), [{"n":1}])
    def test_middle_frame_corruption_quarantines(self):
        s=MemoryByteStore(); j=FramedJournal(s); j.append({"n":1}); j.append({"n":2})
        s.data[HEADER.size+1] ^= 1
        with self.assertRaisesRegex(JournalError,"checksum mismatch"): FramedJournal(s)
    def test_invalid_magic_quarantines(self):
        s=MemoryByteStore(b"BAD!"+b"\x00\x00\x00\x02{}"+b"0"*32)
        with self.assertRaisesRegex(JournalError,"magic"): FramedJournal(s)
    def test_oversized_length_quarantines(self):
        s=MemoryByteStore(HEADER.pack(MAGIC, 2**31))
        with self.assertRaisesRegex(JournalError,"length"): FramedJournal(s)
    def test_invalid_json_full_frame_quarantines(self):
        s=MemoryByteStore(); h=HEADER.pack(MAGIC,1); p=b"!"; import hashlib
        s.append_parts([h,p,hashlib.sha256(h+p).digest()])
        with self.assertRaisesRegex(JournalError,"payload"): FramedJournal(s)
    def test_non_object_json_quarantines(self):
        s=MemoryByteStore(); h=HEADER.pack(MAGIC,1); p=b"1"; import hashlib
        s.append_parts([h,p,hashlib.sha256(h+p).digest()])
        with self.assertRaisesRegex(JournalError,"object"): FramedJournal(s)
    def test_corrupt_journal_blocks_future_append(self):
        s=MemoryByteStore(); j=FramedJournal(s); j.append({"n":1}); s.data[-1] ^= 1
        with self.assertRaises(JournalError): j.recover()
        with self.assertRaisesRegex(JournalError,"quarantined"): j.append({"n":2})
    def test_record_size_limit(self):
        with self.assertRaisesRegex(JournalError,"size"): FramedJournal.encode({"x":"a"* (1024*1024)})
    def test_empty_store_recovers(self):
        self.assertEqual(FramedJournal(MemoryByteStore()).snapshot(), [])

if __name__ == '__main__': unittest.main()
