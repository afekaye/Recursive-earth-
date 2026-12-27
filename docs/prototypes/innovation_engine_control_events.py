"""Isolated append-only Owner control-event model; not production authentication or storage."""
from __future__ import annotations
import hashlib
import json
import math
from typing import Protocol, Any

MAX_CONTROL_JOURNAL_BYTES = 1_048_576
MAX_CONTROL_EVENTS = 10_000
MAX_CONTROL_DEPTH = 32
MAX_CONTROL_NODES = 50_000
MAX_CONTROL_STRING_BYTES = 16_384
MAX_CONTROL_INTEGER = (1 << 53) - 1
CONTROL_EVENT_FIELDS = {
    "version", "action", "actor", "reason", "operation_id", "at",
    "health_ok", "quorum_available", "sequence", "intent_hash",
    "quorum_status", "approval_receipt", "quorum_certificate",
    "previous_hash", "event_hash",
}

def _reject_non_finite(value):
    raise ControlError(f"Non-finite JSON constant is forbidden: {value}")

def _reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ControlError(f"Duplicate JSON object key: {key}")
        result[key] = value
    return result

def _validate_control_tree(value):
    nodes = 0
    stack = [(value, 0)]
    while stack:
        item, depth = stack.pop()
        nodes += 1
        if nodes > MAX_CONTROL_NODES or depth > MAX_CONTROL_DEPTH:
            raise ControlError("Control journal depth or node limit exceeded")
        if item is None or isinstance(item, bool):
            continue
        if isinstance(item, str):
            if len(item.encode("utf-8", "strict")) > MAX_CONTROL_STRING_BYTES:
                raise ControlError("Control journal string exceeds limit")
        elif isinstance(item, int):
            if abs(item) > MAX_CONTROL_INTEGER:
                raise ControlError("Control journal integer exceeds safe range")
        elif isinstance(item, float):
            if not math.isfinite(item):
                raise ControlError("Control journal contains non-finite number")
        elif isinstance(item, list):
            stack.extend((child, depth + 1) for child in item)
        elif isinstance(item, dict):
            for key, child in item.items():
                if not isinstance(key, str):
                    raise ControlError("Control journal object key must be text")
                if len(key.encode("utf-8", "strict")) > 1024:
                    raise ControlError("Control journal object key exceeds limit")
                stack.append((child, depth + 1))
        else:
            raise ControlError(f"Unsupported control journal value type: {type(item).__name__}")

