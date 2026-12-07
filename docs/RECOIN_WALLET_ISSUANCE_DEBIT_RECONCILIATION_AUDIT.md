# Recursive Earth — RECOIN Wallet Issuance, Debit Posting and Reconciliation Audit

**Cycle:** 122  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only accounting source audit. No wallet, balance, ledger, Treasury, reserve or transaction data was accessed or changed.

## 1. Evidence inspected

- server/store.ts blob 030aee399229c5a0a5975eac80343fec101173f3:
  - getRecoinState(actor) for non-Owner derives the balance from the current user wallet if present, otherwise from retained awarded ledger entries.
  - getRecoinState() for Owner builds balances by summing positive awarded ledger entries by recipient_email; it does not subtract source-wallet debits for transfers.
  - getEconomyOverview(actor) calls getRecoinState(actor) first, then calls ensureWallet for the user. ensureWallet can create a wallet with initialGenerosity, balance and generosity_balance but no genesis ledger event and no persistence call.
  - The newly created wallet is included in visibleWallets and totalCirculating after recoin_state was already computed. A new-wallet response can therefore show zero in recoin_state.balances while wallets and total_circulating show the initial generosity allocation.
  - transferRecoin calls ensureWallet before checking whether the destination exists, whether it is the user's own wallet, or whether the destination is permitted. A rejected transfer can leave a newly provisioned wallet in memory without a durable commit.
  - transferRecoin accepts a note string without a length bound; the note is concatenated into ledger reason and persisted.
  - transferRecoin rounds Number(input.amount) rather than requiring an integer amount.
  - transferRecoin subtracts source balance/earned_balance and credits destination balance/earned_balance, but records one destination-side ledger event only.
  - getEconomyOverview calculates generosity_issued by summing current generosity_balance, not cumulative issuance events.
  - getEconomyOverview sums wallet.balance for user, descendant and intelligence wallets; awardVerifiedRecoin can credit both a user wallet and an intelligence wallet for the same reward.
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - RECOIN transfer route normalizes note to a string but imposes no maximum length; body parser limit is 10mb.
- Prior docs/RECOIN_TRANSFER_TREASURY_RECONCILIATION_AUDIT.md:
  - RE-117 genesis balances without postings;
  - RE-126 intelligence pool double-credit/counting;
  - RE-127 LOVE ULVEES Treasury source not debited;
  - RE-128 login reward issuance without funding debit;
  - RE-131 wallet total-balance invariant;
  - RE-132 truncated ledger-derived reporting;
  - RE-133 transfer lacks paired postings and stable receipt.

## 2. RE-212 — Read/failed transfer paths lazily create uncommitted wallets and return inconsistent views

### Root cause and evidence

getEconomyOverview obtains recoin_state before calling ensureWallet. ensureWallet may create a missing user wallet with the policy generosity allocation in memory, setting balance and generosity_balance without a genesis ledger event or persistence call. The same response then includes that new wallet and counts it in total_circulating.

transferRecoin also calls ensureWallet before validating the destination and other transfer constraints. A rejected request can therefore leave a new wallet in memory without a successful financial operation or durable issuance event.

### Impact

A GET request can mutate authoritative in-memory state. The same response can report a zero user balance in recoin_state.balances while the wallets array reports a non-zero initial allocation. The allocation may disappear after restart if no later write persisted it, or become durable incidentally when another operation writes state. A rejected transfer can also create a wallet as a side effect.

### Solution

- Make all query methods pure: no wallet creation, allocation or state mutation during GET.
- Introduce an explicit, idempotent provisionWallet command that validates current Owner policy, records a genesis/allocation posting and wallet projection in one transaction.
- Validate destination, amount, wallet status, source balance and all policy checks before any state mutation.
- Use a candidate transaction state; commit wallet creation and transfer only after all validations and durable commit.
- Return one consistent snapshot/revision for recoin_state, wallets and intelligence.

### Alternative

Return a non-persisted virtual wallet projection for display until the user explicitly claims/provisions the generosity allocation. It must not be included in circulating totals or spendable balance before the claim is committed.

### Dependencies/security/data implications

Requires genesis issuance records, typed durable commit, idempotent wallet provisioning and reconciliation rules. Do not create, delete or repair any live wallet during remediation.

### Verification

With a synthetic user who has no wallet:
- repeated GET economy overview must not change serialized state or disk bytes;
- no virtual allocation may appear as confirmed circulating value;
- explicit provisioning creates exactly one wallet and one genesis posting;
- response balance and wallet projection match;
- failed transfer to missing, peer or unauthorized destination leaves state and disk unchanged;
- restart preserves the same committed state.

**Approval:** wallet provisioning/genesis semantics require Owner approval.  
**Exact next action:** design pure read DTOs and an explicit wallet provisioning transaction.

## 3. RE-213 — Owner balance map is credit-only and does not reconcile transfer debits

### Root cause and evidence

For Owner, getRecoinState builds balances by adding every awarded ledger entry amount to the recipient_email balance. transferRecoin writes only one positive destination ledger event and stores the source wallet ID in verified_source_id; it does not create a paired source debit posting. Therefore the Owner balance map continues to include the source's original award and adds the destination credit without subtracting the source debit.

Non-Owner balance views instead use the current wallet projection when available. The same balances field consequently has different semantics by role.

### Impact

