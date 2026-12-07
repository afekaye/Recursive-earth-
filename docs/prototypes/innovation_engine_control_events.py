"""Isolated append-only Owner control-event model; not production authentication or storage."""
from __future__ import annotations
import hashlib
import json
from typing import Protocol, Any

class ControlError(ValueError):
    pass

class ApprovalVerifier(Protocol):
    def verify(self, receipt: dict, intent_hash: str, actor: str, now: int) -> bool: ...

class QuorumCertificateVerifier(Protocol):
    def verify(self, certificate: dict, intent_hash: str, sequence: int, now: int) -> bool: ...

class DenyAllApprovalVerifier:
    """Safe default: no receipt is trusted until a real verifier is injected."""
    def verify(self, receipt: dict, intent_hash: str, actor: str, now: int) -> bool:
        return False

class DenyAllQuorumVerifier:
    """Safe default: no quorum certificate is trusted until a verifier is injected."""
    def verify(self, certificate: dict, intent_hash: str, sequence: int, now: int) -> bool:
        return False

class OwnerControlJournal:
    VERSION = 1
    ACTIONS = {"PAUSE", "RESUME", "EMERGENCY_STOP", "CLEAR_EMERGENCY_STOP"}

    def __init__(self, approval_verifier: ApprovalVerifier | None = None,
                 quorum_verifier: QuorumCertificateVerifier | None = None):
        self.approval_verifier = approval_verifier or DenyAllApprovalVerifier()
        self.quorum_verifier = quorum_verifier or DenyAllQuorumVerifier()
        self.events: list[dict] = []
        self.operations: dict[str, dict] = {}
        self.paused = False
        self.emergency_stopped = False

    @staticmethod
    def canonical(value: Any) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)

    @classmethod
    def digest(cls, value: Any) -> str:
        return hashlib.sha256(cls.canonical(value).encode("utf-8")).hexdigest()

    def append(self, action: str, actor: str, reason: str, operation_id: str,
               approval_receipt: dict, quorum_certificate: dict, now: int,
               health_ok: bool = True, quorum_available: bool = True) -> dict:
        if action not in self.ACTIONS:
            raise ControlError("Unknown control action")
        if not actor.startswith("owner:") or not actor.split(":", 1)[1].strip():
            raise ControlError("Control events require an Owner actor")
        if not reason.strip() or not operation_id.strip():
            raise ControlError("Reason and operation ID are required")
        intent = {"version": self.VERSION, "action": action, "actor": actor,
                  "reason": reason, "operation_id": operation_id, "at": now,
                  "health_ok": health_ok, "quorum_available": quorum_available}
        intent_hash = self.digest(intent)
        prior = self.operations.get(operation_id)
        if prior:
            if prior["intent_hash"] != intent_hash:
                raise ControlError("Operation ID reused with different control intent")
            return prior["event"]
        sequence = len(self.events) + 1
        if action in {"RESUME", "CLEAR_EMERGENCY_STOP"} and (not health_ok or not quorum_available):
            raise ControlError("Resume requires healthy runtime and quorum")
        if not self.approval_verifier.verify(approval_receipt, intent_hash, actor, now):
            raise ControlError("Owner approval receipt failed verification")
        local_emergency_stop = action == "EMERGENCY_STOP" and not quorum_available
        if not local_emergency_stop and (not quorum_available or not self.quorum_verifier.verify(
                quorum_certificate, intent_hash, sequence, now)):
            raise ControlError("Quorum certificate unavailable or invalid")
        if action == "RESUME" and self.emergency_stopped:
            raise ControlError("Emergency stop must be explicitly cleared before resume")
        if action == "CLEAR_EMERGENCY_STOP" and not self.emergency_stopped:
            raise ControlError("No emergency stop is active")
        if action == "PAUSE" and self.emergency_stopped:
            raise ControlError("Emergency stop is already active")
        event = {**intent, "sequence": sequence, "intent_hash": intent_hash,
                 "quorum_status": "PENDING_REPLICATION" if local_emergency_stop else "COMMITTED",
                 "approval_receipt": approval_receipt, "quorum_certificate": quorum_certificate,
                 "previous_hash": self.events[-1]["event_hash"] if self.events else "0" * 64}
        event["event_hash"] = self.digest(event)
        self.events.append(event)
        self.operations[operation_id] = {"intent_hash": intent_hash, "event": event}
        self._apply(action)
        return event

    def _apply(self, action: str) -> None:
        if action == "PAUSE":
            self.paused = True
        elif action == "RESUME":
            self.paused = False
        elif action == "EMERGENCY_STOP":
            self.emergency_stopped = True
            self.paused = True
        elif action == "CLEAR_EMERGENCY_STOP":
            self.emergency_stopped = False
            self.paused = True

    def export_json(self) -> str:
        return self.canonical({"version": self.VERSION, "events": self.events})

    @classmethod
    def restore_json(cls, raw: str, approval_verifier: ApprovalVerifier,
                     quorum_verifier: QuorumCertificateVerifier) -> "OwnerControlJournal":
        data = json.loads(raw)
        if data.get("version") != cls.VERSION or not isinstance(data.get("events"), list):
            raise ControlError("Unsupported or malformed control journal")
        restored = cls(approval_verifier, quorum_verifier)
        previous_hash = "0" * 64
        for index, event in enumerate(data["events"], 1):
            if event.get("sequence") != index or event.get("previous_hash") != previous_hash:
                raise ControlError("Control sequence or hash-chain gap")
            supplied_hash = event.get("event_hash")
            unsigned = {k: v for k, v in event.items() if k != "event_hash"}
            if supplied_hash != cls.digest(unsigned):
                raise ControlError("Control event hash mismatch")
            intent = {k: event[k] for k in ("version", "action", "actor", "reason", "operation_id",
                                            "at", "health_ok", "quorum_available")}
            intent_hash = cls.digest(intent)
            if event.get("intent_hash") != intent_hash:
                raise ControlError("Control intent hash mismatch")
            action, actor, now = event["action"], event["actor"], event["at"]
            if action not in cls.ACTIONS or not actor.startswith("owner:"):
                raise ControlError("Invalid replayed control action or actor")
            if action in {"RESUME", "CLEAR_EMERGENCY_STOP"} and (
                    event.get("health_ok") is not True or event.get("quorum_available") is not True):
                raise ControlError("Replayed resume lacks healthy runtime or quorum")
            if action == "RESUME" and restored.emergency_stopped:
                raise ControlError("Replayed resume bypasses emergency-stop latch")
            if action == "CLEAR_EMERGENCY_STOP" and not restored.emergency_stopped:
                raise ControlError("Replayed emergency-stop clear has no active latch")
            if action == "PAUSE" and restored.emergency_stopped:
                raise ControlError("Replayed pause conflicts with emergency-stop latch")
            if not approval_verifier.verify(event.get("approval_receipt"), intent_hash, actor, now):
                raise ControlError("Replayed Owner receipt failed verification")
            pending_local_stop = (action == "EMERGENCY_STOP" and
                                  event.get("quorum_status") == "PENDING_REPLICATION" and
                                  event.get("quorum_available") is False)
            expected_quorum_status = "PENDING_REPLICATION" if pending_local_stop else "COMMITTED"
            if event.get("quorum_status") != expected_quorum_status:
                raise ControlError("Invalid replayed quorum commit status")
            if not pending_local_stop and not quorum_verifier.verify(
                    event.get("quorum_certificate"), intent_hash, index, now):
                raise ControlError("Replayed quorum certificate failed verification")
            op = event["operation_id"]
            if op in restored.operations:
                raise ControlError("Duplicate control operation in journal")
            restored.events.append(event)
            restored.operations[op] = {"intent_hash": intent_hash, "event": event}
            restored._apply(action)
            previous_hash = supplied_hash
        return restored
