"""Certified snapshot catch-up for stale replicas; in-memory quorum proof model only."""
from __future__ import annotations
import copy, hashlib, json, threading

ZERO = "0" * 64
class CatchupError(ValueError): pass

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()
def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()

class Replica:
    def __init__(self, replica_id, state=None, sequence=0, head_hash=ZERO):
        self.replica_id=replica_id
        self.state=copy.deepcopy(state or {})
        self.sequence=sequence
        self.head_hash=head_hash
        self.highest_seen_sequence=sequence
        self.eligible_to_vote=True
        self.quarantined=False
        self.lock=threading.RLock()
    def mark_stale_for_rejoin(self):
        with self.lock:
            self.eligible_to_vote=False
    def voting_eligible(self, quorum_head):
        with self.lock:
            return (self.eligible_to_vote and not self.quarantined
                    and self.sequence==quorum_head["sequence"]
                    and self.head_hash==quorum_head["head_hash"])

def build_checkpoint(state, sequence, head_hash, epoch):
    if sequence < 0 or epoch <= 0 or len(head_hash)!=64:
        raise CatchupError("invalid checkpoint coordinates")
    snapshot=copy.deepcopy(state)
    return {"sequence":sequence,"head_hash":head_hash,"epoch":epoch,
            "state":snapshot,"state_digest":digest(snapshot)}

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
            if certificate.get("checkpoint_digest")!=digest(checkpoint):
                raise CatchupError("checkpoint certificate digest mismatch")
            if certificate.get("sequence")!=checkpoint.get("sequence") or certificate.get("epoch")!=checkpoint.get("epoch"):
                raise CatchupError("certificate coordinates mismatch")
            voters=tuple(certificate.get("voters",()))
            if len(set(voters))<quorum or not set(voters).issubset(set(members)):
                raise CatchupError("certificate lacks distinct member quorum")
            if checkpoint.get("sequence")!=quorum_head.get("sequence") or checkpoint.get("head_hash")!=quorum_head.get("head_hash"):
                raise CatchupError("snapshot does not match trusted quorum head")
            if checkpoint["sequence"]<replica.highest_seen_sequence:
                raise CatchupError("snapshot rollback below replica high-water mark")
            if checkpoint.get("state_digest")!=digest(checkpoint.get("state")):
                raise CatchupError("snapshot state digest mismatch")
            if checkpoint["sequence"]<replica.sequence:
                raise CatchupError("snapshot older than local replica state")
            replica.state=copy.deepcopy(checkpoint["state"])
            replica.sequence=checkpoint["sequence"]
            replica.head_hash=checkpoint["head_hash"]
            replica.highest_seen_sequence=max(replica.highest_seen_sequence,replica.sequence)
            replica.quarantined=False
            replica.eligible_to_vote=True
            return {"status":"CAUGHT_UP","sequence":replica.sequence,"eligible_to_vote":True}
        except (CatchupError,KeyError,TypeError):
            replica.quarantined=True
            replica.eligible_to_vote=False
            raise
