"""Synthetic key revocation/rotation lifecycle proof for migration approvals.

Read-only security prototype. It issues short-lived in-memory permits but never
executes a migration. Trust records, signatures and key material are test fixtures.
"""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
import math


class LifecycleError(ValueError):
    pass


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False).encode("utf-8")


def digest(value) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


class SyntheticKeyTrustLedger:
    """Append-only test ledger for key enrollment, rotation and revocation evidence."""
    def __init__(self, keys: dict[str, dict]):
        self.keys = {}
        self.events = []
        for key_id, info in keys.items():
            if (not isinstance(key_id, str) or not key_id or not isinstance(info, dict)
                    or not isinstance(info.get("owner_id"), str) or not info["owner_id"]
                    or isinstance(info.get("version"), bool) or not isinstance(info.get("version"), int)
                    or info["version"] < 1):
                raise LifecycleError("Invalid initial key trust record")
            self.keys[key_id] = {"owner_id": info["owner_id"], "version": info["version"],
                                 "status": "ACTIVE", "event_seq": 0, "event_hash": "0" * 64}
            self._append("KEY_ENROLLED", key_id, info["owner_id"], info["version"])

    def _append(self, event_type: str, key_id: str, owner_id: str, version: int):
        previous = self.events[-1]["event_hash"] if self.events else "0" * 64
        unsigned = {"sequence": len(self.events) + 1, "type": event_type, "key_id": key_id,
                    "owner_id": owner_id, "version": version, "previous_hash": previous}
        event = {**unsigned, "event_hash": digest(unsigned)}
        self.events.append(event)
        state = self.keys[key_id]
        state["event_seq"] = event["sequence"]
        state["event_hash"] = event["event_hash"]
        return copy.deepcopy(event)

    def rotate(self, key_id: str, owner_id: str, new_version: int):
        state = self.keys.get(key_id)
        if not state or state["owner_id"] != owner_id:
            raise LifecycleError("Key owner mismatch")
        if state["status"] != "ACTIVE":
            raise LifecycleError("Revoked key cannot be rotated in place")
        if isinstance(new_version, bool) or not isinstance(new_version, int) or new_version <= state["version"]:
            raise LifecycleError("Key version must increase monotonically")
        self._append("KEY_ROTATED", key_id, owner_id, new_version)
        state["version"] = new_version
        return self.snapshot(key_id)

    def revoke(self, key_id: str, owner_id: str):
        state = self.keys.get(key_id)
        if not state or state["owner_id"] != owner_id:
            raise LifecycleError("Key owner mismatch")
        if state["status"] == "REVOKED":
            raise LifecycleError("Key is already revoked")
        self._append("KEY_REVOKED", key_id, owner_id, state["version"])
        state["status"] = "REVOKED"
        return self.snapshot(key_id)

    def snapshot(self, key_id: str) -> dict:
        if key_id not in self.keys:
            raise LifecycleError("Unknown signing key")
        return copy.deepcopy({"key_id": key_id, **self.keys[key_id]})

    def verify_history(self) -> bool:
        """Verify the hash chain, replay legal transitions, and compare live projection."""
        previous = "0" * 64
        replayed = {}
        required = {"sequence", "type", "key_id", "owner_id", "version",
                    "previous_hash", "event_hash"}
        for index, event in enumerate(self.events, 1):
            if not isinstance(event, dict) or set(event) != required:
                raise LifecycleError("Key trust history integrity failure")
            sequence = event["sequence"]
            version = event["version"]
            key_id = event["key_id"]
            owner_id = event["owner_id"]
            if (isinstance(sequence, bool) or not isinstance(sequence, int) or sequence != index
                    or not isinstance(key_id, str) or not key_id
                    or not isinstance(owner_id, str) or not owner_id
                    or isinstance(version, bool) or not isinstance(version, int) or version < 1
                    or event["previous_hash"] != previous):
                raise LifecycleError("Key trust history integrity failure")
            unsigned = {k: v for k, v in event.items() if k != "event_hash"}
            if event["event_hash"] != digest(unsigned):
                raise LifecycleError("Key trust history integrity failure")

            event_type = event["type"]
            state = replayed.get(key_id)
            if event_type == "KEY_ENROLLED":
                if state is not None:
                    raise LifecycleError("Duplicate key enrollment in trust history")
                state = {"owner_id": owner_id, "version": version, "status": "ACTIVE",
                         "event_seq": index, "event_hash": event["event_hash"]}
                replayed[key_id] = state
            elif event_type == "KEY_ROTATED":
                if (state is None or state["status"] != "ACTIVE"
                        or state["owner_id"] != owner_id or version <= state["version"]):
                    raise LifecycleError("Invalid key rotation transition in trust history")
                state["version"] = version
                state["event_seq"] = index
                state["event_hash"] = event["event_hash"]
            elif event_type == "KEY_REVOKED":
                if (state is None or state["status"] != "ACTIVE"
                        or state["owner_id"] != owner_id or version != state["version"]):
                    raise LifecycleError("Invalid key revocation transition in trust history")
                state["status"] = "REVOKED"
                state["event_seq"] = index
                state["event_hash"] = event["event_hash"]
            else:
                raise LifecycleError("Unknown key trust event type")
            previous = event["event_hash"]

        if replayed != self.keys:
            raise LifecycleError("Key trust state projection does not match event history")
        return True


