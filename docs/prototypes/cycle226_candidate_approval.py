"""Strict Owner-approval binding adapter for the actual Cycle 225/226 v2 candidate.

Verification only. CandidateValidator must be the independently reviewed Cycle 226
validator. NonceRegistry must provide durable, shared, atomic consume semantics in
production; the included registry is a test fixture only.
"""
from __future__ import annotations
from typing import Protocol, Any
import hashlib, hmac, json, math, re, threading

MAX_CANDIDATE_BYTES = 16 * 1024 * 1024
MAX_RECEIPT_BYTES = 16 * 1024
MAX_DEPTH = 32
MAX_NODES = 100_000
MAX_EVENTS = 10_000
MAX_CHECKPOINTS = 256
MAX_TASKS = 2_000
MAX_LEASES = 4_096
MAX_INTEGER = (1 << 53) - 1
MAX_LIFETIME = 900
HEX = re.compile(r"^[0-9a-f]{64}$")

ROOT_FIELDS = {"version", "members", "quorum", "events", "leases", "checkpoints",
               "paused", "lease_history", "migration"}
MIGRATION_FIELDS = {"source_schema_version", "target_schema_version", "source_sha256",
                    "source_semantic_hash", "lease_history_hash", "migration_id",
                    "migrated_at", "status", "manifest_hash"}
RECEIPT_FIELDS = {"owner_id", "actor", "key_id", "scope", "source_sha256",
                  "candidate_sha256", "source_semantic_hash", "lease_history_hash",
                  "migration_manifest_hash", "migration_id", "source_schema_version",
                  "target_schema_version", "issued_at", "expires_at", "nonce", "signature"}

class ApprovalError(ValueError): pass
class CandidateValidator(Protocol):
    def __call__(self, candidate: dict) -> bool: ...
class SignatureVerifier(Protocol):
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool: ...
class AtomicNonceRegistry(Protocol):
    def consume(self, nonce: str) -> None: ...

class DenyAllVerifier:
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool: return False

class InMemoryNonceRegistry:
    """Test-only registry. Not durable or cross-process."""
    def __init__(self): self._used=set(); self._lock=threading.Lock()
    def consume(self, nonce: str):
        with self._lock:
            if nonce in self._used: raise ApprovalError("approval nonce replay")
            self._used.add(nonce)

class SyntheticHmacVerifier:
    """Synthetic fixture only; never production Owner key custody."""
    def __init__(self, keys: dict[str, bytes]): self._keys=dict(keys)
    def verify(self, key_id, message, signature_hex):
        key=self._keys.get(key_id)
        if key is None or not isinstance(signature_hex,str) or not HEX.fullmatch(signature_hex): return False
        return hmac.compare_digest(hmac.new(key,message,hashlib.sha256).hexdigest(),signature_hex)

def _reject_constant(value): raise ApprovalError(f"non-finite JSON constant: {value}")
def _pairs(pairs):
    out={}
    for key,value in pairs:
        if key in out: raise ApprovalError(f"duplicate JSON key: {key}")
        out[key]=value
    return out

def _walk(value):
    nodes=0; stack=[(value,0)]
    while stack:
        item,depth=stack.pop(); nodes+=1
        if nodes>MAX_NODES or depth>MAX_DEPTH: raise ApprovalError("candidate depth/node limit exceeded")
        if item is None or isinstance(item,bool): continue
        if isinstance(item,str):
            if len(item.encode("utf-8","strict"))>16_384: raise ApprovalError("candidate string too large")
        elif isinstance(item,int):
            if abs(item)>MAX_INTEGER: raise ApprovalError("candidate integer unsafe")
        elif isinstance(item,float):
            if not math.isfinite(item): raise ApprovalError("candidate number non-finite")
        elif isinstance(item,list): stack.extend((v,depth+1) for v in item)
        elif isinstance(item,dict):
            for k,v in item.items():
                if not isinstance(k,str): raise ApprovalError("candidate object key is not text")
                if len(k.encode("utf-8","strict"))>1024: raise ApprovalError("candidate key too large")
                stack.append((v,depth+1))
        else: raise ApprovalError(f"unsupported candidate value type: {type(item).__name__}")

