"""Isolated file-writer concurrency and offline replay contract tests.

All filesystem operations are confined to TemporaryDirectory instances.
This does not access Recursive Earth production files or credentials.
"""
import json
import os
import tempfile
import unittest
from pathlib import Path


class VersionedFileModel:
    def __init__(self, path):
        self.path = Path(path)
        if not self.path.exists():
            self._write({"version": 0, "epoch": 1, "values": {}, "tx": {}})

    def _read(self):
        return json.loads(self.path.read_text(encoding="utf-8"))

    def _write(self, value):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(value, sort_keys=True), encoding="utf-8")
        os.replace(tmp, self.path)

    def snapshot(self):
        return self._read()

    def commit_cas(self, expected_version, epoch, key, value):
        current = self._read()
        if epoch != current["epoch"]:
            return "stale_epoch"
        if expected_version != current["version"]:
            return "version_conflict"
        candidate = json.loads(json.dumps(current))
        candidate["values"][key] = value
        candidate["version"] += 1
        self._write(candidate)
        return "committed"

    def promote_epoch(self, new_epoch):
        current = self._read()
        if new_epoch <= current["epoch"]:
            raise ValueError("epoch must increase monotonically")
        current["epoch"] = new_epoch
        current["version"] += 1
        self._write(current)


class DurableOfflineIndex:
    def __init__(self):
        self.records = {}

    def apply(self, tx_id, actor, endpoint, payload, result):
        canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
        existing = self.records.get(tx_id)
        record = {"actor": actor, "endpoint": endpoint, "payload": canonical, "result": result}
        if existing:
            if existing != record:
                raise ValueError("transaction ID reused with different actor/endpoint/payload")
            return existing["result"], False
        self.records[tx_id] = record
        return result, True


class ConcurrencyAndReplayTests(unittest.TestCase):
    def test_unlocked_stale_snapshot_reproduces_lost_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            model = VersionedFileModel(path)
            p1 = model.snapshot()
            p2 = model.snapshot()
            p1["values"]["descendant-A"] = "created"
            p1["version"] += 1
            model._write(p1)
            p2["values"]["descendant-B"] = "created"
            p2["version"] += 1
            model._write(p2)
            final = model.snapshot()
            self.assertNotIn("descendant-A", final["values"])
            self.assertIn("descendant-B", final["values"])

    def test_compare_and_swap_rejects_second_stale_writer(self):
        with tempfile.TemporaryDirectory() as tmp:
            model = VersionedFileModel(Path(tmp) / "state.json")
            p1 = model.snapshot()
            p2 = model.snapshot()
            self.assertEqual(model.commit_cas(p1["version"], p1["epoch"], "A", "created"), "committed")
            self.assertEqual(model.commit_cas(p2["version"], p2["epoch"], "B", "created"), "version_conflict")
            latest = model.snapshot()
            self.assertEqual(model.commit_cas(latest["version"], latest["epoch"], "B", "created"), "committed")
            self.assertEqual(set(model.snapshot()["values"]), {"A", "B"})

    def test_stale_leader_epoch_is_fenced_after_promotion(self):
        with tempfile.TemporaryDirectory() as tmp:
            model = VersionedFileModel(Path(tmp) / "state.json")
            model.promote_epoch(2)
            self.assertEqual(model.commit_cas(1, 1, "stale", "write"), "stale_epoch")
            current = model.snapshot()
            self.assertEqual(model.commit_cas(current["version"], 2, "current", "write"), "committed")

    def test_offline_idempotency_index_retains_more_than_2000_ids(self):
        index = DurableOfflineIndex()
        for n in range(2205):
            index.apply(f"tx-{n}", "user-1", "/api/descendants", {"n": n}, {"status": "applied"})
        self.assertEqual(len(index.records), 2205)
        result, created = index.apply("tx-0", "user-1", "/api/descendants", {"n": 0}, {"status": "applied"})
        self.assertFalse(created)
        self.assertEqual(result, {"status": "applied"})

    def test_old_transaction_id_with_changed_payload_is_rejected(self):
        index = DurableOfflineIndex()
        for n in range(2205):
            index.apply(f"tx-{n}", "user-1", "/api/descendants", {"n": n}, {"status": "applied"})
        with self.assertRaises(ValueError):
            index.apply("tx-0", "user-1", "/api/descendants", {"n": 999}, {"status": "applied"})

    def test_transaction_id_is_bound_to_authenticated_actor_and_endpoint(self):
        index = DurableOfflineIndex()
        index.apply("tx-actor", "user-1", "/api/descendants", {"name": "A"}, {"status": "applied"})
        with self.assertRaises(ValueError):
            index.apply("tx-actor", "user-2", "/api/descendants", {"name": "A"}, {"status": "applied"})
        with self.assertRaises(ValueError):
            index.apply("tx-actor", "user-1", "/api/other", {"name": "A"}, {"status": "applied"})

    def test_exact_duplicate_replay_returns_original_result_without_new_effect(self):
        index = DurableOfflineIndex()
        first, created = index.apply("tx-same", "user-1", "/api/descendants", {"name": "A"}, {"id": "d1"})
        second, created_again = index.apply("tx-same", "user-1", "/api/descendants", {"name": "A"}, {"id": "d1"})
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(first, second)
        self.assertEqual(len(index.records), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
