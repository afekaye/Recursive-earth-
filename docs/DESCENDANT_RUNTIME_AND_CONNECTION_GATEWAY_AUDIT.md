# Descendant Runtime, Communication and External Gateway Boundary Audit

**Cycle:** 199  
**Scope:** contained runtime isolation, execution permissions, inter-descendant communication, external connector boundary and connection quota/rate enforcement.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only source review.  
**Method:** inspected launchDescendantContained(), ContainedDescendantAppView, descendant compute route, executeInterDescendantBridgeCall(), connection evaluation/registration/probe/status methods and relevant API routes. No descendant was launched, no compute job was executed, no connector was invoked and no channel was created/probed/modified.

## Positive controls confirmed

- Descendant launch enforces current visibility, sector restrictions, restricted/suspended role checks and signed-manifest integrity policy.
- The UI states external hosting is disabled and routes compute through the server-side Connection Governance Gateway.
- Quantum/hybrid descendant compute requires Owner or per-user quantum simulation permission; the server bounds qubits to 2–6, uses fixed shots/seed and records hardware_verified=false.
- Non-Owner connection channels enter owner_review_required when policy evaluation allows them; only Owner can approve, modify, suspend or revoke a channel.
- Connection probes check user/sector/descendant allowlists, external-sharing permission, action scope, Owner approval, revocation, expiry, quota and RPM limits.
- Inter-descendant calls require visibility of both descendants; source-internals inspection requires an Owner/IP exception; non-Owner channels must be explicitly Owner-approved.
- These controls are meaningful governance protections, but the current runtime/connector/bridge implementation is more limited than some labels imply.

## Finding RE-319 — “Contained runtime launch” is a governed workspace view, not an isolated descendant code-execution sandbox

**Root cause:** launchDescendantContained() verifies policy and returns a DescendantRuntimeLaunch metadata object with contained=true, runtime profile, modules and allowed_actions. ContainedDescendantAppView renders this information as a “Contained Internal Workspace”. The inspected code does not start a descendant process, container, VM, WASM runtime or other isolated code-execution environment; it does not execute the descendant's runtime/modules. The compute route runs a bounded server-side computation experiment using a supplied circuit/problem specification, not the descendant's application code.

**Impact/evidence:** users may interpret “Contained Launch” or “Contained Runtime” as proof that arbitrary descendant code is executing inside a process/OS-isolated sandbox. The current implementation is a policy-validated management workspace plus a mediated compute experiment, not that runtime. This is a capability/representation gap, not evidence of an escape from an existing sandbox. No descendant was launched.

**Preferred solution:** until a real sandbox exists, label the feature accurately as “Contained Workspace Preview / Policy-Validated Descendant View” and state that descendant code is not executed. Keep the compute bridge separately labelled as a bounded server-side simulation. If actual execution is required, design a separate sandbox service with process/container isolation, non-root execution, read-only base filesystem, per-run ephemeral workspace, no host mounts, default-deny network, capability allowlists, CPU/memory/time/output limits, syscall restrictions, secret isolation, kill switch and signed execution receipts.

**Alternative:** implement a constrained WASM runtime with explicit host imports and no ambient filesystem/network access. This is suitable only for workloads that can be compiled to the supported WASM target and still requires resource/time limits and independent escape testing.

**Dependencies/resources:** Owner-approved runtime threat model; sandbox execution service; policy/capability model; RE-306/307 signed manifest; isolated test infrastructure; resource monitoring.

**Security/data implications:** do not claim process isolation, arbitrary code execution or sandbox escape resistance until independently tested. Do not execute descendant code, mount user files, enable network or use physical hardware as part of this audit.

**Verification criteria:** a test descendant actually executes in an isolated worker; host filesystem/process/network access is denied by default; resource exhaustion is contained; worker termination leaves no residual process/data; manifest hash and run receipt bind exact code/config; independent red-team tests attempt filesystem, network, privilege and cross-tenant escapes; until then UI accurately says preview/metadata only.

