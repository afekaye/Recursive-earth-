"""Crash-durable emergency-stop peer outbox with authenticated acknowledgements.

This is a transport-neutral reference implementation. The caller must supply a
real peer transport and per-peer HMAC keyring; no peer is assumed replicated
until a verified acknowledgement is fsynced to the journal.
"""
from __future__ import annotations

import base64
import fcntl
import hashlib
import hmac
import json
import os
import stat
import time
from typing import Protocol

from bounded_validation import bounded_json_dumps, bounded_json_loads


class DurableReplicationError(ValueError):
    pass


class EmergencyStopPeerTransport(Protocol):
    def send(self, peer_id: str, intent: dict) -> dict: ...


class HmacPeerAcknowledgementVerifier:
    """Verify per-peer signed acknowledgements; old key IDs remain valid in rotation."""

    def __init__(self, keyring: dict[str, dict[str, bytes]]):
        if not isinstance(keyring, dict) or not keyring or len(keyring) > 32:
            raise DurableReplicationError("Invalid peer acknowledgement keyring")
        self.keyring = {}
        for peer_id, keys in keyring.items():
            if not isinstance(peer_id, str) or not peer_id or len(peer_id) > 128:
                raise DurableReplicationError("Invalid peer identity")
            if not isinstance(keys, dict) or not keys or len(keys) > 8:
                raise DurableReplicationError("Invalid peer key set")
            normalized = {}
            for key_id, key in keys.items():
                if (not isinstance(key_id, str) or not key_id or len(key_id) > 128
                        or not isinstance(key, bytes) or len(key) < 32):
                    raise DurableReplicationError("Invalid peer acknowledgement key")
                normalized[key_id] = key
            self.keyring[peer_id] = normalized

    @staticmethod
    def signing_bytes(ack: dict) -> bytes:
        unsigned = {k: v for k, v in ack.items() if k != "signature"}
        return bounded_json_dumps(unsigned, max_bytes=16 * 1024).encode("utf-8")

    def verify(self, peer_id: str, intent: dict, ack: dict, now: int) -> bool:
        if not isinstance(ack, dict) or set(ack) != {
            "peer_id", "intent_hash", "sequence", "acknowledged_at", "key_id", "signature"
        }:
            return False
        if (ack.get("peer_id") != peer_id or ack.get("intent_hash") != intent.get("intent_hash")
                or ack.get("sequence") != intent.get("stop_sequence")
                or isinstance(ack.get("sequence"), bool)
                or not isinstance(ack.get("acknowledged_at"), int)
                or isinstance(ack.get("acknowledged_at"), bool)
                or ack["acknowledged_at"] > now
                or not isinstance(ack.get("key_id"), str)
                or not isinstance(ack.get("signature"), str)):
            return False
        key = self.keyring.get(peer_id, {}).get(ack["key_id"])
        if key is None:
            return False
        try:
            supplied = base64.b64decode(ack["signature"], validate=True)
            expected = hmac.new(key, self.signing_bytes(ack), hashlib.sha256).digest()
        except (ValueError, TypeError):
            return False
        return len(supplied) == len(expected) and hmac.compare_digest(supplied, expected)


