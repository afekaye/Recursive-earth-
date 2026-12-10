"""Certified snapshot catch-up for stale replicas; in-memory quorum proof model only."""
from __future__ import annotations
import copy, hashlib, json, threading

ZERO = "0" * 64
MAX_SEQUENCE = (1 << 63) - 1
MAX_EPOCH = (1 << 63) - 1
class CatchupError(ValueError): pass

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()

class Replica:
    def __init__(self, replica_id, state=None, sequence=0, head_hash=ZERO, epoch=0):
        self.replica_id=replica_id
        self.state=copy.deepcopy(state or {})
        self.sequence=sequence
        self.head_hash=head_hash
        self.epoch=epoch
        self.highest_seen_sequence=sequence
        self.highest_seen_epoch=epoch
        self.eligible_to_vote=True
        self.quarantined=False
        self.lock=threading.RLock()
    def mark_stale_for_rejoin(self):
        with self.lock:
            self.eligible_to_vote=False
    def voting_eligible(self, quorum_head):
        with self.lock:
            return (self.eligible_to_vote and not self.quarantined
                    and isinstance(quorum_head, dict)
                    and self.sequence==quorum_head.get("sequence")
                    and self.head_hash==quorum_head.get("head_hash")
                    and self.epoch==quorum_head.get("epoch")
                    and self.highest_seen_epoch==self.epoch)

def build_checkpoint(state, sequence, head_hash, epoch):
    if (type(sequence) is not int or not 0 <= sequence <= MAX_SEQUENCE
            or type(epoch) is not int or not 1 <= epoch <= MAX_EPOCH
            or not isinstance(head_hash, str) or len(head_hash) != 64
            or any(ch not in "0123456789abcdef" for ch in head_hash)):
        raise CatchupError("invalid checkpoint coordinates")
    snapshot=copy.deepcopy(state)
    try:
        state_digest=digest(snapshot)
    except (TypeError, ValueError, OverflowError):
        raise CatchupError("checkpoint state is not canonical JSON")
    return {"sequence":sequence,"head_hash":head_hash,"epoch":epoch,
            "state":snapshot,"state_digest":state_digest}

def build_certificate(checkpoint, voters, members):
    members=tuple(members); voters=tuple(voters)
    quorum=len(members)//2+1
    if len(set(members))!=len(members) or len(members)<3:
        raise CatchupError("invalid fixed membership")
    if len(set(voters))<quorum or not set(voters).issubset(set(members)):
        raise CatchupError("checkpoint lacks distinct member quorum")
    return {"checkpoint_digest":digest(checkpoint),"epoch":checkpoint["epoch"],
            "sequence":checkpoint["sequence"],"voters":voters}

def install_checkpoint(replica, checkpoint, certificate, members, quorum_head):
    with replica.lock:
        replica.eligible_to_vote=False
        try:
            members=tuple(members); quorum=len(members)//2+1
            if len(members)<3 or len(set(members))!=len(members):
                raise CatchupError("invalid membership")
            if not isinstance(quorum_head, dict):
                raise CatchupError("invalid trusted quorum head")
            head_sequence=quorum_head.get("sequence")
            head_epoch=quorum_head.get("epoch")
            head_hash=quorum_head.get("head_hash")
            if (type(head_sequence) is not int or not 0 <= head_sequence <= MAX_SEQUENCE
                    or type(head_epoch) is not int or not 1 <= head_epoch <= MAX_EPOCH
                    or not isinstance(head_hash, str) or len(head_hash) != 64
                    or any(ch not in "0123456789abcdef" for ch in head_hash)):
                raise CatchupError("invalid trusted quorum head coordinates")
            if not isinstance(checkpoint, dict):
                raise CatchupError("invalid checkpoint")
            if not isinstance(certificate, dict):
                raise CatchupError("invalid checkpoint certificate")
            cp_sequence=checkpoint.get("sequence")
            cp_epoch=checkpoint.get("epoch")
            cp_head_hash=checkpoint.get("head_hash")
            if (type(cp_sequence) is not int or not 0 <= cp_sequence <= MAX_SEQUENCE
                    or type(cp_epoch) is not int or not 1 <= cp_epoch <= MAX_EPOCH
                    or not isinstance(cp_head_hash, str) or len(cp_head_hash) != 64
                    or any(ch not in "0123456789abcdef" for ch in cp_head_hash)):
                raise CatchupError("invalid checkpoint coordinates")
            try:
                checkpoint_digest=digest(checkpoint)
                actual_state_digest=digest(checkpoint.get("state"))
            except (TypeError, ValueError, OverflowError):
                raise CatchupError("checkpoint or state is not canonical JSON")
            if certificate.get("checkpoint_digest")!=checkpoint_digest:
                raise CatchupError("checkpoint certificate digest mismatch")
            if certificate.get("sequence")!=checkpoint.get("sequence") or certificate.get("epoch")!=checkpoint.get("epoch"):
                raise CatchupError("certificate coordinates mismatch")
            voters=tuple(certificate.get("voters",()))
            if len(set(voters))<quorum or not set(voters).issubset(set(members)):
                raise CatchupError("certificate lacks distinct member quorum")
            if (checkpoint.get("sequence")!=head_sequence
                    or checkpoint.get("head_hash")!=head_hash
                    or checkpoint.get("epoch")!=head_epoch):
                raise CatchupError("snapshot does not match trusted quorum head")
            if checkpoint["epoch"]<replica.highest_seen_epoch:
                raise CatchupError("snapshot epoch rollback below replica high-water mark")
            if checkpoint["sequence"]<replica.highest_seen_sequence:
                raise CatchupError("snapshot rollback below replica high-water mark")
            if checkpoint.get("state_digest")!=actual_state_digest:
                raise CatchupError("snapshot state digest mismatch")
            if checkpoint["sequence"]<replica.sequence:
                raise CatchupError("snapshot older than local replica state")
            replica.state=copy.deepcopy(checkpoint["state"])
            replica.sequence=checkpoint["sequence"]
            replica.head_hash=checkpoint["head_hash"]
            replica.epoch=checkpoint["epoch"]
            replica.highest_seen_sequence=max(replica.highest_seen_sequence,replica.sequence)
            replica.highest_seen_epoch=max(replica.highest_seen_epoch,replica.epoch)
            replica.quarantined=False
            replica.eligible_to_vote=True
            return {"status":"CAUGHT_UP","sequence":replica.sequence,"eligible_to_vote":True}
        except (CatchupError,KeyError,TypeError,ValueError,OverflowError):
            replica.quarantined=True
            replica.eligible_to_vote=False
            raise
