"""Isolated append-only lease-history validator; not production consensus/authentication."""
from __future__ import annotations
import copy
import hashlib
import json
import math
from typing import Protocol, Any


class LeaseHistoryError(ValueError):
    pass


class LeaseCertificateVerifier(Protocol):
    def verify(self, certificate: dict, intent_hash: str) -> bool: ...


class DenyAllLeaseCertificateVerifier:
    def verify(self, certificate: dict, intent_hash: str) -> bool:
        return False


def _is_finite_number(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and (not isinstance(value, float) or math.isfinite(value)))


class LeaseHistoryLedger:
    VERSION = 1

    def __init__(self, members, quorum, verifier: LeaseCertificateVerifier | None = None):
        if (not isinstance(members, (list, tuple)) or not members
                or any(not isinstance(x, str) or not x for x in members)
                or len(set(members)) != len(members)):
            raise LeaseHistoryError("Invalid voter membership")
        if isinstance(quorum, bool) or not isinstance(quorum, int) or not 1 <= quorum <= len(members):
            raise LeaseHistoryError("Invalid quorum")
        self.members = tuple(members)
        self.quorum = quorum
        self.verifier = verifier or DenyAllLeaseCertificateVerifier()
        self.records = []
        self.current = {}

    @staticmethod
    def canonical(value: Any) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)

    @classmethod
    def digest(cls, value: Any) -> str:
        return hashlib.sha256(cls.canonical(value).encode("utf-8")).hexdigest()

    def grant(self, task_id, holder, epoch, issued_at, expires_at,
              certificate_id, acknowledgements, certificate):
        if not isinstance(task_id, str) or not task_id or len(task_id) > 128:
            raise LeaseHistoryError("Invalid task ID")
        if not isinstance(holder, str) or holder not in self.members:
            raise LeaseHistoryError("Unknown lease holder")
        if isinstance(epoch, bool) or not isinstance(epoch, int) or epoch <= 0:
            raise LeaseHistoryError("Invalid fencing epoch")
        if (not _is_finite_number(issued_at) or not _is_finite_number(expires_at)
                or expires_at <= issued_at):
            raise LeaseHistoryError("Invalid lease time range")
        if not isinstance(certificate_id, str) or not certificate_id or len(certificate_id) > 128:
            raise LeaseHistoryError("Invalid lease certificate ID")
        if (not isinstance(acknowledgements, list)
                or any(not isinstance(x, str) for x in acknowledgements)
                or len(set(acknowledgements)) != len(acknowledgements)
                or any(x not in self.members for x in acknowledgements)
                or len(acknowledgements) < self.quorum or holder not in acknowledgements):
            raise LeaseHistoryError("Invalid lease quorum acknowledgements")
        prior = self.current.get(task_id)
        if prior and epoch <= prior["epoch"]:
            raise LeaseHistoryError("Fencing epoch must strictly increase")
        intent = {"version": self.VERSION, "task_id": task_id, "holder": holder,
                  "epoch": epoch, "issued_at": issued_at, "expires_at": expires_at,
                  "certificate_id": certificate_id, "acknowledgements": list(acknowledgements)}
        intent_hash = self.digest(intent)
        if not self.verifier.verify(certificate, intent_hash):
            raise LeaseHistoryError("Lease quorum certificate failed verification")
        record = {**intent, "sequence": len(self.records) + 1,
                  "intent_hash": intent_hash, "certificate": copy.deepcopy(certificate),
                  "previous_hash": self.records[-1]["record_hash"] if self.records else "0" * 64}
        record["record_hash"] = self.digest(record)
        stored = copy.deepcopy(record)
        self.records.append(stored)
        self.current[task_id] = stored
        return copy.deepcopy(stored)

    def validate_event_lease(self, event):
        if not isinstance(event, dict):
            raise LeaseHistoryError("Event must be an object")
        task_id, layer, epoch, at = (event.get("task_id"), event.get("layer"),
                                     event.get("epoch"), event.get("at"))
        if (not isinstance(task_id, str) or not isinstance(layer, str)
                or isinstance(epoch, bool) or not isinstance(epoch, int)
                or not _is_finite_number(at)):
            raise LeaseHistoryError("Invalid event lease reference")
        matches = [r for r in self.records if r["task_id"] == task_id and
                   r["holder"] == layer and r["epoch"] == epoch]
        if len(matches) != 1:
            raise LeaseHistoryError("Event does not reference exactly one granted lease")
        lease = matches[0]
        if at < lease["issued_at"] or at >= lease["expires_at"]:
            raise LeaseHistoryError("Event occurred outside lease validity")
        later = [r for r in self.records if r["task_id"] == task_id and r["sequence"] > lease["sequence"]]
        if later and at >= min(r["issued_at"] for r in later):
            raise LeaseHistoryError("Event used a lease after fencing rotation")
        return lease

    def export_json(self):
        return self.canonical({"version": self.VERSION, "members": self.members,
                               "quorum": self.quorum, "records": self.records})

    @classmethod
    def restore_json(cls, raw, verifier: LeaseCertificateVerifier):
        try:
            data = json.loads(raw)
        except (TypeError, json.JSONDecodeError, RecursionError) as exc:
            raise LeaseHistoryError("Malformed lease history JSON") from exc
        if not isinstance(data, dict) or set(data) != {"version", "members", "quorum", "records"}:
            raise LeaseHistoryError("Lease history schema mismatch")
        if (isinstance(data["version"], bool) or data["version"] != cls.VERSION
                or not isinstance(data["records"], list)):
            raise LeaseHistoryError("Unsupported lease history version or records")
        ledger = cls(data["members"], data["quorum"], verifier)
        previous_hash = "0" * 64
        expected_fields = {"version", "task_id", "holder", "epoch", "issued_at", "expires_at",
                           "certificate_id", "acknowledgements", "sequence", "intent_hash",
                           "certificate", "previous_hash", "record_hash"}
        for index, record in enumerate(data["records"], 1):
            if not isinstance(record, dict) or set(record) != expected_fields:
                raise LeaseHistoryError("Lease record schema mismatch")
            unsigned = {k: v for k, v in record.items() if k != "record_hash"}
            if (isinstance(record["version"], bool) or record["version"] != cls.VERSION
                    or record["sequence"] != index or isinstance(record["sequence"], bool)
                    or record["previous_hash"] != previous_hash
                    or record["record_hash"] != cls.digest(unsigned)):
                raise LeaseHistoryError("Lease history sequence or hash-chain mismatch")
            intent = {k: record[k] for k in ("version", "task_id", "holder", "epoch", "issued_at",
                                             "expires_at", "certificate_id", "acknowledgements")}
            if record["intent_hash"] != cls.digest(intent):
                raise LeaseHistoryError("Lease grant intent hash mismatch")
            recreated = ledger.grant(record["task_id"], record["holder"], record["epoch"],
                                     record["issued_at"], record["expires_at"], record["certificate_id"],
                                     record["acknowledgements"], record["certificate"])
            if recreated != record:
                raise LeaseHistoryError("Lease grant replay mismatch")
            previous_hash = record["record_hash"]
        return ledger
