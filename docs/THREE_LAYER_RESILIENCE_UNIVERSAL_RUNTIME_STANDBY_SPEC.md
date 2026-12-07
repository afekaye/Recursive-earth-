# Recursive Earth — Three-Layer Resilience, Universal Runtime and Standby Intelligence Architecture

**Recorded:** 7 December 2026  
**Repository:** `afekaye/Recursive-earth-`  
**Baseline inspected:** `main` at `b26e12c1ec15377759ac540bac60be9c15c77473`  
**Working branch:** `docs/recursive-earth-500-cycle-ledger-2026-12-06`  
**Status:** Owner-approved architectural direction; design-only/additive documentation. No production code, database, permissions, secrets, deployment, or protected records changed.

## 1. Purpose and governing principles

Establish one coherent Recursive Earth ecosystem that can continue operating through a component failure, preserve accepted work, recover and repair failed components, rotate operational roles safely, and progressively support additional operating systems and device classes.

The architecture extends rather than replaces the existing project. It preserves unified identity, Owner authority, permissions, audit, data governance, Positive / Negative / Balance functions, sectors, descendants, RECOIN and AFEKAYE/WILL.

**Critical distinction:** the three layers share a logical operational context and common contracts, not one process, memory space, host, or unprotected storage dependency. Independence of failure domains is essential to avoid one fault disabling all three layers.

## 2. Three coordinated layers

### Layer 1 — Active execution
- Runs the currently assigned application, sector, API, AI and scheduled workloads.
- Commits accepted work to the durable operation journal and authoritative state contract.
- Publishes health, capacity, version, dependency and replication status.

### Layer 2 — Continuity / warm standby
- Maintains a current, verified recoverable state and execution capability.
- Receives replicated journal entries and required checkpoints.
- Takes over eligible workloads after a confirmed failure and after the failed leader is fenced.
- Does not accept conflicting writes while it is not the elected writer.

### Layer 3 — Recovery / verification
- Maintains independent recovery capability and verified checkpoints.
- Performs integrity checks, recovery preparation, diagnostics, isolated repair builds and regression validation.
- Can assume execution when another layer is unhealthy or unavailable.
- Provides an independent verification path before a repaired layer rejoins.

All three layers can rotate roles according to health, capacity, workload and recovery state. Rotation is subordinate to service stability. A degraded layer is removed from rotation until it passes re-entry checks.

## 3. Failover and repair protocol

1. Detect failure using independent heartbeats, health probes, process supervision and bounded timeouts.
2. Classify the failure (process, host, network, storage, dependency, data integrity, overload or security event).
3. Fence the failed writer using a monotonically increasing leadership epoch/lease so it cannot continue issuing stale writes.
4. Elect the next healthy layer and transfer eligible workloads using the latest committed journal position.
5. Reconcile replicated state and pending work; replay only idempotent operations with stable operation IDs and actor-bound payload hashes.
6. Preserve uncommitted work in a durable outbox/checkpoint and mark uncertain outcomes for reconciliation rather than assuming success.
7. Quarantine the failed runtime or artifact; collect privacy-minimized diagnostics and evidence.
8. Reproduce the fault in an isolated repair environment; identify root cause and prepare a signed, versioned repair candidate.
9. Apply only pre-authorized, narrowly scoped automatic repairs. Owner-reserved changes, security-policy changes, permissions, financial operations, destructive changes and production releases remain approval-gated.
10. Run health, integrity, compatibility, security and regression checks; canary the repaired layer.
11. Rejoin only after state catch-up, signature/version verification and independent health checks. Resume rotation only when stable.

“Immediate takeover” is a design objective with measured, bounded recovery targets, not a promise of zero interruption under every hardware, network or simultaneous-failure condition. Define and measure RTO/RPO by workload. RECOIN and other authoritative financial operations require strict consistency and verified commit receipts; offline actions remain pending until reconciled.

## 4. Shared work and data continuity

Use:
- durable append-only operation/event journals;
- versioned checkpoints and state snapshots;
- stable task IDs, operation IDs and idempotency keys;
- actor-bound payload hashes and authorization context;
- transaction boundaries and explicit pending/committed/failed/needs-review states;
- schema/version compatibility gates;
- integrity hashes, signed artifacts and provenance;
- replay-safe queues and conflict-resolution workflows;
- immutable audit evidence and retention policies.

Replicate authoritative state according to its consistency class. Never treat eventual replication as proof that a financial transaction is committed. Never silently replay a non-idempotent action. Preserve pending and ambiguous outcomes for review.

The layers must not share a single point of failure such as one process, one host, one local disk, one network route, one database primary without tested failover, or one unmonitored orchestrator. The control plane itself needs independent supervision and recovery.

## 5. Rotational scheduling

