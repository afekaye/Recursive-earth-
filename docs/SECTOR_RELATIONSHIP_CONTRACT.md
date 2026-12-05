# Recursive Earth — Unified Sector & Relationship Contract

**Status:** repository-backed consolidation contract; architecture/documentation only where implementation is not yet present.  
**Branch:** `audit/supabase-application-reconciliation`  
**Release target:** `2.4.0-sovereign`

## 1. Canonical system model

Recursive Earth is one governed ecosystem, not a collection of independent applications. Every sector, descendant, workflow, integration, AI, experiment, transaction, and resource must resolve through the same identity, authorization, provenance, audit, and synchronization contracts.

The authoritative relationship chain is:

`Supabase Auth identity → Recursive Earth identity/profile → Owner/Steward/Love/Restricted role + capability grants → sector access → app/descendant ownership and lineage → operation/resource/record → audit event → offline/cloud synchronization`

A request must be authorized at the server/API or database boundary. Client visibility, desktop pinning, local preferences, and UI state are never authorization.

## 2. Runtime sector inventory

The current `server/store.ts` constructor seed defines seven default sector records. Its non-destructive state-hydration path also ensures `NEG-CORE` exists at stable ID `20000000-0000-4000-8000-000000000005` when absent. The prior local persisted-state snapshot reported eight sectors and included `NEG-CORE`, so the expected hydrated inventory is seven constructor defaults plus this hydration-added record. These sources must remain distinguishable: verify the preserved state and all relationships before any migration or normalization. Do not silently rename, duplicate, drop, or replace any persisted sector.

| Code | Runtime sector | Primary responsibilities | Core relationships |
|---|---|---|---|
| `CORE-GOVERNANCE` | Core Platform & Governance | identity, Owner authority, policies, audit, offline sync, security | every user, sector, app, integration, record |
| `DESCENDANT-FORGE` | Descendant Applications Forge | creation, ownership, generations, lineage, version history, capability boundaries | identities, sectors, parent/child descendants, creation registry |
| `QUANTUM-SOLVER` | Quantum Computation & Problem-Solving | classical, simulated quantum, hybrid and gated hardware workflows | experiments, descendants, resource budgets, audit, Owner hardware grants |
| `REVERSE-ENG-DEPT` | Authorized Reverse Engineering | authorization, clean-room decomposition, comparative analysis, prototypes | source/target assets, licences/attestations, cases, descendants, audit |
| `GAME-SECTOR` | Interactive Game & Simulation Sector | contained game modules, simulations, sessions, verification | users, descendants, experiments, RECOIN reward evidence |
| `RECOIN-SECTOR` | Universal RECOIN, LOVE & ULVEES Economy | wallets, ledger, login awards, contributions, exchange, generosity and limits | identities, verified outcomes, treasury/reserve, audit |
| `ATOMIC-EARTH` | Atomic Earth, Scale Layer & Digital Twins | atomic-to-planetary models, CAD/BOM, digital twins and reinvestment | experiments, descendants, capabilities, budgets, business intelligence |
| `NEG-CORE` | NEGATIVE Adversarial & Failure Lab | fault injection, adversarial stress, deconstruction and recovery validation | isolated sandboxes, descendants, security tests, audit and recovery evidence |

## 3. Sector-count reconciliation gate

Before any live-state change, inventory every persisted sector by stable ID, code, name, status, access policy, allowed users, descendants, app references, audit references and version history. Confirm that the hydration-added `NEG-CORE` record uses the expected stable ID and is not duplicated. Preserve all records and relationships; absence from the constructor seed is not permission to delete a hydration-added or previously persisted sector.

## 4. Cross-cutting capabilities — not duplicate sectors

These capabilities are shared services and must not grow competing identity, policy, lineage, or audit stores:

- **Owner Authority & Positive Values:** central policy decisions, delegated capabilities, consent, accountability, review and revocation.
- **AFEKAYE intelligence / WILL:** governed intelligence services; mode and sector scope are explicit; proposals do not self-authorize implementation.
- **Social Intelligence & Connectivity Hub:** community, messaging, and integrations use identity-scoped permissions and approved connection channels.
- **OS Intelligence & Interoperability:** authorized discovery and contained execution; no bypass of host, licence, or Owner security controls.
- **UCRE / Creation Registry:** creation provenance, ownership, capability and version references shared by descendants and sectors.
- **Business Intelligence & Sustainability:** consolidates verified business activity and consolidated profit/loss while keeping liquidity, restricted funds, and obligations separately visible.
- **Architecture & Systems Coordination:** function-first inventories, dependency/impact mapping, duplication detection, and justified redundancy review.
- **Data Governance & Interoperability:** authoritative sources, stable identifiers, provenance, reconciliation, quality, retention and interoperability contracts.
- **Owner Command & Oversight:** a unified oversight surface that does not replace server-side authority or existing sector controls.
- **Dual Validation & Positive Values:** cross-sector evidence standards, independent external review where appropriate, and dignity/fairness/accountability principles.
- **Verified Loved Ones Network and VOTE:** planned applications/capabilities that reuse shared identity, consent, audit, data-governance and offline contracts; neither creates a competing authority system.
- **Offline-first sync:** durable local queue, idempotency, revision checks, conflict review, and explicit cloud acknowledgement.
- **Backup, recovery and audit:** common append-only evidence, pre-operation checkpoints, verified restoration and protected history.
- **Multilingual, accessibility and presentation services:** common user preferences and translation interfaces; never alter sector authorization.

