import copy
import threading
import unittest

from atomic_authorization_fence import AtomicAuthorizationFence, FenceError


class AtomicFenceTests(unittest.TestCase):
    def setUp(self):
        self.fence = AtomicAuthorizationFence({"owner-key": {"owner_id": "owner-1", "version": 1}})
        self.candidate = {"version": 2, "migration": {"migration_id": "mig-229"}, "events": [1]}
        state = self.fence.snapshot("owner-key")
        self.permit = {"status": "PERMIT_ISSUED_IN_MEMORY", "owner_id": "owner-1",
                       "key_id": "owner-key", "key_version": 1,
                       "key_event_seq": state["event_seq"], "key_event_hash": state["event_hash"],
                       "candidate_digest": self._digest(self.candidate), "expires_at": 200,
                       "migration_id": "mig-229"}

    @staticmethod
    def _digest(value):
        import hashlib, json
        raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
        return hashlib.sha256(raw).hexdigest()

    def test_current_permit_appends_only_simulated_marker(self):
        result = self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)
        self.assertEqual(result["status"], "AUTHORIZATION_MARKED_IN_MEMORY")
        self.assertFalse(result["execution_authorized"])
        self.assertFalse(result["writes_performed"])
        self.assertEqual(self.fence.events()[-1]["type"], "MIGRATION_AUTHORIZATION_COMMIT_MARKER")

    def test_revocation_before_commit_blocks_marker(self):
        self.fence.revoke("owner-key", "owner-1")
        with self.assertRaisesRegex(FenceError, "revoked before commit"):
            self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)

    def test_rotation_before_commit_blocks_marker(self):
        self.fence.rotate("owner-key", "owner-1", 2)
        with self.assertRaisesRegex(FenceError, "version changed"):
            self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)

    def test_candidate_change_before_commit_blocks_marker(self):
        changed = copy.deepcopy(self.candidate); changed["events"].append(2)
        with self.assertRaisesRegex(FenceError, "Candidate changed"):
            self.fence.commit_authorization_marker(self.permit, changed, now=150)

    def test_expired_permit_blocks_marker(self):
        with self.assertRaisesRegex(FenceError, "expired"):
            self.fence.commit_authorization_marker(self.permit, self.candidate, now=200)

    def test_owner_mismatch_blocks_marker(self):
        permit = copy.deepcopy(self.permit); permit["owner_id"] = "owner-2"
        with self.assertRaisesRegex(FenceError, "owner or version changed"):
            self.fence.commit_authorization_marker(permit, self.candidate, now=150)

    def test_permit_replay_is_idempotent(self):
        first = self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)
        second = self.fence.commit_authorization_marker(self.permit, self.candidate, now=151)
        self.assertEqual(first["marker"], second["marker"])
        self.assertEqual(second["status"], "ALREADY_MARKED")
        self.assertEqual(len(self.fence.events()), 2)

    def test_revocation_after_marker_is_ordered_after_commit(self):
        result = self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)
        self.fence.revoke("owner-key", "owner-1")
        events = self.fence.events()
        self.assertEqual(events[-2]["type"], "MIGRATION_AUTHORIZATION_COMMIT_MARKER")
        self.assertEqual(events[-1]["type"], "KEY_REVOKED")
        self.assertTrue(result["simulated_only"])

    def test_concurrent_revoke_and_commit_have_one_linear_order(self):
        barrier = threading.Barrier(3)
        outcomes = {}
        def do_commit():
            barrier.wait()
            try:
                outcomes["commit"] = self.fence.commit_authorization_marker(self.permit, self.candidate, now=150)["status"]
            except FenceError as exc:
                outcomes["commit"] = str(exc)
        def do_revoke():
            barrier.wait()
            outcomes["revoke"] = self.fence.revoke("owner-key", "owner-1")["status"]
        a = threading.Thread(target=do_commit); b = threading.Thread(target=do_revoke)
        a.start(); b.start(); barrier.wait(); a.join(); b.join()
        events = self.fence.events()
        marker_positions = [e["sequence"] for e in events if e["type"] == "MIGRATION_AUTHORIZATION_COMMIT_MARKER"]
        revoke_positions = [e["sequence"] for e in events if e["type"] == "KEY_REVOKED"]
        self.assertEqual(len(revoke_positions), 1)
        if marker_positions:
            self.assertLess(marker_positions[0], revoke_positions[0])
            self.assertEqual(outcomes["commit"], "AUTHORIZATION_MARKED_IN_MEMORY")
        else:
            self.assertLess(revoke_positions[0], len(events) + 1)
            self.assertIn("revoked before commit", outcomes["commit"])
        self.assertTrue(self.fence.verify_event_chain())

    def test_event_chain_tampering_detected(self):
        self.fence._events[0]["owner_id"] = "attacker"
        with self.assertRaisesRegex(FenceError, "integrity failure"):
            self.fence.verify_event_chain()

    def test_invalid_permit_rejected(self):
        with self.assertRaisesRegex(FenceError, "Invalid permit"):
            self.fence.commit_authorization_marker({}, self.candidate, now=150)


if __name__ == "__main__":
    unittest.main()
