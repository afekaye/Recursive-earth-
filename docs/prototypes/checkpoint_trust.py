"""Keyed checkpoint-prefix attestation prototype; synthetic HMAC is test-only."""
from __future__ import annotations
import hashlib
import hmac
from typing import Protocol

from bounded_validation import bounded_json_dumps, require_int
from journal_v2_approval import InMemoryNonceRegistry


class CheckpointTrustError(ValueError):
    pass


class CheckpointAttestationVerifier(Protocol):
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool: ...


class DenyAllCheckpointVerifier:
    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        return False


class SyntheticHmacCheckpointVerifier:
    """Synthetic test key only; not Owner identity or production key custody."""
    def __init__(self, keys: dict[str, bytes]):
        self.keys = dict(keys)

    def verify(self, key_id: str, message: bytes, signature_hex: str) -> bool:
        key = self.keys.get(key_id)
        if key is None or not isinstance(signature_hex, str):
            return False
        expected = hmac.new(key, message, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, signature_hex)


RECEIPT_FIELDS = {"owner_id", "actor", "key_id", "scope", "checkpoint_sha256",
                  "prefix_sequence", "issued_at", "expires_at", "nonce", "signature"}


def _canonical(value):
    try:
        return bounded_json_dumps(value, max_bytes=2 * 1024 * 1024).encode("utf-8")
    except ValueError as exc:
        raise CheckpointTrustError("Checkpoint or receipt exceeds strict JSON budget") from exc


def checkpoint_digest(checkpoint: dict) -> str:
    if not isinstance(checkpoint, dict):
        raise CheckpointTrustError("Checkpoint must be an object")
    try:
        require_int(checkpoint.get("version"), minimum=1, field="checkpoint version")
        require_int(checkpoint.get("global_seq"), minimum=0, field="checkpoint sequence")
    except ValueError as exc:
        raise CheckpointTrustError(str(exc)) from exc
    state_hash = checkpoint.get("state_hash")
    if (not isinstance(state_hash, str) or len(state_hash) != 64
            or any(ch not in "0123456789abcdef" for ch in state_hash)):
        raise CheckpointTrustError("Checkpoint state hash is invalid")
    return hashlib.sha256(_canonical(checkpoint)).hexdigest()


def signing_bytes(receipt: dict) -> bytes:
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise CheckpointTrustError("Checkpoint attestation schema mismatch")
    return _canonical({k: v for k, v in receipt.items() if k != "signature"})


def verify_checkpoint_attestation(checkpoint: dict, receipt: dict, *,
                                  expected_owner_id: str, now: int,
                                  verifier: CheckpointAttestationVerifier | None = None,
                                  nonce_registry: InMemoryNonceRegistry | None = None,
                                  max_lifetime_seconds: int = 900) -> dict:
    verifier = verifier or DenyAllCheckpointVerifier()
    nonce_registry = nonce_registry or InMemoryNonceRegistry()
    if not isinstance(receipt, dict) or set(receipt) != RECEIPT_FIELDS:
        raise CheckpointTrustError("Checkpoint attestation schema mismatch")
    for key in ("owner_id", "actor", "key_id", "scope", "checkpoint_sha256", "nonce", "signature"):
        if not isinstance(receipt[key], str) or not receipt[key]:
            raise CheckpointTrustError("Checkpoint attestation claim is invalid")
    if receipt["scope"] != "verify-checkpoint-prefix":
        raise CheckpointTrustError("Checkpoint attestation scope mismatch")
    if receipt["owner_id"] != expected_owner_id or receipt["actor"] != "owner:" + expected_owner_id:
        raise CheckpointTrustError("Checkpoint Owner identity mismatch")
    for value, minimum, field in ((receipt["prefix_sequence"], 0, "prefix sequence"),
                                  (receipt["issued_at"], 0, "issue time"),
                                  (receipt["expires_at"], 1, "expiry time"),
                                  (now, 0, "verification time"),
                                  (max_lifetime_seconds, 1, "maximum lifetime")):
        try:
            require_int(value, minimum=minimum, field=field)
        except ValueError as exc:
            raise CheckpointTrustError(str(exc)) from exc
    if receipt["expires_at"] <= receipt["issued_at"] or receipt["issued_at"] > now or receipt["expires_at"] <= now:
        raise CheckpointTrustError("Checkpoint attestation is outside its validity window")
    if receipt["expires_at"] - receipt["issued_at"] > max_lifetime_seconds:
        raise CheckpointTrustError("Checkpoint attestation lifetime exceeds policy")
    digest = checkpoint_digest(checkpoint)
    if receipt["checkpoint_sha256"] != digest or receipt["prefix_sequence"] != checkpoint["global_seq"]:
        raise CheckpointTrustError("Attestation does not bind exact checkpoint prefix")
    if len(receipt["nonce"]) > 256:
        raise CheckpointTrustError("Checkpoint nonce exceeds size limit")
    message = signing_bytes(receipt)
    if not verifier.verify(receipt["key_id"], message, receipt["signature"]):
        raise CheckpointTrustError("Checkpoint attestation signature verification failed")
    try:
        nonce_registry.consume(receipt["nonce"])
    except ValueError as exc:
        raise CheckpointTrustError("Checkpoint nonce has already been used") from exc
    return {"status": "KEYED_CHECKPOINT_PREFIX_VERIFIED_IN_MEMORY",
            "checkpoint_sha256": digest, "prefix_sequence": checkpoint["global_seq"],
            "owner_id": expected_owner_id, "writes_performed": False}


def make_synthetic_signature(receipt: dict, key: bytes) -> str:
    return hmac.new(key, signing_bytes(receipt), hashlib.sha256).hexdigest()
