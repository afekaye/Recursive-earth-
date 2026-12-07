import json
import multiprocessing
import tempfile
import time
import unittest
from pathlib import Path
from cross_process_writer_fence import FenceError, WriterFence

def _hold_fence(path, ready):
    fence = WriterFence(path)
    fence.acquire(blocking=True)
    ready.set()
    time.sleep(30)

class WriterFenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_lock_excludes_second_writer(self):
        first = WriterFence(self.root)
        second = WriterFence(self.root)
        first.acquire()
        try:
            with self.assertRaises(FenceError):
                second.acquire()
            first.assert_current()
        finally:
            first.release()
        self.assertEqual(second.acquire(), 2)
        second.assert_current()
        second.release()

    def test_epochs_increase_after_ordered_writer_turnover(self):
        a = WriterFence(self.root)
        b = WriterFence(self.root)
        self.assertEqual(a.acquire(), 1)
        a.release()
        self.assertEqual(b.acquire(), 2)
        b.release()
        record = json.loads((self.root / "WRITER.epoch").read_bytes())
        self.assertEqual(record["epoch"], 2)

    def test_token_is_rechecked_against_durable_record(self):
        fence = WriterFence(self.root)
        fence.acquire()
        try:
            record = {"epoch": fence.epoch + 1, "nonce": "f" * 32}
            (self.root / "WRITER.epoch").write_text(json.dumps(record))
            with self.assertRaises(FenceError):
                fence.assert_current()
        finally:
            fence.release()

    def test_corrupt_epoch_fails_closed(self):
        (self.root / "WRITER.epoch").write_text('{"epoch":"not-an-int","nonce":"bad"}')
        with self.assertRaises(FenceError):
            WriterFence(self.root).acquire()

    def test_process_death_releases_kernel_lock_and_next_writer_gets_new_epoch(self):
        ready = multiprocessing.Event()
        process = multiprocessing.Process(target=_hold_fence, args=(str(self.root), ready))
        process.start()
        try:
            self.assertTrue(ready.wait(5), "child did not acquire lock")
            with self.assertRaises(FenceError):
                WriterFence(self.root).acquire()
        finally:
            process.terminate()
            process.join(5)
        next_writer = WriterFence(self.root)
        self.assertEqual(next_writer.acquire(), 2)
        next_writer.assert_current()
        next_writer.release()

    def test_unheld_writer_cannot_assert(self):
        with self.assertRaises(FenceError):
            WriterFence(self.root).assert_current()

if __name__ == "__main__":
    unittest.main()
