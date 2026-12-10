"""Crash-safe staged snapshot installation model; in-memory test doubles only."""
from __future__ import annotations
import copy, hashlib, json, threading

class InstallError(ValueError): pass
class SimulatedCrash(RuntimeError): pass

MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024
MAX_CHUNK_BYTES = 1024 * 1024
MAX_CHUNKS = 1_000_000
MAX_SEQUENCE = (1 << 63) - 1

def _valid_digest(value):
    return isinstance(value, str) and len(value) == 64 and all(ch in "0123456789abcdef" for ch in value)

def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode()
def sha(data):
    return hashlib.sha256(data).hexdigest()

def _swapped_candidate_is_valid(store, marker):
    try:
        manifest=marker.get("manifest")
        if not isinstance(manifest, dict):
            return False
        unsigned=copy.deepcopy(manifest)
        claimed=unsigned.pop("manifest_digest",None)
        expected_keys={"sequence","head_hash","state_digest","total_bytes","chunk_count"}
        if set(unsigned)!=expected_keys or not _valid_digest(claimed):
            return False
        if (type(unsigned.get("sequence")) is not int or not 1 <= unsigned["sequence"] <= MAX_SEQUENCE
                or not _valid_digest(unsigned.get("head_hash"))
                or not _valid_digest(unsigned.get("state_digest"))
                or type(unsigned.get("total_bytes")) is not int or not 1 <= unsigned["total_bytes"] <= MAX_SNAPSHOT_BYTES
                or type(unsigned.get("chunk_count")) is not int or not 1 <= unsigned["chunk_count"] <= MAX_CHUNKS
                or unsigned["chunk_count"] > unsigned["total_bytes"]):
            return False
        if claimed != sha(canonical(unsigned)):
            return False
        expected=unsigned["state_digest"]
        if marker.get("candidate_state_digest") != expected:
            return False
        if not isinstance(store.active_bytes, bytes) or len(store.active_bytes) != unsigned["total_bytes"]:
            return False
        if sha(store.active_bytes) != expected:
            return False
        active_manifest={
            "sequence":unsigned["sequence"],
            "head_hash":unsigned["head_hash"],
            "state_digest":expected,
        }
        if store.active_manifest != active_manifest:
            return False
        state=json.loads(store.active_bytes.decode("utf-8"))
        return canonical(state) == store.active_bytes
    except (AttributeError, KeyError, TypeError, ValueError, OverflowError, UnicodeDecodeError):
        return False

def _snapshot_bytes_and_manifest_valid(raw, manifest):
    try:
        if not isinstance(raw, bytes) or len(raw) < 1 or len(raw) > MAX_SNAPSHOT_BYTES:
            return False
        if not isinstance(manifest, dict) or set(manifest) != {"sequence","head_hash","state_digest"}:
            return False
        sequence=manifest.get("sequence")
        if type(sequence) is not int or not 0 <= sequence <= MAX_SEQUENCE:
            return False
        if not _valid_digest(manifest.get("head_hash")) or not _valid_digest(manifest.get("state_digest")):
            return False
        if sha(raw) != manifest["state_digest"]:
            return False
        state=json.loads(raw.decode("utf-8"))
        return canonical(state) == raw
    except (TypeError, ValueError, OverflowError, UnicodeDecodeError):
        return False

def _active_committed_snapshot_is_valid(store):
    return (store.active_manifest == store.committed_manifest
            and _snapshot_bytes_and_manifest_valid(store.active_bytes, store.active_manifest))

def _previous_snapshot_is_valid(store, marker):
    previous_manifest=marker.get("previous_manifest")
    previous_bytes=marker.get("previous_bytes")
    return (store.committed_manifest == previous_manifest
            and _snapshot_bytes_and_manifest_valid(previous_bytes, previous_manifest))

class InstallStore:
    """Models durable records and an atomic active-snapshot pointer."""
    def __init__(self, initial_state):
        raw=canonical(initial_state)
        self.active_bytes=raw
        self.active_manifest={"sequence":0,"head_hash":"0"*64,"state_digest":sha(raw)}
        self.committed_manifest=copy.deepcopy(self.active_manifest)
        self.staging=None
        self.marker=None
        self.quarantined=False
        self.lock=threading.RLock()

