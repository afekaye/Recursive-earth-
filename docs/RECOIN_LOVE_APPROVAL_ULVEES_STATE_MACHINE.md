# RECOIN — LOVE Approval, Value Registry and ULVEES Settlement State Machine

**Cycle:** 98  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only audit and design-only state machine. No contribution, value asset, exchange, reward or wallet mutation.

## 1. Existing flow and evidence

Current-main server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
- submitLoveContribution() around lines 7961–8067;
- awardVerifiedRecoin() around line 6230;
- registerValueAsset() around line 8070;
- transferRecoin() around line 8111.

The LOVE contribution path:
1. validates only minimum title/description lengths;
2. calculates valueScore primarily from description length;
3. calls awardVerifiedRecoin(), which persists wallet/ledger state;
4. creates a value-registry item;
5. sets owner_approved to actor.role === owner OR awardedAmount > 0;
6. creates a ULVEES record with from_wallet_id='wallet-treasury' and status='settled' when award >0;
7. creates a contribution record whose status is 'verified' unless the reward was blocked_anti_gaming;
8. prepends all three records and persists again.

## 2. RE-125 refinement — Approval and verification states are conflated

Additional evidence:
- A non-Owner with any positive award is recorded as owner_approved=true.
- Contribution status becomes verified for all outcomes except blocked_anti_gaming; a pending_owner_approval reward or policy-disabled zero award can still produce a verified contribution.
- If award is zero, valuation_units falls back to baseReward * 5, so a blocked/pending contribution can still receive a positive internal valuation.
- No separate Owner approval action for LOVE contribution/value-registry records was found in the inspected store routes.

### Solution
Separate submission, validation, Owner approval and settlement. Never infer Owner approval from reward outcome. Only a distinct authenticated Owner decision can create an approval record. Unverified contributions remain provisional; blocked/pending awards do not become verified or settled and do not receive a confirmed valuation.

## 3. RE-129 — LOVE contribution and reward are persisted in separate commits

### Root cause/evidence
submitLoveContribution() calls awardVerifiedRecoin() before it appends the value_registry, ulvees_exchanges and love_contributions records. awardVerifiedRecoin() itself calls persistToDisk(). The contribution method then adds its three related records and calls persistToDisk() a second time.

### Impact
A crash or second persistence failure after the reward commit but before the contribution/value/ULVEES commit can leave wallet/ledger credit without the source contribution and settlement records. The reverse can also occur if persistence outcomes are ambiguous under RE-102. There is no single atomic receipt tying all four records together.

### Solution
Build a single candidate state/transaction that includes contribution, evidence reference, value-registry item, ULVEES record, reward ledger entry, wallet postings, idempotency key and audit event. Commit all or none through the journaled persistence transaction (RE-102) or a single database transaction. ULVEES status becomes settled only after the matching financial postings are committed and verified.

### Alternative
Use a durable pending transaction state and outbox; do not expose the reward as settled until a commit receipt confirms every linked record.

### Dependencies/security/data
RE-060/073/101/102, RE-114/116 full history/idempotency, RE-127 funding-source correction and Owner approval workflow.

### Verification
Inject crash/failure after every sub-step. After restart, either all linked records and postings exist with the same transaction ID or none are committed; no orphan reward, contribution, value item or settled exchange.

**Approval:** financial persistence and settlement changes require Owner approval. No change made.  
**Exact next action:** add contribution/reward atomicity to the journaled transaction design and test matrix.

## 4. RE-130 — Value-registry provenance hash does not bind the evidence payload

### Root cause/evidence
submitLoveContribution() creates provenance_hash from valId, title and actor.email, truncating SHA-256 to 16 hex characters. The evidence array stores only description.slice(0, 140). The full description is in the contribution record, but the provenance hash does not include it or a canonical evidence hash. registerValueAsset() similarly hashes ID/title/email rather than the supplied evidence.

### Impact
The registry hash proves only a short identifier/title/attribution tuple, not the evidence that supports the value claim. Evidence may be altered without changing the provenance hash; a 64-bit truncated digest also provides weaker collision resistance than a full SHA-256.

### Solution
Canonicalize the complete evidence bundle (including content hash, source references, creator, timestamps, validator result and version), compute full SHA-256 or a signed Merkle root, and store immutable evidence references. Never claim external-market value from an internal evidence hash. Preserve original submitted evidence and append corrections rather than overwriting.

### Alternative
Store evidence in immutable content-addressed storage and put the full content hash and signature in the value registry.

### Dependencies/security/data
Evidence storage, privacy/retention rules, full hash format, signing keys, independent validation and backup/restore.

### Verification
Change one evidence byte and verify hash mismatch; truncate/reorder/replace evidence and verify rejection; verify canonicalization across OS/language; ensure sensitive personal data is not placed in public hash metadata.

**Approval:** evidence/provenance format changes require Owner review.  
**Exact next action:** define canonical evidence bundle schema and hash/signature contract.

## 5. Proposed state machine

<pre>
SUBMITTED
   |
   v
SCREENED -----> REJECTED / SPAM
   |
   v
EVIDENCE_PENDING
   |
   v
INDEPENDENT_REVIEW -----> DISPUTED / NEEDS_MORE_EVIDENCE
   |
   v
VALIDATED
   |
   +----> OWNER_APPROVAL_PENDING ----> OWNER_APPROVED / OWNER_REJECTED
   |                                      |
   +--------------------------------------+
                                          v
                                  SETTLEMENT_PENDING
                                          |
                                          v
                                       SETTLED
                                          |
                                  REVERSAL / DISPUTE
</pre>

Rules:
- Reward outcome is separate from contribution verification.
- Owner approval is an immutable event with Owner ID, timestamp, scope, decision and reason.
- Valuation is provisional until evidence/approval/legal requirements are satisfied.
- ULVEES settled status requires a committed transaction ID and verified source/destination postings.
- Reversal creates a compensating transaction; it never edits the original.
- An idempotency key binds contributor + source + canonical payload hash.
- No reward is issued for mere text length or template completion.

## 6. Acceptance tests

1. Non-Owner contribution with reward cannot set owner_approved=true.
2. Pending/rejected/blocked contribution cannot be labelled verified or settled.
3. Reward amount zero cannot create positive confirmed valuation.
4. Evidence change changes the full evidence hash.
5. Treasury source record requires an actual treasury debit; otherwise use explicit issuance account.
6. Crash between reward and registry write leaves either all records committed or none.
7. Replayed contribution key returns the same receipt; changed payload conflicts.
8. Owner approval is recorded only through Owner-authenticated approval endpoint.
9. Settled ULVEES record references transaction ID and both postings.
10. Independent reconciliation matches wallet balances and value records.

## 7. Preservation and next action

This is a design proposal only. No source code, contribution, value registry, ULVEES exchange, wallet, ledger, database, permission, backup, secret, canonical root or protected descendant changed. No tests or financial operations were executed.

**Exact next action:** create isolated fixtures for the state machine and crash points, then propose a separate Owner-reviewed implementation patch. Keep all current RECOIN financial operations and cloud sync unchanged until approval.
