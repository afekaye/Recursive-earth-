# Inception-to-current audit — Cycle 220–227 reconciliation (27 December 2026)

## Scope and evidence

This is a source/branch reconciliation against the preserved prototype refs and current PR stack. It is not a complete repository-wide audit of every production path; that remains in progress. No existing PR or prototype branch was rewritten.

## Cycle prototype chain

| Cycle | Exact branch head | Scope | Branch compare evidence |
|---|---|---|---|
| 220 | \`e2e6524776ed61348f8d9197c4a7d904a79e0e4d\` | Owner control event journal | 5 commits from base \`05f67a81688df12b2f554e13b0a95a89b25917ab\`; 3 files added |
| 221 | \`086ab76a12da4703dca7726175b72ce227d9b78d\` | Immutable checkpoint prefix validation | 3 commits after Cycle 220; journal + tests modified, design record added |
| 222 | \`860868a359fb796375bf12321299332589b32bdc\` | Bounded journal recovery | 4 commits after Cycle 221; journal + tests modified, design record added |
| 223 | \`43a9f62aa49a51ac7ef370a3f2e43e9852b0ed2c\` | Strict journal schemas | 3 commits after Cycle 222; journal + tests modified, design record added |
| 224 | \`22ac4a89854edc80bc4b427953d81b360e6f88b7\` | Append-only lease history | 3 commits after Cycle 223; companion validator + tests and design record added |
| 225 | \`88afb159139eb8198e3461425eb033ac6b13669b\` | Read-only v1→v2 candidate simulator | 3 commits after Cycle 224; simulator + tests and design record added |
| 226 | \`afdea0ff484a49f386da3e6fbb47868b2bb12f70\` | Dual-read / no-cutover rollback proof | 5 commits after Cycle 225; dual-read + tests, migration manifest hash correction |

All seven branches compare as sequential descendants with zero behind commits against their stated immediate parent. This confirms branch lineage, not independent acceptance.

## Cross-cycle integration findings

1. **Cycle 220 control-event persistence is incomplete.** The model is an in-memory journal. A quorum-loss emergency stop can be represented as \`PENDING_REPLICATION\`, but there is no durable replication outbox/retry protocol or acknowledgement state machine proving remote receipt and reconciliation. The current restore verifier accepts that pending state as a local emergency-stop latch; it does not prove the pending event reached independent replicas.
2. **Cycle 220 strict input hardening is weaker than Cycles 222–223.** Control-event \`restore_json\` uses ordinary \`json.loads\`, has no byte/depth/node/event ceiling, and does not enforce exact root/event field sets or all integer/boolean distinctions. Cycle 223's stricter task journal does not automatically harden this separate control journal.
3. **Cycle 221–223 task journal is cumulative.** The same \`innovation_engine_journal_model.py\` and tests are successively modified. Its bounded parsing and strict root/event/lease/checkpoint checks are present in the Cycle 226 final branch. Existing prototype tests were reported historically as 37, 48, then 64 combined; fresh test execution is still required.
4. **Cycle 224 is not integrated into the task journal's live grant/event path.** It provides a companion \`LeaseHistoryLedger\`. Migration uses it to validate historical leases, but the normal journal's grant/event path still needs to atomically append the lease history and require a verifiable historical grant for each event.
5. **Cycle 225 is a candidate builder, not a migrator.** It correctly quarantines missing or invalid history and preserves source semantics. No durable candidate store, Owner proof reservation, migration commit, or rollback pointer exists.
6. **Cycle 226 is a read-only projection check.** It binds candidate migration metadata with a manifest hash and checks the v1 projection. The dual-read review manifest itself is an in-memory return value; it is not independently signed, durably anchored, or bound to a consumed Owner approval. No cutover/rollback executor exists.
7. **Cycle 227 remains a separate strict approval verifier prototype.** PR #326's in-memory nonce registry is process-local; it cannot prevent replay across restart or multiple instances. The strict candidate schema must be reconciled with the actual Cycle 225 candidate schema before integration; the current PR #326 candidate schema is a different, narrower shape and is not a drop-in adapter.

## Cross-directory transaction status

PR #320 adds bounded compressed displaced-archive creation, per-directory archive+manifest publication through the existing native coordinator, read-back verification and startup recovery in that directory. It does not coordinate the archive/manifest with the primary store state in a second directory.

PR #321 specifies a root journal, participant identity, roll-forward recovery and reader gate. PR #327 adds explicit predecessor identity/digest, create-only semantics, root generation/receipt CAS and third-state conflict behavior. Both are design-only. The existing native coordinator's public commit surface is directory-scoped; simply constructing one coordinator per directory cannot produce a single cross-directory atomic commit.

The new reference model in this branch exercises root CAS, expected predecessor identity+digest, recovery after partial participant publication, transaction idempotency, a root reader gate and competing writers. It is intentionally in-memory and is **not** the native filesystem implementation, crash durability, or proof of atomic multi-directory storage.

## Required implementation sequence

1. Harden Cycle 220 control journal with the strict bounded parser/schema approach from Cycles 222–223 and add durable emergency-stop replication state/outbox semantics.
2. Integrate Cycle 224 lease history into the task journal's grant/event path with one atomic append contract; add restart and rotation tests.
3. Reconcile the real Cycle 225 candidate schema with Cycle 227 receipt bindings; exact field mapping and canonical digest must be shared, not approximated.
4. Bind Cycle 226 dual-read result to an immutable, signed, durable review receipt and one-time Owner proof reservation/consumption; keep cutover absent until separately authorized.
5. Implement native cross-directory root authority in C/Node-API/TypeScript: root lock/generation, participant capability identity, predecessor CAS at the native operation boundary, durable root intent/commit receipt, reader gate and conservative recovery. Existing pathname replacement or per-directory coordinators are not a substitute.
6. Add fresh-process crash tests at each durability boundary, including after participant publish, after all participant fsyncs, after root receipt fsync, after journal unlink before root-directory fsync, and competing reader/writer races.
7. Obtain genuine independent Agent 2 review of the exact final head. No merge or acceptance based only on Agent 1's analysis.

## Acceptance status

Cycles 220–226 are **prototype-complete by their branch records, integration-incomplete, and not accepted**. Cycle 227 is **strict-verifier prototype work, not accepted**. Whole-platform completion is not measured by this audit.
