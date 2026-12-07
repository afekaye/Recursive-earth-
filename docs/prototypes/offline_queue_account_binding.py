"""Isolated reference model for account-bound offline mutation replay.

This is a test-only model. HMAC is a stand-in for a production server-issued,
protected capability; it is not a production credential or trust design.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import json
from typing import Any


@dataclass(frozen=True)
class OfflineGrant:
    grant_id: str
    subject_id: str
    scopes: tuple[str, ...]
    mutation_id: str
    transaction_id: str
    endpoint: str
    method: str
    payload_sha256: str
    base_revision: int
    issued_at: int
    expires_at: int
    signature: str


@dataclass(frozen=True)
class QueuedMutation:
    mutation_id: str
    transaction_id: str
    subject_id: str
    grant: OfflineGrant
    endpoint: str
    method: str
    payload: dict[str, Any]
    base_revision: int


@dataclass(frozen=True)
class ReplayResult:
    status: str
    message: str
    created_owner_id: str | None = None


def _canonical(value: dict[str, Any]) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def _payload_digest(payload: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical(payload)).hexdigest()


def _grant_payload(grant: OfflineGrant) -> dict[str, Any]:
    return {
        "grant_id": grant.grant_id,
        "subject_id": grant.subject_id,
        "scopes": list(grant.scopes),
        "mutation_id": grant.mutation_id,
        "transaction_id": grant.transaction_id,
        "endpoint": grant.endpoint,
        "method": grant.method,
        "payload_sha256": grant.payload_sha256,
        "base_revision": grant.base_revision,
        "issued_at": grant.issued_at,
        "expires_at": grant.expires_at,
    }


def issue_grant(
    *, grant_id: str, subject_id: str, scopes: tuple[str, ...],
    mutation_id: str, transaction_id: str, endpoint: str, method: str,
    payload: dict[str, Any], base_revision: int, issued_at: int,
    expires_at: int, signing_key: bytes
) -> OfflineGrant:
    unsigned = OfflineGrant(
        grant_id, subject_id, tuple(sorted(set(scopes))), mutation_id,
        transaction_id, endpoint, method, _payload_digest(payload),
        base_revision, issued_at, expires_at, "",
    )
    signature = hmac.new(signing_key, _canonical(_grant_payload(unsigned)),
                         hashlib.sha256).hexdigest()
    return OfflineGrant(
        unsigned.grant_id, unsigned.subject_id, unsigned.scopes,
        unsigned.mutation_id, unsigned.transaction_id, unsigned.endpoint,
        unsigned.method, unsigned.payload_sha256, unsigned.base_revision,
        unsigned.issued_at, unsigned.expires_at, signature,
    )


class AccountPartitionedQueue:
    """Reference behavior for account-scoped local queue reads."""
    def __init__(self) -> None:
        self._records: dict[str, QueuedMutation] = {}

    def put(self, mutation: QueuedMutation) -> None:
        self._records[mutation.mutation_id] = mutation

    def list_for_account(self, account_id: str) -> list[QueuedMutation]:
        return sorted(
            (m for m in self._records.values() if m.subject_id == account_id),
            key=lambda m: (m.transaction_id, m.mutation_id),
        )


class ReplayAuthority:
    def __init__(self, *, verification_key: bytes,
                 revoked_grant_ids: set[str] | None = None) -> None:
        self._verification_key = verification_key
        self._revoked = set(revoked_grant_ids or ())
        self._processed: dict[tuple[str, str], str] = {}
        self.descendant_owners: dict[str, str] = {}

    def revoke_grant(self, grant_id: str) -> None:
        self._revoked.add(grant_id)

    def _validate(self, actor_id: str, mutation: QueuedMutation,
                  now: int) -> str | None:
        grant = mutation.grant
        if not mutation.subject_id or mutation.subject_id != actor_id:
            return "Queued mutation belongs to a different authenticated account."
        if grant.subject_id != mutation.subject_id:
            return "Offline authorization grant subject does not match the queue owner."
        if grant.grant_id in self._revoked:
            return "Offline authorization grant has been revoked."
        if (isinstance(grant.issued_at, bool) or not isinstance(grant.issued_at, int)
                or isinstance(grant.expires_at, bool) or not isinstance(grant.expires_at, int)
                or grant.issued_at >= grant.expires_at
                or now < grant.issued_at or now >= grant.expires_at):
            return "Offline authorization grant is outside its validity interval."
        expected = hmac.new(self._verification_key, _canonical(_grant_payload(grant)),
                            hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, grant.signature):
            return "Offline authorization grant signature is invalid."
        scope = f"{mutation.method}:{mutation.endpoint}"
        if scope not in grant.scopes:
            return "Offline authorization grant does not permit this operation."
        if (grant.mutation_id != mutation.mutation_id
                or grant.transaction_id != mutation.transaction_id
                or grant.endpoint != mutation.endpoint
                or grant.method != mutation.method
                or grant.base_revision != mutation.base_revision
                or grant.payload_sha256 != _payload_digest(mutation.payload)):
            return "Queued mutation does not match the signed one-use authorization grant."
        if not mutation.transaction_id or not mutation.mutation_id:
            return "Queued mutation identifiers are required."
        return None

    def replay(self, actor_id: str, mutation: QueuedMutation, *, now: int) -> ReplayResult:
        rejection = self._validate(actor_id, mutation, now)
        if rejection:
            return ReplayResult("rejected_unauthorized", rejection)

        # Validate the principal- and mutation-bound grant before idempotency lookup.
        key = (actor_id, mutation.transaction_id)
        fingerprint = hashlib.sha256(_canonical({
            "mutation_id": mutation.mutation_id,
            "transaction_id": mutation.transaction_id,
            "endpoint": mutation.endpoint,
            "method": mutation.method,
            "payload_sha256": _payload_digest(mutation.payload),
            "base_revision": mutation.base_revision,
        })).hexdigest()
        previous = self._processed.get(key)
        if previous is not None:
            if not hmac.compare_digest(previous, fingerprint):
                return ReplayResult("rejected_conflicting_replay",
                                    "Transaction ID was already used for a different mutation.")
            return ReplayResult("already_applied_idempotent",
                                "This account's identical transaction was already applied.")

        if mutation.method == "POST" and mutation.endpoint == "/api/descendants":
            self._processed[key] = fingerprint
            return ReplayResult("applied", "Descendant creation applied to its originating account.",
                                created_owner_id=actor_id)

        prefix = "/api/descendants/"
        suffix = "/evolve"
        if (mutation.method == "POST" and mutation.endpoint.startswith(prefix)
                and mutation.endpoint.endswith(suffix)):
            descendant_id = mutation.endpoint[len(prefix):-len(suffix)]
            if not descendant_id or self.descendant_owners.get(descendant_id) != actor_id:
                return ReplayResult("rejected_unauthorized",
                                    "Only the descendant owner or Original Owner may replay this evolution.")
            self._processed[key] = fingerprint
            return ReplayResult("applied", "Descendant evolution applied.")

        return ReplayResult("rejected_unauthorized",
                            "Mutation endpoint is not permitted for offline replay.")
