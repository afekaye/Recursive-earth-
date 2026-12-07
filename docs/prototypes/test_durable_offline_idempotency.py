import tempfile
import threading
import unittest
from pathlib import Path

from durable_offline_idempotency import DurableOfflineLedger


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


class DurableOfflineLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "ledger.sqlite"
        self.ledger = DurableOfflineLedger(self.path)

    def tearDown(self):
        self.temp.cleanup()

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
        with self.assertRaises(Exception):
            with self.ledger._connect() as db:
                db.execute("BEGIN IMMEDIATE")
                db.execute(
                    """INSERT INTO offline_receipts
                       (principal_id, transaction_id, mutation_id, fingerprint, result_json)
                       VALUES ('account-A','tx-rollback','local-r','fingerprint','{}')"""
                )
                # Force a duplicate primary-key error in the same transaction.
                db.execute(
                    """INSERT INTO offline_receipts
                       (principal_id, transaction_id, mutation_id, fingerprint, result_json)
                       VALUES ('account-A','tx-rollback','local-r','fingerprint','{}')"""
                )
                db.commit()
        self.assertEqual(self.ledger.counts(), (0, 0))

    def test_concurrent_same_mutation_commits_once(self):
        barrier = threading.Barrier(2)
        results = []
        errors = []

        def worker():
            try:
                barrier.wait()
                results.append(DurableOfflineLedger(self.path).apply(
                    "account-A", mutation(), grant_valid=True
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


if __name__ == "__main__":
    unittest.main()
