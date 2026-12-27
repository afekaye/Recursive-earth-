"""Isolated logical prototype; not production persistence, consensus or authentication."""
import copy
import hashlib
import json
import math

from bounded_validation import bounded_json_dumps, bounded_json_loads

ALLOWED = {
    "CREATED": {"QUEUED", "BLOCKED", "REJECTED", "CANCELLED"},
    "QUEUED": {"TRIAGED", "BLOCKED", "CANCELLED"},
    "TRIAGED": {"RESEARCHING", "BLOCKED", "REJECTED", "CANCELLED"},
    "RESEARCHING": {"EVIDENCE_REVIEW", "FAILED_RETRYABLE", "BLOCKED", "QUARANTINED"},
    "EVIDENCE_REVIEW": {"HYPOTHESIS", "RESEARCHING", "BLOCKED", "REJECTED"},
    "HYPOTHESIS": {"EXPERIMENT_READY", "PROPOSED", "BLOCKED"},
    "EXPERIMENT_READY": {"SANDBOX_RUNNING", "BLOCKED"},
    "SANDBOX_RUNNING": {"VALIDATING", "FAILED_RETRYABLE", "BLOCKED", "QUARANTINED"},
    "VALIDATING": {"PROPOSED", "EXPERIMENT_READY", "BLOCKED", "REJECTED"},
    "PROPOSED": {"OWNER_REVIEW", "BLOCKED"},
    "OWNER_REVIEW": {"APPROVED", "REJECTED", "BLOCKED"},
    "APPROVED": {"IMPLEMENTING", "BLOCKED", "CANCELLED"},
    "IMPLEMENTING": {"INDEPENDENT_VERIFY", "FAILED_RETRYABLE", "BLOCKED", "QUARANTINED"},
    "INDEPENDENT_VERIFY": {"MEASURED", "BLOCKED", "REJECTED"},
    "MEASURED": {"ARCHIVED"},
    "BLOCKED": {"QUEUED", "TRIAGED", "RESEARCHING", "EVIDENCE_REVIEW", "HYPOTHESIS",
                "EXPERIMENT_READY", "VALIDATING", "PROPOSED", "OWNER_REVIEW", "CANCELLED"},
    "FAILED_RETRYABLE": {"QUEUED", "CANCELLED", "QUARANTINED"},
    "QUARANTINED": {"BLOCKED", "CANCELLED"},
}
TERMINAL = {"REJECTED", "CANCELLED", "ARCHIVED"}

# Conservative prototype limits; production values require measured workload sizing.
MAX_JOURNAL_BYTES = 16 * 1024 * 1024
MAX_JSON_DEPTH = 32
MAX_EVENTS = 10_000
MAX_CHECKPOINTS = 256
MAX_TASKS = 2_000
MAX_EVENT_BYTES = 128 * 1024
MAX_PAYLOAD_BYTES = 64 * 1024
MAX_CHECKPOINT_BYTES = 1024 * 1024


def _is_finite_number(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and (not isinstance(value, float) or math.isfinite(value)))


def _check_json_depth(raw, max_depth=None):
    if max_depth is None:
        max_depth = MAX_JSON_DEPTH
    depth, in_string, escaped = 0, False, False
    for char in raw:
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char in "[{":
            depth += 1
            if depth > max_depth:
                raise JournalError("Journal JSON nesting limit exceeded")
        elif char in "]}":
            depth -= 1
            if depth < 0:
                raise JournalError("Malformed journal JSON structure")
    if in_string or depth != 0:
        raise JournalError("Malformed journal JSON structure")


class JournalError(ValueError):
    pass


class ConflictError(JournalError):
    pass


