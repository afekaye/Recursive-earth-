"""Executable in-memory reference model for cross-directory root-CAS transactions.

This is a protocol model, NOT a durable filesystem coordinator. It deliberately
uses in-memory participant state so state transitions and concurrency invariants
can be tested without touching application or production storage.
"""
from __future__ import annotations
from dataclasses import dataclass
import hashlib, json, threading, uuid
from typing import Optional

class TransactionError(RuntimeError): pass
class Conflict(TransactionError): pass
class RecoveryConflict(TransactionError): pass

def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()

def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()

@dataclass(frozen=True)
class ObjectState:
    identity: int
    data: bytes
    @property
    def sha256(self): return digest(self.data)

@dataclass(frozen=True)
class Expected:
    absent: bool
    identity: Optional[int] = None
    sha256: Optional[str] = None
    @classmethod
    def missing(cls): return cls(True)
    @classmethod
    def exact(cls, obj: ObjectState): return cls(False, obj.identity, obj.sha256)

@dataclass(frozen=True)
class Operation:
    participant: str
    target: str
    data: bytes
    expected: Expected
    kind: str = "publish_new"

@dataclass
class JournalOperation:
    participant: str
    target: str
    expected: Expected
    staged: ObjectState
    kind: str

@dataclass
class Journal:
    transaction_id: str
    expected_generation: int
    expected_receipt_sha256: str
    next_generation: int
    intent_sha256: str
    operations: list[JournalOperation]

class Participant:
    def __init__(self, name: str):
        self.name = name
        self.objects: dict[str, ObjectState] = {}
        self._next_identity = 1
    def seed(self, name: str, data: bytes) -> ObjectState:
        obj = ObjectState(self._next_identity, bytes(data)); self._next_identity += 1
        self.objects[name] = obj
        return obj
    def stage(self, data: bytes) -> ObjectState:
        obj = ObjectState(self._next_identity, bytes(data)); self._next_identity += 1
        return obj

