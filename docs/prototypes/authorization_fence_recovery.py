"""Crash-recovery model for an authorization fence; in-memory durable-store simulator only."""
from __future__ import annotations

import copy
import hashlib
import json
import threading


class RecoveryError(ValueError):
    pass


class SimulatedCrash(RuntimeError):
    pass


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False).encode("utf-8")


def digest(value) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


class SimulatedDurableJournal:
    """A caller-retained journal object simulates bytes surviving process reconstruction."""
    def __init__(self, events=None):
        self.events = copy.deepcopy(events or [])
        self.lock = threading.RLock()

    def append(self, event_type: str, operation_id: str, payload: dict):
        with self.lock:
            previous = self.events[-1]["event_hash"] if self.events else "0" * 64
            unsigned = {"sequence": len(self.events) + 1, "type": event_type,
                        "operation_id": operation_id, "payload": copy.deepcopy(payload),
                        "previous_hash": previous}
            event = {**unsigned, "event_hash": digest(unsigned)}
            self.events.append(event)
            return copy.deepcopy(event)

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.events)


class CrashRecoverableAuthorizationFence:
    """Models intent/commit journaling and deterministic fail-closed recovery.

    This is not a real fsync/database transaction. The journal object is an in-memory
    test double whose contents are retained by the test across object reconstruction.
    """
    def __init__(self, journal: SimulatedDurableJournal, key_state: dict):
        self.journal = journal
        self.key_state = copy.deepcopy(key_state)
        self.lock = threading.RLock()
        self.operations = {}
        self.quarantined = False
        self.recover()

    def _ensure_healthy(self):
        if self.quarantined:
            raise RecoveryError("Journal is quarantined; authorization is disabled")

    def authorize(self, operation_id: str, permit: dict, candidate: dict,
                  *, crash_at: str | None = None) -> dict:
        with self.lock:
            self._ensure_healthy()
            if not isinstance(operation_id, str) or not operation_id:
                raise RecoveryError("Invalid operation ID")
            existing = self.operations.get(operation_id)
            if existing:
                if existing["candidate_digest"] != digest(candidate):
                    raise RecoveryError("Operation ID reused with different candidate")
                if existing["status"] == "COMMITTED":
                    return {"status": "ALREADY_COMMITTED", "operation_id": operation_id,
                            "writes_performed": False}
                if existing["status"] in ("ABORTED", "QUARANTINED"):
                    raise RecoveryError("Operation is not eligible for retry")
                raise RecoveryError("Operation is pending recovery")
            if digest(candidate) != permit.get("candidate_digest"):
                raise RecoveryError("Candidate digest mismatch")
            if (self.key_state.get("status") != "ACTIVE"
                    or self.key_state.get("version") != permit.get("key_version")
                    or self.key_state.get("owner_id") != permit.get("owner_id")):
                raise RecoveryError("Signing key trust state mismatch")
            payload = {"candidate_digest": digest(candidate),
                       "permit_digest": digest(permit),
                       "key_id": permit.get("key_id"),
                       "key_version": permit.get("key_version"),
                       "owner_id": permit.get("owner_id")}
            self.journal.append("AUTHORIZATION_INTENT", operation_id, payload)
            self.operations[operation_id] = {**payload, "status": "PENDING"}
            if crash_at == "after_intent":
                raise SimulatedCrash("Simulated crash after intent record")
            if self.key_state.get("status") != "ACTIVE":
                self.journal.append("AUTHORIZATION_ABORTED", operation_id, {"reason": "key-not-active"})
                self.operations[operation_id]["status"] = "ABORTED"
                raise RecoveryError("Key revoked before commit")
            self.journal.append("AUTHORIZATION_COMMITTED", operation_id, payload)
            self.operations[operation_id]["status"] = "COMMITTED"
            if crash_at == "after_commit":
                raise SimulatedCrash("Simulated crash after commit record, before response")
            return {"status": "COMMITTED", "operation_id": operation_id,
                    "writes_performed": False, "execution_authorized": False}

    def revoke_key(self):
        with self.lock:
            self.key_state["status"] = "REVOKED"

    def recover(self):
        with self.lock, self.journal.lock:
            events = self.journal.snapshot()
            previous = "0" * 64
            intents = {}
            terminal = {}
            try:
                for index, event in enumerate(events, 1):
                    unsigned = {k: v for k, v in event.items() if k != "event_hash"}
                    if (event.get("sequence") != index
                            or event.get("previous_hash") != previous
                            or event.get("event_hash") != digest(unsigned)):
                        raise RecoveryError("Journal hash chain or sequence invalid")
                    previous = event["event_hash"]
                    op = event.get("operation_id")
                    typ = event.get("type")
                    if not isinstance(op, str) or not op:
                        raise RecoveryError("Journal operation ID invalid")
                    if typ == "AUTHORIZATION_INTENT":
                        if op in intents:
                            raise RecoveryError("Duplicate authorization intent")
                        if not isinstance(event.get("payload"), dict):
                            raise RecoveryError("Intent payload invalid")
                        intents[op] = copy.deepcopy(event["payload"])
                    elif typ in ("AUTHORIZATION_COMMITTED", "AUTHORIZATION_ABORTED"):
                        if op not in intents or op in terminal:
                            raise RecoveryError("Terminal event without unique intent")
                        if typ == "AUTHORIZATION_COMMITTED" and event.get("payload") != intents[op]:
                            raise RecoveryError("Commit evidence differs from intent")
                        terminal[op] = typ
                    elif typ == "AUTHORIZATION_RECOVERY_ABORTED":
                        if op not in intents or op in terminal:
                            raise RecoveryError("Recovery abort without pending intent")
                        terminal[op] = typ
                    else:
                        raise RecoveryError("Unknown authorization journal event")
                rebuilt = {}
                for op, payload in intents.items():
                    state = terminal.get(op)
                    if state is None:
                        self.journal.append("AUTHORIZATION_RECOVERY_ABORTED", op,
                                            {"reason": "incomplete-intent-fail-closed"})
                        state = "AUTHORIZATION_RECOVERY_ABORTED"
                    status = "COMMITTED" if state == "AUTHORIZATION_COMMITTED" else "ABORTED"
                    rebuilt[op] = {**payload, "status": status}
                self.operations = rebuilt
                self.quarantined = False
                return {"status": "RECOVERED", "operations": len(rebuilt),
                        "committed": sum(v["status"] == "COMMITTED" for v in rebuilt.values()),
                        "aborted": sum(v["status"] == "ABORTED" for v in rebuilt.values()),
                        "writes_performed": False}
            except RecoveryError:
                self.quarantined = True
                self.operations = {}
                raise

    def operation(self, operation_id: str):
        self._ensure_healthy()
        return copy.deepcopy(self.operations.get(operation_id))

