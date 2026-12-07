"""Independent anti-rollback anchor contract and fail-closed admission gate.

The production anchor must live in a separate trust/failure domain (for example,
a quorum-backed remote service or hardware monotonic counter). This module ships
no production anchor implementation; the included memory anchor is test-only.
"""
from __future__ import annotations
from dataclasses import dataclass
from typing import Protocol

class AnchorUnavailable(RuntimeError):
    pass

class RollbackDetected(RuntimeError):
    pass

class AnchorConflict(RuntimeError):
    pass

@dataclass(frozen=True)
class AnchorRecord:
    epoch: int
    state_digest: str
    generation: int

class MonotonicAnchor(Protocol):
    def read(self) -> AnchorRecord: ...
    def compare_and_advance(self, expected_generation: int, next_epoch: int, state_digest: str) -> AnchorRecord: ...

class AntiRollbackGate:
    def __init__(self, anchor: MonotonicAnchor):
        self.anchor = anchor

    def authorize(self, local_epoch: int, local_state_digest: str) -> AnchorRecord:
        if type(local_epoch) is not int or local_epoch < 0:
            raise RollbackDetected("invalid local epoch")
        if not isinstance(local_state_digest, str) or len(local_state_digest) != 64:
            raise RollbackDetected("invalid local state digest")
        try:
            trusted = self.anchor.read()
        except Exception as exc:
            raise AnchorUnavailable("independent anti-rollback anchor unavailable; deny writer admission") from exc
        if local_epoch < trusted.epoch:
            raise RollbackDetected("local epoch is older than independent trusted epoch")
        if local_epoch > trusted.epoch:
            raise RollbackDetected("local epoch is ahead of trusted anchor; unanchored local state cannot self-authorize")
        if local_state_digest != trusted.state_digest:
            raise RollbackDetected("local state digest differs from independently anchored state")
        return trusted

    def commit(self, expected: AnchorRecord, next_epoch: int, next_state_digest: str) -> AnchorRecord:
        if type(next_epoch) is not int or next_epoch != expected.epoch + 1:
            raise RollbackDetected("new epoch must advance exactly one step")
        if not isinstance(next_state_digest, str) or len(next_state_digest) != 64:
            raise RollbackDetected("invalid next state digest")
        try:
            return self.anchor.compare_and_advance(expected.generation, next_epoch, next_state_digest)
        except AnchorConflict:
            raise
        except Exception as exc:
            raise AnchorUnavailable("anchor commit unavailable; do not publish local commit") from exc

class MemoryAnchorForTests:
    """Deterministic test double only; not durable or independent."""
    def __init__(self, epoch: int, state_digest: str):
        self.record = AnchorRecord(epoch, state_digest, 0)
        self.available = True

    def read(self) -> AnchorRecord:
        if not self.available:
            raise AnchorUnavailable("test anchor unavailable")
        return self.record

    def compare_and_advance(self, expected_generation: int, next_epoch: int, state_digest: str) -> AnchorRecord:
        if not self.available:
            raise AnchorUnavailable("test anchor unavailable")
        if expected_generation != self.record.generation:
            raise AnchorConflict("anchor generation changed")
        if next_epoch != self.record.epoch + 1:
            raise RollbackDetected("anchor epoch must be monotonic")
        self.record = AnchorRecord(next_epoch, state_digest, self.record.generation + 1)
        return self.record
