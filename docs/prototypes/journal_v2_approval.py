"""Bounded, strict migration-approval verification prototype.

Verification only: no migration execution, project-state writes, or production
key custody. InMemoryNonceRegistry is a concurrency-safe test fixture only.
"""
from __future__ import annotations
from typing import Protocol, Any
import hashlib, hmac, json, math, re, threading

MAX_CANDIDATE_BYTES = 1_048_576
MAX_RECEIPT_BYTES = 16_384
MAX_JSON_DEPTH = 32
MAX_JSON_NODES = 50_000
MAX_STRING_BYTES = 16_384
MAX_INTEGER = (1 << 53) - 1
MAX_LEASE_HISTORY_ITEMS = 4_096
MAX_LEASE_HISTORY_BYTES = 524_288
MAX_EVENTS = 10_000
MAX_RECEIPT_LIFETIME_SECONDS = 900
_HEX_256 = re.compile(r"^[0-9a-f]{64}$")
_HEX_SIGNATURE = re.compile(r"^[0-9a-f]{64}$")

class ApprovalError(ValueError):
    pass

class MigrationApprovalVerifier(Protocol):
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool: ...

class AtomicNonceRegistry(Protocol):
    def consume(self, nonce: str) -> None:
        """Atomically reserve a nonce or raise ApprovalError if already reserved."""
        ...

class DenyAllApprovalVerifier:
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        return False

class InMemoryNonceRegistry:
    """Thread-safe test fixture only; production needs durable shared atomic storage."""
    def __init__(self) -> None:
        self._used: set[str] = set()
        self._lock = threading.Lock()

    def contains(self, nonce: str) -> bool:
        with self._lock:
            return nonce in self._used

    def consume(self, nonce: str) -> None:
        with self._lock:
            if nonce in self._used:
                raise ApprovalError("Approval nonce has already been used")
            self._used.add(nonce)

class SyntheticHmacApprovalVerifier:
    """Synthetic-key verifier for tests only; not production Owner authentication."""
    def __init__(self, keys: dict[str, bytes]):
        self._keys = dict(keys)

    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        key = self._keys.get(key_id)
        if key is None or not isinstance(signature_hex, str) or not _HEX_SIGNATURE.fullmatch(signature_hex):
            return False
        expected = hmac.new(key, message, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, signature_hex)

RECEIPT_FIELDS = {
    "owner_id", "actor", "key_id", "scope", "source_sha256", "candidate_sha256",
    "lease_history_hash", "migration_id", "source_schema_version", "target_schema_version",
    "issued_at", "expires_at", "nonce", "signature",
}
CANDIDATE_FIELDS = {"version", "events", "lease_history", "migration"}
MIGRATION_FIELDS = {
    "source_sha256", "lease_history_hash", "migration_id",
    "source_schema_version", "target_schema_version",
}

def _reject_constant(value: str):
    raise ApprovalError(f"Non-finite JSON number is forbidden: {value}")

def _parse_finite_float(value: str) -> float:
    parsed = float(value)
    if not math.isfinite(parsed):
        raise ApprovalError("Non-finite JSON number is forbidden")
    return parsed

def _no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ApprovalError(f"Duplicate JSON object key: {key}")
        result[key] = value
    return result

def _validate_json_value(value: Any) -> tuple[int, int]:
    nodes = 0
    string_bytes = 0
    stack = [(value, 0)]
    while stack:
        current, depth = stack.pop()
        nodes += 1
        if nodes > MAX_JSON_NODES:
            raise ApprovalError("JSON node count exceeds policy")
        if depth > MAX_JSON_DEPTH:
            raise ApprovalError("JSON nesting depth exceeds policy")
        if current is None or isinstance(current, bool):
            continue
        if isinstance(current, str):
            try:
                size = len(current.encode("utf-8", errors="strict"))
            except UnicodeError as exc:
                raise ApprovalError("Invalid Unicode string") from exc
            if size > MAX_STRING_BYTES:
                raise ApprovalError("JSON string exceeds policy")
            string_bytes += size
            continue
        if isinstance(current, int):
            if abs(current) > MAX_INTEGER:
                raise ApprovalError("JSON integer exceeds safe range")
            continue
        if isinstance(current, float):
            if not math.isfinite(current):
                raise ApprovalError("Non-finite JSON number is forbidden")
            continue
        if isinstance(current, list):
            stack.extend((item, depth + 1) for item in current)
            continue
        if isinstance(current, dict):
            for key, item in current.items():
                if not isinstance(key, str):
                    raise ApprovalError("JSON object keys must be strings")
                try:
                    key_size = len(key.encode("utf-8", errors="strict"))
                except UnicodeError as exc:
                    raise ApprovalError("Invalid Unicode object key") from exc
                if key_size > MAX_STRING_BYTES:
                    raise ApprovalError("JSON object key exceeds policy")
                string_bytes += key_size
                stack.append((item, depth + 1))
            continue
        raise ApprovalError(f"Unsupported non-JSON value type: {type(current).__name__}")
    return nodes, string_bytes

