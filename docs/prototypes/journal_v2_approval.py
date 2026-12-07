"""Fail-closed approval receipt verification for an in-memory v2 migration candidate.

This module is a security design prototype. HMAC support is for synthetic tests only;
it is not production Owner authentication, key management, or a migration executor.
"""
from __future__ import annotations

from typing import Protocol
import hashlib
import hmac
import json
import math


class ApprovalError(ValueError):
    pass


class MigrationApprovalVerifier(Protocol):
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool: ...


class DenyAllApprovalVerifier:
    """Safe default: no approval receipt is accepted."""
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        return False


class InMemoryNonceRegistry:
    """Test-only replay guard; production requires durable, atomic shared storage."""
    def __init__(self):
        self._used: set[str] = set()

    def contains(self, nonce: str) -> bool:
        return nonce in self._used

    def consume(self, nonce: str) -> None:
        if nonce in self._used:
            raise ApprovalError("Approval nonce has already been used")
        self._used.add(nonce)


class SyntheticHmacApprovalVerifier:
    """Synthetic-key verifier for tests only; never use as production Owner identity."""
    def __init__(self, keys: dict[str, bytes]):
        self._keys = dict(keys)

    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        key = self._keys.get(key_id)
        if key is None or not isinstance(signature_hex, str):
            return False
        expected = hmac.new(key, message, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, signature_hex)


RECEIPT_FIELDS = {
    "owner_id", "actor", "key_id", "scope", "source_sha256", "candidate_sha256",
    "lease_history_hash", "migration_id", "source_schema_version", "target_schema_version",
    "issued_at", "expires_at", "nonce", "signature",
}


def canonical_json(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False).encode("utf-8")


def sha256_hex(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def candidate_bindings(candidate: dict) -> dict:
    if not isinstance(candidate, dict) or not isinstance(candidate.get("migration"), dict):
        raise ApprovalError("Migration candidate is malformed")
    migration = candidate["migration"]
    required = ("source_sha256", "lease_history_hash", "migration_id",
                "source_schema_version", "target_schema_version")
    if any(key not in migration for key in required):
        raise ApprovalError("Migration candidate lacks approval-bound metadata")
    return {
        "source_sha256": migration["source_sha256"],
        "candidate_sha256": sha256_hex(canonical_json(candidate)),
        "lease_history_hash": migration["lease_history_hash"],
        "migration_id": migration["migration_id"],
        "source_schema_version": migration["source_schema_version"],
        "target_schema_version": migration["target_schema_version"],
    }


def approval_signing_bytes(receipt: dict) -> bytes:
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise ApprovalError("Approval receipt schema mismatch")
    unsigned = {key: value for key, value in receipt.items() if key != "signature"}
    return canonical_json(unsigned)


def verify_migration_approval(candidate: dict, receipt: dict,
                              verifier: MigrationApprovalVerifier | None = None,
                              nonce_registry: InMemoryNonceRegistry | None = None,
                              *, expected_owner_id: str, now: int | float,
                              max_lifetime_seconds: int = 900) -> dict:
    """Verify a one-time receipt. Successful verification consumes its nonce.

    The default verifier denies all. A real deployment must inject a production-grade
    verifier and durable atomic nonce registry; neither is implemented here.
    """
    verifier = verifier or DenyAllApprovalVerifier()
    nonce_registry = nonce_registry or InMemoryNonceRegistry()
    if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now):
        raise ApprovalError("Verification time is invalid")
    if isinstance(max_lifetime_seconds, bool) or not isinstance(max_lifetime_seconds, int) or max_lifetime_seconds <= 0:
        raise ApprovalError("Maximum receipt lifetime is invalid")
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise ApprovalError("Approval receipt schema mismatch")

    required_strings = ("owner_id", "actor", "key_id", "scope", "nonce", "signature",
                        "source_sha256", "candidate_sha256", "lease_history_hash", "migration_id")
    if any(not isinstance(receipt.get(k), str) or not receipt[k] for k in required_strings):
        raise ApprovalError("Approval receipt contains missing or invalid claims")
    for key in ("source_sha256", "candidate_sha256", "lease_history_hash"):
        value = receipt[key]
        if len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
            raise ApprovalError("Approval receipt contains an invalid digest")
    if (isinstance(receipt["source_schema_version"], bool)
            or not isinstance(receipt["source_schema_version"], int)
            or isinstance(receipt["target_schema_version"], bool)
            or not isinstance(receipt["target_schema_version"], int)):
        raise ApprovalError("Approval schema versions are invalid")
    for key in ("issued_at", "expires_at"):
        if isinstance(receipt[key], bool) or not isinstance(receipt[key], (int, float)) or not math.isfinite(receipt[key]):
            raise ApprovalError("Approval time claims are invalid")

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
    if nonce_registry.contains(receipt["nonce"]):
        raise ApprovalError("Approval nonce has already been used")

    expected = candidate_bindings(candidate)
    for key, value in expected.items():
        if receipt[key] != value:
            raise ApprovalError(f"Approval does not bind candidate field: {key}")
    message = approval_signing_bytes(receipt)
    if not verifier.verify(receipt["key_id"], message, receipt["signature"]):
        raise ApprovalError("Approval signature verification failed")

    nonce_registry.consume(receipt["nonce"])
    return {"status": "APPROVAL_VERIFIED_IN_MEMORY", "owner_id": expected_owner_id,
            "migration_id": expected["migration_id"], "candidate_sha256": expected["candidate_sha256"],
            "nonce_consumed": True, "writes_performed": False,
            "note": "Verification only; no migration, persistence, or cutover occurred."}
