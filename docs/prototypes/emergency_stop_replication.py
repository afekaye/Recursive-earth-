"""Append-only evidence ledger for quorum replication of a local emergency stop.

This is an isolated verifier model. It does not contact peers or claim replication
unless an injected quorum verifier accepts a certificate bound to the exact stop.
"""
from __future__ import annotations
import hashlib
from typing import Protocol

from bounded_validation import bounded_json_dumps, bounded_json_loads


class ReplicationEvidenceError(ValueError):
    pass


class ReplicationCertificateVerifier(Protocol):
    def verify(self, certificate: dict, intent_hash: str, sequence: int, now: int) -> bool: ...


class DenyAllReplicationVerifier:
    def verify(self, certificate: dict, intent_hash: str, sequence: int, now: int) -> bool:
        return False


class EmergencyStopReplicationLedger:
    VERSION = 1
    MAX_BYTES = 2 * 1024 * 1024
    MAX_RECORDS = 4096

    def __init__(self, verifier: ReplicationCertificateVerifier | None = None):
        self.verifier = verifier or DenyAllReplicationVerifier()
        self.records = []
        self.by_stop_hash = {}

    @staticmethod
    def canonical(value):
        return bounded_json_dumps(value, max_bytes=256 * 1024)

    @classmethod
    def digest(cls, value):
        return hashlib.sha256(cls.canonical(value).encode("utf-8")).hexdigest()

    def record_replication(self, stop_event: dict, certificate: dict, replicated_at: int):
        if not isinstance(stop_event, dict):
            raise ReplicationEvidenceError("Emergency-stop event must be an object")
        if (stop_event.get("action") != "EMERGENCY_STOP"
                or stop_event.get("quorum_status") != "PENDING_REPLICATION"
                or stop_event.get("quorum_available") is not False):
            raise ReplicationEvidenceError("Only a locally latched pending emergency stop can be replicated")
        operation_id = stop_event.get("operation_id")
        event_hash = stop_event.get("event_hash")
        sequence = stop_event.get("sequence")
        stopped_at = stop_event.get("at")
        if (not isinstance(operation_id, str) or not operation_id or len(operation_id) > 128
                or not isinstance(event_hash, str) or len(event_hash) != 64
                or any(ch not in "0123456789abcdef" for ch in event_hash)
                or isinstance(sequence, bool) or not isinstance(sequence, int) or sequence <= 0
                or isinstance(stopped_at, bool) or not isinstance(stopped_at, int)
                or isinstance(replicated_at, bool) or not isinstance(replicated_at, int)
                or replicated_at < stopped_at):
            raise ReplicationEvidenceError("Emergency-stop replication identity or time is invalid")
        try:
            bounded_json_dumps(certificate, max_bytes=64 * 1024)
        except ValueError as exc:
            raise ReplicationEvidenceError("Replication certificate size or validity limit exceeded") from exc
        unsigned_event = {key: value for key, value in stop_event.items() if key != "event_hash"}
        if self.digest(unsigned_event) != event_hash:
            raise ReplicationEvidenceError("Emergency-stop event hash does not match its immutable content")
        existing = self.by_stop_hash.get(event_hash)
        if existing:
            if existing["stop_operation_id"] != operation_id:
                raise ReplicationEvidenceError("Stop event hash is already bound to another operation")
            return existing
        if len(self.records) >= self.MAX_RECORDS:
            raise ReplicationEvidenceError("Replication evidence record-count limit exceeded")
        if self.records and sequence <= self.records[-1]["stop_sequence"]:
            raise ReplicationEvidenceError("Emergency-stop replication sequence must increase monotonically")
        intent = {"version": self.VERSION, "stop_operation_id": operation_id,
                  "stop_sequence": sequence, "stop_event_hash": event_hash,
                  "replicated_at": replicated_at}
        intent_hash = self.digest(intent)
        if not self.verifier.verify(certificate, intent_hash, sequence, replicated_at):
            raise ReplicationEvidenceError("Independent quorum replication certificate failed verification")
        record = {**intent, "intent_hash": intent_hash, "certificate": certificate,
                  "previous_hash": self.records[-1]["record_hash"] if self.records else "0" * 64}
        record["record_hash"] = self.digest(record)
        bounded_json_dumps(record, max_bytes=128 * 1024)
        self.records.append(record)
        self.by_stop_hash[event_hash] = record
        return record

    def is_replicated(self, stop_event_hash: str) -> bool:
        return stop_event_hash in self.by_stop_hash

    def export_json(self):
        return bounded_json_dumps({"version": self.VERSION, "records": self.records},
                                  max_bytes=self.MAX_BYTES)

    @classmethod
    def restore_json(cls, raw: str, verifier: ReplicationCertificateVerifier):
        data = bounded_json_loads(raw, max_bytes=cls.MAX_BYTES, max_depth=24, max_items=50_000)
        if (not isinstance(data, dict) or set(data) != {"version", "records"}
                or isinstance(data.get("version"), bool) or not isinstance(data.get("version"), int)
                or data["version"] != cls.VERSION or not isinstance(data["records"], list)
                or len(data["records"]) > cls.MAX_RECORDS):
            raise ReplicationEvidenceError("Replication evidence schema or count is invalid")
        ledger = cls(verifier)
        previous_hash = "0" * 64
        previous_sequence = 0
        fields = {"version", "stop_operation_id", "stop_sequence", "stop_event_hash",
                  "replicated_at", "intent_hash", "certificate", "previous_hash", "record_hash"}
        for index, record in enumerate(data["records"], 1):
            if not isinstance(record, dict) or set(record) != fields:
                raise ReplicationEvidenceError("Replication receipt schema mismatch")
            try:
                bounded_json_dumps(record, max_bytes=128 * 1024)
                bounded_json_dumps(record["certificate"], max_bytes=64 * 1024)
            except ValueError as exc:
                raise ReplicationEvidenceError("Replication receipt or certificate exceeds its byte budget") from exc
            if (isinstance(record["version"], bool) or not isinstance(record["version"], int)
                    or record["version"] != cls.VERSION
                    or isinstance(record["stop_sequence"], bool)
                    or not isinstance(record["stop_sequence"], int)
                    or record["stop_sequence"] <= previous_sequence
                    or isinstance(record["replicated_at"], bool)
                    or not isinstance(record["replicated_at"], int)
                    or record["previous_hash"] != previous_hash):
                raise ReplicationEvidenceError("Replication receipt sequence or identity is invalid")
            intent = {k: record[k] for k in ("version", "stop_operation_id", "stop_sequence",
                                               "stop_event_hash", "replicated_at")}
            if record["intent_hash"] != cls.digest(intent):
                raise ReplicationEvidenceError("Replication receipt intent hash mismatch")
            unsigned = {k: v for k, v in record.items() if k != "record_hash"}
            if record["record_hash"] != cls.digest(unsigned):
                raise ReplicationEvidenceError("Replication receipt hash mismatch")
            if record["stop_event_hash"] in ledger.by_stop_hash:
                raise ReplicationEvidenceError("Duplicate replicated stop event")
            if not verifier.verify(record["certificate"], record["intent_hash"],
                                   record["stop_sequence"], record["replicated_at"]):
                raise ReplicationEvidenceError("Replayed replication certificate failed verification")
            ledger.records.append(record)
            ledger.by_stop_hash[record["stop_event_hash"]] = record
            previous_hash = record["record_hash"]
            previous_sequence = record["stop_sequence"]
        return ledger
