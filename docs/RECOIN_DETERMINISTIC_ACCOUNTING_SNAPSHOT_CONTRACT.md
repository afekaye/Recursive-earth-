# RECOIN Deterministic Accounting Snapshot and Backup Validator Contract

**Cycle:** 208  
**Scope:** define a deterministic, read-only accounting snapshot/validator contract for backup import and restore, grounded in current-main RECOIN types and the previously approved append-only event-ledger architecture. Include test vectors. No wallet/ledger mutation.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; current-main source inspected. Existing Cycle 21–27 accounting invariant/event-ledger design and later RECOIN findings were reviewed to avoid duplicating or contradicting them.

## Current-main conformance observations

The current main branch still does not implement the previously designed double-entry journal contract:

- RecoinLedgerEntry has one optional wallet_id and optional event_id, but no required transaction_id, direction/debit-credit field, counterparty wallet, durable idempotency key, sequence, prior hash or event hash.
- awardVerifiedRecoin() and awardLoginCoin() truncate recoin_ledger to 300 entries; dedupe and daily-cap calculations use that retained slice. This revalidates RE-114/286 and the earlier RE-045.
- transferRecoin() updates source and destination wallet projections but records only one destination-side credit entry. It generates a fresh random event ID for each call and accepts no stable request idempotency key. This revalidates RE-045/287.
- awardVerifiedRecoin() credits the recipient and, when an intelligence_pool_id is supplied, also credits the intelligence pool by the same amount. The economic overview counts both wallet classes in total_circulating. This revalidates RE-126.
- awardVerifiedRecoin() does not check userWallet.frozen before crediting; login reward and transfer paths do. This revalidates RE-113/294.
- Treasury and Reserve are seeded with 10,000,000 and 2,500,000 units respectively, and users receive configured generosity balances, without matching genesis debit/credit journal events. This revalidates RE-049/296.
- Owner balances are derived from awarded entries in the truncated ledger, not from a fully reconciled journal; this cannot be treated as authoritative.
- submitLoveContribution() calls awardVerifiedRecoin(), which persists the reward before value_registry, ulvees_exchanges and love_contributions are appended. The contribution score is based on description length; pending reward may still be labelled verified; owner_approved is inferred from reward success; and a positive fallback valuation is recorded even when reward is zero. This revalidates RE-046/047/125/210/290.
- Existing persistence paths can return success without a durable commit receipt. This revalidates RE-046/160.
- Current main has no borrow/lend state machine or API; this remains RE-051/198/298. Peer-to-peer transfers remain blocked pending Verified Loved Ones verification, consent and Owner authorization.
- The current main type and implementation do not contain the richer transaction_id/direction fields described in older design/draft references. Do not assume draft PR fields exist in main.

No route was called and no financial operation was executed.

## Contract purpose and status semantics

The validator is a deterministic read-only function over an immutable input snapshot. It must not repair, infer, round, fund, debit, credit, seed wallets, or modify records.

Possible top-level results:

| Status | Meaning | Restore treatment |
|---|---|---|
| valid | Complete history and every required accounting invariant passes | Eligible for Owner review; not automatic restore approval |
| valid_with_warnings | Complete enough to reconcile, with explicitly non-financial warnings | Owner review required |
| unverified_legacy | Historical records lack required provenance, paired legs, genesis entries or complete history | Do not mark confirmed financial value; block consequential restore until Owner reconciliation |
| invalid | Contradictory, malformed, unbalanced or unsafe financial state | Fail closed; no restore |
| incomplete_history | Source ledger is truncated or archive coverage cannot be proven | Never certify total balances/supply as complete |

A structurally valid JSON document is not proof of valid financial accounting. The backup-import validator must call this accounting validator before returning a financially verified preview.

## Deterministic snapshot schema — proposal

Use a versioned canonical snapshot envelope:

