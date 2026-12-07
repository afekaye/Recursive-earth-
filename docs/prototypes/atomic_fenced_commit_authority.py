"""Reference model for an atomic fenced commit authority.

A production implementation must place lease/fence state, monotonic high-water
state, and the manifest pointer in one serializable consensus/database transaction.
This in-memory model verifies candidate bytes against a trusted storage receipt.
It is not a production service or a proof of durable storage.
"""
from __future__ import annotations
from dataclasses import dataclass
import hashlib
import hmac
import json
import re
from threading import RLock
from typing import Callable, Dict, Mapping

class CommitRejected(RuntimeError): pass
class CommitConflict(CommitRejected): pass

@dataclass(frozen=True)
class CommitState:
    generation: int
    epoch: int
    state_digest: str
    manifest_version: int

@dataclass(frozen=True)
class WriterLease:
    epoch: int
    token: str
    active: bool

@dataclass(frozen=True)
class ReceiptSigningKey:
    key_id: str
    issuer: str
    secret: bytes
    valid_from: int
    valid_until: int
    revoked: bool = False

@dataclass(frozen=True)
class StorageDurabilityReceipt:
    object_id: str
    object_version: str
    digest: str
    size_bytes: int
    retained_until: int
    issuer: str
    key_id: str
    issued_at: int
    signature: str

@dataclass(frozen=True)
class CommitReceipt:
    idempotency_key: str
    generation: int
    epoch: int
    state_digest: str
    manifest_version: int

def durability_receipt_payload(receipt: StorageDurabilityReceipt) -> bytes:
    """Canonical signed fields; signature itself is deliberately excluded."""
    fields = {
        "digest": receipt.digest,
        "issuer": receipt.issuer,
        "issued_at": receipt.issued_at,
        "key_id": receipt.key_id,
        "object_id": receipt.object_id,
        "object_version": receipt.object_version,
        "retained_until": receipt.retained_until,
        "size_bytes": receipt.size_bytes,
    }
    return json.dumps(fields, sort_keys=True, separators=(",", ":")).encode("utf-8")