class InnovationJournal:
    """Hash-chained task journal with quorum-checked leases and replay validation."""

    VERSION = 1
    MAX_JOURNAL_BYTES = MAX_JOURNAL_BYTES

    def __init__(self, members=("L1", "L2", "L3"), quorum=2):
        if len(set(members)) != len(members) or not 1 <= quorum <= len(members):
            raise JournalError("Invalid voter configuration")
        self.members, self.quorum = tuple(members), quorum
        self.events, self.tasks, self.leases = [], {}, {}
        self.operations, self.idempotency, self.checkpoints = {}, {}, []
        self.paused = False
        self.lease_history = None
        self.lease_certificate_verifier = None

    @staticmethod
    def canonical(value):
        return bounded_json_dumps(value, max_bytes=MAX_JOURNAL_BYTES)

    @classmethod
    def digest(cls, value):
        return hashlib.sha256(cls.canonical(value).encode()).hexdigest()

    def grant_lease(self, task_id, holder, epoch, expires_at, certificate_id, acknowledgements):
        if self.lease_history is not None:
            raise JournalError("Lease-history-bound journal requires grant_lease_with_history")
        self._grant_lease_unchecked(task_id, holder, epoch, expires_at, certificate_id, acknowledgements)

    def _grant_lease_unchecked(self, task_id, holder, epoch, expires_at, certificate_id, acknowledgements):
        if holder not in self.members or isinstance(epoch, bool) or not isinstance(epoch, int) or epoch <= 0 or not certificate_id:
            raise JournalError("Invalid lease holder, epoch or certificate")
        if len(set(acknowledgements)) != len(acknowledgements):
            raise JournalError("Quorum acknowledgements must be distinct")
        if any(x not in self.members for x in acknowledgements):
            raise JournalError("Unknown quorum member")
        if len(acknowledgements) < self.quorum or holder not in acknowledgements:
            raise JournalError("A valid quorum certificate is required")
        prior = self.leases.get(task_id)
        if prior and epoch <= prior["epoch"]:
            raise JournalError("Fencing epoch must increase")
        self.leases[task_id] = {
            "task_id": task_id, "holder": holder, "epoch": epoch,
            "expires_at": expires_at, "certificate_id": certificate_id,
            "acknowledgements": list(acknowledgements),
        }

    def bind_lease_history(self, history, verifier):
        if (tuple(history.members) != tuple(self.members) or history.quorum != self.quorum):
            raise JournalError("Lease history voter configuration differs from canonical journal")
        if set(history.current) != set(self.leases):
            raise JournalError("Current leases differ from durable lease history")
        for task_id, lease in self.leases.items():
            historical = history.current[task_id]
            for field in ("task_id", "holder", "epoch", "expires_at", "certificate_id", "acknowledgements"):
                if lease.get(field) != historical.get(field):
                    raise JournalError("Current lease differs from latest historical grant")
        try:
            for event in self.events:
                history.validate_event_lease({
                    "task_id": event["task_id"], "layer": event["layer"],
                    "epoch": event["epoch"], "at": event["at"],
                })
        except ValueError as exc:
            raise JournalError("Canonical event is not covered by verified lease history: " + str(exc)) from exc
        self.lease_history = history
        self.lease_certificate_verifier = verifier

    def grant_lease_with_history(self, task_id, holder, epoch, issued_at, expires_at,
                                 certificate_id, acknowledgements, certificate):
        if self.lease_history is None or self.lease_certificate_verifier is None:
            raise JournalError("Verified lease history must be bound before history-backed grant")
        from lease_history_validator import LeaseHistoryLedger
        try:
            trial = LeaseHistoryLedger.restore_json(
                self.lease_history.export_json(), self.lease_certificate_verifier)
            trial.grant(task_id, holder, epoch, issued_at, expires_at,
                        certificate_id, acknowledgements, certificate)
        except ValueError as exc:
            raise JournalError("Lease-history grant rejected: " + str(exc)) from exc
        # Both validations complete before the canonical current-lease view changes.
        self._grant_lease_unchecked(task_id, holder, epoch, expires_at,
                                    certificate_id, acknowledgements)
        self.lease_history = trial

    def _check_lease(self, task_id, layer, epoch, now):
        if self.paused:
            raise JournalError("Innovation engine is paused")
        lease = self.leases.get(task_id)
        if not lease or lease["holder"] != layer or lease["epoch"] != epoch:
            raise JournalError("Stale or non-holder layer fenced")
        if now >= lease["expires_at"]:
            raise JournalError("Task lease expired")

    @staticmethod
    def _check_approval(receipt, proposal_hash, actor, now):
        if not actor.startswith("owner:") or not isinstance(receipt, dict):
            raise JournalError("Only a verified Owner receipt can approve")
        if receipt.get("approved_by") != actor.split(":", 1)[1]:
            raise JournalError("Owner identity mismatch")
        # Model stub only: production must cryptographically verify the Owner signature.
        if receipt.get("signature_verified") is not True:
            raise JournalError("Owner signature has not been verified")
        if receipt.get("proposal_hash") != proposal_hash:
            raise JournalError("Approval does not match exact proposal")
        if receipt.get("allowed_action") != "implement":
            raise JournalError("Approval scope does not authorize implementation")
        if receipt.get("revoked") or int(receipt.get("expires_at", 0)) <= now:
            raise JournalError("Approval is revoked or expired")

    def _append(self, task_id, to_state, payload, operation_id, idem_key,
                layer, epoch, now, actor, from_state):
        if not isinstance(payload, dict) or len(self.canonical(payload).encode("utf-8")) > MAX_PAYLOAD_BYTES:
            raise JournalError("Journal payload size or type limit exceeded")
        request = {"task_id": task_id, "to": to_state, "payload": payload, "actor": actor}
        request_hash = self.digest(request)
        prior = self.operations.get(operation_id) or self.idempotency.get(idem_key)
        if prior:
            if prior["request_hash"] != request_hash:
                raise ConflictError("Idempotency key reused with different content")
            return prior["event"]
        if len(self.events) >= MAX_EVENTS:
            raise JournalError("Journal event limit exceeded")
        if from_state is None and len(self.tasks) >= MAX_TASKS:
            raise JournalError("Journal task limit exceeded")
        self._check_lease(task_id, layer, epoch, now)
        if self.lease_history is not None:
            try:
                self.lease_history.validate_event_lease({
                    "task_id": task_id, "layer": layer, "epoch": epoch, "at": now,
                })
            except ValueError as exc:
                raise JournalError("Canonical append rejected by lease history: " + str(exc)) from exc
        if from_state is None:
            if task_id in self.tasks or to_state != "CREATED":
                raise ConflictError("Task already exists or invalid creation state")
            task_seq = 1
        else:
            task = self.tasks.get(task_id)
            if not task or task["status"] != from_state or to_state not in ALLOWED.get(from_state, set()):
                raise JournalError("Invalid task state transition")
            if from_state in TERMINAL:
                raise JournalError("Terminal task cannot transition")
            task_seq = task["event_seq"] + 1
        if to_state == "PROPOSED" and len(payload.get("proposal_hash", "")) != 64:
            raise JournalError("Proposal must be bound to a SHA-256 hash")
        if to_state == "APPROVED":
            self._check_approval(payload.get("approval_receipt"),
                                 self.tasks[task_id]["proposal_hash"], actor, now)
        if to_state == "IMPLEMENTING":
            receipt = self.tasks[task_id].get("approval_receipt")
            owner_actor = "owner:" + str((receipt or {}).get("approved_by", ""))
            self._check_approval(receipt, self.tasks[task_id].get("proposal_hash"), owner_actor, now)
        event = {
            "version": self.VERSION, "global_seq": len(self.events) + 1,
            "task_seq": task_seq, "task_id": task_id, "from": from_state, "to": to_state,
            "operation_id": operation_id, "idempotency_key": idem_key,
            "request_hash": request_hash, "payload": payload,
            "payload_hash": self.digest(payload), "actor": actor, "layer": layer,
            "epoch": epoch, "at": now,
            "previous_hash": self.events[-1]["event_hash"] if self.events else "0" * 64,
        }
        # The limit applies to the final persisted record, including event_hash.
        event["event_hash"] = self.digest(event)
        try:
            bounded_json_dumps(event, max_bytes=MAX_EVENT_BYTES)
        except ValueError as exc:
            raise JournalError("Journal final event size limit exceeded") from exc
        self.events.append(event)
        receipt = {"request_hash": request_hash, "event": event}
        self.operations[operation_id] = receipt
        self.idempotency[idem_key] = receipt
        if from_state is None:
            self.tasks[task_id] = {
                "task_id": task_id, "task_type": payload["task_type"],
                "input_hash": payload["input_hash"], "created_by": payload["created_by"],
                "status": "CREATED", "event_seq": 1,
                "proposal_hash": None, "approval_receipt": None,
            }
        else:
            task = self.tasks[task_id]
            task["status"], task["event_seq"] = to_state, task_seq
            if to_state == "PROPOSED":
                task["proposal_hash"] = payload["proposal_hash"]
            if to_state == "APPROVED":
                task["approval_receipt"] = payload["approval_receipt"]
        return event

    def create_task(self, task_id, task_type, input_hash, created_by,
                    operation_id, idem_key, layer, epoch, now):
        return self._append(
            task_id, "CREATED",
            {"task_type": task_type, "input_hash": input_hash, "created_by": created_by},
            operation_id, idem_key, layer, epoch, now, "owner:" + created_by, None,
        )

    def transition(self, task_id, to_state, operation_id, idem_key,
                   layer, epoch, now, actor="engine", payload=None):
        task = self.tasks.get(task_id)
        from_state = task["status"] if task else None
        return self._append(task_id, to_state, payload or {}, operation_id,
                            idem_key, layer, epoch, now, actor, from_state)

    def pause(self):
        self.paused = True

    def resume(self, health_ok, quorum_available):
        if not health_ok or not quorum_available:
            raise JournalError("Resume requires healthy runtime and quorum")
        self.paused = False

    def checkpoint(self):
        if len(self.checkpoints) >= MAX_CHECKPOINTS:
            raise JournalError("Journal checkpoint limit exceeded")
        snapshot = {
            "version": self.VERSION, "global_seq": len(self.events),
            "last_hash": self.events[-1]["event_hash"] if self.events else "0" * 64,
            "tasks": [copy.deepcopy(self.tasks[k]) for k in sorted(self.tasks)],
        }
        checkpoint = {**snapshot, "state_hash": self.digest(snapshot)}
        if len(self.canonical(checkpoint).encode("utf-8")) > MAX_CHECKPOINT_BYTES:
            raise JournalError("Journal checkpoint size limit exceeded")
        self.checkpoints.append(checkpoint)
        return checkpoint

    def verify_checkpoint(self):
        if not self.checkpoints:
            return False
        cp = self.checkpoints[-1]
        snapshot = {k: v for k, v in cp.items() if k != "state_hash"}
        current = {
            "version": self.VERSION, "global_seq": len(self.events),
            "last_hash": self.events[-1]["event_hash"] if self.events else "0" * 64,
            "tasks": [self.tasks[k] for k in sorted(self.tasks)],
        }
        return cp["global_seq"] == len(self.events) and snapshot == current and cp["state_hash"] == self.digest(snapshot)

    def export_json(self):
        try:
            document = {
                "version": self.VERSION, "members": self.members, "quorum": self.quorum,
                "events": self.events, "leases": self.leases,
                "checkpoints": self.checkpoints, "paused": self.paused,
            }
            if self.lease_history is not None:
                document["lease_history"] = json.loads(self.lease_history.export_json())
            return bounded_json_dumps(document, max_bytes=MAX_JOURNAL_BYTES)
        except ValueError as exc:
            raise JournalError("Journal export size limit exceeded") from exc

    @classmethod
    def restore_json(cls, raw, lease_certificate_verifier=None):
        if not isinstance(raw, str):
            raise JournalError("Journal input must be text")
        try:
            raw_size = len(raw.encode("utf-8"))
        except UnicodeEncodeError as exc:
            raise JournalError("Journal input is not valid UTF-8 text") from exc
        if raw_size > MAX_JOURNAL_BYTES:
            raise JournalError("Journal input size limit exceeded")
        try:
            data = bounded_json_loads(raw, max_bytes=MAX_JOURNAL_BYTES,
                                      max_depth=MAX_JSON_DEPTH, max_items=250_000)
        except ValueError as exc:
            raise JournalError("Malformed or unsafe journal JSON: " + str(exc)) from exc
        if not isinstance(data, dict):
            raise JournalError("Journal root must be an object")
        root_fields = {"version", "members", "quorum", "events", "leases", "checkpoints", "paused"}
        if set(data) not in (root_fields, root_fields | {"lease_history"}):
            raise JournalError("Journal root schema mismatch")
        if "lease_history" in data and lease_certificate_verifier is None:
            raise JournalError("Lease-history verifier is required to restore a bound canonical journal")
        if (isinstance(data["version"], bool) or not isinstance(data["version"], int)
                or data["version"] != cls.VERSION):
            raise JournalError("Unsupported journal version")
        members = data["members"]
        quorum = data["quorum"]
        if (not isinstance(members, list) or not members or len(members) > 16
                or any(not isinstance(member, str) or not member or len(member) > 64 for member in members)
                or len(set(members)) != len(members)):
            raise JournalError("Invalid journal voter membership")
        if isinstance(quorum, bool) or not isinstance(quorum, int) or not 1 <= quorum <= len(members):
            raise JournalError("Invalid journal quorum")
        if not isinstance(data["leases"], dict):
            raise JournalError("Journal leases must be an object")
        if not isinstance(data["paused"], bool):
            raise JournalError("Invalid pause state")
        events = data["events"]
        checkpoints = data["checkpoints"]
        if not isinstance(events, list) or not isinstance(checkpoints, list):
            raise JournalError("Malformed events or checkpoint history")
        if len(events) > MAX_EVENTS:
            raise JournalError("Journal event count limit exceeded")
        if len(checkpoints) > MAX_CHECKPOINTS:
            raise JournalError("Journal checkpoint count limit exceeded")
        prior_checkpoint_seq = -1
        for checkpoint in checkpoints:
            if not isinstance(checkpoint, dict):
                raise JournalError("Malformed checkpoint record")
            if len(cls.canonical(checkpoint).encode("utf-8")) > MAX_CHECKPOINT_BYTES:
                raise JournalError("Journal checkpoint size limit exceeded")
            if not isinstance(checkpoint.get("tasks"), list) or len(checkpoint["tasks"]) > MAX_TASKS:
                raise JournalError("Journal checkpoint task limit exceeded")
            seq = checkpoint.get("global_seq")
            if isinstance(seq, bool) or not isinstance(seq, int) or seq < 0:
                raise JournalError("Invalid checkpoint sequence")
            if seq < prior_checkpoint_seq:
                raise JournalError("Checkpoint history is reordered")
            if seq > len(events):
                raise JournalError("Checkpoint is ahead of the event stream")
            prior_checkpoint_seq = seq

        journal = cls(tuple(members), quorum)
        previous_hash, task_seq = "0" * 64, {}
        checkpoint_index = 0

        def verify_checkpoints_at(sequence):
            nonlocal checkpoint_index
            while (checkpoint_index < len(checkpoints)
                   and checkpoints[checkpoint_index]["global_seq"] == sequence):
                checkpoint = checkpoints[checkpoint_index]
                snapshot = {
                    "version": cls.VERSION,
                    "global_seq": sequence,
                    "last_hash": journal.events[-1]["event_hash"] if journal.events else "0" * 64,
                    "tasks": [journal.tasks[k] for k in sorted(journal.tasks)],
                }
                expected = {**snapshot, "state_hash": cls.digest(snapshot)}
                if set(checkpoint) != set(expected) or checkpoint != expected:
                    raise JournalError("Checkpoint does not match replayed event prefix")
                checkpoint_index += 1

        verify_checkpoints_at(0)
        event_fields = {"version", "global_seq", "task_seq", "task_id", "from", "to",
                        "operation_id", "idempotency_key", "request_hash", "payload",
                        "payload_hash", "actor", "layer", "epoch", "at",
                        "previous_hash", "event_hash"}
        known_states = set(ALLOWED) | TERMINAL
        for index, event in enumerate(events, 1):
            if not isinstance(event, dict) or set(event) != event_fields:
                raise JournalError("Journal event schema mismatch")
            if (isinstance(event["version"], bool) or not isinstance(event["version"], int)
                    or event["version"] != cls.VERSION
                    or isinstance(event["global_seq"], bool) or not isinstance(event["global_seq"], int)
                    or event["global_seq"] != index
                    or isinstance(event["task_seq"], bool) or not isinstance(event["task_seq"], int)
                    or event["task_seq"] <= 0):
                raise JournalError("Invalid journal event sequence or version")
            if (not isinstance(event["task_id"], str) or not event["task_id"] or len(event["task_id"]) > 128
                    or not isinstance(event["operation_id"], str) or not event["operation_id"] or len(event["operation_id"]) > 128
                    or not isinstance(event["idempotency_key"], str) or not event["idempotency_key"] or len(event["idempotency_key"]) > 128
                    or not isinstance(event["actor"], str) or not event["actor"] or len(event["actor"]) > 128
                    or not isinstance(event["layer"], str) or event["layer"] not in members
                    or isinstance(event["epoch"], bool) or not isinstance(event["epoch"], int) or event["epoch"] <= 0
                    or not _is_finite_number(event["at"])):
                raise JournalError("Invalid journal event identity or metadata")
            if ((event["from"] is not None and
                 (not isinstance(event["from"], str) or event["from"] not in known_states))
                    or not isinstance(event["to"], str) or event["to"] not in known_states):
                raise JournalError("Unknown journal task state")
            if event["from"] is not None and event["to"] not in ALLOWED.get(event["from"], set()):
                raise JournalError("Invalid journal state transition")
            for hash_field in ("request_hash", "payload_hash", "previous_hash", "event_hash"):
                value = event[hash_field]
                if not isinstance(value, str) or len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
                    raise JournalError("Invalid journal event hash field")
            if len(cls.canonical(event).encode("utf-8")) > MAX_EVENT_BYTES:
                raise JournalError("Journal event size limit exceeded")
            if not isinstance(event.get("payload"), dict):
                raise JournalError("Journal event payload must be an object")
            if len(cls.canonical(event["payload"]).encode("utf-8")) > MAX_PAYLOAD_BYTES:
                raise JournalError("Journal payload size limit exceeded")
            supplied = event.get("event_hash")
            unsigned = {k: v for k, v in event.items() if k != "event_hash"}
            if event.get("global_seq") != index or event.get("previous_hash") != previous_hash:
                raise JournalError("Global sequence or hash-chain gap")
            if event.get("payload_hash") != cls.digest(event.get("payload", {})) or supplied != cls.digest(unsigned):
                raise JournalError("Event payload/hash mismatch")
            expected_request_hash = cls.digest({"task_id": event["task_id"], "to": event["to"],
                                                "payload": event["payload"], "actor": event["actor"]})
            if event["request_hash"] != expected_request_hash:
                raise JournalError("Event request hash mismatch")
            task_id = event["task_id"]
            expected_seq = task_seq.get(task_id, 0) + 1
            if event.get("task_seq") != expected_seq:
                raise JournalError("Task sequence gap")
            task_seq[task_id] = expected_seq
            payload, target, source = event["payload"], event["to"], event["from"]
            if source is None:
                if target != "CREATED" or task_id in journal.tasks:
                    raise JournalError("Invalid creation event")
                if set(payload) != {"task_type", "input_hash", "created_by"}:
                    raise JournalError("Invalid task creation payload schema")
                if (not isinstance(payload["task_type"], str) or not payload["task_type"] or len(payload["task_type"]) > 64
                        or not isinstance(payload["created_by"], str) or not payload["created_by"] or len(payload["created_by"]) > 128
                        or not isinstance(payload["input_hash"], str) or len(payload["input_hash"]) != 64
                        or any(ch not in "0123456789abcdef" for ch in payload["input_hash"])):
                    raise JournalError("Invalid task creation payload values")
                if len(journal.tasks) >= MAX_TASKS:
                    raise JournalError("Journal task count limit exceeded")
                journal.tasks[task_id] = {
                    "task_id": task_id, "task_type": payload["task_type"],
                    "input_hash": payload["input_hash"], "created_by": payload["created_by"],
                    "status": "CREATED", "event_seq": 1,
                    "proposal_hash": None, "approval_receipt": None,
                }
            else:
                task = journal.tasks.get(task_id)
                if not task or task["status"] != source or target not in ALLOWED.get(source, set()):
                    raise JournalError("Invalid replayed transition")
                if target == "PROPOSED":
                    task["proposal_hash"] = payload["proposal_hash"]
                if target == "APPROVED":
                    cls._check_approval(payload.get("approval_receipt"), task["proposal_hash"],
                                        event["actor"], event["at"])
                    task["approval_receipt"] = payload["approval_receipt"]
                if target == "IMPLEMENTING":
                    receipt = task.get("approval_receipt")
                    owner_actor = "owner:" + str((receipt or {}).get("approved_by", ""))
                    cls._check_approval(receipt, task["proposal_hash"], owner_actor, event["at"])
                task["status"], task["event_seq"] = target, expected_seq
            receipt = {"request_hash": event["request_hash"], "event": event}
            if event["operation_id"] in journal.operations or event["idempotency_key"] in journal.idempotency:
                raise JournalError("Duplicate operation in journal")
            journal.operations[event["operation_id"]] = receipt
            journal.idempotency[event["idempotency_key"]] = receipt
            journal.events.append(event)
            previous_hash = supplied
            verify_checkpoints_at(index)

        if checkpoint_index != len(checkpoints):
            raise JournalError("Checkpoint history could not be reconciled")
        journal.leases = data["leases"]
        lease_fields = {"task_id", "holder", "epoch", "expires_at", "certificate_id", "acknowledgements"}
        for key, lease in journal.leases.items():
            if not isinstance(key, str) or not key or not isinstance(lease, dict) or set(lease) != lease_fields:
                raise JournalError("Invalid restored lease schema")
            acks = lease["acknowledgements"]
            if (lease["task_id"] != key or key not in journal.tasks
                    or not isinstance(lease["holder"], str) or lease["holder"] not in journal.members
                    or isinstance(lease["epoch"], bool) or not isinstance(lease["epoch"], int) or lease["epoch"] <= 0
                    or not _is_finite_number(lease["expires_at"]) or lease["expires_at"] <= 0
                    or not isinstance(lease["certificate_id"], str) or not lease["certificate_id"] or len(lease["certificate_id"]) > 128
                    or not isinstance(acks, list) or any(not isinstance(x, str) for x in acks)
                    or len(set(acks)) != len(acks) or any(x not in journal.members for x in acks)
                    or len(acks) < journal.quorum or lease["holder"] not in acks):
                raise JournalError("Invalid restored quorum lease")
        journal.checkpoints = checkpoints
        journal.paused = data["paused"]
        if "lease_history" in data:
            from lease_history_validator import LeaseHistoryLedger
            try:
                history_raw = bounded_json_dumps(data["lease_history"],
                                                 max_bytes=LeaseHistoryLedger.MAX_HISTORY_BYTES)
                history = LeaseHistoryLedger.restore_json(history_raw, lease_certificate_verifier)
                journal.bind_lease_history(history, lease_certificate_verifier)
            except ValueError as exc:
                raise JournalError("Canonical journal lease-history restore failed: " + str(exc)) from exc
        return journal