**Approval/status:** runtime architecture and any execution service require explicit Owner approval. Inspected; no actual descendant runtime runner found in the reviewed path; preferred safe relabel and sandbox alternatives designed; no launch/compute/source/runtime test; not independently verified.

## Finding RE-320 — connection “probe” updates last_connected_at without establishing an external connector session

**Root cause:** invokeGovernedChannelProbe() performs local policy/allowlist/status/expiry/quota/rate checks and re-evaluates the route. On success it increments usage_count, sets last_connected_at and records CONNECTION_GATEWAY_EXECUTED. It does not invoke an adapter for the connector_key, perform OAuth/token exchange, send a signed webhook, call a cloud API or verify a remote response. getAvailableExternalConnectors() reports only whether a related environment variable is configured.

**Impact/evidence:** a successful probe proves that the local governance boundary allows a read/write action; it does not prove the external service is reachable, authenticated or connected. Setting last_connected_at can be misread as a successful external connection. No connector or remote endpoint was contacted.

**Preferred solution:** separate policy evaluation from connector execution. Rename the current timestamp/event to last_policy_probe_at / CONNECTION_POLICY_PROBE_PASSED. Add last_successful_external_connection_at only after a real adapter handshake and authenticated response. Each connector adapter must enforce the channel's approved scopes, secret mediation, TLS, request signing, timeout, response validation and data-sharing restrictions. Keep external calls disabled until Owner approval and credential review.

**Alternative:** retain only policy probes and label all channels “Governance Approved — Connector Not Connected”; do not display connected/last-connected state.

**Dependencies/resources:** connector-specific adapters; secure secret/token vault; OAuth/webhook lifecycle; Owner-approved connector allowlist and minimum scopes; audit and health-check design.

**Security/data implications:** do not expose connector secrets to clients or descendant code. Do not claim data transfer or remote authentication succeeded based solely on local policy evaluation. No external service was contacted.

**Verification criteria:** a policy probe never sets external-connected status; connector status changes only after verified remote handshake; invalid/expired token and TLS failure remain disconnected; secrets never appear in client responses/logs; revoked channels cannot execute; external response is bound to channel ID, scopes and timestamp; independent integration tests confirm actual remote request and denial behavior.

**Approval/status:** actual connector adapters and credential handling require explicit Owner approval. Inspected; local-only probe behavior confirmed statically; preferred/label-only alternative designed; no connector call or runtime test; not independently verified.

## Finding RE-321 — inter-descendant “bridge call” currently returns sanitized metadata, not application-to-application message/command exchange

**Root cause:** executeInterDescendantBridgeCall() accepts only read_public_status or read_source_internals. After access and approved-channel checks, it returns descendant names, version, interface_status and sanitized module metadata. It does not accept a message payload, invoke a target module, deliver an event, return an application response or execute an approved command. Source code remains blocked except for the Owner/IP exception.

**Impact/evidence:** the current feature is a governed metadata/status interface, not a general inter-descendant communication bus. The bridge_verified and contained_active labels may imply a functional message channel beyond what is implemented. This is a capability boundary, not a security bypass. No bridge call was executed.

**Preferred solution:** label the current operation “Governed Descendant Status Query”. If full internal communication is required, define a typed message/event contract with schema validation, source/target identity, capability scope, channel ID, correlation ID, idempotency, size limits, rate/quota, timeout, response validation and append-only audit. No arbitrary code or source access; Owner approval is required for each channel and sensitive action.

**Alternative:** keep the metadata-only interface and explicitly defer command/event messaging until the typed bus and authorization model are approved.

**Dependencies/resources:** Owner-approved internal message bus; RE-310 parent/visibility checks; RE-306/307 manifest integrity; connection channel policy; event audit and replay protection.

**Security/data implications:** preserve current visibility, Owner-approved channel, source-internals exception and sanitized response controls. Do not expose protected source or allow cross-sector data movement by default.

