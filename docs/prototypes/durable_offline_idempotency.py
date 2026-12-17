"""SQLite reference model for durable, principal-scoped offline idempotency.

This is an isolated design prototype, not production application integration.
The authenticated principal must come from the server session, never the payload.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path
from contextlib import closing
from typing import Any


def canonical_fingerprint(mutation: dict[str, Any]) -> str:
    required = ("mutation_id", "transaction_id", "endpoint", "method",
                "payload", "base_revision")
    if any(key not in mutation for key in required):
        raise ValueError("mutation is missing a fingerprint field")
    canonical = json.dumps(
        {key: mutation[key] for key in required},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


class DurableOfflineLedger:
    """Atomic SQLite ledger; effects and idempotency result share one commit."""

    def __init__(self, path: str | Path):
        self.path = str(path)
        with closing(self._connect()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                PRAGMA synchronous=FULL;
                CREATE TABLE IF NOT EXISTS offline_receipts (
                    principal_id TEXT NOT NULL,
                    transaction_id TEXT NOT NULL,
                    mutation_id TEXT NOT NULL,
                    fingerprint TEXT NOT NULL,
                    result_json TEXT NOT NULL,
                    committed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (principal_id, transaction_id)
                );
                CREATE TABLE IF NOT EXISTS applied_effects (
                    principal_id TEXT NOT NULL,
                    transaction_id TEXT NOT NULL,
                    effect_json TEXT NOT NULL,
                    PRIMARY KEY (principal_id, transaction_id),
                    FOREIGN KEY (principal_id, transaction_id)
                      REFERENCES offline_receipts(principal_id, transaction_id)
                );
            """)

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def apply(
        self,
        authenticated_principal: str,
        mutation: dict[str, Any],
        *,
        grant_valid: bool,
        grant_revoked: bool = False,
    ) -> dict[str, Any]:
        if not authenticated_principal:
            return {"status": "rejected_unauthorized", "reason": "missing authenticated principal"}
        try:
            fingerprint = canonical_fingerprint(mutation)
        except (TypeError, ValueError):
            return {"status": "rejected_invalid", "reason": "invalid mutation fingerprint"}
        txid = mutation["transaction_id"]
        if not isinstance(txid, str) or not txid.strip():
            return {"status": "rejected_invalid", "reason": "invalid transaction ID"}

        # BEGIN IMMEDIATE serializes writers; uniqueness is enforced by SQLite,
        # not by an application-level check-then-write sequence.
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                if grant_revoked:
                    db.rollback()
                    return {"status": "rejected_unauthorized", "reason": "grant revoked"}

                prior = db.execute(
                    """SELECT fingerprint, result_json FROM offline_receipts
                       WHERE principal_id=? AND transaction_id=?""",
                    (authenticated_principal, txid),
                ).fetchone()
                if prior:
                    if prior["fingerprint"] != fingerprint:
                        db.rollback()
                        return {"status": "rejected_conflicting_reuse",
                                "reason": "transaction ID is already bound to different content"}
                    result = json.loads(prior["result_json"])
                    db.commit()
                    return {"status": "already_applied_idempotent",
                            "original_result": result}

                if not grant_valid:
                    db.rollback()
                    return {"status": "rejected_unauthorized",
                            "reason": "grant invalid or expired for new execution"}

                effect = {
                    "principal_id": authenticated_principal,
                    "transaction_id": txid,
                    "endpoint": mutation["endpoint"],
                    "method": mutation["method"],
                    "payload": mutation["payload"],
                    "base_revision": mutation["base_revision"],
                }
                result = {"status": "applied", "transaction_id": txid}
                db.execute(
                    """INSERT INTO offline_receipts
                       (principal_id, transaction_id, mutation_id, fingerprint, result_json)
                       VALUES (?, ?, ?, ?, ?)""",
                    (authenticated_principal, txid, mutation["mutation_id"],
                     fingerprint, json.dumps(result, sort_keys=True)),
                )
                db.execute(
                    """INSERT INTO applied_effects
                       (principal_id, transaction_id, effect_json)
                       VALUES (?, ?, ?)""",
                    (authenticated_principal, txid,
                     json.dumps(effect, sort_keys=True)),
                )
                db.commit()
                return result
            except Exception:
                db.rollback()
                raise

    def counts(self) -> tuple[int, int]:
        with self._connect() as db:
            receipts = db.execute("SELECT COUNT(*) FROM offline_receipts").fetchone()[0]
            effects = db.execute("SELECT COUNT(*) FROM applied_effects").fetchone()[0]
            return receipts, effects