class RootAuthority:
    """Shared in-memory root authority; lock is also the reader visibility gate."""
    def __init__(self, participants: dict[str, Participant]):
        self.participants = dict(participants)
        self.generation = 0
        self.receipt = {"generation": 0, "transaction_id": "genesis", "intent_sha256": "0" * 64}
        self.receipt_sha256 = digest(canonical(self.receipt))
        self.journal: Journal | None = None
        self.completed: dict[str, tuple[str, str]] = {}
        self._lock = threading.RLock()

    def snapshot(self) -> tuple[int, dict[str, dict[str, tuple[int, str, bytes]]]]:
        # Readers take the same root lock as writers and recovery: never expose a mixed generation.
        with self._lock:
            view = {}
            for pname, participant in self.participants.items():
                view[pname] = {
                    name: (obj.identity, obj.sha256, bytes(obj.data))
                    for name, obj in participant.objects.items()
                }
            return self.generation, view

    def commit(self, operations: list[Operation], *, expected_generation: int,
               expected_receipt_sha256: str, transaction_id: str | None = None,
               fail_after_publish: int | None = None) -> dict:
        with self._lock:
            txid = transaction_id or str(uuid.uuid4())
            if not isinstance(txid, str) or not txid or len(txid.encode("utf-8")) > 128:
                raise TransactionError("transaction ID is invalid or oversized")
            if self.journal is not None:
                raise Conflict("another unresolved root journal owns the authority")
            if not operations or len(operations) > 64:
                raise TransactionError("operation count outside policy")
            seen = set()
            descriptors = []
            for op in operations:
                if op.participant not in self.participants:
                    raise TransactionError("unknown participant")
                if not op.target or "/" in op.target or op.target in {".", ".."}:
                    raise TransactionError("unsafe target component")
                key = (op.participant, op.target)
                if key in seen: raise TransactionError("duplicate target in transaction")
                seen.add(key)
                if op.kind not in {"publish_new", "replace_if_expected"}:
                    raise TransactionError("unsupported operation kind")
                if op.kind == "publish_new" and not op.expected.absent:
                    raise TransactionError("publish_new requires explicit absent predecessor")
                if op.kind == "replace_if_expected" and (op.expected.absent or op.expected.identity is None or not op.expected.sha256):
                    raise TransactionError("replace_if_expected requires exact predecessor identity and digest")
                if not isinstance(op.data, bytes) or len(op.data) > 128 * 1024 * 1024:
                    raise TransactionError("participant payload outside byte policy")
                if op.expected.absent and (op.expected.identity is not None or op.expected.sha256 is not None):
                    raise TransactionError("absent predecessor must not carry identity or digest")
                if not op.expected.absent and (not isinstance(op.expected.identity, int) or
                        isinstance(op.expected.identity, bool) or op.expected.identity < 0 or
                        not isinstance(op.expected.sha256, str) or len(op.expected.sha256) != 64):
                    raise TransactionError("exact predecessor identity and digest are required")
                descriptors.append({
                    "participant": op.participant, "target": op.target, "kind": op.kind,
                    "expected": {"absent": op.expected.absent, "identity": op.expected.identity,
                                 "sha256": op.expected.sha256},
                    "new_sha256": digest(op.data), "byte_length": len(op.data),
                })
            intent_body = {
                "transaction_id": txid, "expected_generation": expected_generation,
                "expected_receipt_sha256": expected_receipt_sha256,
                "next_generation": expected_generation + 1,
                "operations": descriptors,
            }
            intent_hash = digest(canonical(intent_body))
            completed = self.completed.get(txid)
            if completed is not None:
                if completed[0] != intent_hash:
                    raise Conflict("transaction ID reused with different canonical intent")
                return {"status": "ALREADY_COMMITTED", "generation": self.generation,
                        "receipt_sha256": completed[1]}
            if expected_generation != self.generation or expected_receipt_sha256 != self.receipt_sha256:
                raise Conflict("stale root-generation compare-and-swap")
            staged = []
            for op in operations:
                current = self.participants[op.participant].objects.get(op.target)
                self._assert_expected(current, op.expected)
                staged.append(JournalOperation(op.participant, op.target, op.expected,
                                               self.participants[op.participant].stage(op.data), op.kind))
            self.journal = Journal(txid, self.generation, self.receipt_sha256,
                                   self.generation + 1, intent_hash, staged)
            published = 0
            for op in staged:
                self._apply_operation(op)
                published += 1
                if fail_after_publish == published:
                    raise TransactionError("injected interruption after participant publication")
            return self._commit_receipt_and_cleanup()

    @staticmethod
    def _assert_expected(current: ObjectState | None, expected: Expected):
        if expected.absent:
            if current is not None: raise Conflict("create-only target is not absent")
        elif current is None or current.identity != expected.identity or current.sha256 != expected.sha256:
            raise Conflict("target predecessor identity or digest changed")

    def _apply_operation(self, op: JournalOperation):
        participant = self.participants[op.participant]
        current = participant.objects.get(op.target)
        # Exact intended object is the only accepted already-published state.
        if current is not None and current.identity == op.staged.identity and current.sha256 == op.staged.sha256:
            return
        self._assert_expected(current, op.expected)
        participant.objects[op.target] = op.staged

    def _commit_receipt_and_cleanup(self):
        journal = self.journal
        if journal is None: raise TransactionError("no unresolved journal")
        receipt = {"generation": journal.next_generation,
                   "transaction_id": journal.transaction_id,
                   "intent_sha256": journal.intent_sha256}
        self.receipt = receipt
        self.receipt_sha256 = digest(canonical(receipt))
        self.generation = journal.next_generation
        self.completed[journal.transaction_id] = (journal.intent_sha256, self.receipt_sha256)
        self.journal = None
        return {"status": "COMMITTED", "generation": self.generation,
                "receipt_sha256": self.receipt_sha256}

    def recover(self):
        with self._lock:
            journal = self.journal
            if journal is None:
                return {"status": "CLEAN", "generation": self.generation}
            if self.generation == journal.next_generation:
                if self.receipt.get("transaction_id") != journal.transaction_id or self.receipt.get("intent_sha256") != journal.intent_sha256:
                    raise RecoveryConflict("next-generation receipt does not bind this journal")
                for op in journal.operations:
                    current = self.participants[op.participant].objects.get(op.target)
                    if current is None or current.identity != op.staged.identity or current.sha256 != op.staged.sha256:
                        raise RecoveryConflict("committed receipt participant differs from intended object")
                self.completed[journal.transaction_id] = (journal.intent_sha256, self.receipt_sha256)
                self.journal = None
                return {"status": "CLEANED_COMMITTED", "generation": self.generation}
            if self.generation != journal.expected_generation or self.receipt_sha256 != journal.expected_receipt_sha256:
                raise RecoveryConflict("root predecessor generation/receipt changed")
            try:
                for op in journal.operations:
                    self._apply_operation(op)
            except Conflict as exc:
                raise RecoveryConflict(f"participant predecessor conflict: {exc}") from exc
            return self._commit_receipt_and_cleanup()

    def external_replace(self, participant: str, target: str, data: bytes):
        """Adversarial fixture: bypasses the root authority to model a rogue writer."""
        self.participants[participant].seed(target, data)
