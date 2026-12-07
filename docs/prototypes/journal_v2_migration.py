"""Read-only v1->v2 migration simulator; never writes or applies a migration."""
from __future__ import annotations
import hashlib
import json
import math

from innovation_engine_journal_model import InnovationJournal, JournalError
from lease_history_validator import LeaseHistoryLedger, LeaseHistoryError, LeaseCertificateVerifier


class MigrationError(ValueError):
    pass


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def _quarantined(source_sha256, reason):
    return {"status": "QUARANTINED_LEGACY_READ_ONLY", "source_sha256": source_sha256,
            "reasons": [reason], "candidate": None, "writes_performed": False}


def validate_v2_candidate(candidate, verifier: LeaseCertificateVerifier):
    if not isinstance(candidate, dict):
        raise MigrationError("V2 candidate must be an object")
    required = {"version", "members", "quorum", "events", "leases", "checkpoints",
                "paused", "lease_history", "migration"}
    if set(candidate) != required or candidate.get("version") != 2:
        raise MigrationError("V2 root schema mismatch")
    migration = candidate["migration"]
    migration_fields = {"source_schema_version", "target_schema_version", "source_sha256",
                        "source_semantic_hash", "lease_history_hash", "migration_id",
                        "migrated_at", "status", "manifest_hash"}
    if not isinstance(migration, dict) or set(migration) != migration_fields:
        raise MigrationError("V2 migration metadata schema mismatch")
    if (migration["source_schema_version"] != 1 or migration["target_schema_version"] != 2
            or migration["status"] != "CANDIDATE_AWAITING_OWNER_APPROVAL"
            or not isinstance(migration["migration_id"], str) or not migration["migration_id"]
            or isinstance(migration["migrated_at"], bool)
            or not isinstance(migration["migrated_at"], (int, float))
            or not math.isfinite(migration["migrated_at"])):
        raise MigrationError("Invalid V2 migration metadata")
    expected_manifest_hash = _sha256(_canonical(
        {k: v for k, v in migration.items() if k != "manifest_hash"}).encode())
    if migration["manifest_hash"] != expected_manifest_hash:
        raise MigrationError("Migration metadata digest mismatch")
    for key in ("source_sha256", "source_semantic_hash", "lease_history_hash"):
        value = migration[key]
        if not isinstance(value, str) or len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
            raise MigrationError("Invalid migration digest")
    v1_reconstruction = {k: candidate[k] for k in
                         ("members", "quorum", "events", "leases", "checkpoints", "paused")}
    v1_reconstruction = {"version": 1, **v1_reconstruction}
    if _sha256(_canonical(v1_reconstruction).encode()) != migration["source_semantic_hash"]:
        raise MigrationError("V1 source semantic digest mismatch")
    if LeaseHistoryLedger.digest(candidate["lease_history"]) != migration["lease_history_hash"]:
        raise MigrationError("Lease history digest mismatch")
    lease_doc = {"version": 1, "members": candidate["members"],
                 "quorum": candidate["quorum"], "records": candidate["lease_history"]}
    history = LeaseHistoryLedger.restore_json(_canonical(lease_doc), verifier)
    for event in candidate["events"]:
        history.validate_event_lease(event)
    if set(history.current) != set(candidate["leases"]):
        raise MigrationError("Current lease set differs from lease history")
    for task_id, lease in candidate["leases"].items():
        record = history.current[task_id]
        for field in ("task_id", "holder", "epoch", "expires_at", "certificate_id", "acknowledgements"):
            if lease.get(field) != record.get(field):
                raise MigrationError("Current lease does not match latest historical grant")
    return True


def prepare_v1_to_v2(raw_v1: str, lease_history_raw: str | None,
                     verifier: LeaseCertificateVerifier, migration_id: str,
                     migrated_at: int | float):
    if not isinstance(raw_v1, str):
        return _quarantined("0" * 64, "Legacy source must be text")
    source_sha = _sha256(raw_v1.encode("utf-8"))
    try:
        source = json.loads(raw_v1)
        if not isinstance(source, dict) or source.get("version") != 1:
            raise MigrationError("Source is not a version-1 journal")
        InnovationJournal.restore_json(raw_v1)
    except (ValueError, TypeError, KeyError, JournalError, json.JSONDecodeError, RecursionError) as exc:
        return _quarantined(source_sha, f"Legacy journal validation failed: {exc}")
    if not isinstance(lease_history_raw, str) or not lease_history_raw:
        return _quarantined(source_sha, "Verified historical lease evidence is missing")
    if not isinstance(migration_id, str) or not migration_id:
        return _quarantined(source_sha, "Migration ID is missing")
    if (isinstance(migrated_at, bool) or not isinstance(migrated_at, (int, float))
            or not math.isfinite(migrated_at)):
        return _quarantined(source_sha, "Migration timestamp is invalid")
    try:
        history = LeaseHistoryLedger.restore_json(lease_history_raw, verifier)
        if list(history.members) != source["members"] or history.quorum != source["quorum"]:
            raise MigrationError("Lease evidence voter configuration differs from source journal")
        for event in source["events"]:
            history.validate_event_lease(event)
        if set(history.current) != set(source["leases"]):
            raise MigrationError("Lease evidence does not cover every current lease")
        for task_id, lease in source["leases"].items():
            record = history.current[task_id]
            for field in ("task_id", "holder", "epoch", "expires_at", "certificate_id", "acknowledgements"):
                if lease.get(field) != record.get(field):
                    raise MigrationError("Current lease differs from verified historical grant")
    except (LeaseHistoryError, MigrationError, ValueError, TypeError, KeyError) as exc:
        return _quarantined(source_sha, f"Lease evidence validation failed: {exc}")

    source_semantic_hash = _sha256(_canonical(source).encode())
    candidate = {"version": 2, "members": source["members"], "quorum": source["quorum"],
                 "events": source["events"], "leases": source["leases"],
                 "checkpoints": source["checkpoints"], "paused": source["paused"],
                 "lease_history": history.records,
                 "migration": {"source_schema_version": 1, "target_schema_version": 2,
                               "source_sha256": source_sha,
                               "source_semantic_hash": source_semantic_hash,
                               "lease_history_hash": LeaseHistoryLedger.digest(history.records),
                               "migration_id": migration_id, "migrated_at": migrated_at,
                               "status": "CANDIDATE_AWAITING_OWNER_APPROVAL"}}
    candidate["migration"]["manifest_hash"] = _sha256(_canonical(candidate["migration"]).encode())
    try:
        validate_v2_candidate(candidate, verifier)
    except (MigrationError, LeaseHistoryError, ValueError, TypeError, KeyError) as exc:
        return _quarantined(source_sha, f"V2 candidate validation failed: {exc}")
    return {"status": "CANDIDATE_AWAITING_OWNER_APPROVAL", "source_sha256": source_sha,
            "candidate": candidate, "writes_performed": False,
            "approval_required": True,
            "note": "In-memory candidate only. No production write or migration was performed."}
