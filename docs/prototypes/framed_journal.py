"""Crash-safe framed journal model with torn-tail recovery; in-memory test double only."""
from __future__ import annotations
import copy, hashlib, json, struct, threading

MAGIC = b"REJ1"
HEADER = struct.Struct(">4sI")
TRAILER_SIZE = 32
MAX_RECORD = 1024 * 1024

class JournalError(ValueError): pass
class InjectedWriteCrash(RuntimeError): pass


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("utf-8")

class MemoryByteStore:
    """Bytearray standing in for a durable file; not fsync/power-loss evidence."""
    def __init__(self, data=b""):
        self.data = bytearray(data)
        self.lock = threading.RLock()
    def snapshot(self):
        with self.lock: return bytes(self.data)
    def append_parts(self, parts, crash_after=None):
        with self.lock:
            for i, part in enumerate(parts, 1):
                self.data.extend(part)
                if crash_after == i: raise InjectedWriteCrash(f"crash after write part {i}")

class FramedJournal:
    def __init__(self, store: MemoryByteStore):
        self.store = store
        self.lock = threading.RLock()
        self.records = []
        self.quarantined = False
        self.recover()

    @staticmethod
    def encode(record):
        payload = canonical(record)
        if not payload or len(payload) > MAX_RECORD: raise JournalError("record size outside limits")
        header = HEADER.pack(MAGIC, len(payload))
        checksum = hashlib.sha256(header + payload).digest()
        return header, payload, checksum

    def append(self, record, crash_after=None):
        with self.lock:
            self._healthy()
            parts = self.encode(record)
            self.store.append_parts(parts, crash_after=crash_after)
            self.records.append(copy.deepcopy(record))
            return len(self.records)

    def _healthy(self):
        if self.quarantined: raise JournalError("journal quarantined")

    def recover(self):
        with self.lock, self.store.lock:
            raw = self.store.snapshot()
            offset = 0
            recovered = []
            try:
                while offset < len(raw):
                    remaining = len(raw) - offset
                    if remaining < HEADER.size:
                        del self.store.data[offset:]
                        break
                    magic, length = HEADER.unpack(raw[offset:offset + HEADER.size])
                    if magic != MAGIC: raise JournalError(f"invalid frame magic at byte {offset}")
                    if length == 0 or length > MAX_RECORD: raise JournalError(f"invalid frame length at byte {offset}")
                    frame_end = offset + HEADER.size + length + TRAILER_SIZE
                    if frame_end > len(raw):
                        del self.store.data[offset:]
                        break
                    payload_start = offset + HEADER.size
                    payload_end = payload_start + length
                    payload = raw[payload_start:payload_end]
                    checksum = raw[payload_end:frame_end]
                    expected = hashlib.sha256(raw[offset:offset + HEADER.size] + payload).digest()
                    if checksum != expected:
                        raise JournalError(f"checksum mismatch at byte {offset}")
                    try:
                        value = json.loads(payload.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                        raise JournalError(f"invalid record payload at byte {offset}") from exc
                    if not isinstance(value, dict): raise JournalError(f"record must be an object at byte {offset}")
                    if canonical(value) != payload: raise JournalError(f"non-canonical record at byte {offset}")
                    recovered.append(value)
                    offset = frame_end
                changed = len(self.store.snapshot()) != len(raw)
                self.records = recovered
                self.quarantined = False
                return {"status": "RECOVERED", "records": len(recovered), "tail_truncated": changed, "writes_performed": changed}
            except JournalError:
                self.quarantined = True
                self.records = []
                raise

    def snapshot(self):
        self._healthy()
        return copy.deepcopy(self.records)
