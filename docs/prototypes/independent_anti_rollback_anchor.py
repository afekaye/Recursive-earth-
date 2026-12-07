"""Independent anti-rollback anchor contract and fail-closed admission gate.

Production anchor must live in a separate trust/failure domain (e.g. quorum-backed
remote service or hardware monotonic counter). The memory anchor is test-only.
"""
from __future__ import annotations
from dataclasses import dataclass
from typing import Protocol

class AnchorUnavailable(RuntimeError): pass
class RollbackDetected(RuntimeError): pass
class AnchorConflict(RuntimeError): pass
class RecoveryRequired(RuntimeError): pass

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

    def _read(self) -> AnchorRecord:
        try:
            record = self.anchor.read()
        except Exception as exc:
            raise AnchorUnavailable("independent anti-rollback anchor unavailable; deny writer admission") from exc
        if (not isinstance(record, AnchorRecord) or type(record.epoch) is not int or record.epoch < 0
                or type(record.generation) is not int or record.generation < 0
                or not isinstance(record.state_digest, str) or len(record.state_digest) != 64):
            raise AnchorUnavailable("anchor record invalid; deny writer admission")
        return record

    def authorize(self, local_epoch: int, local_state_digest: str) -> AnchorRecord:
        if type(local_epoch) is not int or local_epoch < 0:
            raise RollbackDetected("invalid local epoch")
        if not isinstance(local_state_digest, str) or len(local_state_digest) != 64:
            raise RollbackDetected("invalid local state digest")
        trusted = self._read()
        if local_epoch < trusted.epoch:
            raise RecoveryRequired("local commit is behind independent anchor; verify matching staged candidate before recovery")
        if local_epoch > trusted.epoch:
            raise RollbackDetected("local epoch is ahead of trusted anchor; unanchored local state cannot self-authorize")
        if local_state_digest != trusted.state_digest:
            raise RollbackDetected("local state digest differs from independently anchored state")
        return trusted

    def recover_candidate(self, local_epoch: int, local_digest: str,
                          candidate_epoch: int, candidate_digest: str) -> AnchorRecord:
        """Permit finalization only when a staged candidate exactly matches the anchor."""
        trusted = self._read()
        if local_epoch > trusted.epoch:
            raise RollbackDetected("local committed state is ahead of independent anchor")
        if local_epoch == trusted.epoch:
            if local_digest != trusted.state_digest:
                raise RollbackDetected("local state conflicts with anchor")
            return trusted
        if candidate_epoch != trusted.epoch or candidate_digest != trusted.state_digest:
            raise RecoveryRequired("no staged candidate matches anchor; quarantine and restore from trusted checkpoint")
        return trusted

    def commit(self, expected: AnchorRecord, next_epoch: int, next_state_digest: str) -> AnchorRecord:
        if type(next_epoch) is not int or next_epoch != expected.epoch + 1:
            raise RollbackDetected("new epoch must advance exactly one step")
        if not isinstance(next_state_digest, str) or len(next_state_digest) != 64:
            raise RollbackDetected("invalid next state digest")
        try:
            advanced = self.anchor.compare_and_advance(expected.generation, next_epoch, next_state_digest)
            if (not isinstance(advanced, AnchorRecord)
                    or advanced.epoch != next_epoch
                    or advanced.state_digest != next_state_digest
                    or advanced.generation != expected.generation + 1):
                raise AnchorUnavailable("anchor returned an invalid advancement receipt; deny local commit")
            return advanced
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
