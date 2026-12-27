import copy, hashlib, hmac, unittest
from cycle226_candidate_approval import (
    ApprovalError, InMemoryNonceRegistry, SyntheticHmacVerifier, actual_cycle226_bindings,
    canonical, sha, signing_bytes, verify_cycle226_owner_approval,
)

class CandidateApprovalTests(unittest.TestCase):
    def setUp(self):
        self.key=b"synthetic-key-only"
        self.verifier=SyntheticHmacVerifier({"key-1":self.key})
        self.registry=InMemoryNonceRegistry()
        history=[{"task_id":"task-1","epoch":1,"holder":"L1"}]
        migration={"source_schema_version":1,"target_schema_version":2,
                   "source_sha256":"a"*64,"source_semantic_hash":"b"*64,
                   "lease_history_hash":sha(canonical(history)),"migration_id":"mig-226",
                   "migrated_at":200,"status":"CANDIDATE_AWAITING_OWNER_APPROVAL"}
        migration["manifest_hash"]=sha(canonical(migration,16384))
        self.candidate={"version":2,"members":["L1","L2"],"quorum":2,"events":[],
                        "leases":{},"checkpoints":[],"paused":False,
                        "lease_history":history,"migration":migration}
        self.validator=lambda candidate: True
        bindings=actual_cycle226_bindings(self.candidate,self.validator)
        self.receipt={"owner_id":"owner-1","actor":"owner:owner-1","key_id":"key-1",
                      "scope":"apply-migration",**bindings,"issued_at":100,"expires_at":300,
                      "nonce":"nonce-226","signature":""}
        self.resign(self.receipt)
    def resign(self,r):
        r["signature"]=hmac.new(self.key,signing_bytes(r),hashlib.sha256).hexdigest()
    def verify(self,candidate=None,receipt=None,validator=None,now=150,registry=None):
        return verify_cycle226_owner_approval(self.candidate if candidate is None else candidate,
            self.receipt if receipt is None else receipt,candidate_validator=self.validator if validator is None else validator,
            verifier=self.verifier,nonce_registry=self.registry if registry is None else registry,
            expected_owner_id="owner-1",now=now)
    def test_actual_cycle226_schema_verifies_without_mutation(self):
        result=self.verify()
        self.assertEqual(result["status"],"APPROVAL_VERIFIED_TEST_FIXTURE")
        self.assertFalse(result["writes_performed"])
    def test_rejects_narrow_cycle227_candidate_shape(self):
        with self.assertRaisesRegex(ApprovalError,"root schema"):
            actual_cycle226_bindings({"version":2,"events":[],"lease_history":[],"migration":{}},self.validator)
    def test_rejects_migration_manifest_mutation(self):
        c=copy.deepcopy(self.candidate);c["migration"]["migration_id"]="changed"
        with self.assertRaisesRegex(ApprovalError,"manifest digest"):
            actual_cycle226_bindings(c,self.validator)
    def test_rejects_lease_history_mutation(self):
        c=copy.deepcopy(self.candidate);c["lease_history"][0]["epoch"]=2
        with self.assertRaisesRegex(ApprovalError,"lease history digest"):
            actual_cycle226_bindings(c,self.validator)
    def test_rejects_validator_failure(self):
        with self.assertRaisesRegex(ApprovalError,"validator rejected"):
            self.verify(validator=lambda candidate:False)
    def test_rejects_non_boolean_pause(self):
        c=copy.deepcopy(self.candidate);c["paused"]=1
        with self.assertRaisesRegex(ApprovalError,"paused must be boolean"): self.verify(candidate=c)
    def test_rejects_non_string_members_without_type_error(self):
        c=copy.deepcopy(self.candidate);c["members"]=[{"not":"hashable"}]
        with self.assertRaisesRegex(ApprovalError,"members must be non-empty strings"):self.verify(candidate=c)
    def test_rejects_boolean_schema_version(self):
        c=copy.deepcopy(self.candidate);c["migration"]["source_schema_version"]=True
        with self.assertRaisesRegex(ApprovalError,"source_schema_version"): self.verify(candidate=c)
    def test_rejects_unknown_migration_field(self):
        c=copy.deepcopy(self.candidate);c["migration"]["extra"]=1
        with self.assertRaisesRegex(ApprovalError,"metadata schema"): self.verify(candidate=c)
    def test_rejects_wrong_owner_or_scope(self):
        for field,value in (("owner_id","owner-2"),("scope","read-only")):
            r=copy.deepcopy(self.receipt);r[field]=value;self.resign(r)
            with self.subTest(field=field),self.assertRaises(ApprovalError):self.verify(receipt=r)
    def test_rejects_candidate_digest_mismatch(self):
        r=copy.deepcopy(self.receipt);r["candidate_sha256"]="c"*64;self.resign(r)
        with self.assertRaisesRegex(ApprovalError,"does not bind candidate_sha256"):self.verify(receipt=r)
    def test_rejects_expired_and_future_receipts(self):
        with self.assertRaisesRegex(ApprovalError,"validity window"):self.verify(now=300)
        with self.assertRaisesRegex(ApprovalError,"validity window"):self.verify(now=99)
    def test_rejects_non_finite_json_and_duplicate_keys(self):
        from cycle226_candidate_approval import parse_strict
        with self.assertRaises(ApprovalError):parse_strict(b'{"a":NaN}')
        with self.assertRaisesRegex(ApprovalError,"duplicate JSON key"):parse_strict(b'{"a":1,"a":2}')
    def test_replay_rejected(self):
        self.verify()
        with self.assertRaisesRegex(ApprovalError,"replay"):self.verify()
    def test_transaction_requires_explicit_nonce_registry(self):
        from cycle226_candidate_approval import verify_cycle226_owner_approval
        with self.assertRaisesRegex(ApprovalError,"explicit atomic nonce registry"):
            verify_cycle226_owner_approval(self.candidate,self.receipt,candidate_validator=self.validator,
                verifier=self.verifier,expected_owner_id="owner-1",now=150)
    def test_invalid_json_python_values_and_bounds_rejected(self):
        c=copy.deepcopy(self.candidate);c["events"]=[float("inf")]
        with self.assertRaisesRegex(ApprovalError,"non-finite"):self.verify(candidate=c)
        c=copy.deepcopy(self.candidate);c["events"]=["x"*20000]
        with self.assertRaisesRegex(ApprovalError,"string too large"):self.verify(candidate=c)
