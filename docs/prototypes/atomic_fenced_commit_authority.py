"""Reference model for an atomic fenced commit authority.

A production implementation must place lease/fence state, monotonic high-water
state, and the manifest pointer in one serializable consensus/database transaction.
Candidate bytes are immutable and durably staged before this operation.
"""
from __future__ import annotations
from dataclasses import dataclass
import re
from threading import RLock
from typing import Dict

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
class CommitReceipt:
    idempotency_key: str
    generation: int
    epoch: int
    state_digest: str
    manifest_version: int

class AtomicCommitAuthorityModel:
    """In-memory serializable model; not durable and not a production service."""
    def __init__(self, state: CommitState, lease: WriterLease):
        self._lock = RLock()
        self._state = state
        self._lease = lease
        self._receipts: Dict[str, CommitReceipt] = {}

    def replace_lease(self, lease: WriterLease) -> None:
        with self._lock:
            self._lease = lease

    def read_state(self) -> CommitState:
        with self._lock:
            return self._state

    def commit(self, *, idempotency_key: str, lease_epoch: int, lease_token: str,
               expected_generation: int, expected_manifest_version: int,
               expected_current_epoch: int, expected_current_digest: str,
               candidate_epoch: int, candidate_digest: str,
               candidate_durable: bool) -> CommitReceipt:
        if not isinstance(idempotency_key, str) or not idempotency_key:
            raise CommitRejected("idempotency key required")
        with self._lock:
            # Validate current writer authority before even returning an idempotent receipt.
            if not self._lease.active or lease_epoch != self._lease.epoch or lease_token != self._lease.token:
                raise CommitRejected("writer lease is stale or revoked")
            prior = self._receipts.get(idempotency_key)
            if prior is not None:
                if (prior.epoch == candidate_epoch and prior.state_digest == candidate_digest):
                    return prior
                raise CommitConflict("idempotency key reused for different commit")
            # Every condition and the state transition share one serializable lock.
            current = self._state
            if (expected_generation != current.generation
                    or expected_manifest_version != current.manifest_version
                    or expected_current_epoch != current.epoch
                    or expected_current_digest != current.state_digest):
                raise CommitConflict("expected commit state is stale")
            if not candidate_durable:
                raise CommitRejected("candidate object is not confirmed durable")
            if candidate_epoch != current.epoch + 1:
                raise CommitRejected("candidate epoch must advance exactly one")
            if not isinstance(candidate_digest, str) or re.fullmatch(r"[0-9a-f]{64}", candidate_digest) is None:
                raise CommitRejected("candidate digest invalid")
            updated = CommitState(current.generation + 1, candidate_epoch,
                                  candidate_digest, current.manifest_version + 1)
            receipt = CommitReceipt(idempotency_key, updated.generation, updated.epoch,
                                    updated.state_digest, updated.manifest_version)
            self._state = updated
            self._receipts[idempotency_key] = receipt
            return receipt