class SyntheticReceiptVerifier:
    """Synthetic HMAC verifier; not production cryptography or key custody."""
    def __init__(self, keys: dict[str, bytes]):
        self.keys = dict(keys)

    def sign(self, receipt: dict) -> str:
        unsigned = {k: v for k, v in receipt.items() if k != "signature"}
        key = self.keys.get(receipt.get("key_id"))
        if key is None:
            raise LifecycleError("Unknown synthetic signing key")
        return hmac.new(key, canonical(unsigned), hashlib.sha256).hexdigest()

    def verify(self, receipt: dict) -> bool:
        key = self.keys.get(receipt.get("key_id"))
        if key is None or not isinstance(receipt.get("signature"), str):
            return False
        expected = hmac.new(key, canonical({k: v for k, v in receipt.items() if k != "signature"}), hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, receipt["signature"])


class NonceLedger:
    def __init__(self):
        self.used = set()

    def consume(self, nonce: str):
        if nonce in self.used:
            raise LifecycleError("Approval nonce replay")
        self.used.add(nonce)


def issue_permit(receipt: dict, candidate: dict, trust: SyntheticKeyTrustLedger,
                 signature_verifier: SyntheticReceiptVerifier, nonces: NonceLedger,
                 *, expected_owner_id: str, now: int | float, permit_ttl: int = 30) -> dict:
    """Verify a key-version-bound receipt and issue a short-lived in-memory permit."""
    if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now):
        raise LifecycleError("Invalid verification time")
    if isinstance(permit_ttl, bool) or not isinstance(permit_ttl, int) or permit_ttl <= 0:
        raise LifecycleError("Invalid permit lifetime")
    required = {"owner_id", "actor", "key_id", "key_version", "scope", "source_sha256",
                "candidate_sha256", "lease_history_hash", "migration_id", "source_schema_version",
                "target_schema_version", "issued_at", "expires_at", "nonce", "signature"}
    if not isinstance(receipt, dict) or set(receipt) != required:
        raise LifecycleError("Key-version-bound receipt schema mismatch")
    if receipt["owner_id"] != expected_owner_id or receipt["actor"] != f"owner:{expected_owner_id}":
        raise LifecycleError("Owner identity mismatch")
    if receipt["scope"] != "apply-migration":
        raise LifecycleError("Approval scope mismatch")
    if receipt["expires_at"] <= now or receipt["issued_at"] > now or receipt["expires_at"] <= receipt["issued_at"]:
        raise LifecycleError("Approval receipt outside validity window")
    if isinstance(receipt["key_version"], bool) or not isinstance(receipt["key_version"], int):
        raise LifecycleError("Invalid signing key version")
    migration = candidate.get("migration") if isinstance(candidate, dict) else None
    if not isinstance(migration, dict):
        raise LifecycleError("Candidate migration metadata missing")
    expected = {"source_sha256": migration.get("source_sha256"),
                "candidate_sha256": digest(candidate),
                "lease_history_hash": migration.get("lease_history_hash"),
                "migration_id": migration.get("migration_id"),
                "source_schema_version": migration.get("source_schema_version"),
                "target_schema_version": migration.get("target_schema_version")}
    for field, value in expected.items():
        if receipt.get(field) != value:
            raise LifecycleError(f"Receipt candidate binding mismatch: {field}")
    if not signature_verifier.verify(receipt):
        raise LifecycleError("Receipt signature verification failed")
    state = trust.snapshot(receipt["key_id"])
    if state["owner_id"] != expected_owner_id or state["status"] != "ACTIVE":
        raise LifecycleError("Signing key is not active for this Owner")
    if state["version"] != receipt["key_version"]:
        raise LifecycleError("Signing key version has been rotated")
    nonces.consume(receipt["nonce"])
    return {"status": "PERMIT_ISSUED_IN_MEMORY", "owner_id": expected_owner_id,
            "key_id": receipt["key_id"], "key_version": state["version"],
            "key_event_seq": state["event_seq"], "key_event_hash": state["event_hash"],
            "receipt_digest": digest(receipt), "candidate_digest": expected["candidate_sha256"],
            "migration_id": expected["migration_id"], "issued_at": now,
            "expires_at": min(receipt["expires_at"], now + permit_ttl),
            "writes_performed": False}


def revalidate_permit(permit: dict, candidate: dict, trust: SyntheticKeyTrustLedger,
                      *, now: int | float) -> dict:
    """Re-check key state immediately before any separately authorized execution."""
    if not isinstance(permit, dict) or permit.get("status") != "PERMIT_ISSUED_IN_MEMORY":
        raise LifecycleError("Invalid execution permit")
    if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now):
        raise LifecycleError("Invalid revalidation time")
    if now >= permit["expires_at"]:
        raise LifecycleError("Execution permit expired")
    if digest(candidate) != permit["candidate_digest"]:
        raise LifecycleError("Candidate changed after approval")
    state = trust.snapshot(permit["key_id"])
    if state["status"] != "ACTIVE":
        raise LifecycleError("Signing key was revoked after approval")
    if state["version"] != permit["key_version"]:
        raise LifecycleError("Signing key rotated after approval")
    if state["event_seq"] != permit["key_event_seq"] or state["event_hash"] != permit["key_event_hash"]:
        raise LifecycleError("Signing key trust evidence changed after approval")
    trust.verify_history()
    return {"status": "PERMIT_REVALIDATED_IN_MEMORY", "migration_id": permit["migration_id"],
            "writes_performed": False, "execution_authorized": False,
            "note": "Revalidation only; a separate Owner-authorized executor is not implemented."}