def _strict_control_json(raw):
    if not isinstance(raw, (str, bytes)):
        raise ControlError("Control journal input must be text or bytes")
    try:
        encoded = raw.encode("utf-8", "strict") if isinstance(raw, str) else raw
        if len(encoded) > MAX_CONTROL_JOURNAL_BYTES:
            raise ControlError("Control journal exceeds byte limit")
        value = json.loads(
            encoded.decode("utf-8", "strict"),
            object_pairs_hook=_reject_duplicate_keys,
            parse_constant=_reject_non_finite,
        )
    except ControlError:
        raise
    except (UnicodeError, json.JSONDecodeError, RecursionError, ValueError) as exc:
        raise ControlError("Control journal is not strict valid JSON") from exc
    _validate_control_tree(value)
    return value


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
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False)

    @classmethod
    def digest(cls, value: Any) -> str:
        return hashlib.sha256(cls.canonical(value).encode("utf-8")).hexdigest()

    def append(self, action: str, actor: str, reason: str, operation_id: str,
               approval_receipt: dict, quorum_certificate: dict, now: int,
               health_ok: bool = True, quorum_available: bool = True) -> dict:
        if not isinstance(action, str) or action not in self.ACTIONS:
            raise ControlError("Unknown control action")
        if not isinstance(actor, str) or not actor.startswith("owner:") or not actor.split(":", 1)[1].strip():
            raise ControlError("Control events require an Owner actor")
        if not isinstance(reason, str) or not reason.strip() or not isinstance(operation_id, str) or not operation_id.strip():
            raise ControlError("Reason and operation ID are required")
        if len(reason.encode("utf-8")) > 2048 or len(actor.encode("utf-8")) > 256 or len(operation_id.encode("utf-8")) > 256:
            raise ControlError("Control identity or reason exceeds policy")
        if isinstance(now, bool) or not isinstance(now, int) or now < 0 or now > MAX_CONTROL_INTEGER:
            raise ControlError("Control timestamp must be a non-negative safe integer")
        if not isinstance(health_ok, bool) or not isinstance(quorum_available, bool):
            raise ControlError("Control health and quorum flags must be booleans")
        if not isinstance(approval_receipt, dict) or not isinstance(quorum_certificate, dict):
            raise ControlError("Owner receipt and quorum certificate must be objects")
        _validate_control_tree(approval_receipt)
        _validate_control_tree(quorum_certificate)
        intent = {"version": self.VERSION, "action": action, "actor": actor,
                  "reason": reason, "operation_id": operation_id, "at": now,
                  "health_ok": health_ok, "quorum_available": quorum_available}
        intent_hash = self.digest(intent)
        prior = self.operations.get(operation_id)
        if prior:
            if prior["intent_hash"] != intent_hash:
                raise ControlError("Operation ID reused with different control intent")
            return prior["event"]
        if len(self.events) >= MAX_CONTROL_EVENTS:
            raise ControlError("Control journal event limit exceeded")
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
        data = _strict_control_json(raw)
        if not isinstance(data, dict) or set(data) != {"version", "events"}:
            raise ControlError("Control journal root schema mismatch")
        if isinstance(data["version"], bool) or not isinstance(data["version"], int) or data["version"] != cls.VERSION:
            raise ControlError("Unsupported control journal version")
        if not isinstance(data["events"], list) or len(data["events"]) > MAX_CONTROL_EVENTS:
            raise ControlError("Control journal event collection exceeds policy")
        restored = cls(approval_verifier, quorum_verifier)
        previous_hash = "0" * 64
        for index, event in enumerate(data["events"], 1):
            if not isinstance(event, dict) or set(event) != CONTROL_EVENT_FIELDS:
                raise ControlError("Control event schema mismatch")
            if isinstance(event["version"], bool) or not isinstance(event["version"], int) or event["version"] != cls.VERSION:
                raise ControlError("Control event version is invalid")
            if isinstance(event["sequence"], bool) or not isinstance(event["sequence"], int) or event["sequence"] != index:
                raise ControlError("Control sequence or hash-chain gap")
            if isinstance(event["at"], bool) or not isinstance(event["at"], int) or event["at"] < 0 or event["at"] > MAX_CONTROL_INTEGER:
                raise ControlError("Control event timestamp is invalid")
            if not isinstance(event["health_ok"], bool) or not isinstance(event["quorum_available"], bool):
                raise ControlError("Control event health/quorum flags are invalid")
            for field, limit in (("action", 64), ("actor", 256), ("reason", 2048), ("operation_id", 256)):
                value = event[field]
                if not isinstance(value, str) or not value or len(value.encode("utf-8")) > limit:
                    raise ControlError(f"Control event {field} is invalid")
            if not isinstance(event["approval_receipt"], dict) or not isinstance(event["quorum_certificate"], dict):
                raise ControlError("Control event receipt/certificate must be objects")
            for field in ("intent_hash", "previous_hash", "event_hash"):
                value = event[field]
                if not isinstance(value, str) or len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
                    raise ControlError(f"Control event {field} is invalid")
            if event["previous_hash"] != previous_hash:
                raise ControlError("Control sequence or hash-chain gap")
            supplied_hash = event["event_hash"]
            unsigned = {k: v for k, v in event.items() if k != "event_hash"}
            if supplied_hash != cls.digest(unsigned):
                raise ControlError("Control event hash mismatch")
            intent = {k: event[k] for k in ("version", "action", "actor", "reason", "operation_id",
                                            "at", "health_ok", "quorum_available")}
            intent_hash = cls.digest(intent)
            if event["intent_hash"] != intent_hash:
                raise ControlError("Control intent hash mismatch")
            action, actor, now = event["action"], event["actor"], event["at"]
            if action not in cls.ACTIONS or not actor.startswith("owner:") or not actor.split(":", 1)[1].strip():
                raise ControlError("Invalid replayed control action or actor")
            if action in {"RESUME", "CLEAR_EMERGENCY_STOP"} and (
                    event["health_ok"] is not True or event["quorum_available"] is not True):
                raise ControlError("Replayed resume lacks healthy runtime or quorum")
            if action == "RESUME" and restored.emergency_stopped:
                raise ControlError("Replayed resume bypasses emergency-stop latch")
            if action == "CLEAR_EMERGENCY_STOP" and not restored.emergency_stopped:
                raise ControlError("Replayed emergency-stop clear has no active latch")
            if action == "PAUSE" and restored.emergency_stopped:
                raise ControlError("Replayed pause conflicts with emergency-stop latch")
            if not approval_verifier.verify(event["approval_receipt"], intent_hash, actor, now):
                raise ControlError("Replayed Owner receipt failed verification")
            pending_local_stop = (action == "EMERGENCY_STOP" and
                                  event["quorum_status"] == "PENDING_REPLICATION" and
                                  event["quorum_available"] is False)
            expected_quorum_status = "PENDING_REPLICATION" if pending_local_stop else "COMMITTED"
            if event["quorum_status"] != expected_quorum_status:
                raise ControlError("Invalid replayed quorum commit status")
            if not pending_local_stop and not quorum_verifier.verify(
                    event["quorum_certificate"], intent_hash, index, now):
                raise ControlError("Replayed quorum certificate failed verification")
            op = event["operation_id"]
            if op in restored.operations:
                raise ControlError("Duplicate control operation in journal")
            restored.events.append(event)
            restored.operations[op] = {"intent_hash": intent_hash, "event": event}
            restored._apply(action)
            previous_hash = supplied_hash
        return restored