A health-aware scheduler assigns active, continuity and recovery roles. It considers readiness, capacity, dependency health, replication lag, software compatibility, security posture and recent failures. Rotation uses controlled handover, leader fencing, checkpoint confirmation and a cooldown/soak period. If fewer than the required healthy layers are available, the scheduler prioritizes safe service continuity and alerts the Owner rather than forcing rotation.

## 6. Universal operating-system and device compatibility

The target includes desktop, mobile, server, cloud, embedded, virtualized and supported hardware environments across operating systems.

Use a portable core of versioned contracts and capability interfaces, with separately tested platform adapters for process supervision, secure storage, filesystem durability, cryptography, networking, notifications, background execution, hardware access and update installation. Define a compatibility matrix and capability negotiation; degrade safely when an OS restricts background work or privileged access. Do not claim universal compatibility until each OS/device combination has passed its own test matrix. Preserve native OS security boundaries.

The present codebase uses a Node.js/Express server and React/Vite client. Existing OS profile types catalogue desktop/mobile/server/cloud/embedded/virtualized/hardware categories, but those types alone do not establish a universal runtime or tested platform adapters.

## 7. Governed self-update and self-upgrade

The innovation engine may discover, analyse, prototype in isolation, test, compare and propose upgrades. A release pipeline must include reproducible builds, dependency and vulnerability scanning, signed manifests, provenance, compatibility checks, staged/canary rollout, health gates, rollback to a verified prior release and post-release monitoring.

No component may authorize its own production deployment, expand its permissions, change Owner authority, alter financial rules, make destructive changes, incur commitments or bypass consent. Those actions require the existing explicit Owner approval. Failed experiments remain isolated and cannot mutate production state.

## 8. AFEKAYE and WILL standby intelligence

Provide an opt-in, low-priority standby scheduler for AFEKAYE and WILL, distinct from an always-on microphone or unrestricted autonomous agent. Subject to Owner policy and each user's settings, it can prepare useful discoveries, contextual suggestions, language practice, culturally appropriate original jokes and light humour, knowledge summaries, and readiness checks. It should avoid repetition, respect local language/culture and quiet periods, use resource quotas, and never compete with critical workloads.

Standby activity must use only authorized context and data. No continuous audio capture, private-message scanning, financial action, permission change, external sharing or production modification is implied. Users must be able to pause, mute, hide, undo or disable standby suggestions. Voice, text and visual interaction remain complementary. AFEKAYE's privileged actions remain Owner-gated; WILL's access remains governed by server-side user permissions.

## 9. Current-main evidence and gap assessment (Cycle 48)

Read-only inspection of the repository at the baseline above found:

- `server.ts` constructs one Express application in `startServer()`, sets `PORT = 3000`, and calls one `app.listen(...)`; no cluster/worker orchestration, independent failover controller, or process-signal recovery orchestration was found in the inspected entry point.
- `server/store.ts` creates one `RecursiveEarthStore` singleton. Its default state path is `.recursive-earth-state.json`, with a sibling `.last-good` and local backup directories. This is valuable single-runtime recovery, but does not constitute replicated multi-host state or three independent failure domains.
- `src/lib/offlineSync.ts` uses browser IndexedDB for snapshots and a mutation queue. The queue's existence does not by itself provide cross-device/server replication or a shared three-layer task journal.
- `src/types/recursiveEarth.ts` defines OS architecture categories and interoperability profiles; this is a useful inventory foundation, not proof of platform-specific runtime adapters.
- `src/components/AfekayeView.tsx` presents an Owner-exclusive investigation console and labels continuous listening as OFF / manual push-to-talk. The inspected UI does not establish a scheduled standby joke/discovery engine. `server/gemini.ts` exposes on-demand AFEKAYE and WILL reasoning functions, not an autonomous standby scheduler.
- `package.json` scripts define build, type-check and test commands; the repository inspection did not execute them in this cycle.

### RE-052 — No verified three-layer runtime, failover controller or shared recovery journal

**Root cause:** the existing application is structured around a single Express server process, a singleton local state store and browser-local IndexedDB offline persistence. Existing atomic state/last-good/backup mechanisms improve recovery within that deployment but do not provide independent execution layers, replicated journals, leader election/fencing, health-aware role rotation or automated isolated repair.

**Evidence:** current-main source paths and hashes are recorded in the Cycle 48 ledger entry. The server entry point has one `app.listen`; store initialization creates one singleton and local primary/last-good paths; offline sync opens one browser IndexedDB database. No three-layer orchestration contract was found in the inspected paths.

**Proposed solution:** implement the three-layer design in sections 2–5, beginning with a platform-neutral architecture contract, threat model, failure-state machine, workload consistency classes, RTO/RPO targets, and isolated simulator. Only then design deployable adapters and a staged migration from the current single-node deployment. Keep the current single-node path working until a tested, reversible transition is approved.