class SnapshotInstaller:
    def __init__(self, store):
        self.store=store
        self.lock=store.lock
        self.recover()

    @staticmethod
    def make_snapshot(state, sequence, head_hash, chunk_size=16):
        if (type(sequence) is not int or not 1 <= sequence <= MAX_SEQUENCE
                or not _valid_digest(head_hash)
                or type(chunk_size) is not int or not 1 <= chunk_size <= MAX_CHUNK_BYTES):
            raise InstallError("invalid snapshot coordinates or chunk size")
        try:
            raw=canonical(state)
        except (TypeError, ValueError, OverflowError):
            raise InstallError("snapshot state is not canonical JSON")
        if len(raw) > MAX_SNAPSHOT_BYTES:
            raise InstallError("snapshot exceeds maximum byte limit")
        chunks=[raw[i:i+chunk_size] for i in range(0,len(raw),chunk_size)]
        if not chunks: chunks=[b""]
        if len(chunks) > MAX_CHUNKS:
            raise InstallError("snapshot exceeds maximum chunk count")
        manifest={"sequence":sequence,"head_hash":head_hash,"state_digest":sha(raw),
                  "total_bytes":len(raw),"chunk_count":len(chunks)}
        manifest["manifest_digest"]=sha(canonical(manifest))
        return manifest,[(i,chunk,sha(chunk)) for i,chunk in enumerate(chunks)]

    def _healthy(self):
        if self.store.quarantined:
            raise InstallError("installer quarantined")

    def begin(self, manifest):
        with self.lock:
            self._healthy()
            if self.store.marker is not None or self.store.staging is not None:
                raise InstallError("another install is pending")
            if not _active_committed_snapshot_is_valid(self.store):
                self.store.quarantined=True
                raise InstallError("active committed snapshot is invalid; recovery required before staging")
            if not isinstance(manifest, dict):
                raise InstallError("manifest must be an object")
            m=copy.deepcopy(manifest)
            claimed=m.pop("manifest_digest",None)
            expected_keys={"sequence","head_hash","state_digest","total_bytes","chunk_count"}
            if set(m) != expected_keys or not _valid_digest(claimed):
                raise InstallError("manifest shape or digest field invalid")
            if (type(m.get("sequence")) is not int or not 1 <= m["sequence"] <= MAX_SEQUENCE
                    or not _valid_digest(m.get("head_hash"))
                    or not _valid_digest(m.get("state_digest"))
                    or type(m.get("total_bytes")) is not int or not 1 <= m["total_bytes"] <= MAX_SNAPSHOT_BYTES
                    or type(m.get("chunk_count")) is not int or not 1 <= m["chunk_count"] <= MAX_CHUNKS
                    or m["chunk_count"] > m["total_bytes"]):
                raise InstallError("manifest coordinates or resource bounds invalid")
            try:
                manifest_digest=sha(canonical(m))
            except (TypeError, ValueError, OverflowError):
                raise InstallError("manifest is not canonical JSON")
            if claimed!=manifest_digest:
                raise InstallError("manifest digest invalid")
            committed_sequence=self.store.committed_manifest.get("sequence")
            if type(committed_sequence) is not int or committed_sequence < 0:
                raise InstallError("committed manifest sequence is invalid")
            if m["sequence"]<=committed_sequence:
                raise InstallError("snapshot sequence is not newer")
            self.store.marker={"phase":"STAGING","manifest":copy.deepcopy(manifest),
                "previous_bytes":self.store.active_bytes,
                "previous_manifest":copy.deepcopy(self.store.active_manifest)}
            self.store.staging={"manifest":copy.deepcopy(manifest),"chunks":[],"bytes_received":0}

    def add_chunk(self, index, chunk, chunk_digest, crash_after=False):
        with self.lock:
            self._healthy()
            if self.store.marker is None or self.store.marker["phase"]!="STAGING":
                raise InstallError("no staging transaction")
            s=self.store.staging
            if type(index) is not int or index!=len(s["chunks"]) or index>=s["manifest"]["chunk_count"]:
                raise InstallError("chunk order/count invalid")
            if (not isinstance(chunk,bytes) or not 1 <= len(chunk) <= MAX_CHUNK_BYTES
                    or not _valid_digest(chunk_digest) or sha(chunk)!=chunk_digest):
                raise InstallError("chunk digest/size invalid")
            if s["bytes_received"] + len(chunk) > s["manifest"]["total_bytes"]:
                raise InstallError("staged chunks exceed declared total byte count")
            s["chunks"].append((index,bytes(chunk),chunk_digest))
            s["bytes_received"] += len(chunk)
            if crash_after:
                raise SimulatedCrash("crash after staging chunk")

    def verify(self, crash_after=False):
        with self.lock:
            self._healthy()
            if self.store.marker is None or self.store.marker["phase"]!="STAGING":
                raise InstallError("no staging transaction")
            s=self.store.staging; m=s["manifest"]
            if len(s["chunks"])!=m["chunk_count"]:
                raise InstallError("snapshot chunk set incomplete")
            raw=b"".join(item[1] for item in s["chunks"])
            if s["bytes_received"]!=m["total_bytes"] or len(raw)!=m["total_bytes"] or sha(raw)!=m["state_digest"]:
                raise InstallError("snapshot bytes/digest mismatch")
            try:
                state=json.loads(raw.decode())
                if canonical(state)!=raw:
                    raise InstallError("snapshot serialization is not canonical")
            except (UnicodeDecodeError,json.JSONDecodeError):
                raise InstallError("snapshot payload invalid")
            self.store.marker["phase"]="VERIFIED"
            self.store.marker["candidate_state_digest"]=sha(raw)
            if crash_after:
                raise SimulatedCrash("crash after verification before swap")
            return copy.deepcopy(state)

    def swap(self, crash_after=False):
        with self.lock:
            self._healthy()
            marker=self.store.marker
            if marker is None or marker["phase"]!="VERIFIED":
                raise InstallError("candidate not verified")
            if (self.store.active_bytes!=marker["previous_bytes"]
                    or self.store.active_manifest!=marker["previous_manifest"]
                    or self.store.committed_manifest!=marker["previous_manifest"]):
                raise InstallError("base committed snapshot changed during staging; candidate preserved for review")
            raw=b"".join(item[1] for item in self.store.staging["chunks"])
            m=marker["manifest"]
            if sha(raw)!=marker["candidate_state_digest"]:
                raise InstallError("staged bytes changed after verification")
            # One atomic pointer/state replacement in this model.
            self.store.active_bytes=raw
            self.store.active_manifest={"sequence":m["sequence"],"head_hash":m["head_hash"],
                                        "state_digest":sha(raw)}
            marker["phase"]="SWAPPED"
            if crash_after:
                raise SimulatedCrash("crash after pointer swap before install commit")

    def commit(self):
        with self.lock:
            self._healthy()
            marker=self.store.marker
            if marker is None or marker["phase"]!="SWAPPED":
                raise InstallError("snapshot has not been swapped")
            expected=marker["candidate_state_digest"]
            manifest=marker["manifest"]
            if (self.store.active_manifest.get("state_digest")!=expected
                    or sha(self.store.active_bytes)!=expected
                    or self.store.active_manifest.get("sequence")!=manifest["sequence"]
                    or self.store.active_manifest.get("head_hash")!=manifest["head_hash"]
                    or self.store.committed_manifest!=marker["previous_manifest"]):
                raise InstallError("active snapshot or commit pointer changed after swap; recovery required")
            self.store.committed_manifest=copy.deepcopy(self.store.active_manifest)
            self.store.marker=None
            self.store.staging=None

    def install(self, manifest, chunks, crash_at=None):
        self.begin(manifest)
        for index,chunk,d in chunks:
            self.add_chunk(index,chunk,d,crash_after=(crash_at==f"chunk:{index}"))
        self.verify(crash_after=(crash_at=="verified"))
        self.swap(crash_after=(crash_at=="swapped"))
        self.commit()

    def recover(self):
        with self.lock:
            s=self.store
            if s.quarantined:
                raise InstallError("installer quarantined")
            marker=s.marker
            if marker is None:
                if s.staging is not None or s.active_manifest!=s.committed_manifest:
                    s.quarantined=True
                    raise InstallError("orphan staging or uncommitted active pointer")
                return "CLEAN"
            if not isinstance(marker, dict):
                s.quarantined=True
                raise InstallError("invalid install recovery marker; evidence preserved")
            phase=marker.get("phase")
            if phase in ("STAGING","VERIFIED"):
                # Active pointer must still be the prior committed snapshot.
                if s.active_bytes!=marker["previous_bytes"] or s.active_manifest!=marker["previous_manifest"] or not _previous_snapshot_is_valid(s, marker):
                    s.quarantined=True
                    raise InstallError("active state changed before swap")
                s.staging=None
                s.marker=None
                return "DISCARDED_INCOMPLETE_CANDIDATE"
            if phase=="SWAPPED":
                expected=marker.get("candidate_state_digest")
                if (_swapped_candidate_is_valid(s, marker) and
                    s.committed_manifest in (marker["previous_manifest"], s.active_manifest)):
                    s.committed_manifest=copy.deepcopy(s.active_manifest)
                    s.staging=None
                    s.marker=None
                    return "FINALIZED_VERIFIED_SWAP"
                # Candidate cannot be trusted: restore the previous committed pointer/state.
                if _previous_snapshot_is_valid(s, marker):
                    s.active_bytes=marker["previous_bytes"]
                    s.active_manifest=copy.deepcopy(marker["previous_manifest"])
                    s.staging=None
                    s.marker=None
                    return "ROLLED_BACK_TO_PREVIOUS_COMMIT"
                s.quarantined=True
                raise InstallError("cannot prove candidate or previous committed snapshot")
            s.quarantined=True
            raise InstallError("unknown install recovery phase")
