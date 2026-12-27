"""Read-only dual-read and rollback proof for an in-memory v2 migration candidate."""
from __future__ import annotations
import hashlib
import json

from innovation_engine_journal_model import InnovationJournal
from journal_v2_migration import MigrationError, validate_v2_candidate
from lease_history_validator import LeaseCertificateVerifier
from bounded_validation import bounded_json_dumps, bounded_json_loads


class DualReadError(ValueError):
    pass


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _canonical(value) -> str:
    return bounded_json_dumps(value, max_bytes=16 * 1024 * 1024)


def _v1_projection(candidate):
    return {"version": 1, **{k: candidate[k] for k in
            ("members", "quorum", "events", "leases", "checkpoints", "paused")}}


def verify_rollback_source(raw_v1: str, manifest: dict) -> str:
    if not isinstance(raw_v1, str) or not isinstance(manifest, dict):
        raise DualReadError("Rollback source or manifest is invalid")
    expected = manifest.get("source_sha256")
    try:
        raw_bytes = raw_v1.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise DualReadError("Rollback source is not valid UTF-8 text") from exc
    actual = _sha256(raw_bytes)
    if actual != expected:
        raise DualReadError("Original version-1 source bytes changed")
    if len(raw_bytes) > InnovationJournal.MAX_JOURNAL_BYTES:
        raise DualReadError("Rollback source byte limit exceeded")
    try:
        bounded_json_loads(raw_v1, max_bytes=InnovationJournal.MAX_JOURNAL_BYTES,
                           max_depth=32, max_items=250_000)
    except ValueError as exc:
        raise DualReadError("Rollback source is not bounded strict JSON: " + str(exc)) from exc
    return raw_v1


def prepare_dual_read_review(raw_v1: str, candidate_v2: dict,
                             verifier: LeaseCertificateVerifier):
    if not isinstance(raw_v1, str):
        return {"status": "QUARANTINED_NO_CUTOVER", "reason": "Source is not text",
                "cutover_performed": False, "rollback_available": False}
    try:
        source_bytes = raw_v1.encode("utf-8")
        source_sha = _sha256(source_bytes)
        if len(source_bytes) > InnovationJournal.MAX_JOURNAL_BYTES:
            raise DualReadError("Dual-read source byte limit exceeded")
        bounded_json_dumps(candidate_v2, max_bytes=16 * 1024 * 1024)
        source = bounded_json_loads(raw_v1, max_bytes=InnovationJournal.MAX_JOURNAL_BYTES,
                                    max_depth=32, max_items=250_000)
        source_journal = InnovationJournal.restore_json(raw_v1)
        validate_v2_candidate(candidate_v2, verifier)
        migration = candidate_v2["migration"]
        if migration["source_sha256"] != source_sha:
            raise DualReadError("Candidate was prepared from different source bytes")
        reconstructed = _v1_projection(candidate_v2)
        if _canonical(reconstructed) != _canonical(source):
            raise DualReadError("Version-1 semantic projection differs from source")
        reconstructed_journal = InnovationJournal.restore_json(_canonical(reconstructed))
        if source_journal.tasks != reconstructed_journal.tasks:
            raise DualReadError("Task-state projection differs")
        if source_journal.events != reconstructed_journal.events:
            raise DualReadError("Event-history projection differs")
        if source_journal.checkpoints != reconstructed_journal.checkpoints:
            raise DualReadError("Checkpoint projection differs")
        if source_journal.leases != reconstructed_journal.leases:
            raise DualReadError("Current-lease projection differs")
        if source_journal.paused != reconstructed_journal.paused:
            raise DualReadError("Pause-state projection differs")
        manifest = {
            "source_sha256": source_sha,
            "source_semantic_hash": migration["source_semantic_hash"],
            "candidate_sha256": _sha256(_canonical(candidate_v2).encode()),
            "migration_id": migration["migration_id"],
            "rollback_mode": "DISCARD_IN_MEMORY_CANDIDATE_KEEP_ORIGINAL_V1_BYTES",
            "dual_read_status": "MATCHED",
            "cutover_status": "NOT_PERFORMED",
            "approval_status": "AWAITING_OWNER_APPROVAL",
        }
        verify_rollback_source(raw_v1, manifest)
        return {"status": "DUAL_READ_MATCH_AWAITING_OWNER_APPROVAL",
                "manifest": manifest, "rollback_available": True,
                "cutover_performed": False, "writes_performed": False}
    except (ValueError, TypeError, KeyError, json.JSONDecodeError, MigrationError, DualReadError) as exc:
        return {"status": "QUARANTINED_NO_CUTOVER", "reason": str(exc),
                "source_sha256": source_sha, "rollback_available": True,
                "cutover_performed": False, "writes_performed": False}
