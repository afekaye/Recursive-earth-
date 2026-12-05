# HOPEDALOT CREATIVE, AMBASSADORSHIP & AWARDS CENTRE

**Lifecycle:** Approved architecture with an initial runtime slice implemented on the HOPEDALOT feature branch; not merged or deployed.  
**Integration:** Recursive Earth Creative Industries, RECOIN & ULVEES Economy, Global Business Intelligence & Ecosystem Engine, Agriculture, Universal Business Ecosystem & Sustainability.  
**Release safety:** No schema migration, production deployment, external commercialization, RECOIN issuance, redemption, or payouts are authorized by this blueprint.

## 0. Current implementation status (feature branch)

The initial runtime slice includes the desktop centre, typed competition/entry/earning records, authenticated submissions, participant-scoped visibility, Owner-only creation and judging, internal earnings ledger, sequential artwork-slot validation, and an Owner annual calendar generator (10 artwork + 12 advertiser + 12 video + 1 farmer cycle). The calendar generator preflights duplicate cycles and writes the generated set together. Scheduled competitions transition to open and close even if first inspected after their end.

The feature branch's GitHub validation workflow has passed the full configured test suite, server TypeScript check, and frontend production build. This is branch-level verification only; it does not mean the feature is active in the live application.

Not yet implemented in the runtime: binary media/object storage, automated artwork asset publishing/rotation, formal licensing workflow, automated fraud detection, independent judging and appeals, public winner publication, financial reconciliation, and external payout settlement. Entry fees remain disabled; generated prize pools remain zero/unfunded; internal earnings release does not pay money or mint RECOIN.

## 1. Unified centre

One centre owns the competition calendar, rules, submissions, judging, results, prize obligations, participant earnings, audit trail and analytics. The five workstreams share a common competition engine and ledger; they are not five independent payment systems.

### Competition streams

1. **Currency Artwork Gallery — ten sequential competitions.** Ten artwork slots represent the ten currency image editions. Each competition runs sequentially and repeats continuously through the year. Artwork rotation has independently configurable start/end dates, review windows and transition dates. The Owner can add, remove, pause or reorder artwork editions. The currency denomination, unit identity and historical transaction meaning never change when an image changes.
2. **Advertiser & Brand Ambassador — monthly.** Monthly competition for verified advertising performance and quality. Campaigns require advertiser authorization, approved creative, disclosure of sponsorship, defined audience/territory, budget cap, measurement window and fraud review.
3. **Video Ambassador — monthly.** Monthly sector-focused video competition. Submissions require creator attribution, rights/consent, disclosure, moderation, originality checks and validated engagement. Raw views alone never determine awards.
4. **Farmers of the Year — annual.** Annual agricultural awards with photo/video evidence and optional paid-entry capability. Entry is free at launch. Any later entry fee requires a separate Owner decision, transparent terms, lawful payment handling and an approved refund/appeal policy. Categories can cover farm scale, crop/livestock type, innovation, sustainability, quality and community impact; judging must compare like-for-like categories and account for region/season.
5. **Competition Earnings & Analytics.** A participant-facing statement and Owner financial dashboard, separated by competition, participant, source, period, currency and status.

## 2. Shared competition lifecycle

draft -> scheduled -> open -> submission_closed -> judging -> results_provisional -> appeal_window -> finalized -> archived

A competition may also be paused or cancelled; every transition records actor, timestamp, reason and prior/new state. Published rules are versioned and immutable for that competition instance. Changes after opening require a new version, clear participant notice and Owner approval; material changes may require extending or restarting the competition.

## 3. Shared records and provenance

Each competition has a stable ID, stream, cycle/sequence number, title, sector, eligibility rules, region, schedule, published rules version, judging rubric, entry-fee policy, prize pool, budget ceiling, funding source, status, Owner approvals and audit history.

Each entry has a stable ID, competition ID, participant ID, submission references, created/updated timestamps, rights/consent attestations, disclosure status, moderation state, evidence provenance, originality/fraud review, score breakdown, judge decisions and appeal state. Store media in governed object storage; do not put large media blobs in the competition ledger.

Judging must support independent reviewers, conflict-of-interest declarations, blind review where practical, weighted rubric scores, evidence links, reviewer comments, moderation and a documented appeal path. The system must preserve raw metrics and normalized scores separately.

## 4. Earnings ledger — no cross-contamination

