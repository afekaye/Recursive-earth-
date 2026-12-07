import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path

from durable_offline_idempotency import DurableOfflineLedger, GrantValidation, canonical_fingerprint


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


class DurableOfflineLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "ledger.sqlite"
        self.ledger = DurableOfflineLedger(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def apply(self, principal, item, *, grant_valid=True, grant_revoked=False):
        state = "revoked" if grant_revoked else ("valid" if grant_valid else "expired")
        return self.ledger.apply(principal, item, grant=verified_grant(principal, item, state))

    def test_identical_retry_returns_original_result_without_second_effect(self):
        first = self.ledger.apply("account-A", mutation(), grant_valid=True)
        retry = self.ledger.apply("account-A", mutation(), grant_valid=True)
        self.assertEqual(first["status"], "applied")
        self.assertEqual(retry["status"], "already_applied_idempotent")
        self.assertEqual(retry["original_result"], first)
        self.assertEqual(self.ledger.counts(), (1, 1))

    def test_same_transaction_id_isolated_between_principals(self):
        self.assertEqual(self.ledger.apply("account-A", mutation(), grant_valid=True)["status"], "applied")
        other = self.ledger.apply("account-B", mutation(), grant_valid=True)
        self.assertEqual(other["status"], "applied")
        self.assertEqual(self.ledger.counts(), (2, 2))

    def test_different_content_reusing_same_principal_transaction_is_rejected(self):
        self.ledger.apply("account-A", mutation(), grant_valid=True)
        changed = mutation(payload={"name": "Different", "sector_id": "sector-a"})
        result = self.ledger.apply("account-A", changed, grant_valid=True)
        self.assertEqual(result["status"], "rejected_conflicting_reuse")
        self.assertEqual(self.ledger.counts(), (1, 1))

    def test_receipt_survives_process_object_recreation(self):
        self.ledger.apply("account-A", mutation(), grant_valid=True)
        reopened = DurableOfflineLedger(self.path)
        result = reopened.apply("account-A", mutation(), grant_valid=True)
        self.assertEqual(result["status"], "already_applied_idempotent")
        self.assertEqual(reopened.counts(), (1, 1))

    def test_expired_grant_allows_exact_result_lookup_but_not_new_execution(self):
        self.ledger.apply("account-A", mutation(), grant_valid=True)
        retry = self.ledger.apply("account-A", mutation(), grant_valid=False)
        self.assertEqual(retry["status"], "already_applied_idempotent")
        new_mutation = mutation(transaction_id="tx-002", mutation_id="local-002")
        denied = self.ledger.apply("account-A", new_mutation, grant_valid=False)
        self.assertEqual(denied["status"], "rejected_unauthorized")

    def test_revoked_grant_blocks_even_duplicate_receipt_lookup(self):
        self.ledger.apply("account-A", mutation(), grant_valid=True)
        result = self.ledger.apply("account-A", mutation(), grant_valid=False, grant_revoked=True)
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
            self.ledger.apply("account-A", mutation(), grant_valid=True)
        self.assertEqual(self.ledger.counts(), (0, 0))

    def test_concurrent_same_mutation_commits_once(self):
        barrier = threading.Barrier(2)
        results = []
        errors = []

        def worker():
            try:
                barrier.wait()
                results.append(DurableOfflineLedger(self.path).apply(
                    "account-A", mutation(),
                    grant=verified_grant("account-A", mutation())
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
            item = mutation(
                mutation_id=f"local-{index}",
                transaction_id=f"tx-{index}",
            )
            result = self.ledger.apply("account-A", item, grant_valid=True)
            self.assertEqual(result["status"], "applied")
        self.assertEqual(self.ledger.counts(), (2105, 2105))
        oldest = self.ledger.apply(
            "account-A",
            mutation(mutation_id="local-0", transaction_id="tx-0"),
            grant_valid=True,
        )
        self.assertEqual(oldest["status"], "already_applied_idempotent")


    def test_invalid_signature_blocks_existing_receipt_lookup(self):
        self.apply("account-A", mutation())
        result = self.ledger.apply("account-A", mutation(),
            grant=verified_grant("account-A", mutation(), "invalid_signature"))
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_wrong_subject_blocks_existing_receipt_lookup(self):
        self.apply("account-A", mutation())
        result = self.ledger.apply("account-A", mutation(),
            grant=verified_grant("account-B", mutation()))
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_wrong_scope_blocks_existing_receipt_lookup(self):
        self.apply("account-A", mutation())
        result = self.ledger.apply("account-A", mutation(),
            grant=verified_grant("account-A", mutation(), endpoint="/api/admin"))
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_wrong_fingerprint_blocks_expired_receipt_lookup(self):
        self.apply("account-A", mutation())
        result = self.ledger.apply("account-A", mutation(),
            grant=verified_grant("account-A", mutation(), "expired",
                                 mutation_fingerprint="0" * 64))
        self.assertEqual(result["status"], "rejected_unauthorized")

    def test_missing_or_malformed_grant_blocks_receipt_lookup(self):
        self.apply("account-A", mutation())
        for grant in (None, {}, "expired"):
            result = self.ledger.apply("account-A", mutation(), grant=grant)
            self.assertEqual(result["status"], "rejected_unauthorized")

    def test_expired_grant_with_wrong_transaction_binding_is_rejected(self):
        self.apply("account-A", mutation())
        result = self.ledger.apply("account-A", mutation(),
            grant=verified_grant("account-A", mutation(), "expired",
                                 transaction_id="tx-other"))
        self.assertEqual(result["status"], "rejected_unauthorized")


    def test_non_string_or_unknown_grant_state_is_rejected(self):
        self.apply("account-A", mutation())
        for state in ([], "unknown"):
            result = self.ledger.apply("account-A", mutation(),
                grant=verified_grant("account-A", mutation(), status=state))
            self.assertEqual(result["status"], "rejected_unauthorized")


if __name__ == "__main__":
    unittest.main()
