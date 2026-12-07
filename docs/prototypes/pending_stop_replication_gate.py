"""Fail-closed gate for locally recorded emergency stops awaiting quorum replication.

This is an isolated prototype adapter. It is not production storage, consensus,
Owner authentication, or a replacement for the shared three-layer journal.
"""
from __future__ import annotations

import hashlib
import json
import math
from typing import Any, Protocol

from innovation_engine_control_events import ControlError, OwnerControlJournal


class ReplicationReceiptVerifier(Protocol):
    def verify(self, certificate: dict, context: dict) -> bool: ...


class DenyAllReplicationReceiptVerifier:
    """Safe default: replication cannot be confirmed without a trusted verifier."""

    def verify(self, certificate: dict, context: dict) -> bool:
        return False


class PendingStopReplicationGate:
    VERSION = 1

    def __init__(
        self,
        journal: OwnerControlJournal,
        replication_verifier: ReplicationReceiptVerifier | None = None,
    ):
        self.journal = journal
        self.replication_verifier = replication_verifier or DenyAllReplicationReceiptVerifier()
        self.receipts: list[dict] = []
        self.operations: dict[str, dict] = {}

    @staticmethod
    def canonical(value: Any) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)

    @classmethod
    def digest(cls, value: Any) -> str:
        return hashlib.sha256(cls.canonical(value).encode("utf-8")).hexdigest()

    def _active_stop(self) -> dict | None:
        active = None
        for event in self.journal.events:
            if event.get("action") == "EMERGENCY_STOP":
                active = event
            elif event.get("action") == "CLEAR_EMERGENCY_STOP":
                active = None
        return active

    def _receipt_for(self, event_hash: str) -> dict | None:
        return next((r for r in self.receipts if r.get("pending_event_hash") == event_hash), None)

    @property
    def pending_stops(self) -> list[dict]:
        confirmed = {r["pending_event_hash"] for r in self.receipts}
        return [
            event for event in self.journal.events
            if event.get("action") == "EMERGENCY_STOP"
            and event.get("quorum_status") == "PENDING_REPLICATION"
            and event.get("event_hash") not in confirmed
        ]

    def replication_context(self, pending_sequence: int, operation_id: str, now: int) -> dict:
        if isinstance(pending_sequence, bool) or not isinstance(pending_sequence, int):
            raise ControlError("Pending stop sequence must be an integer")
        if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now):
            raise ControlError("Replication timestamp must be finite")
        if not isinstance(operation_id, str) or not operation_id.strip():
            raise ControlError("Replication operation ID is required")
        event = next(
            (e for e in self.journal.events if e.get("sequence") == pending_sequence),
            None,
        )
        if not event or event.get("action") != "EMERGENCY_STOP" or event.get("quorum_status") != "PENDING_REPLICATION":
            raise ControlError("No matching pending emergency-stop event")
        if event.get("event_hash") not in {e["event_hash"] for e in self.pending_stops}:
            raise ControlError("Emergency-stop event is already confirmed")
        if self.journal.events[-1]["event_hash"] != event["event_hash"]:
            raise ControlError("Control journal advanced before pending stop replication")
        return {
            "version": self.VERSION,
            "operation_id": operation_id,
            "pending_event_sequence": pending_sequence,
            "pending_event_hash": event["event_hash"],
            "control_chain_head_hash": self.journal.events[-1]["event_hash"],
            "receipt_sequence": len(self.receipts) + 1,
            "at": now,
        }

    def confirm_pending_stop_replication(
        self,
        pending_sequence: int,
        pending_event_hash: str,
        operation_id: str,
        certificate: dict,
        now: int,
    ) -> dict:
        if not isinstance(operation_id, str) or not operation_id.strip():
            raise ControlError("Replication operation ID is required")
        prior = self.operations.get(operation_id)
        if prior:
            receipt = prior["receipt"]
            if (
                receipt["pending_event_sequence"] == pending_sequence
                and receipt["pending_event_hash"] == pending_event_hash
                and receipt["at"] == now
                and receipt["certificate"] == certificate
            ):
                return receipt
            raise ControlError("Replication operation ID reused with different context")
        context = self.replication_context(pending_sequence, operation_id, now)
        if context["pending_event_hash"] != pending_event_hash:
            raise ControlError("Replication receipt does not identify the exact pending stop")
        context_hash = self.digest(context)
        if not self.replication_verifier.verify(certificate, context):
            raise ControlError("Emergency-stop replication receipt failed verification")
        receipt = {
            **context,
            "context_hash": context_hash,
            "certificate": certificate,
            "previous_receipt_hash": self.receipts[-1]["receipt_hash"] if self.receipts else "0" * 64,
        }
        receipt["receipt_hash"] = self.digest(receipt)
        self.receipts.append(receipt)
        self.operations[operation_id] = {"context_hash": context_hash, "receipt": receipt}
        return receipt

    def append_control(self, action: str, *args, **kwargs) -> dict:
        active_stop = self._active_stop()
        pending = self.pending_stops

        if pending:
            raise ControlError(
                "Pending emergency-stop replication must be quorum-confirmed before further control actions"
            )
        if active_stop and action != "CLEAR_EMERGENCY_STOP":
            raise ControlError("Emergency stop remains latched; only an authorized clear may proceed")
        if action == "EMERGENCY_STOP" and active_stop:
            raise ControlError("An emergency stop is already active")

        if action == "CLEAR_EMERGENCY_STOP" and active_stop:
            receipt = self._receipt_for(active_stop["event_hash"])
            if active_stop.get("quorum_status") == "PENDING_REPLICATION":
                if not receipt:
                    raise ControlError("Emergency-stop replication receipt is required before clear")
                if self.journal.events[-1]["event_hash"] != active_stop["event_hash"]:
                    raise ControlError("Control journal advanced before replicated emergency stop was cleared")
                certificate = kwargs.get("quorum_certificate")
                if certificate is None and len(args) > 4:
                    certificate = args[4]
                if not isinstance(certificate, dict):
                    raise ControlError("Clear certificate is not bound to the replication receipt")
                if (
                    certificate.get("pending_event_hash") != active_stop["event_hash"]
                    or certificate.get("replication_receipt_hash") != receipt["receipt_hash"]
                ):
                    raise ControlError("Clear certificate is not bound to the replicated emergency stop")

        return self.journal.append(action, *args, **kwargs)

    def export_json(self) -> str:
        return self.canonical({
            "version": self.VERSION,
            "control_journal": json.loads(self.journal.export_json()),
            "replication_receipts": self.receipts,
        })

    @classmethod
    def restore_json(
        cls,
        raw: str,
        approval_verifier,
        quorum_verifier,
        replication_verifier: ReplicationReceiptVerifier | None = None,
    ) -> "PendingStopReplicationGate":
        try:
            data = json.loads(raw)
        except (TypeError, ValueError) as exc:
            raise ControlError("Malformed replication-gate snapshot") from exc
        if (
            not isinstance(data, dict)
            or data.get("version") != cls.VERSION
            or not isinstance(data.get("control_journal"), dict)
            or not isinstance(data.get("replication_receipts"), list)
        ):
            raise ControlError("Unsupported or malformed replication-gate snapshot")

        journal = OwnerControlJournal.restore_json(
            json.dumps(data["control_journal"]),
            approval_verifier,
            quorum_verifier,
        )
        gate = cls(journal, replication_verifier)
        previous_hash = "0" * 64
        seen_operations = set()

        for index, receipt in enumerate(data["replication_receipts"], 1):
            if not isinstance(receipt, dict):
                raise ControlError("Malformed replication receipt")
            required = {
                "version", "operation_id", "pending_event_sequence", "pending_event_hash",
                "control_chain_head_hash", "receipt_sequence", "at", "context_hash",
                "certificate", "previous_receipt_hash", "receipt_hash",
            }
            if set(receipt) != required:
                raise ControlError("Replication receipt schema mismatch")
            if receipt["receipt_sequence"] != index or receipt["previous_receipt_hash"] != previous_hash:
                raise ControlError("Replication receipt sequence or hash-chain gap")
            operation_id = receipt["operation_id"]
            if not isinstance(operation_id, str) or not operation_id.strip() or operation_id in seen_operations:
                raise ControlError("Invalid or duplicate replication operation ID")
            if (
                isinstance(receipt["version"], bool)
                or receipt["version"] != cls.VERSION
                or isinstance(receipt["pending_event_sequence"], bool)
                or not isinstance(receipt["pending_event_sequence"], int)
                or isinstance(receipt["receipt_sequence"], bool)
                or not isinstance(receipt["receipt_sequence"], int)
                or isinstance(receipt["at"], bool)
                or not isinstance(receipt["at"], (int, float))
                or not math.isfinite(receipt["at"])
            ):
                raise ControlError("Replication receipt metadata is malformed")
            event = next(
                (e for e in journal.events if e.get("sequence") == receipt["pending_event_sequence"]),
                None,
            )
            if (
                isinstance(receipt["version"], bool)
                or receipt["version"] != cls.VERSION
                or isinstance(receipt["pending_event_sequence"], bool)
                or not isinstance(receipt["pending_event_sequence"], int)
                or isinstance(receipt["receipt_sequence"], bool)
                or not isinstance(receipt["receipt_sequence"], int)
                or isinstance(receipt["at"], bool)
                or not isinstance(receipt["at"], (int, float))
                or not math.isfinite(receipt["at"])
                or not isinstance(receipt["pending_event_hash"], str)
                or len(receipt["pending_event_hash"]) != 64
                or not isinstance(receipt["control_chain_head_hash"], str)
                or len(receipt["control_chain_head_hash"]) != 64
                or not isinstance(receipt["context_hash"], str)
                or len(receipt["context_hash"]) != 64
                or not isinstance(receipt["previous_receipt_hash"], str)
                or len(receipt["previous_receipt_hash"]) != 64
                or not isinstance(receipt["receipt_hash"], str)
                or len(receipt["receipt_hash"]) != 64
                or not isinstance(receipt["certificate"], dict)
                or not event
                or event.get("action") != "EMERGENCY_STOP"
                or event.get("quorum_status") != "PENDING_REPLICATION"
                or event.get("event_hash") != receipt["pending_event_hash"]
                or receipt["control_chain_head_hash"] != event["event_hash"]
                or receipt["at"] < event.get("at", 0)
            ):
                raise ControlError("Replication receipt does not match a pending stop and exact chain head")
            context = {
                key: receipt[key] for key in (
                    "version", "operation_id", "pending_event_sequence", "pending_event_hash",
                    "control_chain_head_hash", "receipt_sequence", "at",
                )
            }
            if receipt["context_hash"] != cls.digest(context):
                raise ControlError("Replication receipt context hash mismatch")
            unsigned = {k: v for k, v in receipt.items() if k != "receipt_hash"}
            if receipt["receipt_hash"] != cls.digest(unsigned):
                raise ControlError("Replication receipt hash mismatch")
            if not gate.replication_verifier.verify(receipt["certificate"], context):
                raise ControlError("Replayed replication receipt failed verification")
            if any(r["pending_event_hash"] == event["event_hash"] for r in gate.receipts):
                raise ControlError("Duplicate replication receipt for pending stop")
            gate.receipts.append(receipt)
            gate.operations[operation_id] = {"context_hash": receipt["context_hash"], "receipt": receipt}
            seen_operations.add(operation_id)
            previous_hash = receipt["receipt_hash"]

        active_stop = None
        for event in journal.events:
            action = event.get("action")
            if action == "EMERGENCY_STOP":
                if active_stop:
                    raise ControlError("Replayed emergency stop was duplicated before the prior stop cleared")
                active_stop = event
            elif active_stop and action != "CLEAR_EMERGENCY_STOP":
                raise ControlError("Replayed control action bypasses the active emergency-stop latch")
            elif action == "CLEAR_EMERGENCY_STOP":
                if active_stop and active_stop.get("quorum_status") == "PENDING_REPLICATION":
                    receipt = gate._receipt_for(active_stop["event_hash"])
                    certificate = event.get("quorum_certificate")
                    if (
                        not receipt
                        or receipt["at"] > event.get("at", 0)
                        or event.get("previous_hash") != active_stop["event_hash"]
                        or receipt["control_chain_head_hash"] != active_stop["event_hash"]
                        or not isinstance(certificate, dict)
                        or certificate.get("pending_event_hash") != active_stop["event_hash"]
                        or certificate.get("replication_receipt_hash") != receipt["receipt_hash"]
                    ):
                        raise ControlError("Replayed clear bypasses pending emergency-stop replication")
                active_stop = None

        return gate
