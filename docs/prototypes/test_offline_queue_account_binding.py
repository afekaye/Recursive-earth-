import unittest

# Regression coverage includes conflicting transaction-ID reuse.
from dataclasses import replace

from offline_queue_account_binding import (
    AccountPartitionedQueue, QueuedMutation, ReplayAuthority, issue_grant,
)

KEY = b"cycle-247-test-only-key"
NOW = 10_000
CREATE_ENDPOINT = "/api/descendants"
CREATE = f"POST:{CREATE_ENDPOINT}"
PAYLOAD = {"name": "Offline item"}
BASE_REVISION = 7


def grant(subject="account-A", scopes=(CREATE,), grant_id="grant-A",
          issued_at=9_000, expires_at=11_000, mid="mutation-1",
          tx="tx-1", endpoint=CREATE_ENDPOINT, method="POST",
          payload=PAYLOAD, base_revision=BASE_REVISION):
    return issue_grant(
        grant_id=grant_id, subject_id=subject, scopes=scopes,
        mutation_id=mid, transaction_id=tx, endpoint=endpoint, method=method,
        payload=payload, base_revision=base_revision, issued_at=issued_at,
        expires_at=expires_at, signing_key=KEY,
    )


def mutation(*, subject="account-A", auth=None, tx="tx-1", mid="mutation-1",
             endpoint=CREATE_ENDPOINT, method="POST", payload=None,
             base_revision=BASE_REVISION):
    body = dict(PAYLOAD if payload is None else payload)
    return QueuedMutation(
        mid, tx, subject,
        auth or grant(subject=subject, mid=mid, tx=tx, endpoint=endpoint,
                      method=method, payload=body, base_revision=base_revision),
        endpoint, method, body, base_revision,
    )


class OfflineQueueAccountBindingTests(unittest.TestCase):
    def setUp(self):
        self.authority = ReplayAuthority(verification_key=KEY)

    def test_queue_reads_are_partitioned_by_account(self):
        queue = AccountPartitionedQueue()
        a = mutation()
        b = mutation(subject="account-B", auth=grant("account-B", grant_id="grant-B",
                     mid="mutation-B", tx="tx-B"), mid="mutation-B", tx="tx-B")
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
        tampered = replace(original, scopes=("POST:/api/owner/users",))
        result = self.authority.replay("account-A", mutation(auth=tampered), now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("signature", result.message)

    def test_grant_must_authorize_exact_method_and_endpoint(self):
        narrow = grant()
        unauthorized = mutation(auth=narrow, endpoint="/api/owner/users")
        result = self.authority.replay("account-A", unauthorized, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_payload_tampering_is_rejected(self):
        original = mutation()
        tampered = replace(original, payload={"name": "Altered offline action"})
        result = self.authority.replay("account-A", tampered, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)
        self.assertIn("signed one-use", result.message)

    def test_transaction_id_substitution_is_rejected(self):
        original = mutation()
        tampered = replace(original, transaction_id="different-tx")
        result = self.authority.replay("account-A", tampered, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_endpoint_substitution_is_rejected(self):
        original = mutation()
        tampered = replace(original, endpoint="/api/descendants/desc-A/evolve")
        result = self.authority.replay("account-A", tampered, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_base_revision_substitution_is_rejected(self):
        original = mutation()
        tampered = replace(original, base_revision=BASE_REVISION + 1)
        result = self.authority.replay("account-A", tampered, now=NOW)
        self.assertEqual("rejected_unauthorized", result.status)

    def test_idempotency_is_scoped_to_authenticated_account(self):
        a = mutation()
        self.assertEqual("applied", self.authority.replay("account-A", a, now=NOW).status)
        b = mutation(subject="account-B", auth=grant("account-B", grant_id="grant-B",
                     mid="mutation-1", tx="tx-1"))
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


    def test_same_transaction_id_with_different_valid_mutation_is_rejected(self):
        first = mutation()
        self.assertEqual("applied", self.authority.replay("account-A", first, now=NOW).status)
        changed_payload = {"name": "Different action"}
        changed = mutation(
            auth=grant(mid="mutation-2", tx="tx-1", payload=changed_payload),
            mid="mutation-2", tx="tx-1", payload=changed_payload,
        )
        result = self.authority.replay("account-A", changed, now=NOW)
        self.assertEqual("rejected_conflicting_replay", result.status)
        self.assertIn("different mutation", result.message)

    def test_same_transaction_id_same_mutation_is_idempotent(self):
        first = mutation()
        self.assertEqual("applied", self.authority.replay("account-A", first, now=NOW).status)
        retry = mutation()
        self.assertEqual("already_applied_idempotent",
                         self.authority.replay("account-A", retry, now=NOW).status)

    def test_evolution_requires_descendant_owner(self):
        endpoint = "/api/descendants/desc-A/evolve"
        auth = grant(scopes=(f"POST:{endpoint}",), mid="evolve-1", tx="evolve-tx",
                     endpoint=endpoint)
        item = mutation(auth=auth, mid="evolve-1", tx="evolve-tx", endpoint=endpoint)
        self.authority.descendant_owners["desc-A"] = "account-A"
        self.assertEqual("applied", self.authority.replay("account-A", item, now=NOW).status)
        self.assertEqual("rejected_unauthorized",
                         self.authority.replay("account-B", item, now=NOW).status)


if __name__ == "__main__":
    unittest.main(verbosity=2)