def canonical(value, limit=MAX_CANDIDATE_BYTES):
    _walk(value)
    try: raw=json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False,allow_nan=False).encode("utf-8","strict")
    except (TypeError,ValueError,UnicodeError,RecursionError) as exc: raise ApprovalError("candidate cannot be canonicalized") from exc
    if len(raw)>limit: raise ApprovalError("canonical candidate exceeds byte limit")
    return raw

def parse_strict(raw: bytes, limit=MAX_CANDIDATE_BYTES):
    if not isinstance(raw,bytes) or len(raw)>limit: raise ApprovalError("JSON input byte limit/type invalid")
    try: value=json.loads(raw.decode("utf-8","strict"),object_pairs_hook=_pairs,parse_constant=_reject_constant)
    except ApprovalError: raise
    except (UnicodeError,json.JSONDecodeError,RecursionError,ValueError) as exc: raise ApprovalError("invalid strict JSON") from exc
    _walk(value); return value

def sha(raw: bytes) -> str: return hashlib.sha256(raw).hexdigest()
def _digest(value,field):
    if not isinstance(value,str) or not HEX.fullmatch(value): raise ApprovalError(f"{field} must be SHA-256")
    return value
def _safe_int(value,field):
    if isinstance(value,bool) or not isinstance(value,int) or value<0 or value>MAX_INTEGER:
        raise ApprovalError(f"{field} must be a non-negative safe integer")
    return value

def actual_cycle226_bindings(candidate: dict, candidate_validator: CandidateValidator) -> dict:
    if not isinstance(candidate,dict) or set(candidate)!=ROOT_FIELDS: raise ApprovalError("Cycle 226 candidate root schema mismatch")
    if _safe_int(candidate["version"],"version")!=2: raise ApprovalError("candidate version must be 2")
    if not isinstance(candidate["members"],list) or not candidate["members"] or len(candidate["members"])>256:
        raise ApprovalError("candidate members invalid")
    if any(not isinstance(x,str) or not x for x in candidate["members"]):
        raise ApprovalError("candidate members must be non-empty strings")
    if len(set(candidate["members"]))!=len(candidate["members"]):
        raise ApprovalError("candidate members must be unique")
    quorum=_safe_int(candidate["quorum"],"quorum")
    if quorum<1 or quorum>len(candidate["members"]): raise ApprovalError("candidate quorum invalid")
    if not isinstance(candidate["events"],list) or len(candidate["events"])>MAX_EVENTS: raise ApprovalError("candidate events exceed limit")
    if not isinstance(candidate["checkpoints"],list) or len(candidate["checkpoints"])>MAX_CHECKPOINTS: raise ApprovalError("candidate checkpoints exceed limit")
    if not isinstance(candidate["leases"],dict) or len(candidate["leases"])>MAX_TASKS: raise ApprovalError("candidate current leases invalid")
    if not isinstance(candidate["lease_history"],list) or len(candidate["lease_history"])>MAX_LEASES: raise ApprovalError("candidate lease history exceeds limit")
    if not isinstance(candidate["paused"],bool): raise ApprovalError("candidate paused must be boolean")
    migration=candidate["migration"]
    if not isinstance(migration,dict) or set(migration)!=MIGRATION_FIELDS: raise ApprovalError("Cycle 226 migration metadata schema mismatch")
    if _safe_int(migration["source_schema_version"],"source_schema_version")!=1: raise ApprovalError("source schema must be 1")
    if _safe_int(migration["target_schema_version"],"target_schema_version")!=2: raise ApprovalError("target schema must be 2")
    if not isinstance(migration["migration_id"],str) or not migration["migration_id"] or len(migration["migration_id"])>256:
        raise ApprovalError("migration ID invalid")
    if migration["status"]!="CANDIDATE_AWAITING_OWNER_APPROVAL": raise ApprovalError("candidate is not awaiting Owner approval")
    migrated_at=migration["migrated_at"]
    if isinstance(migrated_at,bool) or not isinstance(migrated_at,(int,float)) or not math.isfinite(migrated_at) or migrated_at<0:
        raise ApprovalError("migration timestamp invalid")
    source=_digest(migration["source_sha256"],"source_sha256")
    semantic=_digest(migration["source_semantic_hash"],"source_semantic_hash")
    lease_hash=_digest(migration["lease_history_hash"],"lease_history_hash")
    manifest_hash=_digest(migration["manifest_hash"],"manifest_hash")
    migration_body={k:v for k,v in migration.items() if k!="manifest_hash"}
    if sha(canonical(migration_body,MAX_RECEIPT_BYTES))!=manifest_hash: raise ApprovalError("migration manifest digest mismatch")
    if sha(canonical(candidate["lease_history"],MAX_CANDIDATE_BYTES))!=lease_hash:
        raise ApprovalError("lease history digest mismatch")
    candidate_bytes=canonical(candidate)
    # Must be the actual Cycle 226 validator, not a caller-supplied permissive lambda in production.
    if candidate_validator(candidate) is not True: raise ApprovalError("Cycle 226 candidate validator rejected candidate")
    return {"source_sha256":source,"source_semantic_hash":semantic,
            "lease_history_hash":lease_hash,"migration_manifest_hash":manifest_hash,
            "candidate_sha256":sha(candidate_bytes),"migration_id":migration["migration_id"],
            "source_schema_version":1,"target_schema_version":2}

