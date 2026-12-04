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

The current `server/store.ts` seed defines seven default sector records. A previously reported local persisted-state snapshot contained eight sectors. These counts describe different sources and must not be collapsed: the seven defaults are the code-defined baseline, while the eighth persisted record must be identified from the preserved state/backup before any migration or normalization. Do not silently rename, duplicate, drop, or replace any persisted sector.

| Code | Runtime sector | Primary responsibilities | Core relationships |
|---|---|---|---|
| `CORE-GOVERNANCE` | Core Platform & Governance | identity, Owner authority, policies, audit, offline sync, security | every user, sector, app, integration, record |
| `DESCENDANT-FORGE` | Descendant Applications Forge | creation, ownership, generations, lineage, version history, capability boundaries | identities, sectors, parent/child descendants, creation registry |
| `QUANTUM-SOLVER` | Quantum Computation & Problem-Solving | classical, simulated quantum, hybrid and gated hardware workflows | experiments, descendants, resource budgets, audit, Owner hardware grants |
| `REVERSE-ENG-DEPT` | Authorized Reverse Engineering | authorization, clean-room decomposition, comparative analysis, prototypes | source/target assets, licences/attestations, cases, descendants, audit |
| `GAME-SECTOR` | Interactive Game & Simulation Sector | contained game modules, simulations, sessions, verification | users, descendants, experiments, RECOIN reward evidence |
| `RECOIN-SECTOR` | Universal RECOIN, LOVE & ULVEES Economy | wallets, ledger, login awards, contributions, exchange, generosity and limits | identities, verified outcomes, treasury/reserve, audit |
| `ATOMIC-EARTH` | Atomic Earth, Scale Layer & Digital Twins | atomic-to-planetary models, CAD/BOM, digital twins and reinvestment | experiments, descendants, capabilities, budgets, business intelligence |

## 3. Sector-count reconciliation gate

Before applying this contract to live state, inventory every persisted sector by stable ID, code, name, status, access policy, allowed users, descendants, app references, audit references and version history. Reconcile the eight-sector snapshot against the seven seed defaults. Preserve any eighth record and all relationships until its provenance and intended status are established. Do not treat absence from the seed as permission to delete a persisted sector.

## 4. Cross-cutting capabilities — not duplicate sectors

These capabilities are shared services and must not grow competing identity, policy, lineage, or audit stores:

- **Owner Authority & Positive Values:** central policy decisions, delegated capabilities, consent, accountability, review and revocation.
- **AFEKAYE intelligence / WILL:** governed intelligence services; mode and sector scope are explicit; proposals do not self-authorize implementation.
- **Social Intelligence & Connectivity Hub:** community, messaging, and integrations use identity-scoped permissions and approved connection channels.
- **OS Intelligence & Interoperability:** authorized discovery and contained execution; no bypass of host, licence, or Owner security controls.
- **UCRE / Creation Registry:** creation provenance, ownership, capability and version references shared by descendants and sectors.
- **Business Intelligence & Sustainability:** consolidates verified business activity and consolidated profit/loss while keeping liquidity, restricted funds, and obligations separately visible.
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

The Master Blueprint includes additional domains and global capabilities, including a dedicated Medical/Hospital/Pharmaceutical and Organic Medicine sector, broader universal business ecosystem functions, and further global service catalogues. They are **approved architecture direction, not verified runtime sectors in this branch**. Their implementation must use the same identity, consent, validation, audit, resource, and interoperability contracts above; do not claim they are already operational.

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
