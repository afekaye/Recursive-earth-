"""Isolated immutable RECOIN history and idempotency-index model.

This model is an in-memory contract fixture only; it is not a production ledger,
archive, database, or cryptographic signing implementation.
"""
import hashlib
import json
import unittest


class ImmutableHistoryModel:
    def __init__(self):
        self.active = []
        self.archives = []
        self.idempotency = {}
        self.login_sessions = set()
        self.previous_hash = "0" * 64

    @staticmethod
    def canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()

    def append(self, event_id, actor, payload):
        digest = hashlib.sha256(self.canonical(payload)).hexdigest()
        existing = self.idempotency.get(event_id)
        if existing:
            if existing["actor"] != actor or existing["payload_hash"] != digest:
                raise ValueError("idempotency key reused with different actor or payload")
            return dict(existing["receipt"])
        body = {
            "sequence": len(self.active) + sum(len(a["events"]) for a in self.archives) + 1,
            "event_id": event_id,
            "actor": actor,
            "payload": payload,
            "payload_hash": digest,
            "previous_hash": self.previous_hash,
        }
        event_hash = hashlib.sha256(self.canonical(body)).hexdigest()
        event = {**body, "event_hash": event_hash}
        self.active.append(event)
        self.previous_hash = event_hash
        receipt = {"event_id": event_id, "sequence": event["sequence"], "event_hash": event_hash}
        self.idempotency[event_id] = {
            "actor": actor, "payload_hash": digest, "receipt": receipt,
        }
        return dict(receipt)

    def record_login_session(self, session_id):
        if session_id in self.login_sessions:
            return False
        self.login_sessions.add(session_id)
        return True

    def archive_active(self):
        if not self.active:
            return None
        segment = {
            "first_sequence": self.active[0]["sequence"],
            "last_sequence": self.active[-1]["sequence"],
            "previous_segment_hash": self.archives[-1]["segment_hash"] if self.archives else "0" * 64,
            "events": list(self.active),
        }
        segment["segment_hash"] = hashlib.sha256(self.canonical(segment)).hexdigest()
        self.archives.append(segment)
        self.active = []
        return segment["segment_hash"]

    def verify(self):
        events = []
        previous = "0" * 64
        expected_sequence = 1
        previous_segment_hash = "0" * 64
        for segment in self.archives:
            unsigned = {k: v for k, v in segment.items() if k != "segment_hash"}
            if segment["previous_segment_hash"] != previous_segment_hash:
                return False
            if hashlib.sha256(self.canonical(unsigned)).hexdigest() != segment["segment_hash"]:
                return False
            previous_segment_hash = segment["segment_hash"]
            for event in segment["events"]:
                if event["sequence"] != expected_sequence or event["previous_hash"] != previous:
                    return False
                body = {k: v for k, v in event.items() if k != "event_hash"}
                event_hash = hashlib.sha256(self.canonical(body)).hexdigest()
                if event_hash != event["event_hash"]:
                    return False
                previous = event_hash
                expected_sequence += 1
                events.append(event)
        for event in self.active:
            if event["sequence"] != expected_sequence or event["previous_hash"] != previous:
                return False
            body = {k: v for k, v in event.items() if k != "event_hash"}
            event_hash = hashlib.sha256(self.canonical(body)).hexdigest()
            if event_hash != event["event_hash"]:
                return False
            previous = event_hash
            expected_sequence += 1
            events.append(event)
        return len(events) == len(self.idempotency)

    def all_events(self):
        return [event for segment in self.archives for event in segment["events"]] + list(self.active)


class ImmutableHistoryTests(unittest.TestCase):
    def test_history_exceeds_legacy_300_entry_limit_without_truncation(self):
        model = ImmutableHistoryModel()
        for n in range(350):
            model.append(f"reward-{n}", "user-1", {"amount": 1, "kind": "reward"})
        self.assertEqual(len(model.all_events()), 350)
        self.assertTrue(model.verify())

    def test_login_session_index_exceeds_legacy_500_limit(self):
        model = ImmutableHistoryModel()
        for n in range(510):
            self.assertTrue(model.record_login_session(f"session-{n}"))
        self.assertEqual(len(model.login_sessions), 510)
        self.assertFalse(model.record_login_session("session-0"))

    def test_duplicate_event_after_archive_returns_original_receipt(self):
        model = ImmutableHistoryModel()
        first = model.append("stable-event", "user-1", {"amount": 4})
        model.archive_active()
        second = model.append("stable-event", "user-1", {"amount": 4})
        self.assertEqual(first, second)
        self.assertEqual(len(model.all_events()), 1)

    def test_same_event_id_different_payload_is_rejected_after_archive(self):
        model = ImmutableHistoryModel()
        model.append("stable-event", "user-1", {"amount": 4})
        model.archive_active()
        with self.assertRaises(ValueError):
            model.append("stable-event", "user-1", {"amount": 9})

    def test_same_event_id_different_actor_is_rejected(self):
        model = ImmutableHistoryModel()
        model.append("stable-event", "user-1", {"amount": 4})
        with self.assertRaises(ValueError):
            model.append("stable-event", "user-2", {"amount": 4})

    def test_archived_and_active_segments_verify_in_order(self):
        model = ImmutableHistoryModel()
        for n in range(120):
            model.append(f"event-{n}", "user-1", {"amount": n})
        model.archive_active()
        for n in range(120, 240):
            model.append(f"event-{n}", "user-1", {"amount": n})
        model.archive_active()
        for n in range(240, 360):
            model.append(f"event-{n}", "user-1", {"amount": n})
        self.assertTrue(model.verify())
        self.assertEqual([e["sequence"] for e in model.all_events()], list(range(1, 361)))

    def test_archive_tampering_is_detected(self):
        model = ImmutableHistoryModel()
        model.append("event-1", "user-1", {"amount": 1})
        model.archive_active()
        model.archives[0]["events"][0]["payload"]["amount"] = 999
        self.assertFalse(model.verify())

    def test_segment_reordering_is_detected(self):
        model = ImmutableHistoryModel()
        for n in range(4):
            model.append(f"event-{n}", "user-1", {"amount": n})
            if n % 2 == 1:
                model.archive_active()
        model.archives.reverse()
        self.assertFalse(model.verify())

    def test_active_history_can_continue_after_archiving(self):
        model = ImmutableHistoryModel()
        model.append("event-1", "user-1", {"amount": 1})
        model.archive_active()
        receipt = model.append("event-2", "user-1", {"amount": 2})
        self.assertEqual(receipt["sequence"], 2)
        self.assertTrue(model.verify())

    def test_receipt_is_bound_to_immutable_event_hash(self):
        model = ImmutableHistoryModel()
        receipt = model.append("event-1", "user-1", {"amount": 1})
        event = model.all_events()[0]
        self.assertEqual(receipt["event_hash"], event["event_hash"])
        self.assertEqual(receipt["sequence"], event["sequence"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