## 5. Standard relationship rules

1. **Identity:** distinguish Supabase Auth UUID, internal Recursive Earth identity UUID, and app/descendant IDs. Never compare unlike identifiers or use email as the stable foreign key.
2. **Authority:** roles establish a ceiling; explicit capabilities, consent, sector policy, resource policy and Owner restrictions further narrow access. A role alone does not grant every operation.
3. **Ownership:** app ownership and delegated access are separate relationships. Do not treat every `app_owners` row or access grant as Owner authority.
4. **Sector membership:** each descendant belongs to one authoritative sector identity; cross-sector access is a governed relationship, not duplicated ownership. For `sector_scoped` descendants, the server must require the target sector to be visible to the actor, including its status, `owner_only` policy, and `allowed_user_ids`. The same visibility contract applies to listing, creation, direct-ID launch/compute, export, inter-descendant bridge calls, integrity checks, and Reverse Engineering target selection; a missing or invisible target fails closed. Existing Owner and creator permissions remain separately enforced.
5. **Lineage:** parent, child, generation, creation request, creation method and version are preserved. Corrections are additive/append-only; never erase historical lineage to make a tree appear consistent.
6. **Connections:** every internal or external flow declares source, target, direction, data scope, isolation, status, expiry/revocation and approving authority. External bridges remain disabled by default.
7. **Experiments and AI:** record hypothesis/input provenance, configuration, model/tool identity, output, validation, limitations and approval state. An AI recommendation is not an execution authorization.
8. **Economy:** RECOIN balances derive from a ledger; no direct balance mutation as a substitute for a transaction. Rewards require verified outcomes, idempotency, caps, dispute handling and audit.
9. **Resources:** compute, storage, budgets, liquidity and restricted reserves are separately tracked; one resource domain must not masquerade as another.
10. **Audit:** privileged actions, policy decisions, grants, revocations, transfers, exports, restores, sync conflicts and external calls emit attributable events.
11. **Synchronization:** each record has a stable ID, source-of-truth rule, revision/provenance, idempotency key and conflict policy. Stale remote state must never silently overwrite newer local state.
12. **Deletion and retention:** root, descendant, version, lineage, financial, audit and backup history are protected. Use status transitions, tombstones or governed archival instead of destructive cascades for business history.

## 6. Desktop and app integration contract

The desktop is a presentation and orchestration layer over the shared server contract. Each app tile/window must resolve to a stable app identifier, sector identifier, capability requirement, data dependencies, and supported routes/actions.

- Persisted window state must wait until the app registry is ready before restoring windows.
- Restored active-window IDs must be checked against the restored window set.
- Dirty/unsaved windows must not be silently discarded; close, reload, restore and navigation paths must share the same guard.
- Missing app modules must remain visible as integration blockers; do not replace them with fake placeholder sectors or silently omit them.
- Dock pins, favorites and shortcuts are preferences, not access grants.
- Game, RECOIN, Social, OS Intelligence, Atomic Earth and Owner Authority must be discoverable through the same registry and policy checks.

## 7. Supabase consolidation direction

The live database already has identity, app-instance, ownership, access, lineage, version, capability, cooperation, experiment, intelligence and governance concepts. The current TypeScript sync adapter's eight `re_*` tables are absent from the live project.

Preferred engineering direction is shared-core and additive-domain:
- map internal identity to `identities.id` and Auth UUID to `identities.external_auth_id`;
- map descendant concepts across `app_instances`, `generation_lineage`, `app_versions`, `app_owners` and `app_access` only after stable-ID and cardinality contracts are proven;
- reuse experiments and intelligence sessions only where field semantics match;
- add a small bridge for missing sector, policy-scope, wallet-ledger, social/community, sponsorship, or audit concepts only after exact live column/FK/RLS/grant review;
- do not create a parallel `re_*` universe or apply existing SQL files wholesale;
- do not change production SQL, RLS, grants, identities, root registry or descendants as part of this documentation consolidation.

## 8. Planned capabilities not represented in the seven current seed sectors

The Master Blueprint includes additional domains and cross-cutting capabilities: Medical and Healthcare delivery, Hospital, Medical Workforce, Pharmaceutical and Organic Medicine, Global Medical Translation, Global Business Intelligence, the Universal Business Ecosystem & Sustainability Sector, Architecture & Systems Coordination, Data Governance & Interoperability, Owner Command & Oversight, Dual Validation, the Verified Loved Ones Network, VOTE, and further global discovery domains. They are **approved architecture direction, not verified runtime sectors or applications in this branch**. Their implementation must use the same identity, consent, validation, audit, resource, and interoperability contracts above; do not claim they are operational.

