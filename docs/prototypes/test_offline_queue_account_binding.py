import unittest

from offline_queue_account_binding import (
    AccountPartitionedQueue, OfflineGrant, QueuedMutation, ReplayAuthority, issue_grant,
)

KEY = b"cycle-247-test-only-key"
NOW = 10_000
CREATE = "POST:/api/descendants"


def grant(subject="account-A", scopes=(CREATE,), grant_id="grant-A",
          issued_at=9_000, expires_at=11_000):
    return issue_grant(grant_id=grant_id, subject_id=subject, scopes=scopes,
                       issued_at=issued_at, expires_at=expires_at, signing_key=KEY)


def mutation(*, subject="account-A", auth=None, tx="tx-1", mid="mutation-1",
             endpoint="/api/descendants", method="POST"):
    return QueuedMutation(mid, tx, subject, auth or grant(subject=subject),
                          endpoint, method, {"name": "Offline item"})


class OfflineQueueAccountBindingTests(unittest.TestCase):
    def setUp(self):
        self.authority = ReplayAuthority(verification_key=KEY)

    def test_queue_reads_are_partitioned_by_account(self):
        queue = AccountPartitionedQueue()
        a = mutation()
        b = mutation(subject="account-B", auth=grant("account-B", grant_id="grant-B"),
                     tx="tx-B", mid="mutation-B")
        queue.put(a)
        queue.put(b)
        self.assertEqual([a], queue.list_for_account("account-A"))
        self.assertEqual([b], queue.list_for_account("account-B"))

    def test_account_b_cannot_replay_account_a_queue_entry(self):
        result = self.authority.replay("account-B", mutation(), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("different authenticated account", result.message)

    def test_account_b_cannot_relabel_a_grant_as_its_own(self):
        forged = mutation(subject="account-B", auth=grant("account-A"))
        result = self.authority.replay("account-B", forged, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_valid_offline_create_is_attributed_to_originating_account(self):
        result = self.authority.replay("account-A", mutation(), now=NOW)
        self.assertEqual("applied", result.status)
        self.assertEqual("account-A", result.created_owner_id)

    def test_expired_offline_grant_is_rejected(self):
        expired = grant(expires_at=NOW)
        result = self.authority.replay("account-A", mutation(auth=expired), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("validity interval", result.message)

    def test_not_yet_valid_grant_is_rejected(self):
        future = grant(issued_at=NOW + 1, expires_at=NOW + 100)
        result = self.authority.replay("account-A", mutation(auth=future), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_revoked_grant_is_rejected(self):
        self.authority.revoke_grant("grant-A")
        result = self.authority.replay("account-A", mutation(), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("revoked", result.message)

    def test_tampered_grant_scope_is_rejected(self):
        original = grant()
        tampered = OfflineGrant(original.grant_id, original.subject_id,
                                ("POST:/api/owner/users",), original.issued_at,
                                original.expires_at, original.signature)
        result = self.authority.replay("account-A", mutation(auth=tampered), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("signature", result.message)

    def test_grant_must_authorize_exact_method_and_endpoint(self):
        narrow = grant(scopes=("POST:/api/descendants",))
        unauthorized = mutation(auth=narrow, endpoint="/api/owner/users")
        result = self.authority.replay("account-A", unauthorized, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("does not permit", result.message)

    def test_idempotency_is_scoped_to_authenticated_account(self):
        a = mutation()
        self.assertEqual("applied", self.authority.replay("account-A", a, now=NOW).status)
        b = mutation(subject="account-B", auth=grant("account-B", grant_id="grant-B"))
        self.assertEqual("applied", self.authority.replay("account-B", b, now=NOW).status)

    def test_same_account_retry_is_idempotent(self):
        item = mutation()
        self.assertEqual("applied", self.authority.replay("account-A", item, now=NOW).status)
        self.assertEqual("already_applied_idempotent",
                         self.authority.replay("account-A", item, now=NOW).status)

    def test_other_account_cannot_probe_processed_transaction(self):
        item = mutation()
        self.authority.replay("account-A", item, now=NOW)
        result = self.authority.replay("account-B", item, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_evolution_requires_descendant_owner(self):
        self.authority.descendant_owners["desc-A"] = "account-A"
        auth = grant(scopes=("POST:/api/descendants/desc-A/evolve",))
        item = mutation(auth=auth, endpoint="/api/descendants/desc-A/evolve")
        self.assertEqual("applied", self.authority.replay("account-A", item, now=NOW).status)
        self.assertEqual("rejected_unauthorized",
                         self.authority.replay("account-B", item, now=NOW).status)


if __name__ == "__main__":
    unittest.main(verbosity=2)