class DurableEmergencyStopPeerOutbox:
    VERSION = 1
    MAX_BYTES = 16 * 1024 * 1024
    MAX_RECORDS = 10_000
    MAX_PEERS = 32
    MAX_ERROR = 256

    def __init__(self, journal_path: str, verifier: HmacPeerAcknowledgementVerifier,
                 retry_base_seconds: int = 2, retry_max_seconds: int = 300):
        if (not isinstance(journal_path, str) or not os.path.isabs(journal_path)
                or not isinstance(retry_base_seconds, int) or retry_base_seconds < 1
                or not isinstance(retry_max_seconds, int) or retry_max_seconds < retry_base_seconds):
            raise DurableReplicationError("Invalid durable peer outbox configuration")
        self.journal_path = journal_path
        self.verifier = verifier
        self.retry_base_seconds = retry_base_seconds
        self.retry_max_seconds = retry_max_seconds
        self.parent = os.path.dirname(journal_path)
        self.name = os.path.basename(journal_path)
        if not self.name or self.name in (".", "..") or "/" in self.name:
            raise DurableReplicationError("Unsafe peer outbox journal name")
        self._assert_private_parent()

    def _assert_private_parent(self):
        flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
        try:
            fd = os.open(self.parent, flags)
        except OSError as exc:
            raise DurableReplicationError("Peer outbox parent must be an existing no-follow directory") from exc
        try:
            st = os.fstat(fd)
            if not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
                raise DurableReplicationError("Peer outbox parent must be service-private")
        finally:
            os.close(fd)

    def _open_locked(self):
        dflags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
        dir_fd = os.open(self.parent, dflags)
        try:
            flags = os.O_RDWR | os.O_APPEND | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(self.name, flags, 0o600, dir_fd=dir_fd)
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_mode & 0o077:
                os.close(fd)
                raise DurableReplicationError("Peer outbox journal is not a private regular file")
            fcntl.flock(fd, fcntl.LOCK_EX)
            return dir_fd, fd
        except Exception:
            os.close(dir_fd)
            raise

    @staticmethod
    def _canonical(value) -> bytes:
        return bounded_json_dumps(value, max_bytes=256 * 1024).encode("utf-8")

    @classmethod
    def _digest(cls, value) -> str:
        return hashlib.sha256(cls._canonical(value)).hexdigest()

    def _read(self, fd):
        st = os.fstat(fd)
        if st.st_size > self.MAX_BYTES:
            raise DurableReplicationError("Peer outbox journal byte limit exceeded")
        os.lseek(fd, 0, os.SEEK_SET)
        chunks = []
        total = 0
        while True:
            chunk = os.read(fd, min(64 * 1024, self.MAX_BYTES + 1 - total))
            if not chunk:
                break
            total += len(chunk)
            if total > self.MAX_BYTES:
                raise DurableReplicationError("Peer outbox journal byte limit exceeded")
            chunks.append(chunk)
        raw = b"".join(chunks)
        if raw and not raw.endswith(b"\n"):
            raise DurableReplicationError("Peer outbox journal has an incomplete final record")
        records = []
        previous_hash = "0" * 64
        for index, line in enumerate(raw.splitlines(), 1):
            try:
                record = bounded_json_loads(line.decode("utf-8"), max_bytes=256 * 1024,
                                            max_depth=20, max_items=10_000)
            except (UnicodeDecodeError, ValueError) as exc:
                raise DurableReplicationError("Peer outbox journal record is malformed") from exc
            fields = {"version", "sequence", "kind", "stop_operation_id", "stop_sequence",
                      "stop_event_hash", "peer_id", "intent", "intent_hash", "at",
                      "attempt", "next_attempt_at", "acknowledgement", "error",
                      "previous_hash", "record_hash"}
            if not isinstance(record, dict) or set(record) != fields:
                raise DurableReplicationError("Peer outbox journal record schema mismatch")
            unsigned = {k: v for k, v in record.items() if k != "record_hash"}
            if (record["version"] != self.VERSION or isinstance(record["version"], bool)
                    or record["sequence"] != index or isinstance(record["sequence"], bool)
                    or record["previous_hash"] != previous_hash
                    or record["record_hash"] != self._digest(unsigned)):
                raise DurableReplicationError("Peer outbox journal sequence or hash chain mismatch")
            records.append(record)
            previous_hash = record["record_hash"]
            if len(records) > self.MAX_RECORDS:
                raise DurableReplicationError("Peer outbox journal record-count limit exceeded")
        return records

    def _state(self, records):
        state = {}
        for record in records:
            key = (record["stop_event_hash"], record["peer_id"])
            if record["kind"] == "ENQUEUE":
                if key in state or not isinstance(record["intent"], dict):
                    raise DurableReplicationError("Duplicate or malformed peer outbox intent")
                intent = record["intent"]
                peer_set = intent.get("peer_set")
                quorum = intent.get("quorum")
                if (record["intent_hash"] != self._digest({k: v for k, v in intent.items() if k != "intent_hash"})
                        or record["intent_hash"] != intent.get("intent_hash")
                        or intent.get("peer_id") != record["peer_id"]
                        or intent.get("stop_event_hash") != record["stop_event_hash"]
                        or intent.get("stop_operation_id") != record["stop_operation_id"]
                        or intent.get("stop_sequence") != record["stop_sequence"]
                        or not isinstance(peer_set, list) or not peer_set
                        or len(peer_set) > self.MAX_PEERS or len(set(peer_set)) != len(peer_set)
                        or record["peer_id"] not in peer_set
                        or isinstance(quorum, bool) or not isinstance(quorum, int)
                        or not 1 <= quorum <= len(peer_set)):
                    raise DurableReplicationError("Peer outbox intent binding mismatch")
                state[key] = {"intent": intent, "attempt": 0,
                              "next_attempt_at": record["next_attempt_at"], "ack": None}
            elif key not in state:
                raise DurableReplicationError("Peer outbox transition has no durable intent")
            elif record["kind"] == "ATTEMPT":
                if record["attempt"] != state[key]["attempt"] + 1:
                    raise DurableReplicationError("Peer outbox attempt sequence mismatch")
                state[key]["attempt"] = record["attempt"]
                state[key]["next_attempt_at"] = record["next_attempt_at"]
            elif record["kind"] == "ACK":
                if state[key]["ack"] is not None:
                    raise DurableReplicationError("Duplicate peer acknowledgement")
                if not self.verifier.verify(record["peer_id"], state[key]["intent"],
                                            record["acknowledgement"], record["at"]):
                    raise DurableReplicationError("Persisted peer acknowledgement is unauthenticated")
                state[key]["ack"] = record["acknowledgement"]
            elif record["kind"] == "FAIL":
                if not isinstance(record["error"], str) or len(record["error"]) > self.MAX_ERROR:
                    raise DurableReplicationError("Peer outbox failure diagnostic invalid")
            else:
                raise DurableReplicationError("Unknown peer outbox journal transition")
        return state

    def _append_locked(self, dir_fd, fd, records, **values):
        if len(records) >= self.MAX_RECORDS:
            raise DurableReplicationError("Peer outbox journal record-count limit exceeded")
        record = {
            "version": self.VERSION, "sequence": len(records) + 1,
            "kind": values["kind"], "stop_operation_id": values["stop_operation_id"],
            "stop_sequence": values["stop_sequence"], "stop_event_hash": values["stop_event_hash"],
            "peer_id": values["peer_id"], "intent": values.get("intent"),
            "intent_hash": values.get("intent_hash"), "at": values["at"],
            "attempt": values.get("attempt"), "next_attempt_at": values.get("next_attempt_at"),
            "acknowledgement": values.get("acknowledgement"), "error": values.get("error"),
            "previous_hash": records[-1]["record_hash"] if records else "0" * 64,
        }
        record["record_hash"] = self._digest(record)
        line = self._canonical(record) + b"\n"
        if os.fstat(fd).st_size + len(line) > self.MAX_BYTES:
            raise DurableReplicationError("Peer outbox journal byte limit exceeded")
        offset = 0
        while offset < len(line):
            written = os.write(fd, line[offset:])
            if written <= 0:
                raise DurableReplicationError("Peer outbox journal write made no progress")
            offset += written
        os.fsync(fd)
        os.fsync(dir_fd)
        records.append(record)
        return record

    def enqueue(self, stop_event: dict, peer_ids: list[str], quorum: int, now: int | None = None):
        now = int(time.time()) if now is None else now
        if (not isinstance(stop_event, dict) or stop_event.get("action") != "EMERGENCY_STOP"
                or stop_event.get("quorum_status") != "PENDING_REPLICATION"
                or stop_event.get("quorum_available") is not False):
            raise DurableReplicationError("Only a local pending emergency stop can enter peer outbox")
        event_hash = stop_event.get("event_hash")
        unsigned = {k: v for k, v in stop_event.items() if k != "event_hash"}
        if (not isinstance(event_hash, str) or len(event_hash) != 64
                or self._digest(unsigned) != event_hash
                or not isinstance(stop_event.get("operation_id"), str)
                or isinstance(stop_event.get("sequence"), bool)
                or not isinstance(stop_event.get("sequence"), int) or stop_event["sequence"] <= 0):
            raise DurableReplicationError("Emergency-stop identity or event hash is invalid")
        if (not isinstance(peer_ids, list) or not peer_ids or len(peer_ids) > self.MAX_PEERS
                or any(not isinstance(x, str) or not x or len(x) > 128 for x in peer_ids)
                or len(set(peer_ids)) != len(peer_ids)
                or isinstance(quorum, bool) or not isinstance(quorum, int)
                or not 1 <= quorum <= len(peer_ids)):
            raise DurableReplicationError("Peer membership or quorum is invalid")
        peer_ids = sorted(peer_ids)
        dir_fd, fd = self._open_locked()
        try:
            records = self._read(fd)
            state = self._state(records)
            existing_for_stop = [value["intent"] for (digest, _), value in state.items()
                                 if digest == event_hash]
            for prior in existing_for_stop:
                if prior.get("peer_set") != peer_ids or prior.get("quorum") != quorum:
                    raise DurableReplicationError("Emergency-stop peer membership or quorum changed after enqueue")
            for peer_id in peer_ids:
                key = (event_hash, peer_id)
                if key in state:
                    continue
                intent = {
                    "version": self.VERSION, "stop_operation_id": stop_event["operation_id"],
                    "stop_sequence": stop_event["sequence"], "stop_event_hash": event_hash,
                    "peer_id": peer_id, "peer_set": list(peer_ids), "quorum": quorum,
                    "queued_at": now,
                }
                intent["intent_hash"] = self._digest(intent)
                self._append_locked(dir_fd, fd, records, kind="ENQUEUE",
                    stop_operation_id=stop_event["operation_id"], stop_sequence=stop_event["sequence"],
                    stop_event_hash=event_hash, peer_id=peer_id, intent=intent,
                    intent_hash=intent["intent_hash"], at=now, attempt=0, next_attempt_at=now)
            return {"stop_event_hash": event_hash, "peer_count": len(peer_ids), "quorum": quorum}
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
            os.close(dir_fd)

    def drain_due(self, transport: EmergencyStopPeerTransport, now: int | None = None,
                  limit: int = 64):
        now = int(time.time()) if now is None else now
        if isinstance(limit, bool) or not isinstance(limit, int) or not 0 <= limit <= 512:
            raise DurableReplicationError("Peer outbox drain limit invalid")
        dir_fd, fd = self._open_locked()
        try:
            records = self._read(fd)
            state = self._state(records)
            due = [(key, value) for key, value in state.items()
                   if value["ack"] is None and value["next_attempt_at"] <= now][:limit]
            attempts = []
            for (event_hash, peer_id), value in due:
                attempt = value["attempt"] + 1
                delay = min(self.retry_base_seconds * (2 ** min(attempt - 1, 16)),
                            self.retry_max_seconds)
                next_at = now + delay
                intent = value["intent"]
                self._append_locked(dir_fd, fd, records, kind="ATTEMPT",
                    stop_operation_id=intent["stop_operation_id"], stop_sequence=intent["stop_sequence"],
                    stop_event_hash=event_hash, peer_id=peer_id, at=now,
                    attempt=attempt, next_attempt_at=next_at)
                attempts.append((event_hash, peer_id, intent, attempt))
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
            os.close(dir_fd)

        delivered = acknowledged = 0
        for event_hash, peer_id, intent, attempt in attempts:
            try:
                ack = transport.send(peer_id, intent)
                if not self.verifier.verify(peer_id, intent, ack, now):
                    raise DurableReplicationError("Peer acknowledgement signature or intent binding invalid")
                self._record_ack(event_hash, peer_id, intent, ack, now)
                acknowledged += 1
            except Exception as exc:
                self._record_failure(event_hash, peer_id, intent, now,
                                     str(exc)[:self.MAX_ERROR] or "peer_transport_failed")
            delivered += 1
        return {"attempted": delivered, "acknowledged": acknowledged,
                "pending": self.pending_count()}

    def _record_transition(self, kind, event_hash, peer_id, intent, now, acknowledgement=None, error=None):
        dir_fd, fd = self._open_locked()
        try:
            records = self._read(fd)
            state = self._state(records)
            key = (event_hash, peer_id)
            if key not in state:
                raise DurableReplicationError("Peer outbox intent disappeared")
            if kind == "ACK" and state[key]["ack"] is not None:
                return False
            self._append_locked(dir_fd, fd, records, kind=kind,
                stop_operation_id=intent["stop_operation_id"], stop_sequence=intent["stop_sequence"],
                stop_event_hash=event_hash, peer_id=peer_id, at=now,
                acknowledgement=acknowledgement, error=error)
            return True
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
            os.close(dir_fd)

    def _record_ack(self, event_hash, peer_id, intent, ack, now):
        if not self.verifier.verify(peer_id, intent, ack, now):
            raise DurableReplicationError("Peer acknowledgement failed authentication")
        self._record_transition("ACK", event_hash, peer_id, intent, now, acknowledgement=ack)

    def _record_failure(self, event_hash, peer_id, intent, now, error):
        self._record_transition("FAIL", event_hash, peer_id, intent, now, error=error)

    def pending_count(self):
        dir_fd, fd = self._open_locked()
        try:
            state = self._state(self._read(fd))
            return sum(1 for value in state.values() if value["ack"] is None)
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
            os.close(dir_fd)

    def is_quorum_replicated(self, stop_event_hash: str):
        dir_fd, fd = self._open_locked()
        try:
            state = self._state(self._read(fd))
            entries = [value for (event_hash, _), value in state.items() if event_hash == stop_event_hash]
            if not entries:
                return False
            quorum = entries[0]["intent"]["quorum"]
            peer_set = entries[0]["intent"]["peer_set"]
            if any(value["intent"]["quorum"] != quorum or value["intent"]["peer_set"] != peer_set
                   for value in entries):
                raise DurableReplicationError("Emergency-stop peer membership is inconsistent")
            acknowledgements = {peer_id for (event_hash, peer_id), value in state.items()
                                if event_hash == stop_event_hash and value["ack"] is not None}
            return len(acknowledgements) >= quorum
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
            os.close(dir_fd)