**Alternatives:** (a) managed high-availability deployment with independently placed application instances and a strongly consistent managed data service; (b) self-managed active/standby/recovery nodes with a tested quorum/lease service and replicated journal; (c) an interim single-node watchdog plus durable outbox/checkpoints. The interim option improves restart recovery but must not be represented as three-layer resilience.

**Dependencies/resources:** independent compute/failure domains; durable replicated storage; health and metrics service; lease/fencing or quorum mechanism; signing/key management; deployment pipeline; platform adapters; test harness for process/host/network/storage faults; observability and incident retention.

**Security/data implications:** split-brain and stale-writer risks; replay and duplicate financial operations; secrets replication and key rotation; cross-region privacy/data residency; replication lag; fail-closed recovery; authorization consistency; no weakening of Owner controls. Financial operations require strongly consistent commit receipts and immutable journal history. Existing data and backups must be preserved during any migration.

**Implementation steps:** (1) inventory workload classes and dependencies; (2) define failure model and measurable RTO/RPO; (3) specify event/journal and task identity contract; (4) prototype fencing and failover in isolated infrastructure; (5) inject crash/network/partition/disk faults; (6) implement platform adapter proof of concept; (7) design additive migration and backup/rollback; (8) request Owner approval for infrastructure, costs and production changes; (9) stage, canary, independently verify, then consider expansion.

**Verification criteria:** demonstrate single-layer process crash, host loss, network partition, stale leader, storage failure, simultaneous two-layer failure, journal corruption, replay/retry, schema mismatch and repaired-node rejoin. Prove no split-brain writes, no lost acknowledged critical transaction, no duplicate RECOIN effect, no mixed state, bounded RTO/RPO, preserved audit history and successful rollback. Test each supported OS/device adapter separately.

**Approval:** architectural direction approved by Owner on 7 December 2026. Production code, infrastructure procurement/cost, database/schema changes, secrets, permissions and deployment require separate explicit approval. No Stage 1B authorization.

**Exact next action:** design a platform-neutral three-layer state machine and workload consistency/RTO/RPO matrix in an isolated architecture artifact; do not alter production runtime or data.

### RE-053 — Universal OS profile types are not a tested portable runtime

**Root cause/evidence:** current type definitions enumerate OS/device categories and profiles, but the inspected repository has a Node.js/Express server and React/Vite client; no verified adapter matrix or portable process/storage/background-runtime abstraction was established by this audit.

**Solution:** define stable core interfaces and independently tested adapters for storage, process supervision, networking, cryptography, background tasks, notifications, update installation and hardware capabilities. Publish a support matrix and explicit capability degradation.

**Alternative:** keep the web application as the first supported client and add platform-specific shells only when there is a testable business and security case.

**Dependencies/security/data:** native toolchains, device labs/CI runners, secure storage APIs, signing, OS sandbox and app-store policies; preserve platform security and local data protections.

**Verification:** build and run contract tests per OS/device/version, test offline/restart/upgrade/rollback, verify secure storage and permission behavior, and report unsupported capabilities truthfully.

**Approval:** architecture approved; platform-specific production implementation and release require separate approval.

**Next action:** inventory current OS profile consumers and define adapter contracts without changing runtime code.

### RE-054 — AFEKAYE/WILL standby activity is not established by current on-demand interfaces

**Root cause/evidence:** the AFEKAYE UI is an Owner-exclusive investigation console with manual push-to-talk and continuous listening OFF; inspected reasoning functions are request-driven. No background low-priority scheduler for jokes, discoveries or readiness activities was established in the inspected files.

**Solution:** specify a consent-aware, resource-limited standby scheduler with quiet hours, pause/mute/hide controls, authorized context scopes, non-repeating culturally appropriate humour, and no microphone capture or consequential autonomous actions. Keep AFEKAYE Owner privileges and WILL per-user permissions server-side.

**Alternative:** begin with user-triggered “standby digest” generation instead of background execution where OS restrictions prevent reliable background scheduling.

**Dependencies/security/data:** per-user settings and consent, job scheduler, safe context selection, language/culture metadata, content safety checks, resource quotas and audit of consequential tool calls.

**Verification:** test opt-in/opt-out, pause/mute, quiet hours, repetition, language/context appropriateness, permission denial, resource limits, offline behavior and absence of background microphone/network activity outside policy.

**Approval:** architecture approved; background execution, notification behavior and any new data collection require separate review and approval.

**Next action:** map existing AFEKAYE/WILL permissions and sessions to the standby specification; do not enable background activity.

## 10. Cycle acceptance and status

This artifact records a distinct source-level gap analysis and a technically credible remediation path for every newly identified gap. No implementation or runtime verification is claimed. The next cycle must continue with the stated next actions and the broader remediation register. This document does not authorize changes to main, production, Supabase, canonical roots, protected descendants, backups, permissions or deployment.
