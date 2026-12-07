"""In-memory atomic authorization-fence simulator; no migration executor or persistence."""
from __future__ import annotations

import copy
import hashlib
import json
import math
import threading


class FenceError(ValueError):
    pass


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True,
                      allow_nan=False).encode("utf-8")


def digest(value) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


class AtomicAuthorizationFence:
    """Serializes revocation/rotation and an in-memory authorization commit marker.

    The same lock covers the final trust-state check and marker append. This models
    linearizable ordering only inside one process; production needs a durable shared
    transaction/consensus fence spanning all workers and the actual commit boundary.
    """
    def __init__(self, keys: dict[str, dict]):
        self._lock = threading.RLock()
        self._keys = {}
        self._events = []
        self._committed = {}
        for key_id, info in keys.items():
            if (not isinstance(key_id, str) or not key_id or not isinstance(info, dict)
                    or not isinstance(info.get("owner_id"), str) or not info["owner_id"]
                    or isinstance(info.get("version"), bool) or not isinstance(info.get("version"), int)
                    or info["version"] < 1):
                raise FenceError("Invalid initial key record")
            self._keys[key_id] = {"owner_id": info["owner_id"], "version": info["version"],
                                  "status": "ACTIVE", "event_seq": 0, "event_hash": "0" * 64}
            self._append_locked("KEY_ENROLLED", key_id, info["owner_id"], info["version"])

    def _append_locked(self, event_type: str, key_id: str, owner_id: str, version: int, detail: str = ""):
        previous = self._events[-1]["event_hash"] if self._events else "0" * 64
        unsigned = {"sequence": len(self._events) + 1, "type": event_type, "key_id": key_id,
                    "owner_id": owner_id, "version": version, "detail": detail,
                    "previous_hash": previous}
        event = {**unsigned, "event_hash": digest(unsigned)}
        self._events.append(event)
        if key_id in self._keys:
            self._keys[key_id]["event_seq"] = event["sequence"]
            self._keys[key_id]["event_hash"] = event["event_hash"]
        return copy.deepcopy(event)

    def snapshot(self, key_id: str) -> dict:
        with self._lock:
            state = self._keys.get(key_id)
            if state is None:
                raise FenceError("Unknown key")
            return copy.deepcopy({"key_id": key_id, **state})

    def revoke(self, key_id: str, owner_id: str) -> dict:
        with self._lock:
            state = self._keys.get(key_id)
            if state is None or state["owner_id"] != owner_id:
                raise FenceError("Key owner mismatch")
            if state["status"] == "REVOKED":
                raise FenceError("Key already revoked")
            self._append_locked("KEY_REVOKED", key_id, owner_id, state["version"])
            state["status"] = "REVOKED"
            return copy.deepcopy({"key_id": key_id, **state})

    def rotate(self, key_id: str, owner_id: str, new_version: int) -> dict:
        with self._lock:
            state = self._keys.get(key_id)
            if state is None or state["owner_id"] != owner_id:
                raise FenceError("Key owner mismatch")
            if state["status"] != "ACTIVE":
                raise FenceError("Revoked key cannot be rotated")
            if isinstance(new_version, bool) or not isinstance(new_version, int) or new_version <= state["version"]:
                raise FenceError("Key version must increase")
            self._append_locked("KEY_ROTATED", key_id, owner_id, new_version)
            state["version"] = new_version
            return copy.deepcopy({"key_id": key_id, **state})

    def commit_authorization_marker(self, permit: dict, candidate: dict, *, now: int | float) -> dict:
        """Atomically recheck permit and append a simulated commit marker; no real writes."""
        if isinstance(now, bool) or not isinstance(now, (int, float)) or not math.isfinite(now):
            raise FenceError("Invalid commit time")
        with self._lock:
            if not isinstance(permit, dict) or permit.get("status") != "PERMIT_ISSUED_IN_MEMORY":
                raise FenceError("Invalid permit")
            permit_id = digest(permit)
            prior = self._committed.get(permit_id)
            if prior is not None:
                return {"status": "ALREADY_MARKED", "marker": copy.deepcopy(prior),
                        "writes_performed": False, "simulated_only": True}
            if now >= permit.get("expires_at", 0):
                raise FenceError("Permit expired before commit")
            if digest(candidate) != permit.get("candidate_digest"):
                raise FenceError("Candidate changed before commit")
            state = self._keys.get(permit.get("key_id"))
            if state is None or state["status"] != "ACTIVE":
                raise FenceError("Key revoked before commit")
            if state["owner_id"] != permit.get("owner_id") or state["version"] != permit.get("key_version"):
                raise FenceError("Key owner or version changed before commit")
            if (state["event_seq"] != permit.get("key_event_seq")
                    or state["event_hash"] != permit.get("key_event_hash")):
                raise FenceError("Key trust evidence changed before commit")
            marker = self._append_locked("MIGRATION_AUTHORIZATION_COMMIT_MARKER",
                                         permit["key_id"], permit["owner_id"],
                                         permit["key_version"], permit_id)
            self._committed[permit_id] = marker
            return {"status": "AUTHORIZATION_MARKED_IN_MEMORY", "marker": copy.deepcopy(marker),
                    "execution_authorized": False, "writes_performed": False,
                    "simulated_only": True,
                    "note": "Only an in-memory ordering marker was appended; no migration was executed."}

    def events(self) -> list[dict]:
        with self._lock:
            return copy.deepcopy(self._events)

    def verify_event_chain(self) -> bool:
        with self._lock:
            previous = "0" * 64
            for index, event in enumerate(self._events, 1):
                unsigned = {k: v for k, v in event.items() if k != "event_hash"}
                if (event.get("sequence") != index or event.get("previous_hash") != previous
                        or event.get("event_hash") != digest(unsigned)):
                    raise FenceError("Authorization fence event chain integrity failure")
                previous = event["event_hash"]
            return True
