"""Isolated journaled primary/last-good commit simulator.

All files are created inside unittest TemporaryDirectory. This is a contract
prototype, not production persistence code or a distributed consensus system.
"""
from copy import deepcopy
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path


class SimulatedCrash(RuntimeError):
    pass


class JournaledStore:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.primary_path = self.root / "primary.json"
        self.last_good_path = self.root / "last-good.json"
        self.journal_path = self.root / "commit-journal.json"
        self.fail_at = None
        self.crash_at = None
        initial = {"version": 0, "payload": {}, "receipts": {}}
        if not self.primary_path.exists():
            self._write_atomic(self.primary_path, initial, "init-primary")
        if not self.last_good_path.exists():
            self._write_atomic(self.last_good_path, initial, "init-last-good")

    @staticmethod
    def _canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()

    @classmethod
    def _hash(cls, value):
        return hashlib.sha256(cls._canonical(value)).hexdigest()

    @staticmethod
    def _read(path):
        return json.loads(path.read_text(encoding="utf-8"))

    def _write_atomic(self, path, value, phase):
        if self.fail_at == phase:
            raise OSError(f"injected failure at {phase}")
        tmp = path.with_name(path.name + ".tmp")
        raw = self._canonical(value)
        with open(tmp, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        if self.crash_at == phase + ":before_rename":
            raise SimulatedCrash(phase)
        os.replace(tmp, path)
        try:
            fd = os.open(str(path.parent), os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        except OSError:
            pass

    def _read_valid(self, path):
        try:
            value = self._read(path)
            return value if isinstance(value, dict) and "version" in value and "payload" in value else None
        except (OSError, ValueError, TypeError):
            return None

    def _journal(self):
        try:
            journal = self._read(self.journal_path)
            candidate = journal.get("candidate")
            if not isinstance(candidate, dict):
                return None
            if self._hash(candidate) != journal.get("candidate_hash"):
                return None
            return journal
        except (OSError, ValueError, TypeError, AttributeError):
            return None

    def commit(self, operation_id, payload):
        current = self._read_valid(self.primary_path)
        if current is None:
            return {"status": "not_committed", "committed": False, "reason": "primary_invalid"}
        old_receipt = current["receipts"].get(operation_id)
        if old_receipt:
            if old_receipt["payload_hash"] != self._hash(payload):
                raise ValueError("operation ID reused with different payload")
            redundancy = "healthy" if self._hash(self._read_valid(self.last_good_path) or {}) == self._hash(current) else "degraded"
            return {**old_receipt, "status": "committed" if redundancy == "healthy" else "committed_degraded", "redundancy": redundancy}
        if self.journal_path.exists():
            recovered = self.recover()
            if recovered == "needs_review":
                return {"status": "not_committed", "committed": False, "reason": "recovery_needs_review"}
            current = self._read_valid(self.primary_path)
        candidate = deepcopy(current)
        candidate["version"] += 1
        candidate["payload"].update(deepcopy(payload))
        receipt = {
            "operation_id": operation_id,
            "version": candidate["version"],
            "payload_hash": self._hash(payload),
            "committed": True,
        }
        candidate["receipts"][operation_id] = receipt
        journal = {
            "operation_id": operation_id,
            "previous_hash": self._hash(current),
            "candidate_hash": self._hash(candidate),
            "candidate": candidate,
            "status": "prepared",
        }
        try:
            self._write_atomic(self.journal_path, journal, "journal_prepared")
        except (OSError, SimulatedCrash):
            return {"status": "not_committed", "committed": False, "reason": "journal_prepare_failed"}
        if self.crash_at == "after_journal_prepared":
            raise SimulatedCrash("after_journal_prepared")
        try:
            self._write_atomic(self.primary_path, candidate, "primary_write")
        except (OSError, SimulatedCrash):
            return {"status": "not_committed", "committed": False, "reason": "primary_write_failed"}
        if self.crash_at == "after_primary_replace":
            raise SimulatedCrash("after_primary_replace")
        journal["status"] = "primary_committed"
        try:
            self._write_atomic(self.journal_path, journal, "journal_primary_committed")
        except (OSError, SimulatedCrash):
            return {**receipt, "status": "committed_degraded", "redundancy": "journal_pending"}
        if self.crash_at == "after_primary_marker":
            raise SimulatedCrash("after_primary_marker")
        try:
            self._write_atomic(self.last_good_path, candidate, "last_good_write")
        except (OSError, SimulatedCrash):
            return {**receipt, "status": "committed_degraded", "redundancy": "last_good_stale"}
        if self.crash_at == "after_last_good_replace":
            raise SimulatedCrash("after_last_good_replace")
        journal["status"] = "complete"
        try:
            self._write_atomic(self.journal_path, journal, "journal_complete")
        except (OSError, SimulatedCrash):
            return {**receipt, "status": "committed_degraded", "redundancy": "journal_pending"}
        return {**receipt, "status": "committed", "redundancy": "healthy"}

    def recover(self):
        journal_exists = self.journal_path.exists()
        journal = self._journal()
        primary = self._read_valid(self.primary_path)
        last_good = self._read_valid(self.last_good_path)
        if journal_exists and journal is None:
            return "needs_review"
        if journal is None:
            if primary is None and last_good is not None:
                self._write_atomic(self.primary_path, last_good, "recover_primary_from_last_good")
                return "recovered_last_good"
            if primary is not None:
                return "no_pending_journal"
            return "needs_review"
        candidate = journal["candidate"]
        candidate_hash = journal["candidate_hash"]
        previous_hash = journal["previous_hash"]
        primary_hash = self._hash(primary) if primary is not None else None
        if journal["status"] == "prepared":
            if primary_hash == previous_hash:
                journal["status"] = "aborted"
                self._write_atomic(self.journal_path, journal, "journal_aborted")
                return "aborted_uncommitted"
            if primary_hash != candidate_hash:
                return "needs_review"
        elif journal["status"] in ("primary_committed", "complete"):
            if primary_hash not in (candidate_hash, previous_hash, None):
                return "needs_review"
            if primary_hash != candidate_hash:
                self._write_atomic(self.primary_path, candidate, "recover_primary_from_journal")
        elif journal["status"] == "aborted":
            return "aborted_uncommitted"
        else:
            return "needs_review"
        if self._hash(self._read_valid(self.primary_path) or {}) != candidate_hash:
            return "needs_review"
        if self._hash(last_good or {}) != candidate_hash:
            self._write_atomic(self.last_good_path, candidate, "recover_last_good")
        journal["status"] = "complete"
        self._write_atomic(self.journal_path, journal, "recover_journal_complete")
        return "recovered_committed"

    def state(self):
        return self._read_valid(self.primary_path)


class JournaledCommitTests(unittest.TestCase):
    def make_store(self, tmp):
        return JournaledStore(Path(tmp) / "sandbox")

    def test_success_commits_primary_last_good_and_journal(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            result = store.commit("op-1", {"wallet": 10})
            self.assertEqual(result["status"], "committed")
            self.assertEqual(store.state()["version"], 1)
            self.assertEqual(store._read(store.last_good_path)["version"], 1)
            self.assertEqual(store._journal()["status"], "complete")

    def test_journal_prepare_failure_does_not_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.fail_at = "journal_prepared"
            result = store.commit("op-2", {"x": 1})
            self.assertEqual(result["status"], "not_committed")
            self.assertEqual(store.state()["version"], 0)

    def test_primary_write_failure_leaves_previous_primary(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.fail_at = "primary_write"
            result = store.commit("op-3", {"x": 1})
            self.assertEqual(result["status"], "not_committed")
            self.assertEqual(store.state()["version"], 0)
            store.fail_at = None
            self.assertEqual(store.recover(), "aborted_uncommitted")

    def test_crash_after_primary_replace_is_recovered_as_committed(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.crash_at = "after_primary_replace"
            with self.assertRaises(SimulatedCrash):
                store.commit("op-4", {"x": 1})
            store.crash_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store.state()["payload"]["x"], 1)
            self.assertEqual(store._read(store.last_good_path)["version"], 1)

    def test_primary_commit_marker_failure_is_committed_degraded_and_recoverable(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.fail_at = "journal_primary_committed"
            result = store.commit("op-5", {"x": 1})
            self.assertEqual(result["status"], "committed_degraded")
            store.fail_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store._read(store.last_good_path)["version"], 1)

    def test_last_good_failure_is_committed_degraded_and_repaired(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.fail_at = "last_good_write"
            result = store.commit("op-6", {"x": 1})
            self.assertEqual(result["status"], "committed_degraded")
            self.assertEqual(store.state()["version"], 1)
            self.assertEqual(store._read(store.last_good_path)["version"], 0)
            store.fail_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store._read(store.last_good_path)["version"], 1)

    def test_crash_after_primary_commit_marker_repairs_last_good(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.crash_at = "after_primary_marker"
            with self.assertRaises(SimulatedCrash):
                store.commit("op-11", {"x": 11})
            store.crash_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store._read(store.last_good_path)["payload"]["x"], 11)

    def test_journal_complete_failure_is_recovered_without_duplicate(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.fail_at = "journal_complete"
            result = store.commit("op-12", {"x": 12})
            self.assertEqual(result["status"], "committed_degraded")
            store.fail_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store.state()["version"], 1)
            self.assertEqual(store._journal()["status"], "complete")

    def test_crash_after_last_good_before_journal_complete_is_recovered(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.crash_at = "after_last_good_replace"
            with self.assertRaises(SimulatedCrash):
                store.commit("op-7", {"x": 1})
            store.crash_at = None
            self.assertEqual(store.recover(), "recovered_committed")
            self.assertEqual(store._journal()["status"], "complete")

    def test_ambiguous_primary_state_fails_closed_for_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.crash_at = "after_journal_prepared"
            with self.assertRaises(SimulatedCrash):
                store.commit("op-8", {"x": 1})
            store.crash_at = None
            store.primary_path.write_text('{"version":99,"payload":{"alien":true},"receipts":{}}', encoding="utf-8")
            self.assertEqual(store.recover(), "needs_review")

    def test_replay_returns_same_receipt_without_duplicate_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            first = store.commit("op-9", {"balance": 3})
            second = store.commit("op-9", {"balance": 3})
            self.assertEqual(first["operation_id"], second["operation_id"])
            self.assertEqual(store.state()["version"], 1)

    def test_same_operation_id_with_changed_payload_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.commit("op-10", {"balance": 3})
            with self.assertRaises(ValueError):
                store.commit("op-10", {"balance": 4})
            self.assertEqual(store.state()["version"], 1)
            self.assertEqual(store.state()["payload"]["balance"], 3)

    def test_corrupt_existing_journal_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = self.make_store(tmp)
            store.journal_path.write_text('{"status":"complete","candidate":null}', encoding="utf-8")
            self.assertEqual(store.recover(), "needs_review")
            result = store.commit("op-11", {"x": 1})
            self.assertEqual(result["status"], "not_committed")
            self.assertEqual(store.state()["version"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