Owner-facing balances can overstate source wallet holdings after transfers and cannot be reconciled from the visible ledger. This undermines Treasury reporting, auditability and independent reconciliation. The 300-entry ledger retention further means the calculation is not lifetime-complete.

### Solution

Use immutable double-entry transaction groups:
- one debit posting for source;
- one credit posting for destination;
- shared transaction ID, idempotency key, amount, unit and commit revision;
- atomic balance projection update;
- permanent append-only event history.

Until that exists, derive all role views from the same canonical wallet projection and label the recent ledger as activity only. Never calculate canonical balances from a partial credit-only ledger.

### Alternative

Remove the Owner ledger-derived balances map from the API and expose canonical wallet projections with an explicit as_of_revision and reconciliation status.

### Dependencies/security/data implications

Requires RE-114/117 genesis events, RE-131 bucket invariants, RE-133 paired transfer postings, RE-060/073 durable commit and full event history. Do not reconstruct missing history from guesses.

### Verification

Create synthetic genesis, award and transfer events. Assert source debit equals destination credit, Owner and non-Owner balance views agree, wallet projections reconcile to full postings, duplicate requests have one effect, and >300 historical events do not change lifetime totals.

**Approval:** accounting model and any ledger migration require explicit Owner approval.  
**Exact next action:** define a double-entry journal and canonical balance projection specification.

## 4. RE-214 — Transfer note is unbounded persistent user input

### Root cause and evidence

The transfer route accepts any string note and passes it to transferRecoin without a length bound. The method concatenates the note into the ledger reason. The request parser permits a body up to 10mb; the ledger retains up to 300 entries, but individual reason length is not capped.

### Impact

An authenticated user with transferable earned balance can create an oversized ledger reason, inflating the state file and subsequent JSON serialization, backup, restore and reporting costs. The note may also accidentally contain private information that becomes part of persistent financial history.

### Solution

Enforce a small maximum note length (proposed 240 characters), trim and normalize Unicode/control characters, reject oversized input before wallet mutation, and explicitly warn users not to enter secrets or personal data. Store a bounded note separately from the immutable transaction identity and payload hash.

### Alternative

Use a fixed reason code plus a short optional note; retain detailed private supporting documents outside the financial ledger with explicit access controls.

### Dependencies/security/data implications

Requires request validation, store-level validation and UI length feedback. Do not truncate silently after acceptance because that can make transaction records ambiguous.

### Verification

Test empty, maximum length, maximum+1, Unicode, control characters, 10mb note, secret-like content and malformed types. Oversized input must be rejected before any wallet mutation or ledger event.

**Approval:** input and ledger DTO changes require Owner review.  
**Exact next action:** add a canonical transfer request schema with bounded note and integer amount.

## 5. RE-215 — generosity_issued reports remaining balance, not cumulative issuance

### Root cause and evidence

getEconomyOverview computes generosity_issued by summing each user wallet's current generosity_balance. That is a current outstanding balance, not a cumulative issuance total. The code-defined starting allocations do not have genesis postings (RE-117).

### Impact

The metric label can be misread as total generosity issued, while it actually represents current remaining allocations. This makes programme accounting and long-term sustainability reporting ambiguous.

### Solution

Separate:
- generosity_allocated_lifetime: sum of verified genesis/allocation postings;
- generosity_redeemed: sum of verified usage/debit postings;
- generosity_outstanding: current sum of wallet generosity_balance;
- generosity_expired/revoked: explicit governed postings, if applicable.

Use distinct metric names, units, period and as_of_revision.

### Alternative

Rename the current metric to generosity_outstanding until a complete issuance journal exists.

### Dependencies/security/data implications

Requires genesis and usage postings plus reporting DTO changes. Do not infer historical issuance from current wallet balances.

### Verification

Create synthetic allocation, usage, reversal and expiry events; independently reconcile lifetime allocated = redeemed + outstanding + expired/reversed according to policy.

**Approval:** accounting metric semantics require Owner review.  
**Exact next action:** define the generosity lifecycle ledger and rename current metric in the proposal.

## 6. Revalidated existing accounting findings (not counted as new)

- RE-117: code-defined Treasury/reserve/genesis balances lack corresponding genesis postings.
- RE-126: awardVerifiedRecoin can credit both recipient and intelligence pool for the same amount; total_circulating includes both.
- RE-127: LOVE ULVEES records Treasury as source without debiting Treasury.
- RE-128: login rewards have no corresponding funding debit.
- RE-131: transfer checks earned_balance but not total balance consistency.
- RE-132: category/fraud metrics are based on truncated/filtered ledger windows.
- RE-133: transfer is one-sided, has no stable receipt/idempotency key and lacks paired postings.
- RE-060/073/154: persistence outcomes can be swallowed.

## 7. Cycle acceptance and preservation

Read-only source audit. No wallet, balance, issuance, transfer, Treasury/reserve, ledger, database, backup, permission, canonical root or protected descendant was changed. No tests or financial transactions were run.

RE-212–215 have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. Existing RE-117/126/127/128/131/132/133 remain unresolved and are not marked fixed.

**Next cycle:** Cycle 123 — inspect wallet and ledger validation on startup/import/restore, numeric invariants, schema versioning and reconciliation; determine whether corrupted or malformed RECOIN records can be loaded or silently normalized. No import, restore, database or balance mutation.
