import tempfile
import threading
import unittest
from pathlib import Path
from contextlib import closing

from durable_offline_idempotency import (
    DurableOfflineLedger, GrantValidation, canonical_fingerprint,
)


def mutation(**changes):
    value = {
        "mutation_id": "local-001",
        "transaction_id": "tx-001",
        "endpoint": "/api/descendants",
        "method": "POST",
        "payload": {"name": "Alpha", "sector_id": "sector-a"},
        "base_revision": 7,
    }
    value.update(changes)
    return value


def verified_grant(principal, item, status="valid", **changes):
    fields = {
        "status": status,
        "grant_id": "grant-001",
        "subject": principal,
        "mutation_id": item["mutation_id"],
        "transaction_id": item["transaction_id"],
        "endpoint": item["endpoint"],
        "method": item["method"],
        "mutation_fingerprint": canonical_fingerprint(item),
    }
    fields.update(changes)
    return GrantValidation(**fields)


class SyntheticGrantVerifier:
    """Test-only verifier; maps opaque fixture tokens to synthetic decisions."""
    def __init__(self):
        self.decisions = {}
        self.counter = 0

    def issue(self, principal, item, status="valid", **changes):
        self.counter += 1
        token = f"synthetic-token-{self.counter}"
        self.decisions[token] = verified_grant(principal, item, status, **changes)
        return token

    def verify(self, token, principal, item):
        return self.decisions.get(token)


class DurableOfflineLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "ledger.sqlite"
        self.verifier = SyntheticGrantVerifier()
        self.ledger = DurableOfflineLedger(self.path, self.verifier)

    def tearDown(self):
        self.temp.cleanup()

    def apply(self, principal, item, *, grant_valid=True, grant_revoked=False):
        state = "revoked" if grant_revoked else ("valid" if grant_valid else "expired")
        token = self.verifier.issue(principal, item, state)
        return self.ledger.apply(principal, item, grant_token=token)

    def test_identical_retry_returns_original_result_without_second_effect(self):
        first = self.apply("account-A", mutation())
        retry = self.apply("account-A", mutation())
        self.assertEqual(first["status"], "applied")
        self.assertEqual(retry["status"], "already_applied_idempotent")
        self.assertEqual(retry["original_result"], first)
        self.assertEqual(self.ledger.counts(), (1, 1))

    def test_same_transaction_id_isolated_between_principals(self):
        self.assertEqual(self.apply("account-A", mutation())["status"], "applied")
        self.assertEqual(self.apply("account-B", mutation())["status"], "applied")
        self.assertEqual(self.ledger.counts(), (2, 2))

    def test_different_content_reusing_same_principal_transaction_is_rejected(self):
        self.apply("account-A", mutation())
        changed = mutation(payload={"name": "Different", "sector_id": "sector-a"})
        result = self.apply("account-A", changed)
        self.assertEqual(result["status"], "rejected_conflicting_reuse")
        self.assertEqual(self.ledger.counts(), (1, 1))

    def test_receipt_survives_process_object_recreation(self):
        self.apply("account-A", mutation())
        reopened = DurableOfflineLedger(self.path, self.verifier)
        token = self.verifier.issue("account-A", mutation())
        result = reopened.apply("account-A", mutation(), grant_token=token)
        self.assertEqual(result["status"], "already_applied_idempotent")
        self.assertEqual(reopened.counts(), (1, 1))

    def test_authentic_expired_grant_allows_exact_result_lookup_but_not_new_execution(self):
        self.apply("account-A", mutation())
        retry = self.apply("account-A", mutation(), grant_valid=False)
        self.assertEqual(retry["status"], "already_applied_idempotent")
        new_mutation = mutation(transaction_id="tx-002", mutation_id="local-002")
        denied = self.apply("account-A", new_mutation, grant_valid=False)
        self.assertEqual(denied["status"], "rejected_unauthorized")

    def test_revoked_grant_blocks_duplicate_receipt_lookup(self):
        self.apply("account-A", mutation())
        result = self.apply("account-A", mutation(), grant_revoked=True)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_invalid_signature_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        token = self.verifier.issue("account-A", mutation(), status="invalid_signature")
        result = self.ledger.apply("account-A", mutation(), grant_token=token)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_wrong_subject_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        token = self.verifier.issue("account-B", mutation())
        result = self.ledger.apply("account-A", mutation(), grant_token=token)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_wrong_scope_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        item = mutation()
        token = self.verifier.issue("account-A", item, endpoint="/api/admin")
        result = self.ledger.apply("account-A", item, grant_token=token)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_mutation_fingerprint_mismatch_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        item = mutation()
        token = self.verifier.issue("account-A", item, mutation_fingerprint="0" * 64)
        result = self.ledger.apply("account-A", item, grant_token=token)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_missing_or_malformed_grant_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        for token in (None, "unknown-token"):
            result = self.ledger.apply("account-A", mutation(), grant_token=token)
            self.assertEqual(result["status"], "rejected_unauthorized")

    def test_expired_grant_with_wrong_transaction_binding_is_rejected(self):
        self.apply("account-A", mutation())
        item = mutation()
        token = self.verifier.issue("account-A", item, status="expired",
                                    transaction_id="tx-other")
        result = self.ledger.apply("account-A", item, grant_token=token)
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_effect_and_receipt_are_atomic_on_effect_insert_failure(self):
        with closing(self.ledger._connect()) as db:
            db.execute("""
                CREATE TRIGGER force_effect_failure
                BEFORE INSERT ON applied_effects
                BEGIN
                    SELECT RAISE(ABORT, 'injected effect failure');
                END
            """)
        with self.assertRaises(Exception):
            self.apply("account-A", mutation())
        self.assertEqual(self.ledger.counts(), (0, 0))

    def test_concurrent_same_mutation_commits_once(self):
        barrier = threading.Barrier(2)
        results = []
        errors = []

        def worker():
            try:
                barrier.wait()
                token = self.verifier.issue("account-A", mutation())
                results.append(DurableOfflineLedger(self.path, self.verifier).apply(
                    "account-A", mutation(), grant_token=token
                ))
            except Exception as exc:
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(errors, [])
        self.assertEqual(sorted(item["status"] for item in results),
                         ["already_applied_idempotent", "applied"])
        self.assertEqual(self.ledger.counts(), (1, 1))

    def test_no_automatic_receipt_eviction(self):
        for index in range(2105):
            item = mutation(mutation_id=f"local-{index}", transaction_id=f"tx-{index}")
            result = self.apply("account-A", item)
            self.assertEqual(result["status"], "applied")
        oldest = self.apply("account-A", mutation(mutation_id="local-0", transaction_id="tx-0"))
        self.assertEqual(oldest["status"], "already_applied_idempotent")
        self.assertEqual(self.ledger.counts(), (2105, 2105))

    def test_non_string_or_unknown_grant_state_is_rejected(self):
        self.apply("account-A", mutation())
        for state in ([], "unknown"):
            token = self.verifier.issue("account-A", mutation(), status=state)
            result = self.ledger.apply("account-A", mutation(), grant_token=token)
            self.assertEqual(result["status"], "rejected_unauthorized")

    def test_verifier_exception_fails_closed(self):
        class BrokenVerifier:
            def verify(self, token, principal, item):
                raise RuntimeError("synthetic verifier outage")
        ledger = DurableOfflineLedger(self.path, BrokenVerifier())
        result = ledger.apply("account-A", mutation(), grant_token="opaque")
        self.assertEqual(result["status"], "rejected_unauthorized")


if __name__ == "__main__":
    unittest.main()
