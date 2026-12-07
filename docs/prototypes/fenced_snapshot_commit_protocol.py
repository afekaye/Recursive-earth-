"""Protocol-level coordinator joining writer fencing, staged snapshots and anti-rollback anchor.

Callbacks must map to the durable Cycle237 store and Cycle238 writer fence in a
production adapter. This module is a testable protocol model, not that adapter.
"""
from __future__ import annotations
import hashlib
from typing import Callable
from independent_anti_rollback_anchor import AntiRollbackGate, AnchorRecord, RecoveryRequired, RollbackDetected

class CommitDenied(RuntimeError): pass

class FencedSnapshotCommit:
    def __init__(self, gate: AntiRollbackGate, writer_fence,
                 stage: Callable[[int, bytes, str], None],
                 verify_staged: Callable[[int, str], bool],
                 publish: Callable[[int, str], None]):
        self.gate = gate
        self.writer_fence = writer_fence
        self.stage = stage
        self.verify_staged = verify_staged
        self.publish = publish

    @staticmethod
    def digest(data: bytes) -> str:
        if not isinstance(data, bytes):
            raise TypeError("snapshot payload must be bytes")
        return hashlib.sha256(data).hexdigest()

    def _assert_writer(self):
        try:
            self.writer_fence.assert_current()
        except Exception as exc:
            raise CommitDenied("writer fencing token is not current") from exc

    def commit(self, local_epoch: int, local_digest: str, payload: bytes) -> AnchorRecord:
        self._assert_writer()
        trusted = self.gate.authorize(local_epoch, local_digest)
        next_epoch = local_epoch + 1
        next_digest = self.digest(payload)
        self.stage(next_epoch, payload, next_digest)
        self._assert_writer()
        if not self.verify_staged(next_epoch, next_digest):
            raise CommitDenied("staged snapshot could not be independently verified")
        self._assert_writer()
        advanced = self.gate.commit(trusted, next_epoch, next_digest)
        # The anchor is now the irreversible authority. If publication fails,
        # retain the staged candidate and use recover() on the next writer turn.
        self._assert_writer()
        try:
            self.publish(next_epoch, next_digest)
        except Exception as exc:
            raise RecoveryRequired("anchor advanced; staged candidate must be finalized by recovery") from exc
        return advanced

    def recover(self, local_epoch: int, local_digest: str,
                candidate_epoch: int, candidate_digest: str) -> AnchorRecord:
        self._assert_writer()
        trusted = self.gate.recover_candidate(local_epoch, local_digest,
                                              candidate_epoch, candidate_digest)
        if local_epoch == trusted.epoch:
            return trusted
        if not self.verify_staged(candidate_epoch, candidate_digest):
            raise RecoveryRequired("candidate is absent or invalid; quarantine and trusted restore required")
        self._assert_writer()
        self.publish(candidate_epoch, candidate_digest)
        return trusted
