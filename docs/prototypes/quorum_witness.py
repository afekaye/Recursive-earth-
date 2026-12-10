"""Quorum witness and failover model. In-memory replicas; not production consensus."""
from __future__ import annotations
import copy, hashlib, json, math, threading

ZERO = "0" * 64
MAX_EPOCH = (1 << 63) - 1
MAX_SEQUENCE = (1 << 63) - 1

def _finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except (OverflowError, TypeError):
        return False

def _valid_epoch(value):
    return type(value) is int and 1 <= value <= MAX_EPOCH

def _valid_holder(value):
    return isinstance(value, str) and bool(value.strip())

def _valid_lease_inputs(epoch, holder, now, duration):
    if not _valid_epoch(epoch) or not _valid_holder(holder):
        return False
    if not _finite_number(now) or now < 0 or not _finite_number(duration) or duration <= 0:
        return False
    try:
        expiry = now + duration
    except (OverflowError, TypeError):
        return False
    return _finite_number(expiry) and expiry > now

class QuorumError(ValueError): pass

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()

def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()

class WitnessReplica:
    def __init__(self, voter_id):
        self.voter_id = voter_id
        self.promises = {}       # sequence -> immutable proposal digest
        self.committed = {}      # sequence -> (proposal digest, certificate digest)
        self.epoch = 0
        self.lease_holder = None
        self.lease_until = 0
        self.lock = threading.RLock()

    def promise(self, proposal):
        with self.lock:
            if not isinstance(proposal, dict):
                return False
            seq = proposal.get("sequence")
            if type(seq) is not int or not 1 <= seq <= MAX_SEQUENCE or not _valid_epoch(proposal.get("epoch")):
                return False
            if not isinstance(proposal.get("previous_hash"), str) or len(proposal["previous_hash"]) != 64:
                return False
            try:
                pd = digest(proposal)
            except (TypeError, ValueError, OverflowError):
                return False
            if proposal["epoch"] < self.epoch:
                return False
            prior = self.promises.get(seq)
            if prior is not None and prior != pd:
                return False
            committed = self.committed.get(seq)
            if committed is not None and committed[0] != pd:
                return False
            self.epoch = max(self.epoch, proposal["epoch"])
            self.promises[seq] = pd
            return True

    def grant_lease(self, epoch, holder, now, duration):
        with self.lock:
            if not _valid_lease_inputs(epoch, holder, now, duration) or epoch < self.epoch:
                return False
            if now < self.lease_until and self.lease_holder != holder:
                return False
            if epoch == self.epoch and self.lease_holder not in (None, holder):
                return False
            self.epoch = epoch
            self.lease_holder = holder
            self.lease_until = now + duration
            return True

    def commit(self, proposal, certificate_digest):
        with self.lock:
            if not isinstance(proposal, dict):
                return False
            seq = proposal.get("sequence")
            if type(seq) is not int or not 1 <= seq <= MAX_SEQUENCE or not _valid_epoch(proposal.get("epoch")):
                return False
            if not isinstance(certificate_digest, str) or len(certificate_digest) != 64:
                return False
            try:
                pd = digest(proposal)
            except (TypeError, ValueError, OverflowError):
                return False
            if self.promises.get(seq) != pd:
                return False
            old = self.committed.get(seq)
            if old is not None:
                return old == (pd, certificate_digest)
            self.committed[seq] = (pd, certificate_digest)
            return True