def signing_bytes(receipt: dict) -> bytes:
    if not isinstance(receipt,dict) or set(receipt)!=RECEIPT_FIELDS: raise ApprovalError("Owner receipt schema mismatch")
    return canonical({k:v for k,v in receipt.items() if k!="signature"},MAX_RECEIPT_BYTES)

def verify_cycle226_owner_approval(candidate: dict, receipt: dict, *,
        candidate_validator: CandidateValidator,
        verifier: SignatureVerifier | None = None,
        nonce_registry: AtomicNonceRegistry | None = None,
        expected_owner_id: str, now: int) -> dict:
    verifier=verifier or DenyAllVerifier()
    if not isinstance(expected_owner_id,str) or not expected_owner_id: raise ApprovalError("expected Owner identity invalid")
    _safe_int(now,"now")
    if not isinstance(receipt,dict) or set(receipt)!=RECEIPT_FIELDS: raise ApprovalError("Owner receipt schema mismatch")
    if not isinstance(verifier,DenyAllVerifier) and nonce_registry is None:
        raise ApprovalError("explicit atomic nonce registry required")
    for field in ("owner_id","actor","key_id","scope","nonce","signature","migration_id"):
        value=receipt[field]
        if not isinstance(value,str) or not value or value.strip()!=value or len(value.encode("utf-8"))>256:
            raise ApprovalError(f"{field} invalid")
    if not HEX.fullmatch(receipt["signature"]): raise ApprovalError("signature encoding invalid")
    for field in ("source_sha256","candidate_sha256","source_semantic_hash","lease_history_hash","migration_manifest_hash"):
        _digest(receipt[field],field)
    for field in ("source_schema_version","target_schema_version","issued_at","expires_at"): _safe_int(receipt[field],field)
    if receipt["owner_id"]!=expected_owner_id or receipt["actor"]!=f"owner:{expected_owner_id}":
        raise ApprovalError("Owner identity mismatch")
    if receipt["scope"]!="apply-migration": raise ApprovalError("Owner approval scope mismatch")
    if receipt["source_schema_version"]!=1 or receipt["target_schema_version"]!=2: raise ApprovalError("Owner schema binding mismatch")
    if receipt["expires_at"]<=receipt["issued_at"] or receipt["issued_at"]>now or receipt["expires_at"]<=now:
        raise ApprovalError("Owner receipt outside validity window")
    if receipt["expires_at"]-receipt["issued_at"]>MAX_LIFETIME: raise ApprovalError("Owner receipt lifetime exceeds policy")
    bindings=actual_cycle226_bindings(candidate,candidate_validator)
    for key,value in bindings.items():
        if receipt[key]!=value or type(receipt[key]) is not type(value): raise ApprovalError(f"Owner receipt does not bind {key}")
    if not verifier.verify(receipt["key_id"],signing_bytes(receipt),receipt["signature"]):
        raise ApprovalError("Owner signature verification failed")
    if nonce_registry is None: raise ApprovalError("nonce registry unavailable")
    nonce_registry.consume(receipt["nonce"])
    return {"status":"APPROVAL_VERIFIED_TEST_FIXTURE" if isinstance(nonce_registry,InMemoryNonceRegistry) else "APPROVAL_VERIFIED",
            "owner_id":expected_owner_id,"migration_id":bindings["migration_id"],
            "candidate_sha256":bindings["candidate_sha256"],"nonce_consumed":True,
            "writes_performed":False,"note":"Verification only; no migration, persistence or cutover occurred."}