| Field | Required content |
|---|---|
| schema_version | Explicit snapshot contract version, e.g. recoin-accounting-snapshot/v1 |
| source_state_sha256 | SHA-256 of exact source state bytes |
| policy_sha256 | Hash of canonical Owner-approved RECOIN policy |
| currency | RECOIN |
| unit_precision | Integer smallest-unit contract; no floating-point rounding |
| history_completeness | complete / incomplete / unknown, with evidence |
| wallets | Every wallet, sorted by stable wallet ID |
| journal_events | Full immutable event history, sorted by sequence then event ID |
| transactions | Grouped debit/credit legs by transaction ID |
| provenance | Evidence, validator, Owner approval and policy references |
| aggregates | Derived balances, issuance, circulation, Treasury, Reserve, loans and reconciliation totals |
| validation | Deterministic checks, errors, warnings and unresolved legacy mappings |
| snapshot_content_hash | Hash over canonical content excluding generated-at metadata and the hash field itself |

The canonical serializer must use a documented key order, UTF-8 normalization, stable array sorting and integer numeric encoding. The same source state and canonicalization version must produce the same snapshot_content_hash.

### Wallet record

Include wallet_id, owner_type, owner_id, currency, balance, generosity_balance, earned_balance, login_rewards_balance, intelligence_balance, frozen, created_at and updated_at. Preserve source values exactly. Do not silently coerce null, string, fractional, NaN-like or unsafe numeric values.

The current wallet types suggest distinct bucket semantics, but the validator must not assume a universal bucket equation without an Owner-approved accounting definition:
- user wallets: balance is currently intended to reflect generosity plus earned value; login_rewards_balance is a subcategory of earned value.
- intelligence wallets: current award path increments balance and intelligence_balance.
- Treasury: seeded balance is in earned_balance.
- Reserve: seeded balance is in generosity_balance.
- descendant wallets: may receive Owner-governed earned transfers.

The validator should report the observed bucket vector and a bucket-consistency result for each wallet. A mismatch is an error; missing genesis provenance is unverified, not auto-corrected.

### Journal event record

Future canonical event fields:

- event_id and transaction_id (required, unique)
- idempotency_key and request_payload_hash (required for externally retriable mutations)
- sequence and previous_event_hash
- account_id / wallet_id
- counterparty_account_id / counterparty_wallet_id
- direction: debit or credit
- amount_minor_units: positive safe integer
- currency
- event_type and issuance_category
- status: requested, pending, approved, posted, rejected, reversed
- source_type/source_id and evidence_hash
- actor_id and recipient_id
- policy_version/hash
- Owner approval reference where required
- created_at and committed_at
- event_hash

Legacy RecoinLedgerEntry objects must be preserved byte-for-byte and mapped to a legacy classification. Do not invent missing debit legs, transaction IDs, approvals, source records or event hashes. A legacy event without enough evidence is marked legacy_unpaired or unverified_legacy.

## Deterministic accounting invariants