class QuorumWitnessCluster:
    def __init__(self, voter_ids):
        ids = list(voter_ids)
        if len(ids) < 3 or len(set(ids)) != len(ids) or any(not x for x in ids):
            raise QuorumError("membership requires at least three unique voters")
        self.replicas = {x: WitnessReplica(x) for x in ids}
        self.voters = tuple(ids)
        self.quorum = len(ids) // 2 + 1
        self.sequence = 0
        self.previous_hash = ZERO
        self.epoch = 0
        self.leader_holder = None
        self.lease_until = 0
        self.history = []
        self.lock = threading.RLock()

    def _reachable(self, reachable):
        chosen = set(self.voters if reachable is None else reachable)
        if not chosen.issubset(self.replicas):
            raise QuorumError("unknown voter in reachable set")
        return chosen

    def grant_leader_lease(self, holder, epoch, now, duration, reachable=None):
        with self.lock:
            if not _valid_lease_inputs(epoch, holder, now, duration):
                raise QuorumError("invalid lease parameters: epoch, holder, clock and duration must be valid and bounded")
            if epoch <= self.epoch:
                raise QuorumError("leader epoch must increase")
            chosen = self._reachable(reachable)
            grants = [v for v in self.voters if v in chosen and self.replicas[v].grant_lease(epoch, holder, now, duration)]
            if len(grants) < self.quorum:
                raise QuorumError("lease quorum unavailable")
            self.epoch = epoch
            self.leader_holder = holder
            self.lease_until = now + duration
            return {"epoch": epoch, "holder": holder, "lease_until": self.lease_until, "voters": tuple(grants)}

    def propose(self, payload, epoch, holder, now, reachable=None, lease_reachable=None):
        with self.lock:
            if not _valid_epoch(epoch) or not _valid_holder(holder) or not _finite_number(now) or now < 0:
                raise QuorumError("invalid proposal lease parameters")
            if type(self.sequence) is not int or self.sequence >= MAX_SEQUENCE:
                raise QuorumError("sequence exhausted; refusing unsafe rollover")
            if epoch != self.epoch or epoch <= 0 or holder != self.leader_holder:
                raise QuorumError("proposal does not use current fenced leader identity/epoch")
            if now >= self.lease_until:
                raise QuorumError("leader lease expired")
            chosen = self._reachable(reachable)
            lease_chosen = self._reachable(lease_reachable)
            live_lease_voters = [v for v in self.voters if v in lease_chosen
                                 and self.replicas[v].epoch == epoch
                                 and self.replicas[v].lease_holder == holder
                                 and now < self.replicas[v].lease_until]
            if len(live_lease_voters) < self.quorum:
                raise QuorumError("live leader lease quorum unavailable")
            proposal = {"sequence": self.sequence + 1, "previous_hash": self.previous_hash,
                        "epoch": epoch, "payload": copy.deepcopy(payload)}
            acknowledgements = [v for v in self.voters if v in chosen and self.replicas[v].promise(proposal)]
            if len(acknowledgements) < self.quorum:
                raise QuorumError("prepare quorum unavailable; any minority promises remain fenced")
            cert = {"proposal_digest": digest(proposal), "sequence": proposal["sequence"],
                    "epoch": epoch, "voters": tuple(acknowledgements)}
            if len(set(cert["voters"])) < self.quorum or not set(cert["voters"]).issubset(self.replicas):
                raise QuorumError("invalid quorum certificate")
            cert_digest = digest(cert)
            commits = [v for v in acknowledgements if self.replicas[v].commit(proposal, cert_digest)]
            if len(commits) < self.quorum:
                raise QuorumError("commit quorum unavailable; retry/reconcile same proposal")
            self.sequence = proposal["sequence"]
            self.previous_hash = digest({"proposal": proposal, "certificate": cert})
            self.history.append({"proposal": proposal, "certificate": cert, "certificate_digest": cert_digest})
            return copy.deepcopy(self.history[-1])

    def verify_history(self):
        with self.lock:
            prev = ZERO
            for i, item in enumerate(self.history, 1):
                p, c = item["proposal"], item["certificate"]
                if p["sequence"] != i or p["previous_hash"] != prev:
                    raise QuorumError("history sequence/hash chain mismatch")
                if c["proposal_digest"] != digest(p) or c["sequence"] != i or c["epoch"] != p["epoch"]:
                    raise QuorumError("certificate does not bind proposal")
                voters = tuple(c["voters"])
                if len(set(voters)) < self.quorum or not set(voters).issubset(self.replicas):
                    raise QuorumError("certificate lacks distinct voter quorum")
                if item["certificate_digest"] != digest(c):
                    raise QuorumError("certificate digest mismatch")
                for voter in voters:
                    replica = self.replicas[voter]
                    if replica.promises.get(i) != digest(p) or replica.committed.get(i) != (digest(p), digest(c)):
                        raise QuorumError("replica evidence does not support certificate")
                prev = digest({"proposal": p, "certificate": c})
            if len(self.history) != self.sequence or prev != self.previous_hash:
                raise QuorumError("cluster head differs from verified history")
            return True
