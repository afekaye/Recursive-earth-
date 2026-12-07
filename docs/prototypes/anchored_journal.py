"""External high-water witness model for detecting committed journal-tail loss."""
from __future__ import annotations
import copy, hashlib, json, struct, threading

MAGIC=b"REJ2"; HEADER=struct.Struct(">4sI"); TRAILER=32; MAX_RECORD=1024*1024; ZERO="0"*64
class AnchorError(ValueError): pass
class SimulatedCrash(RuntimeError): pass

def canonical(v): return json.dumps(v,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode()

def frame(record):
    payload=canonical(record)
    if not payload or len(payload)>MAX_RECORD: raise AnchorError("record size limit")
    h=HEADER.pack(MAGIC,len(payload)); c=hashlib.sha256(h+payload).digest()
    raw=h+payload+c
    return raw,hashlib.sha256(raw).hexdigest()

class MemoryStore:
    def __init__(self,data=b""): self.data=bytearray(data); self.lock=threading.RLock()
    def snapshot(self):
        with self.lock: return bytes(self.data)
    def append(self,raw,crash_at=None):
        with self.lock:
            trailer=raw[-TRAILER:]
            parts=(raw[:HEADER.size],raw[HEADER.size:-TRAILER],trailer[:TRAILER//2],trailer[TRAILER//2:])
            for i,p in enumerate(parts,1):
                self.data.extend(p)
                if crash_at==i: raise SimulatedCrash(f"crash after frame part {i}")

class HighWaterWitness:
    """Independent monotonic witness; production needs a separate durable trust domain."""
    def __init__(self): self.sequence=0; self.byte_length=0; self.frame_hash=ZERO; self.lock=threading.RLock()
    def advance(self,expected_sequence,sequence,byte_length,frame_hash):
        with self.lock:
            if self.sequence!=expected_sequence or sequence!=expected_sequence+1: raise AnchorError("witness compare-and-swap failed")
            if byte_length<=self.byte_length: raise AnchorError("witness byte length must increase")
            self.sequence=sequence; self.byte_length=byte_length; self.frame_hash=frame_hash
    def snapshot(self):
        with self.lock: return (self.sequence,self.byte_length,self.frame_hash)

class AnchoredJournal:
    def __init__(self,store,witness):
        self.store=store; self.witness=witness; self.records=[]; self.quarantined=False; self.lock=threading.RLock(); self.recover()
    def _healthy(self):
        if self.quarantined: raise AnchorError("journal quarantined")
    def append(self,payload,crash_at=None,crash_before_anchor=False):
        with self.lock:
            self._healthy(); seq,old_len,prev=self.witness.snapshot()
            rec={"sequence":seq+1,"previous_hash":prev,"payload":copy.deepcopy(payload)}
            raw,h=frame(rec)
            self.store.append(raw,crash_at=crash_at)
            if crash_before_anchor: raise SimulatedCrash("crash after complete frame before witness advance")
            self.witness.advance(seq,seq+1,old_len+len(raw),h)
            self.records.append(copy.deepcopy(rec))
            return seq+1
    def recover(self):
        with self.lock,self.store.lock,self.witness.lock:
            raw=self.store.snapshot(); wseq,wlen,whash=self.witness.snapshot(); off=0; prev=ZERO; found=[]; last_hash=ZERO
            try:
                if len(raw)<wlen: raise AnchorError("journal is shorter than committed witness")
                while off<len(raw):
                    remain=len(raw)-off
                    if remain<HEADER.size:
                        if off!=wlen: raise AnchorError("torn tail begins before witness boundary")
                        del self.store.data[off:]; break
                    magic,n=HEADER.unpack(raw[off:off+HEADER.size])
                    if magic!=MAGIC: raise AnchorError(f"invalid frame magic at byte {off}")
                    if n<=0 or n>MAX_RECORD: raise AnchorError(f"invalid frame length at byte {off}")
                    end=off+HEADER.size+n+TRAILER
                    if end>len(raw):
                        if off!=wlen: raise AnchorError("torn tail begins before witness boundary")
                        del self.store.data[off:]; break
                    payload=raw[off+HEADER.size:off+HEADER.size+n]; trailer=raw[off+HEADER.size+n:end]
                    if hashlib.sha256(raw[off:off+HEADER.size]+payload).digest()!=trailer: raise AnchorError(f"frame checksum mismatch at byte {off}")
                    try: rec=json.loads(payload.decode())
                    except Exception as e: raise AnchorError("invalid record payload") from e
                    if not isinstance(rec,dict) or canonical(rec)!=payload: raise AnchorError("non-canonical record")
                    if rec.get("sequence")!=len(found)+1 or rec.get("previous_hash")!=prev: raise AnchorError("journal sequence/hash chain mismatch")
                    whole=raw[off:end]; last_hash=hashlib.sha256(whole).hexdigest(); found.append(rec); prev=last_hash; off=end
                if off<wlen or len(found)<wseq: raise AnchorError("journal ends before committed witness")
                if off>wlen or len(found)>wseq: raise AnchorError("journal contains complete but unanchored frame")
                if off!=wlen or last_hash!=whash: raise AnchorError("journal does not match committed witness")
                self.records=found; self.quarantined=False
                return {"status":"RECOVERED","records":len(found),"writes_performed":len(self.store.snapshot())!=len(raw)}
            except AnchorError:
                self.quarantined=True; self.records=[]; raise
    def snapshot(self): self._healthy(); return copy.deepcopy(self.records)