1. **Identity:** wallet IDs, event IDs, transaction IDs and idempotency keys are unique within their defined scopes.
2. **Amounts:** all posted financial amounts are positive safe integers in the canonical smallest unit; no NaN, infinity, negative posting or silent fractional rounding.
3. **Double-entry:** every posted transfer, reward, issuance, Treasury movement, reserve allocation, loan disbursement and repayment has balanced debit/credit legs under one transaction ID. Blocked, pending and rejected requests have no posted balance legs.
4. **Wallet references:** every posting references an existing account/wallet; counterparties and owner types are valid for the event type.
5. **Wallet projection:** each wallet's materialized balance and sub-balances equal the deterministic projection of verified journal events plus separately approved genesis entries.
6. **Frozen wallets:** no debit, credit, reward or transfer is allowed while the wallet is frozen, unless a separately approved event type explicitly permits a non-spendable administrative adjustment.
7. **Generosity ring-fence:** generosity balance cannot be transferred or spent outside explicitly approved programme rules.
8. **Supply conservation:** total debits equal credits per transaction; authorized issuance and burn are explicit event classes with Owner policy and supply-limit checks. No reward may be minted without a defined funding source.
9. **Treasury/Reserve:** neither may become negative; reserve ratio and total-supply policy are checked after every transaction. A configured reserve ratio without an enforcement calculation is not proof of compliance.
10. **No double counting:** an intelligence-pool mirror is not a second issuance. A reward credited to a recipient and a pool must be funded/represented as an explicit transfer or non-circulating analytical mirror.
11. **Provenance:** reward/contribution/value records require a verified source, validator identity, evidence hash, policy version and explicit Owner approval where required. Reward success never implies Owner approval.
12. **Idempotency:** same actor + operation + idempotency key + same payload returns the original durable receipt; same key with different payload is rejected. The idempotency index is durable and not truncated with display history.
13. **Append-only history:** posted events are never edited, deleted, truncated or replaced by snapshot sync. Corrections use linked reversal/adjustment events.
14. **Atomicity:** wallet projections, debit/credit legs, idempotency receipt, contribution/value/ULVEES links and audit event commit as one transaction or none.
15. **Daily caps:** derive from complete durable history or a verified aggregate index; never from a 300-entry display window.
16. **Restore completeness:** backup must include full journal, required provenance/approval records, policy hash and archive manifest. If history is incomplete, the validator must say so and block claims of complete financial reconciliation.
17. **Offline replay:** offline queue reuses the same idempotency key and payload hash after restart; ambiguous commit is reconciled by key before any new mutation.
18. **Loans:** no loan event is accepted as settled unless an approved loan agreement, lender/borrower consent, Owner approval, principal, outstanding balance and matching funding/repayment legs exist. Current main has no such subsystem; keep lending disabled.
19. **Loved Ones:** user-to-user transfers remain blocked until privacy-preserving relationship verification, both-party consent, Owner authorization and limits are represented by durable records.
20. **No inference:** current wallet balance, description length, client-supplied valuation or a missing ledger counterpart is never proof of historical issuance or verified contribution value.

## Legacy mapping and current-main expected result

| Current-main record/path | Validator classification | Why |
|---|---|---|
| Treasury/Reserve/user generosity seeded balances without genesis legs | unverified_legacy opening balance | No matching source debit/credit evidence |
| transferRecoin single recipient-side credit | legacy_unpaired transfer | Sender debit absent; source only appears in verified_source_id |
| awardVerifiedRecoin recipient + intelligence pool credits | unfunded/double-counted issuance risk | No Treasury debit; both wallets counted in circulation |
| reward entry with pending_owner_approval | pending, not posted | No approval/release transaction |
| LOVE contribution with heuristic score | unverified contribution | No independent evidence validation |
| LOVE value item owner_approved inferred from reward | invalid approval metadata | Reward is not Owner approval |
| LOVE valuation_units fallback when reward is zero | provisional/unverified valuation | No settled financial value |
| event older than retained 300-entry ledger window | history completeness unknown | Historical record may have been truncated |
| login session ID older than retained 500-ID guard | idempotency coverage unknown | Guard list is bounded |
| policy with fractional numeric values | invalid precision or explicit legacy warning | Policy/transfer rounding differs |
| no loan records/routes | capability absent | Do not infer loan support |

The validator must not label the current-main RECOIN state fully valid until the known legacy gaps are resolved or explicitly reconciled by the Owner.

## Test vectors — design only, not executed

