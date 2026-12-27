import copy, hashlib, hmac, threading, unittest
from journal_v2_approval import (
    ApprovalError, DenyAllApprovalVerifier, InMemoryNonceRegistry,
    SyntheticHmacApprovalVerifier, approval_signing_bytes, candidate_bindings,
    canonical_json, parse_strict_json, sha256_hex, verify_migration_approval,
)

class ApprovalHardeningTests(unittest.TestCase):
    def setUp(self):
        history = [{"epoch": 1, "lease_id": "lease-1"}]
        self.candidate = {
            "version": 2, "events": [{"id": "e1", "kind": "checkpoint"}],
            "lease_history": copy.deepcopy(history),
            "migration": {
                "source_sha256": "a" * 64,
                "lease_history_hash": sha256_hex(canonical_json(history)),
                "migration_id": "mig-227",
                "source_schema_version": 1, "target_schema_version": 2,
            },
        }
        self.key = b"synthetic-test-key-not-for-production"
        self.verifier = SyntheticHmacApprovalVerifier({"test-key-1": self.key})
        self.nonces = InMemoryNonceRegistry()
        self.receipt = {
            "owner_id": "owner-1", "actor": "owner:owner-1", "key_id": "test-key-1",
            "scope": "apply-migration", **candidate_bindings(self.candidate),
            "issued_at": 100, "expires_at": 200, "nonce": "unique-nonce-227", "signature": "",
        }
        self.resign(self.receipt)

    def resign(self, receipt):
        receipt["signature"] = hmac.new(self.key, approval_signing_bytes(receipt), hashlib.sha256).hexdigest()
        return receipt

    def verify(self, candidate=None, receipt=None, verifier=None, registry=None, now=150):
        return verify_migration_approval(
            self.candidate if candidate is None else candidate,
            self.receipt if receipt is None else receipt,
            self.verifier if verifier is None else verifier,
            self.nonces if registry is None else registry,
            expected_owner_id="owner-1", now=now,
        )

    def test_valid_receipt_is_verification_only(self):
        result = self.verify()
        self.assertEqual(result["status"], "APPROVAL_VERIFIED_TEST_FIXTURE")
        self.assertTrue(result["nonce_consumed"])
        self.assertFalse(result["writes_performed"])

    def test_default_verifier_denies(self):
        with self.assertRaisesRegex(ApprovalError, "signature verification"):
            self.verify(verifier=DenyAllApprovalVerifier(), registry=InMemoryNonceRegistry())

    def test_non_default_verifier_requires_explicit_registry(self):
        with self.assertRaisesRegex(ApprovalError, "explicit atomic nonce registry"):
            verify_migration_approval(self.candidate, self.receipt, self.verifier,
                                      expected_owner_id="owner-1", now=150)

    def test_bad_signature_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["signature"] = "0" * 64
        with self.assertRaisesRegex(ApprovalError, "signature verification"):
            self.verify(receipt=receipt)

    def test_owner_scope_and_digest_binding(self):
        cases = [
            ("owner_id", "owner-2", "Owner identity"),
            ("actor", "owner:owner-2", "Owner identity"),
            ("scope", "read-only", "scope"),
            ("source_sha256", "c" * 64, "source_sha256"),
            ("candidate_sha256", "c" * 64, "candidate_sha256"),
        ]
        for field, value, message in cases:
            with self.subTest(field=field):
                receipt = copy.deepcopy(self.receipt); receipt[field] = value; self.resign(receipt)
                with self.assertRaisesRegex(ApprovalError, message):
                    self.verify(receipt=receipt)

    def test_candidate_event_mutation_invalidates_binding(self):
        candidate = copy.deepcopy(self.candidate); candidate["events"].append({"id": "e2"})
        with self.assertRaisesRegex(ApprovalError, "candidate_sha256"):
            self.verify(candidate=candidate)

    def test_lease_history_digest_is_recomputed(self):
        candidate = copy.deepcopy(self.candidate); candidate["lease_history"][0]["epoch"] = 2
        with self.assertRaisesRegex(ApprovalError, "Lease history digest"):
            candidate_bindings(candidate)

    def test_boolean_candidate_version_rejected(self):
        candidate = copy.deepcopy(self.candidate); candidate["version"] = True
        with self.assertRaisesRegex(ApprovalError, "integer 2"):
            candidate_bindings(candidate)

    def test_boolean_schema_version_rejected(self):
        candidate = copy.deepcopy(self.candidate); candidate["migration"]["source_schema_version"] = True
        with self.assertRaisesRegex(ApprovalError, "source_schema_version"):
            candidate_bindings(candidate)

    def test_invalid_migration_and_candidate_schemas_rejected(self):
        candidate = copy.deepcopy(self.candidate); candidate["migration"]["extra"] = 1
        with self.assertRaisesRegex(ApprovalError, "metadata schema"):
            candidate_bindings(candidate)
        candidate = copy.deepcopy(self.candidate); candidate["extra"] = 1
        with self.assertRaisesRegex(ApprovalError, "candidate schema"):
            candidate_bindings(candidate)

    def test_non_finite_recursive_values_rejected(self):
        for value in (float("nan"), float("inf"), -float("inf")):
            candidate = copy.deepcopy(self.candidate); candidate["events"][0]["payload"] = {"x": value}
            with self.subTest(value=value), self.assertRaisesRegex(ApprovalError, "Non-finite"):
                candidate_bindings(candidate)

    def test_non_json_python_values_rejected(self):
        candidate = copy.deepcopy(self.candidate); candidate["events"][0]["tuple"] = (1, 2)
        with self.assertRaisesRegex(ApprovalError, "Unsupported non-JSON"):
            candidate_bindings(candidate)

    def test_oversized_candidate_rejected(self):
        candidate = copy.deepcopy(self.candidate); candidate["events"][0]["payload"] = "x" * 1_100_000
        with self.assertRaises(ApprovalError):
            candidate_bindings(candidate)

    def test_lease_history_item_limit_and_shape(self):
        candidate = copy.deepcopy(self.candidate); candidate["lease_history"] = [{}] * 4097
        with self.assertRaisesRegex(ApprovalError, "item limit"):
            candidate_bindings(candidate)
        candidate = copy.deepcopy(self.candidate); candidate["lease_history"] = ["bad"]
        with self.assertRaisesRegex(ApprovalError, "entries must be objects"):
            candidate_bindings(candidate)

    def test_duplicate_json_keys_rejected(self):
        with self.assertRaisesRegex(ApprovalError, "Duplicate JSON"):
            parse_strict_json(b'{"a":1,"a":2}')

    def test_non_finite_json_constants_rejected(self):
        for raw in (b'{"a":NaN}', b'{"a":Infinity}', b'{"a":-Infinity}', b'{"a":1e999}'):
            with self.subTest(raw=raw), self.assertRaises(ApprovalError):
                parse_strict_json(raw)

    def test_strict_json_byte_limit_and_depth(self):
        with self.assertRaisesRegex(ApprovalError, "byte limit"):
            parse_strict_json(b' ' * 1_048_577)
        value = 0
        for _ in range(34): value = [value]
        with self.assertRaisesRegex(ApprovalError, "nesting depth"):
            canonical_json(value)

    def test_replay_rejected(self):
        self.verify()
        with self.assertRaisesRegex(ApprovalError, "already been used"):
            self.verify()

    def test_nonce_reservation_is_atomic_under_race(self):
        registry = InMemoryNonceRegistry(); successes = []; failures = []
        barrier = threading.Barrier(8)
        def worker():
            barrier.wait()
            try: registry.consume("same-nonce"); successes.append(True)
            except ApprovalError: failures.append(True)
        threads = [threading.Thread(target=worker) for _ in range(8)]
        for thread in threads: thread.start()
        for thread in threads: thread.join()
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(failures), 7)

    def test_expired_and_future_receipts_rejected(self):
        with self.assertRaisesRegex(ApprovalError, "expired"): self.verify(now=200)
        with self.assertRaisesRegex(ApprovalError, "not yet valid"): self.verify(now=99)

    def test_float_and_boolean_time_claims_rejected(self):
        for value in (100.0, True):
            receipt = copy.deepcopy(self.receipt); receipt["issued_at"] = value; self.resign(receipt)
            with self.subTest(value=value), self.assertRaisesRegex(ApprovalError, "issued_at"):
                self.verify(receipt=receipt)

    def test_excessive_lifetime_and_bad_signature_encoding_rejected(self):
        receipt = copy.deepcopy(self.receipt); receipt["expires_at"] = 2000; self.resign(receipt)
        with self.assertRaisesRegex(ApprovalError, "lifetime"): self.verify(receipt=receipt)
        receipt = copy.deepcopy(self.receipt); receipt["signature"] = "not-hex"
        with self.assertRaisesRegex(ApprovalError, "Signature encoding"): self.verify(receipt=receipt)

if __name__ == "__main__":
    unittest.main()
