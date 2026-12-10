"""Crash-safe staged snapshot installation model; in-memory test doubles only."""
from __future__ import annotations
import copy, hashlib, json, threading

class InstallError(ValueError): pass
class SimulatedCrash(RuntimeError): pass

def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode()
def sha(data):
    return hashlib.sha256(data).hexdigest()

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
        if sequence<1 or len(head_hash)!=64 or chunk_size<1:
            raise InstallError("invalid snapshot coordinates")
        raw=canonical(state)
        chunks=[raw[i:i+chunk_size] for i in range(0,len(raw),chunk_size)]
        if not chunks: chunks=[b""]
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
            m=copy.deepcopy(manifest)
            claimed=m.pop("manifest_digest",None)
            if claimed!=sha(canonical(m)):
                raise InstallError("manifest digest invalid")
            if m["sequence"]<=self.store.committed_manifest["sequence"]:
                raise InstallError("snapshot sequence is not newer")
            self.store.marker={"phase":"STAGING","manifest":copy.deepcopy(manifest),
                "previous_bytes":self.store.active_bytes,
                "previous_manifest":copy.deepcopy(self.store.active_manifest)}
            self.store.staging={"manifest":copy.deepcopy(manifest),"chunks":[]}

    def add_chunk(self, index, chunk, chunk_digest, crash_after=False):
        with self.lock:
            self._healthy()
            if self.store.marker is None or self.store.marker["phase"]!="STAGING":
                raise InstallError("no staging transaction")
            s=self.store.staging
            if index!=len(s["chunks"]) or index>=s["manifest"]["chunk_count"]:
                raise InstallError("chunk order/count invalid")
            if not isinstance(chunk,bytes) or sha(chunk)!=chunk_digest:
                raise InstallError("chunk digest mismatch")
            s["chunks"].append((index,bytes(chunk),chunk_digest))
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
            if len(raw)!=m["total_bytes"] or sha(raw)!=m["state_digest"]:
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
            phase=marker.get("phase")
            if phase in ("STAGING","VERIFIED"):
                # Active pointer must still be the prior committed snapshot.
                if s.active_bytes!=marker["previous_bytes"] or s.active_manifest!=marker["previous_manifest"] or s.committed_manifest!=marker["previous_manifest"]:
                    s.quarantined=True
                    raise InstallError("active state changed before swap")
                s.staging=None
                s.marker=None
                return "DISCARDED_INCOMPLETE_CANDIDATE"
            if phase=="SWAPPED":
                expected=marker.get("candidate_state_digest")
                if (s.active_manifest.get("state_digest")==expected and
                    sha(s.active_bytes)==expected and
                    s.active_manifest.get("sequence")==marker["manifest"]["sequence"] and
                    s.active_manifest.get("head_hash")==marker["manifest"]["head_hash"]):
                    s.committed_manifest=copy.deepcopy(s.active_manifest)
                    s.staging=None
                    s.marker=None
                    return "FINALIZED_VERIFIED_SWAP"
                # Candidate cannot be trusted: restore the previous committed pointer/state.
                if (sha(marker["previous_bytes"])==marker["previous_manifest"]["state_digest"] and
                    marker["previous_manifest"]==s.committed_manifest):
                    s.active_bytes=marker["previous_bytes"]
                    s.active_manifest=copy.deepcopy(marker["previous_manifest"])
                    s.staging=None
                    s.marker=None
                    return "ROLLED_BACK_TO_PREVIOUS_COMMIT"
                s.quarantined=True
                raise InstallError("cannot prove candidate or previous committed snapshot")
            s.quarantined=True
            raise InstallError("unknown install recovery phase")