| Vector | Input condition | Expected validator/result |
|---|---|---|
| T01 balanced transfer | debit wallet A 25; credit Treasury 25; same transaction ID | valid; net zero |
| T02 missing debit | only recipient credit 25 | invalid/unbalanced; current-main transfer shape must fail |
| T03 reward with source | Treasury debit 5 + user credit 5 + verified source | valid if policy and evidence pass |
| T04 unfunded reward | user credit 5 without Treasury/issuance debit | invalid/unfunded |
| T05 double-credit mirror | user credit 5 plus intelligence pool credit 5 but only one authorized issuance | invalid/double-count risk |
| T06 frozen wallet | any posting to/from frozen wallet | rejected unless approved administrative event |
| T07 generosity transfer | debit generosity bucket | rejected under ring-fence |
| T08 fractional amount | amount 1.5 | invalid; no rounding |
| T09 non-finite amount | NaN/Infinity/unsafe integer | invalid |
| T10 duplicate event ID | two distinct payloads with same event ID | invalid |
| T11 idempotent retry | same key and same payload repeated | one transaction; same receipt returned |
| T12 idempotency collision | same key, changed amount/recipient | rejected |
| T13 truncated source | source contains only latest 300 ledger entries and no archive proof | incomplete_history; no total-supply certification |
| T14 missing wallet | non-empty ledger references absent wallet | invalid |
| T15 orphan wallet | wallet balance without genesis or journal provenance | unverified_legacy; not confirmed spendable value |
| T16 pending reward | pending_owner_approval entry | no posted debit/credit and no balance increase |
| T17 unverified LOVE | description-only score, no evidence review/Owner approval | unverified; no confirmed valuation/reward |
| T18 partial LOVE persistence | reward write succeeds but contribution/value/ULVEES write fails | transaction must roll back or remain explicitly pending; no partial settlement |
| T19 reserve ratio | post-transaction reserve below approved ratio | reject |
| T20 legacy transfer | event_id present but no debit leg/transaction ID | preserve as legacy_unpaired; do not synthesize |
| T21 replay after compaction | old idempotency key after display ledger pagination/compaction | durable idempotency index still blocks duplicate |
| T22 loan without agreement | loan_disbursement without consent/Owner approval/agreement | reject; current main has no loan support |
| T23 Loved Ones transfer | recipient is user but no verified relationship/consent | reject; current peer transfer guard remains closed |
| T24 deterministic hash | same source snapshot serialized twice | identical snapshot_content_hash |
| T25 mutation attempt | validator invoked on a read-only frozen input | source object byte/hash unchanged |

## Integration with backup import/restore

- Run the validator during encrypted import preview, before any live restore.
- Include snapshot_content_hash, history_completeness, totals, unresolved legacy classifications and exact errors in the Owner-only diff.
- Require RE-351 accounting validation and RE-326/327 lineage/policy/security diff validation to pass before a backup can be labelled financially verified.
- Preserve live append-only incident history and active security restrictions unless the Owner separately approves a security-state rollback.
- The pre-restore backup must itself pass the backup integrity verifier and RECOIN snapshot validator before live replacement (RE-350).
- A snapshot with incomplete financial history may be staged for Owner review, but must not be marked financially reconciled or treated as proof of current supply.
- Never change live wallets or ledger to make a snapshot pass. Any imbalance goes to a reconciliation register for Owner review.

## Existing issue crosswalk — no duplicate IDs created

- RE-045 / RE-114 / RE-286: truncated non-double-entry ledger and lost history.
- RE-046 / RE-160: false-success persistence and non-atomic mutations.
- RE-049 / RE-126 / RE-127 / RE-296: opening balances, double credit, Treasury source and reserve enforcement.
- RE-050 / RE-113 / RE-294: frozen wallet enforcement.
- RE-063–065 / RE-125 / RE-210 / RE-290: LOVE verification, reward and Owner-approval conflation.
- RE-051 / RE-198 / RE-298: lending/borrowing capability gap.
- RE-287: transfer idempotency/replay.
- RE-289: reward source/evidence trust.
- RE-295: fractional precision inconsistency.
- RE-326/327/328/351: backup validation, diff completeness, durable restore failure and missing RECOIN accounting invariants.

**Approval:** the snapshot contract is a design proposal. Owner approval is required before changing accounting semantics, journal schema, migration, backup format, cloud sync or any financial records.

**Status:** current-main call sites inspected; existing issues revalidated; deterministic snapshot schema, invariants and 25 test vectors documented; no new issue ID required; no code, wallet, ledger, backup, database/Supabase or production mutation; no test run.

**Exact next action:** Cycle 209 — map each current-main RECOIN mutation method and route to the proposed snapshot/journal contract, including exact persistence boundaries and known non-atomic windows; prepare a route-to-invariant matrix. Read-only; do not execute a financial operation.