**Verification criteria:** only schema-allowlisted messages pass; unauthorized source/target pair is blocked; replayed correlation ID is idempotent; payload size/rate limits enforced; channel revocation stops future messages immediately; response contains only authorized fields; full audit binds source, target, actor, channel and payload hash.

**Approval/status:** message bus design and implementation require Owner approval. Inspected; metadata-only bridge behavior confirmed statically; preferred/limited alternative designed; no bridge call/runtime test; not independently verified.

## Finding RE-322 — daily connection quota is cumulative, while RPM throttling is memory-only

**Root cause:** invokeGovernedChannelProbe() compares the persisted channel usage_count directly with daily_usage_quota and increments usage_count on each successful probe, but no daily usage date/window reset exists. Therefore the setting named daily_usage_quota acts as a lifetime cumulative quota and can permanently block a channel after enough uses. The per-minute rate-limit timestamps are stored only in the in-memory channelRequestTimestamps Map, so process restart clears the RPM history.

**Impact/evidence:** a channel can reach its configured “daily” quota and remain blocked on subsequent days, even after the day changes. A server restart also resets the in-memory RPM limiter, allowing a burst across restart. The code does not currently distinguish daily usage from lifetime usage. No channel was probed.

**Preferred solution:** persist usage windows with UTC date/window ID and atomic counters. Reset daily usage only when the date/window changes; keep a separate lifetime_total_usage metric. Store RPM events in a durable/distributed rolling-window limiter or shared counter with atomic increment. Define behavior for clock skew, multiple server processes and restart.

**Alternative:** if a cumulative cap is intended, rename the field to lifetime_usage_quota and add an explicit reset/reapproval workflow; do not label it daily.

**Dependencies/resources:** Owner-approved quota semantics; persistent counter storage; concurrency-safe increment; monitoring/alerting; connector execution status separation from policy probes.

**Security/data implications:** preserve existing usage counts and do not reset them during this audit. Do not weaken rate/usage limits. No channel data was changed.

**Verification criteria:** daily counter resets at the approved UTC boundary without deleting lifetime total; restart does not reset RPM protection; concurrent probes cannot exceed limits; multiple instances share counters; clock skew tests are deterministic; quota exhaustion blocks and recovery follows explicit policy; independent tests cover 24-hour rollover and process restart.

**Approval/status:** quota semantics and storage changes require Owner approval. Inspected; cumulative quota and in-memory RPM reset confirmed statically; preferred/alternative solutions designed; no probe/runtime test; not independently verified.

## Remediation register and cycle acceptance

- RE-319: inspected; contained launch is a policy-validated workspace/metadata view, not a descendant code sandbox; accurate relabel and sandbox architecture alternatives designed; Owner approval required.
- RE-320: inspected; connection probe is local policy evaluation but updates last_connected_at; separate policy-probe and real connector states designed; Owner approval required.
- RE-321: inspected; bridge returns metadata only, not message/command exchange; typed governed bus and status-only alternative designed; Owner approval required.
- RE-322: inspected; daily quota is cumulative and RPM history is memory-only; persistent window counters and rename alternative designed; Owner approval required.
- Existing Owner approval, revocation, access allowlists, restricted-role checks and bounded quantum simulation are preserved as positive controls.
- No descendant launch/compute, connector call, channel registration/probe, bridge call, source/state/database/Supabase or production operation occurred; no runtime tests were run.
- **Exact next action:** Cycle 198 — audit external connector credential lifecycle, token storage, secret exposure, OAuth scope enforcement, webhook verification and connector allowlist integrity. Read-only; do not connect or rotate credentials.
- **Meaningful cycles completed:** 149
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this audit commit.

**Cycle acceptance:** four distinct runtime/connector/communication/quota defects or capability gaps have root causes, source evidence, preferred/alternative solutions, dependencies, security/data implications, approval status and measurable verification criteria. No actual sandbox, connector or messaging capability is claimed as verified.
