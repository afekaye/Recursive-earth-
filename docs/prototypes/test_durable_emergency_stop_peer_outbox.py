import base64
import hashlib
import hmac
import os
import tempfile
import unittest

from innovation_engine_control_events import OwnerControlJournal
from durable_emergency_stop_peer_outbox import (
    DurableEmergencyStopPeerOutbox,
    DurableReplicationError,
    HmacPeerAcknowledgementVerifier,
)


KEYS = {
    "peer-a": {"peer-a-v1": b"A" * 32},
    "peer-b": {"peer-b-v1": b"B" * 32},
}
VERIFIER = HmacPeerAcknowledgementVerifier(KEYS)


class Approval:
    def verify(self, receipt, intent_hash, actor, now):
        return receipt.get("intent_hash") == intent_hash and receipt.get("actor") == actor


class Quorum:
    def verify(self, certificate, intent_hash, sequence, now):
        return False


class FakeTransport:
    def __init__(self, fail_peers=()):
        self.fail_peers = set(fail_peers)
        self.calls = []

    def send(self, peer_id, intent):
        self.calls.append((peer_id, intent["intent_hash"]))
        if peer_id in self.fail_peers:
            raise OSError("temporary peer unavailable")
        unsigned = {
            "peer_id": peer_id,
            "intent_hash": intent["intent_hash"],
            "sequence": intent["stop_sequence"],
            "acknowledged_at": 100,
            "key_id": peer_id + "-v1",
        }
        signature = hmac.new(KEYS[peer_id][unsigned["key_id"]],
                             VERIFIER.signing_bytes(unsigned), hashlib.sha256).digest()
        return {**unsigned, "signature": base64.b64encode(signature).decode("ascii")}


def make_stop():
    journal = OwnerControlJournal(Approval(), Quorum())
    intent = {"version": 1, "action": "EMERGENCY_STOP", "actor": "owner:owner-1",
              "reason": "local emergency", "operation_id": "stop-durable-1", "at": 90,
              "health_ok": True, "quorum_available": False}
    digest = OwnerControlJournal.digest(intent)
    approval = {"intent_hash": digest, "actor": "owner:owner-1"}
    return journal.append("EMERGENCY_STOP", "owner:owner-1", "local emergency",
                          "stop-durable-1", approval, {}, 90, quorum_available=False)


class DurableEmergencyStopPeerOutboxTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        os.chmod(self.temp.name, 0o700)
        self.path = os.path.join(self.temp.name, "emergency-stop-peer-outbox.jsonl")
        self.outbox = DurableEmergencyStopPeerOutbox(self.path, VERIFIER, 2, 16)
        self.stop = make_stop()

    def tearDown(self):
        self.temp.cleanup()

    def test_enqueue_is_fsynced_idempotent_and_survives_restart(self):
        result = self.outbox.enqueue(self.stop, ["peer-a", "peer-b"], 2, now=100)
        self.assertEqual(result["peer_count"], 2)
        self.assertEqual(self.outbox.pending_count(), 2)
        self.outbox.enqueue(self.stop, ["peer-a", "peer-b"], 2, now=100)
        restarted = DurableEmergencyStopPeerOutbox(self.path, VERIFIER, 2, 16)
        self.assertEqual(restarted.pending_count(), 2)
        self.assertFalse(restarted.is_quorum_replicated(self.stop["event_hash"]))

    def test_authenticated_acknowledgements_reach_durable_quorum(self):
        self.outbox.enqueue(self.stop, ["peer-a", "peer-b"], 2, now=100)
        first = self.outbox.drain_due(FakeTransport({"peer-b"}), now=100)
        self.assertEqual(first["acknowledged"], 1)
        self.assertFalse(self.outbox.is_quorum_replicated(self.stop["event_hash"]))
        self.assertEqual(self.outbox.pending_count(), 1)

        second = self.outbox.drain_due(FakeTransport(), now=102)
        self.assertEqual(second["acknowledged"], 1)
        self.assertTrue(restarted.is_quorum_replicated(self.stop["event_hash"]))
        restarted = DurableEmergencyStopPeerOutbox(self.path, VERIFIER, 2, 16)
        self.assertTrue(restarted.is_quorum_replicated(self.stop["event_hash"]))

    def test_forged_ack_is_not_persisted_and_retry_remains_pending(self):
        class ForgedTransport:
            def send(self, peer_id, intent):
                return {"peer_id": peer_id, "intent_hash": "0" * 64,
                        "sequence": intent["stop_sequence"], "acknowledged_at": 100,
                        "key_id": peer_id + "-v1", "signature": base64.b64encode(b"X" * 32).decode()}
        self.outbox.enqueue(self.stop, ["peer-a"], 1, now=100)
        result = self.outbox.drain_due(ForgedTransport(), now=100)
        self.assertEqual(result["acknowledged"], 0)
        self.assertFalse(self.outbox.is_quorum_replicated(self.stop["event_hash"]))
        self.assertEqual(self.outbox.pending_count(), 1)

    def test_retry_after_restart_reuses_same_idempotency_intent(self):
        self.outbox.enqueue(self.stop, ["peer-a"], 1, now=100)
        transport = FakeTransport({"peer-a"})
        self.outbox.drain_due(transport, now=100)
        first_intent_hash = transport.calls[0][1]
        restarted = DurableEmergencyStopPeerOutbox(self.path, VERIFIER, 2, 16)
        retry = FakeTransport()
        restarted.drain_due(retry, now=102)
        self.assertEqual(retry.calls[0][1], first_intent_hash)
        self.assertTrue(self.outbox.is_quorum_replicated(self.stop["event_hash"]))

    def test_membership_and_quorum_cannot_be_changed_after_enqueue(self):
        self.outbox.enqueue(self.stop, ["peer-a", "peer-b"], 2, now=100)
        with self.assertRaisesRegex(DurableReplicationError, "membership or quorum changed"):
            self.outbox.enqueue(self.stop, ["peer-a"], 1, now=101)

    def test_tampered_journal_is_rejected_after_restart(self):
        self.outbox.enqueue(self.stop, ["peer-a"], 1, now=100)
        with open(self.path, "r+b") as stream:
            raw = stream.read()
            stream.seek(0)
            stream.write(raw.replace(b"peer-a", b"peer-x", 1))
            stream.truncate()
        restarted = DurableEmergencyStopPeerOutbox(self.path, VERIFIER, 2, 16)
        with self.assertRaisesRegex(DurableReplicationError, "hash chain"):
            restarted.pending_count()

    def test_symlink_journal_is_rejected(self):
        target = os.path.join(self.temp.name, "target")
        with open(target, "wb") as stream:
            stream.write(b"")
        os.symlink(target, self.path)
        with self.assertRaises(OSError):
            self.outbox.pending_count()


if __name__ == "__main__":
    unittest.main()
