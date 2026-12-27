import threading, unittest
from cross_directory_transaction_model import (
    Conflict, Expected, Operation, Participant, RecoveryConflict, RootAuthority, TransactionError,
)

class CrossDirectoryRootCASTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b = Participant("store"), Participant("archive")
        self.root = RootAuthority({"store": self.a, "archive": self.b})

    def cas(self):
        return self.root.generation, self.root.receipt_sha256

    def test_cross_participant_commit_is_one_reader_generation(self):
        g, r = self.cas()
        result = self.root.commit([
            Operation("store", "state.json", b"state-v2", Expected.missing()),
            Operation("archive", "manifest.json", b"manifest-v2", Expected.missing()),
        ], expected_generation=g, expected_receipt_sha256=r)
        self.assertEqual(result["status"], "COMMITTED")
        generation, view = self.root.snapshot()
        self.assertEqual(generation, 1)
        self.assertEqual(view["store"]["state.json"][2], b"state-v2")
        self.assertEqual(view["archive"]["manifest.json"][2], b"manifest-v2")

    def test_stale_root_generation_loses_before_staging(self):
        g, r = self.cas()
        self.root.commit([Operation("store", "one", b"1", Expected.missing())],
                         expected_generation=g, expected_receipt_sha256=r)
        before = dict(self.a.objects)
        with self.assertRaisesRegex(Conflict, "stale root-generation"):
            self.root.commit([Operation("archive", "two", b"2", Expected.missing())],
                             expected_generation=g, expected_receipt_sha256=r)
        self.assertEqual(self.a.objects, before)
        self.assertNotIn("two", self.b.objects)

    def test_expected_predecessor_identity_and_digest_both_required(self):
        old = self.a.seed("state", b"old")
        g, r = self.cas()
        with self.assertRaisesRegex(Conflict, "predecessor identity or digest"):
            self.root.commit([Operation("store", "state", b"new", Expected(False, old.identity, "0"*64), "replace_if_expected")],
                             expected_generation=g, expected_receipt_sha256=r)
        with self.assertRaisesRegex(Conflict, "predecessor identity or digest"):
            self.root.commit([Operation("store", "state", b"new", Expected(False, old.identity+99, old.sha256), "replace_if_expected")],
                             expected_generation=g, expected_receipt_sha256=r)

    def test_same_bytes_different_identity_is_conflict(self):
        old = self.a.seed("state", b"same")
        g, r = self.cas()
        self.root.external_replace("store", "state", b"same")
        with self.assertRaisesRegex(Conflict, "predecessor identity or digest"):
            self.root.commit([Operation("store", "state", b"new", Expected.exact(old), "replace_if_expected")],
                             expected_generation=g, expected_receipt_sha256=r)

    def test_crash_after_first_participant_recovers_forward(self):
        g, r = self.cas()
        with self.assertRaisesRegex(TransactionError, "injected interruption"):
            self.root.commit([
                Operation("store", "state", b"new-state", Expected.missing()),
                Operation("archive", "manifest", b"new-manifest", Expected.missing()),
            ], expected_generation=g, expected_receipt_sha256=r, fail_after_publish=1)
        self.assertIsNotNone(self.root.journal)
        result = self.root.recover()
        self.assertEqual(result["status"], "COMMITTED")
        self.assertEqual(self.root.snapshot()[0], 1)

    def test_recovery_preserves_third_state_conflict(self):
        g, r = self.cas()
        with self.assertRaises(TransactionError):
            self.root.commit([
                Operation("store", "state", b"new", Expected.missing()),
                Operation("archive", "manifest", b"new", Expected.missing()),
            ], expected_generation=g, expected_receipt_sha256=r, fail_after_publish=1)
        self.root.external_replace("archive", "manifest", b"attacker")
        with self.assertRaisesRegex(RecoveryConflict, "not absent"):
            self.root.recover()
        self.assertIsNotNone(self.root.journal)
        self.assertEqual(self.b.objects["manifest"].data, b"attacker")

    def test_identical_transaction_retry_is_idempotent(self):
        g, r = self.cas()
        result = self.root.commit([Operation("store", "state", b"v1", Expected.missing())],
                                  expected_generation=g, expected_receipt_sha256=r, transaction_id="tx-1")
        again = self.root.commit([Operation("store", "state", b"v1", Expected.missing())],
                                 expected_generation=g, expected_receipt_sha256=r, transaction_id="tx-1")
        self.assertEqual(again["status"], "ALREADY_COMMITTED")
        self.assertEqual(again["receipt_sha256"], result["receipt_sha256"])

    def test_transaction_id_reuse_with_changed_intent_is_conflict(self):
        g, r = self.cas()
        self.root.commit([Operation("store", "state", b"v1", Expected.missing())],
                         expected_generation=g, expected_receipt_sha256=r, transaction_id="tx-same")
        with self.assertRaisesRegex(Conflict, "different canonical intent"):
            self.root.commit([Operation("store", "state", b"v2", Expected.missing())],
                             expected_generation=g, expected_receipt_sha256=r, transaction_id="tx-same")

    def test_competing_writers_exactly_one_root_cas_wins(self):
        g, r = self.cas()
        barrier = threading.Barrier(2); outcomes=[]
        def writer(name):
            barrier.wait()
            try:
                self.root.commit([Operation("store", name, name.encode(), Expected.missing())],
                                 expected_generation=g, expected_receipt_sha256=r)
                outcomes.append("ok")
            except Conflict:
                outcomes.append("conflict")
        threads=[threading.Thread(target=writer,args=(n,)) for n in ("one","two")]
        for t in threads:t.start()
        for t in threads:t.join()
        self.assertCountEqual(outcomes, ["ok","conflict"])
        self.assertEqual(self.root.generation, 1)

    def test_reader_gate_never_exposes_intermediate_participant_set(self):
        g, r = self.cas()
        entered=threading.Event(); release=threading.Event()
        original=self.root._apply_operation
        count={"n":0}
        def paused(op):
            original(op); count["n"]+=1
            if count["n"]==1:
                entered.set(); release.wait(2)
        self.root._apply_operation=paused
        writer=threading.Thread(target=lambda:self.root.commit([
            Operation("store","state",b"state",Expected.missing()),
            Operation("archive","manifest",b"manifest",Expected.missing()),
        ],expected_generation=g,expected_receipt_sha256=r))
        writer.start(); self.assertTrue(entered.wait(2))
        read_done=threading.Event()
        reader=threading.Thread(target=lambda:(self.root.snapshot(),read_done.set()))
        reader.start()
        self.assertFalse(read_done.wait(.05), "reader must block behind root transaction gate")
        release.set(); writer.join(); reader.join()
        self.assertTrue(read_done.is_set())
        generation, view=self.root.snapshot()
        self.assertEqual(generation,1)
        self.assertIn("state",view["store"]); self.assertIn("manifest",view["archive"])

    def test_publish_new_requires_explicit_absent_expectation(self):
        g,r=self.cas()
        with self.assertRaisesRegex(TransactionError,"explicit absent"):
            self.root.commit([Operation("store","state",b"x",Expected(False))],
                             expected_generation=g,expected_receipt_sha256=r)

    def test_duplicate_target_and_unknown_participant_rejected(self):
        g,r=self.cas()
        with self.assertRaisesRegex(TransactionError,"duplicate target"):
            self.root.commit([Operation("store","same",b"a",Expected.missing()),
                              Operation("store","same",b"b",Expected.missing())],
                             expected_generation=g,expected_receipt_sha256=r)
        with self.assertRaisesRegex(TransactionError,"unknown participant"):
            self.root.commit([Operation("missing","x",b"x",Expected.missing())],
                             expected_generation=g,expected_receipt_sha256=r)

if __name__ == "__main__": unittest.main()