Every earning is an immutable event with:
- participant and competition IDs;
- source type (prize, verified performance, approved creator fee, refund, adjustment, reversal);
- gross amount, platform fee if authorized, net amount and unit/currency;
- evidence reference and calculation/rubric version;
- status (estimated, pending verification, approved, pending Owner release, released, reversed, disputed, blocked);
- approver, timestamps, reason and linked audit event.

Participant dashboards show estimated, pending, approved, released and disputed totals separately. Never combine these into one spendable balance. Duplicate events are rejected using idempotency keys. Reversals are compensating ledger entries, never destructive edits.

RECOIN rewards are a distinct optional settlement route, not a default assumption. A competition result does not mint RECOIN automatically. RECOIN issuance/transfer requires existing RECOIN policy, verified evidence, fraud checks, capability authorization, applicable Owner approval thresholds and a separate ledger entry referencing the competition earning. Cash, bank, external payments and redeemability remain disabled until legal/compliance and payment-provider review plus explicit Owner authorization.

## 5. Fraud, integrity and participant protection

- Rate limits, duplicate/media hash checks, bot/anomaly signals and coordinated engagement detection.
- Do not use views, likes or follower counts as sole proof of quality or eligibility.
- Separate organic reach from paid promotion; disclose sponsored reach.
- Preserve evidence and give participants a clear dispute/appeal route.
- No undisclosed judging conflicts, fake testimonials, bought votes or fabricated farm evidence.
- Human review for consequential moderation, disqualification and prize decisions.
- Age, safeguarding, privacy, consent and jurisdictional rules apply to media and participant accounts.
- Provide accessible rules, multilingual explanations, fair regional participation and transparent tie-breakers.

## 6. Owner governance

Owner-only controls: create/publish competition; set calendars and categories; approve rule versions, entry-fee activation, prize budgets, sponsors, judges, artwork licenses, commercial use, payout methods and RECOIN settlement; pause/cancel; finalize results; release funds; export/share data.

Stewards may perform only explicitly granted scoped moderation or judging tasks. Participants can submit, view their own entries and statements, correct eligible metadata, and appeal. No participant may alter scores, rules, ledger events or another participant's private data.

## 7. Calendar and automation

- Artwork competitions: ten sequential slots, continuous annual cycle, configurable duration and review/rotation buffer.
- Advertiser competitions: monthly cycles.
- Video ambassador competitions: monthly cycles.
- Farmers of the Year: one annual cycle, configurable regional deadlines and judging period.
- Earnings: continuously updated with reconciliation and statement periods.

Automation may remind, validate, calculate provisional metrics and prepare recommendations. It may not publish rule changes, disqualify participants, finalize winners, create financial liabilities, issue RECOIN or release funds without the configured human/Owner approval.

## 8. Analytics

Participant analytics: entries, reach, verified engagement, rubric scores, rank history, awards, estimated/pending/approved/released earnings, reversals and disputes, each filterable by competition and date.

Owner analytics: entries and conversion, geographic/category participation, campaign spend and outcomes, verified reach, cost per validated outcome, prize liabilities, committed vs available budget, outstanding pending approvals, payout reconciliation, fraud indicators, appeal outcomes and competition sustainability. Revenue, expenses, prize reserves and liquidity remain separate; no single blended profit figure may conceal liabilities.

## 9. Implementation sequence and acceptance gates

1. **Domain and authorization:** typed schemas, server-side capability checks, Owner-only controls, immutable rule versions and audit events.
2. **Persistence and recovery:** integrate records into the canonical Recursive Earth state/backup lifecycle; add validation, migration compatibility and offline conflict handling. Do not create an unbacked parallel data store.
3. **Competition engine:** create/edit/publish lifecycle, schedules, submissions, moderation, judging and appeals.
4. **Five workstreams:** artwork rotation; advertiser cycles; video ambassador cycles; annual farmer awards; earnings/analytics.
5. **RECOIN bridge:** read-only earning previews first; settlement adapter only after Owner approval, policy checks and idempotent ledger reconciliation.
6. **Verification:** unit, authorization, persistence/recovery, offline replay, schema compatibility, UI and regression tests. Verify no changes to canonical roots, historical duplicates or re_descendants.
7. **Release:** separate Owner approval required. No production deploy is included in this feature branch.

Acceptance requires that all five streams can be configured and inspected, participant privacy is enforced server-side, published rules are reproducible, scores have evidence, earnings reconcile exactly, duplicate processing is idempotent, offline replay cannot bypass revoked permissions, and backups restore the complete competition state.