def canonical_json(value: Any, *, max_bytes: int = MAX_CANDIDATE_BYTES) -> bytes:
    _validate_json_value(value)
    try:
        encoded = json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8", errors="strict")
    except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
        raise ApprovalError("Value cannot be represented as strict canonical JSON") from exc
    if len(encoded) > max_bytes:
        raise ApprovalError("Canonical JSON exceeds byte limit")
    return encoded

def parse_strict_json(raw: bytes, *, max_bytes: int = MAX_CANDIDATE_BYTES) -> Any:
    if not isinstance(raw, bytes):
        raise ApprovalError("JSON input must be bytes")
    if len(raw) > max_bytes:
        raise ApprovalError("JSON input exceeds byte limit")
    try:
        value = json.loads(
            raw.decode("utf-8", errors="strict"),
            object_pairs_hook=_no_duplicate_keys,
            parse_constant=_reject_constant,
            parse_float=_parse_finite_float,
        )
    except ApprovalError:
        raise
    except (UnicodeError, json.JSONDecodeError, RecursionError, ValueError) as exc:
        raise ApprovalError("Invalid strict JSON document") from exc
    _validate_json_value(value)
    return value

def sha256_hex(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()

def _require_digest(value: Any, field: str) -> str:
    if not isinstance(value, str) or not _HEX_256.fullmatch(value):
        raise ApprovalError(f"{field} must be a lowercase SHA-256 digest")
    return value

def _require_nonempty_string(value: Any, field: str, *, max_bytes: int = 256) -> str:
    if not isinstance(value, str) or not value or value.strip() != value:
        raise ApprovalError(f"{field} must be a non-empty trimmed string")
    if len(value.encode("utf-8", errors="strict")) > max_bytes:
        raise ApprovalError(f"{field} exceeds policy")
    return value

def candidate_bindings(candidate: dict) -> dict:
    if not isinstance(candidate, dict) or set(candidate) != CANDIDATE_FIELDS:
        raise ApprovalError("Migration candidate schema mismatch")
    if isinstance(candidate["version"], bool) or not isinstance(candidate["version"], int) or candidate["version"] != 2:
        raise ApprovalError("Migration candidate version must be integer 2")
    if not isinstance(candidate["events"], list) or len(candidate["events"]) > MAX_EVENTS:
        raise ApprovalError("Migration candidate events exceed policy")
    if not isinstance(candidate["lease_history"], list) or len(candidate["lease_history"]) > MAX_LEASE_HISTORY_ITEMS:
        raise ApprovalError("Migration lease history exceeds item limit")
    if any(not isinstance(item, dict) for item in candidate["lease_history"]):
        raise ApprovalError("Migration lease history entries must be objects")
    if not isinstance(candidate["migration"], dict) or set(candidate["migration"]) != MIGRATION_FIELDS:
        raise ApprovalError("Migration metadata schema mismatch")
    raw = canonical_json(candidate, max_bytes=MAX_CANDIDATE_BYTES)
    lease_raw = canonical_json(candidate["lease_history"], max_bytes=MAX_LEASE_HISTORY_BYTES)
    migration = candidate["migration"]
    source_digest = _require_digest(migration["source_sha256"], "source_sha256")
    lease_digest = _require_digest(migration["lease_history_hash"], "lease_history_hash")
    if sha256_hex(lease_raw) != lease_digest:
        raise ApprovalError("Lease history digest does not match candidate history")
    migration_id = _require_nonempty_string(migration["migration_id"], "migration_id")
    source_version = migration["source_schema_version"]
    target_version = migration["target_schema_version"]
    for field, value in (("source_schema_version", source_version), ("target_schema_version", target_version)):
        if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > MAX_INTEGER:
            raise ApprovalError(f"{field} must be a non-negative safe integer")
    if target_version <= source_version:
        raise ApprovalError("Target schema version must be newer than source")
    return {
        "source_sha256": source_digest,
        "candidate_sha256": sha256_hex(raw),
        "lease_history_hash": lease_digest,
        "migration_id": migration_id,
        "source_schema_version": source_version,
        "target_schema_version": target_version,
    }

def approval_signing_bytes(receipt: dict) -> bytes:
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise ApprovalError("Approval receipt schema mismatch")
    unsigned = {key: value for key, value in receipt.items() if key != "signature"}
    return canonical_json(unsigned, max_bytes=MAX_RECEIPT_BYTES)

def verify_migration_approval(
    candidate: dict,
    receipt: dict,
    verifier: MigrationApprovalVerifier | None = None,
    nonce_registry: AtomicNonceRegistry | None = None,
    *,
    expected_owner_id: str,
    now: int,
    max_lifetime_seconds: int = MAX_RECEIPT_LIFETIME_SECONDS,
) -> dict:
    """Verify a one-time receipt; performs no migration, persistence, or cutover."""
    verifier = verifier or DenyAllApprovalVerifier()
    if isinstance(now, bool) or not isinstance(now, int) or now < 0 or now > MAX_INTEGER:
        raise ApprovalError("Verification time must be a non-negative safe integer")
    if (isinstance(max_lifetime_seconds, bool) or not isinstance(max_lifetime_seconds, int)
            or max_lifetime_seconds <= 0 or max_lifetime_seconds > MAX_RECEIPT_LIFETIME_SECONDS):
        raise ApprovalError("Maximum receipt lifetime is invalid")
    if not isinstance(expected_owner_id, str) or not expected_owner_id:
        raise ApprovalError("Expected Owner identity is invalid")
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise ApprovalError("Approval receipt schema mismatch")
    if not isinstance(verifier, DenyAllApprovalVerifier) and nonce_registry is None:
        raise ApprovalError("An explicit atomic nonce registry is required")
    if nonce_registry is None:
        nonce_registry = InMemoryNonceRegistry()
    for field in ("owner_id", "actor", "key_id", "scope", "nonce", "signature", "migration_id"):
        _require_nonempty_string(receipt.get(field), field)
    for field in ("source_sha256", "candidate_sha256", "lease_history_hash"):
        _require_digest(receipt.get(field), field)
    if not _HEX_SIGNATURE.fullmatch(receipt["signature"]):
        raise ApprovalError("Signature encoding is invalid")
    for field in ("source_schema_version", "target_schema_version", "issued_at", "expires_at"):
        value = receipt[field]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > MAX_INTEGER:
            raise ApprovalError(f"{field} must be a non-negative safe integer")
    if receipt["target_schema_version"] <= receipt["source_schema_version"]:
        raise ApprovalError("Target schema version must be newer than source")
    if receipt["owner_id"] != expected_owner_id or receipt["actor"] != f"owner:{expected_owner_id}":
        raise ApprovalError("Approval Owner identity mismatch")
    if receipt["scope"] != "apply-migration":
        raise ApprovalError("Approval scope mismatch")
    if receipt["expires_at"] <= receipt["issued_at"]:
        raise ApprovalError("Approval expiry must follow issue time")
    if receipt["issued_at"] > now:
        raise ApprovalError("Approval receipt is not yet valid")
    if receipt["expires_at"] <= now:
        raise ApprovalError("Approval receipt has expired")
    if receipt["expires_at"] - receipt["issued_at"] > max_lifetime_seconds:
        raise ApprovalError("Approval receipt lifetime exceeds policy")
    expected = candidate_bindings(candidate)
    for key, value in expected.items():
        if receipt[key] != value or type(receipt[key]) is not type(value):
            raise ApprovalError(f"Approval does not bind candidate field: {key}")
    message = approval_signing_bytes(receipt)
    if not verifier.verify(receipt["key_id"], message, receipt["signature"]):
        raise ApprovalError("Approval signature verification failed")
    # Production implementation must make this one transaction in durable shared storage.
    nonce_registry.consume(receipt["nonce"])
    return {
        "status": "APPROVAL_VERIFIED_TEST_FIXTURE" if isinstance(nonce_registry, InMemoryNonceRegistry) else "APPROVAL_VERIFIED",
        "owner_id": expected_owner_id,
        "migration_id": expected["migration_id"],
        "candidate_sha256": expected["candidate_sha256"],
        "nonce_consumed": True,
        "writes_performed": False,
        "note": "Verification only; no migration, persistence, or cutover occurred.",
    }