class AtomicCommitAuthorityModel:
    """In-memory serializable model; not durable and not a production service."""
    def __init__(self, state: CommitState, lease: WriterLease, *,
                 trusted_receipt_keys: Mapping[str, ReceiptSigningKey],
                 minimum_retention_seconds: int = 3600,
                 clock: Callable[[], int] = lambda: 0):
        if minimum_retention_seconds < 1:
            raise ValueError("minimum retention must be positive")
        self._lock = RLock()
        self._state = state
        self._lease = lease
        self._receipts: Dict[str, CommitReceipt] = {}
        self._trusted_receipt_keys = dict(trusted_receipt_keys)
        if any(key_id != record.key_id for key_id, record in self._trusted_receipt_keys.items()):
            raise ValueError("receipt signing-key registry IDs must match their records")
        self._minimum_retention_seconds = minimum_retention_seconds
        self._clock = clock

    def replace_lease(self, lease: WriterLease) -> None:
        with self._lock:
            self._lease = lease

    def read_state(self) -> CommitState:
        with self._lock:
            return self._state

    def _verify_candidate(self, candidate_bytes: bytes,
                          receipt: StorageDurabilityReceipt) -> str:
        if not isinstance(candidate_bytes, bytes):
            raise CommitRejected("candidate must be immutable bytes")
        if not isinstance(receipt, StorageDurabilityReceipt):
            raise CommitRejected("storage durability receipt required")
        actual_digest = hashlib.sha256(candidate_bytes).hexdigest()
        if not isinstance(receipt.digest, str) or re.fullmatch(r"[0-9a-f]{64}", receipt.digest) is None:
            raise CommitRejected("receipt digest is not canonical SHA-256 hex")
        if not hmac.compare_digest(actual_digest, receipt.digest):
            raise CommitRejected("candidate bytes do not match receipt digest")
        if receipt.size_bytes != len(candidate_bytes):
            raise CommitRejected("candidate byte length does not match receipt")
        if not isinstance(receipt.object_id, str) or not receipt.object_id:
            raise CommitRejected("immutable storage object identifier required")
        if not isinstance(receipt.object_version, str) or not receipt.object_version:
            raise CommitRejected("immutable storage object version required")
        if isinstance(receipt.size_bytes, bool) or not isinstance(receipt.size_bytes, int) or receipt.size_bytes < 0:
            raise CommitRejected("receipt byte length is invalid")
        if isinstance(receipt.retained_until, bool) or not isinstance(receipt.retained_until, int):
            raise CommitRejected("receipt retention deadline is invalid")
        if not isinstance(receipt.issuer, str) or not receipt.issuer:
            raise CommitRejected("storage receipt issuer is invalid")
        if not isinstance(receipt.key_id, str) or not receipt.key_id:
            raise CommitRejected("storage receipt key ID is invalid")
        key_record = self._trusted_receipt_keys.get(receipt.key_id)
        if key_record is None or key_record.issuer != receipt.issuer:
            raise CommitRejected("untrusted storage receipt signing key")
        if (isinstance(key_record.valid_from, bool) or not isinstance(key_record.valid_from, int)
                or isinstance(key_record.valid_until, bool) or not isinstance(key_record.valid_until, int)
                or key_record.valid_from >= key_record.valid_until):
            raise CommitRejected("storage receipt signing-key validity interval is invalid")
        now = self._clock()
        if key_record.revoked:
            raise CommitRejected("storage receipt signing key is revoked")
        if (isinstance(receipt.issued_at, bool) or not isinstance(receipt.issued_at, int)
                or receipt.issued_at < key_record.valid_from
                or receipt.issued_at >= key_record.valid_until
                or receipt.issued_at > now):
            raise CommitRejected("receipt issue time is outside the signing-key validity interval")
        if not isinstance(key_record.secret, bytes) or not key_record.secret:
            raise CommitRejected("storage receipt signing key material is invalid")
        if not isinstance(receipt.signature, str) or re.fullmatch(r"[0-9a-f]{64}", receipt.signature) is None:
            raise CommitRejected("receipt signature encoding invalid")
        expected_signature = hmac.new(
            key_record.secret, durability_receipt_payload(receipt), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(expected_signature, receipt.signature):
            raise CommitRejected("storage durability receipt signature invalid")
        if receipt.retained_until < self._clock() + self._minimum_retention_seconds:
            raise CommitRejected("storage retention guarantee is insufficient")
        return actual_digest

    def commit(self, *, idempotency_key: str, lease_epoch: int, lease_token: str,
               expected_generation: int, expected_manifest_version: int,
               expected_current_epoch: int, expected_current_digest: str,
               candidate_epoch: int, candidate_bytes: bytes,
               durability_receipt: StorageDurabilityReceipt) -> CommitReceipt:
        if not isinstance(idempotency_key, str) or not idempotency_key:
            raise CommitRejected("idempotency key required")
        with self._lock:
            # Current writer authority is checked before any receipt replay.
            if not self._lease.active or lease_epoch != self._lease.epoch or lease_token != self._lease.token:
                raise CommitRejected("writer lease is stale or revoked")
            # Recompute the digest from the exact bytes and authenticate storage evidence
            # before idempotency lookup, so a retry cannot bypass candidate verification.
            candidate_digest = self._verify_candidate(candidate_bytes, durability_receipt)
            prior = self._receipts.get(idempotency_key)
            if prior is not None:
                if (prior.epoch == candidate_epoch and prior.state_digest == candidate_digest):
                    return prior
                raise CommitConflict("idempotency key reused for different commit")
            current = self._state
            if (expected_generation != current.generation
                    or expected_manifest_version != current.manifest_version
                    or expected_current_epoch != current.epoch
                    or expected_current_digest != current.state_digest):
                raise CommitConflict("expected commit state is stale")
            if candidate_epoch != current.epoch + 1:
                raise CommitRejected("candidate epoch must advance exactly one")
            updated = CommitState(current.generation + 1, candidate_epoch,
                                  candidate_digest, current.manifest_version + 1)
            commit_receipt = CommitReceipt(idempotency_key, updated.generation, updated.epoch,
                                           updated.state_digest, updated.manifest_version)
            self._state = updated
            self._receipts[idempotency_key] = commit_receipt
            return commit_receipt
