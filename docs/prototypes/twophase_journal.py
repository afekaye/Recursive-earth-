"""Two-phase external witness protocol for journal append/recovery; test doubles only."""
from __future__ import annotations
import copy, hashlib, json, struct, threading
MAGIC=b"REJ3"; HEADER=struct.Struct(">4sI"); TRAILER=32; MAX_RECORD=1024*1024; ZERO="0"*64
class ProtocolError(ValueError): pass
class SimulatedCrash(RuntimeError): pass

def canonical(v): return json.dumps(v,sort_keys=True,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode()
def encode(record):
    payload=canonical(record)
    if not payload or len(payload)>MAX_RECORD: raise ProtocolError("record size limit")
    h=HEADER.pack(MAGIC,len(payload)); raw=h+payload+hashlib.sha256(h+payload).digest()
    return raw,hashlib.sha256(raw).hexdigest()

class MemoryStore:
    def __init__(self): self.data=bytearray(); self.lock=threading.RLock()
    def append(self,raw,crash_part=None):
        with self.lock:
            t=raw[-TRAILER:]; parts=(raw[:HEADER.size],raw[HEADER.size:-TRAILER],t[:TRAILER//2],t[TRAILER//2:])
            for i,p in enumerate(parts,1):
                self.data.extend(p)
                if crash_part==i: raise SimulatedCrash(f"crash during write part {i}")
    def snapshot(self):
        with self.lock: return bytes(self.data)

class TwoPhaseWitness:
    def __init__(self): self.sequence=0; self.byte_length=0; self.frame_hash=ZERO; self.pending=None; self.lock=threading.RLock()
    def prepare(self,sequence,byte_length,frame_hash):
        with self.lock:
            if self.pending is not None or sequence!=self.sequence+1 or byte_length<=self.byte_length: raise ProtocolError("invalid witness prepare transition")
            self.pending={"sequence":sequence,"byte_length":byte_length,"frame_hash":frame_hash}
    def commit(self):
        with self.lock:
            if self.pending is None: raise ProtocolError("no pending witness transaction")
            p=self.pending; self.sequence=p["sequence"]; self.byte_length=p["byte_length"]; self.frame_hash=p["frame_hash"]; self.pending=None
    def abort(self):
        with self.lock:
            if self.pending is None: raise ProtocolError("no pending witness transaction")
            self.pending=None
    def snapshot(self):
        with self.lock: return self.sequence,self.byte_length,self.frame_hash,copy.deepcopy(self.pending)

class TwoPhaseJournal:
    def __init__(self,store,witness):
        self.store=store; self.witness=witness; self.records=[]; self.quarantined=False; self.lock=threading.RLock(); self.recover()
    def _healthy(self):
        if self.quarantined: raise ProtocolError("journal quarantined")
    def append(self,payload,crash_part=None,crash_before_write=False,crash_before_commit=False):
        with self.lock:
            self._healthy(); seq,old_len,prev,pending=self.witness.snapshot()
            if pending is not None: raise ProtocolError("pending witness transaction requires recovery")
            record={"sequence":seq+1,"previous_hash":prev,"payload":copy.deepcopy(payload)}
            raw,h=encode(record); self.witness.prepare(seq+1,old_len+len(raw),h)
            if crash_before_write: raise SimulatedCrash("crash after witness prepare")
            self.store.append(raw,crash_part=crash_part)
            if crash_before_commit: raise SimulatedCrash("crash after complete frame before witness commit")
            self.witness.commit(); self.records.append(record); return seq+1
    def recover(self):
        with self.lock,self.store.lock,self.witness.lock:
            raw=self.store.snapshot(); seq,committed_len,committed_hash,pending=self.witness.snapshot(); off=0; prev=ZERO; records=[]; last_hash=ZERO
            try:
                if len(raw)<committed_len: raise ProtocolError("journal shorter than committed witness")
                while off<committed_len:
                    if committed_len-off<HEADER.size: raise ProtocolError("committed prefix has partial header")
                    magic,n=HEADER.unpack(raw[off:off+HEADER.size])
                    if magic!=MAGIC or n<=0 or n>MAX_RECORD: raise ProtocolError("invalid committed frame header")
                    end=off+HEADER.size+n+TRAILER
                    if end>committed_len: raise ProtocolError("committed frame crosses witness boundary")
                    payload=raw[off+HEADER.size:off+HEADER.size+n]; trailer=raw[off+HEADER.size+n:end]
                    if hashlib.sha256(raw[off:off+HEADER.size]+payload).digest()!=trailer: raise ProtocolError("committed frame checksum mismatch")
                    rec=json.loads(payload.decode())
                    if not isinstance(rec,dict) or canonical(rec)!=payload: raise ProtocolError("invalid committed record")
                    if rec.get("sequence")!=len(records)+1 or rec.get("previous_hash")!=prev: raise ProtocolError("committed sequence/hash chain mismatch")
                    last_hash=hashlib.sha256(raw[off:end]).hexdigest(); prev=last_hash; records.append(rec); off=end
                if off!=committed_len or len(records)!=seq or last_hash!=committed_hash: raise ProtocolError("committed prefix does not match witness")
                if pending is None:
                    if len(raw)!=committed_len: raise ProtocolError("unprepared bytes beyond committed witness")
                else:
                    pseq,plen,phash=pending["sequence"],pending["byte_length"],pending["frame_hash"]
                    if pseq!=seq+1 or plen<=committed_len: raise ProtocolError("invalid pending witness metadata")
                    if len(raw)<plen:
                        del self.store.data[committed_len:]
                        self.witness.abort()
                    elif len(raw)==plen:
                        candidate=raw[committed_len:plen]
                        if hashlib.sha256(candidate).hexdigest()!=phash: raise ProtocolError("prepared frame digest mismatch")
                        if len(candidate)<HEADER.size+TRAILER: raise ProtocolError("prepared frame incomplete")
                        magic,n=HEADER.unpack(candidate[:HEADER.size])
                        payload=candidate[HEADER.size:-TRAILER]
                        if magic!=MAGIC or len(payload)!=n or hashlib.sha256(candidate[:HEADER.size]+payload).digest()!=candidate[-TRAILER:]: raise ProtocolError("prepared frame integrity mismatch")
                        rec=json.loads(payload.decode())
                        if not isinstance(rec,dict) or canonical(rec)!=payload or rec.get("sequence")!=pseq or rec.get("previous_hash")!=committed_hash: raise ProtocolError("prepared record semantic mismatch")
                        self.witness.commit(); records.append(rec); last_hash=phash; committed_len=plen
                    else: raise ProtocolError("bytes beyond prepared witness boundary")
                self.records=records; self.quarantined=False
                return {"status":"RECOVERED","records":len(records),"writes_performed":len(self.store.snapshot())!=len(raw)}
            except (ProtocolError,ValueError,KeyError,TypeError,json.JSONDecodeError):
                self.quarantined=True; self.records=[]
                raise
    def snapshot(self): self._healthy(); return copy.deepcopy(self.records)