## 9. Release acceptance gates

- One canonical identity mapping and a tested Owner/delegation matrix.
- No client-only authorization; every privileged route and data operation is server/database enforced.
- Stable sector/app IDs and validated relationships; no orphaned descendant, owner, version, or resource records.
- Complete lineage and audit continuity; financial balances reconcile to ledger.
- Connection channels enforce scope, consent, isolation, revocation and Owner approval.
- Offline queue is idempotent and conflict-safe; cloud hydration cannot silently regress revisions.
- Backup restore and rollback are byte/hash verified and fail closed.
- Desktop registry, windows, dirty-state protections and all sector entry points compile and pass integration tests.
- Supabase schema mapping is tested against a disposable development project before any production migration.
- Build, typecheck, regression, security, migration-contract and restore-drill checks pass before release.


## 10. Current implementation and verification status — 4 December 2026

This section separates verified code paths from registry declarations and architecture-only plans. A registry entry is not proof that its window component is present or that its complete user journey works.

| Area | Present code / evidence | Current verification | Remaining limitation |
|---|---|---|---|
| Core governance and identity | `AuthGate`, `OwnerAuthorityView`, server policy and audit routes | Role/capability and desktop-registry access suites; server-focused TypeScript check | Full desktop launch and end-to-end Owner workflows await the missing desktop orchestrator |
| Descendant Forge | `DescendantForgeView`, server create/evolve and lineage logic | Descendant access suite; offline idempotency, stale revision, persistence-failure, chronological replay, and same-batch revision tests | Durable idempotency beyond the 2,000-ID window and multi-device conflict drills remain open |
| Quantum | `QuantumSectorView`, classical/statevector/hybrid simulation routes | Capability and role tests; hardware is policy/credential gated | Physical QPU execution remains disabled unless separately Owner-authorized; no real hardware execution was claimed |
| Authorized Reverse Engineering | `ReverseEngineeringView`, explicit scope/reference/attestation and server clearance | Reverse Engineering access tests | Full desktop window wiring awaits exact desktop source |
| Game | `GameSectorView`, direct-ID and sector-visibility checks | Game-sector access tests | Full desktop launch and complete gameplay journey await desktop orchestrator recovery |
| RECOIN and Atomic Earth | `RecoinEconomyView`, actor-scoped wallet/ledger and atomic access paths | Economy/Atomic access tests; non-Owner transfers remain restricted to the canonical Treasury | Peer-to-peer transfers remain paused pending Verified Loved Ones verification, recipient consent, and Owner authorization; full Atomic Earth window wiring remains unverified |
| Social Hub, OS Intelligence, WILL, Sponsorship, Creation Registry | Stable registry entries and some server/API capabilities exist | Role/capability and registry access checks cover selected boundaries | Exact app modules/orchestration are missing or not verifiably wired; do not claim complete user journeys |
| Medical/Hospital/Pharmaceutical/Organic Medicine | Master Blueprint and approved architecture direction | No runtime acceptance tests in this branch | Architecture-only; requires qualified clinical, safety, regulatory, validation, and data-governance plans |
| Global Business Intelligence and Universal Business Ecosystem/Sustainability | Master Blueprint and approved architecture direction | No runtime acceptance tests in this branch | Architecture-only; consolidated P&L, liquidity separation, controls, and sustainability workflows remain to be implemented |
| VOTE and further global catalogues | Architecture direction | No runtime acceptance tests in this branch | Future scope; no runtime feature is claimed |

### Personal Verification (cross-cutting capability, not a new sector)

The verification model has exactly three user-facing tiers: **Basic**, **Standard**, and **Enhanced**. All three tiers may transact within tier-appropriate limits and risk controls. Verification tier is distinct from Owner/Steward/Love/Restricted role and never grants privileged permissions by itself. Owner authorization and each required participant's explicit consent remain separate checks. Design and implementation must include data minimization, evidence provenance, status/expiry, review and appeal, revocation, auditability, fraud controls, and jurisdiction-aware handling. No verification-provider integration, user reclassification, or transaction-limit change is enabled by this contract.

### Cross-cutting verification snapshot

The latest completed code workflow for the audit branch (`47326520117`, commit `b109e809c37ae73b49afeb02185e4406e9fab0f9`) reported **53 passed, 0 failed, 2 intentional local-only skips**. Focused server/registry TypeScript validation passed. Full application TypeScript validation and production build remain blocked by the missing `src/components/desktop/DesktopEnvironment` import in `src/App.tsx`.

### Offline-write scope

The current offline replay allowlist is intentionally narrow: descendant creation and descendant version evolution only. Other sector operations must be explicitly classified and approved before replay support is added. In particular, Owner governance, RECOIN transfers, physical hardware, Reverse Engineering, and external connections must revalidate server authority, consent, idempotency, and conflict state at replay time.

### Release rule

Do not label the project complete or release-ready until exact desktop sources are recovered, every registered app resolves to a real component, the full build passes, and each runtime sector's primary/denied/consent/recovery flows pass integration tests. Architecture-only domains must remain clearly labelled as planned until implemented and validated.
