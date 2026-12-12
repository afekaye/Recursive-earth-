# Recursive Earth — Engineering Continuity and Substitution Plan
Date: 2026-12-12
Status: active engineering handoff; review-only; no production integration.

## Operating directive
Continue authorized development through the best available connected provider. Attempt the preferred provider when useful; when it is unavailable, credit-limited, interrupted, or blocked, stop retrying it and move to a capable substitute (GitHub repository/Actions, other connected engineering tools, or a local/test-only workflow). Preserve the work and record the provider switch. Never claim a task is running without an actual run/heartbeat or verified CI evidence.

A provider limit is an operational constraint, not a reason to abandon the engineering objective. It is not permission to bypass security controls, Owner approvals, platform safeguards, or project safety boundaries.

## Verified connection state at handoff
- GitHub connector: connected; repository afekaye/Recursive-earth- accessible.
- Netlify project recursive-earth-app: accessible; Agent Runner run 6b1a9495588302a8665fa22a is interrupted with reason credit_reserve; no preview or PR was produced by that run. A follow-up attempt was rejected because the run still had an active session according to the action endpoint. Do not loop retries; use GitHub and other providers meanwhile.
- Supabase project nekhagvhliunivnqyeje: ACTIVE_HEALTHY; read-only posture remains mandatory.
- Google AI Studio: live connector/session not verified; do not claim connected.
- Netlify project lookup and latest run listing were successful.

## Current verified engineering baseline
- PR #178 project consolidation: draft/unmerged; CI run #1475 passed all four jobs on head 66dcf8a65f63e6bb46e955146c980667a2ff8786.
- PR #179 trusted directory chain: draft/unmerged; CI run #1469 passed all four jobs; persistence/authorization suite 298 passed, 0 failed, 0 skipped.
- PR #180 bounded archive compaction: draft/unmerged; CI run #1459 passed all four jobs; persistence/authorization suite previously recorded 305 passed, 0 failed, 0 skipped.
- PR #181 pinned archive operations: draft/unmerged; CI run #1474 passed all four jobs; persistence/authorization suite 306 passed, 0 failed, 0 skipped.
- All PRs remain review artifacts; none is merged by this handoff.

## Next engineering sequence
1. Extend the pinned-directory capability to backup export destinations and backup restore source directories. Each directory must be independently opened and validated; do not assume pinning the archive root pins an external backup path.
2. Route staged export creation, segment publication, manifest publication, restore reads, temporary scratch operations, cleanup/deletion, and directory synchronization through explicit capabilities.
3. Add deterministic race/failure injection for parent substitution before/after open, symlink substitution, destination replacement, restore interruption, partial segment publication, manifest acknowledgement loss, cleanup failure, and directory-sync failure.
4. Demonstrate both mitigation and residual limits. Distinguish descriptor-anchored operations from any path-based operations; do not overclaim native handle-relative safety.
5. Qualify Linux /proc/self/fd behavior separately from native openat2 / renameat2 support, Windows handle/reparse-point behavior, ACLs, mount namespaces, and cross-process locking.
6. Re-run persistence/authorization tests, both TypeScript checks, and production build in GitHub Actions; report exact head SHA and run IDs.
7. Continue the synthetic database-authority comparison against local receipts and Supabase synchronization paths. Document precise gaps; no production integration.
8. Update the Owner-facing progress/remediation record with evidence, blockers, acceptance criteria, and next action. Any percentage must state its denominator and must not imply whole-project completion when only a workstream is measured.

## Mandatory safety boundaries
- No production SQL, migrations, Supabase data/Auth/RLS changes, or production writes.
- No deployment, merge, reset, restore, external sharing, or commercialization.
- Do not modify re_descendants, canonical root a4252bc8-47ab-423b-b391-bd22c7c06c1c, or historical duplicate roots 85d5804d-64d8-456a-af45-faf925095bcf and 719a93a6-6468-4847-a143-68086c88169c.
- Preserve existing application identity, auth, data, backups, last-good state, quarantine evidence, offline-first behavior, unsaved work, and lineage.
- No secrets in source, logs, prompts, or commits.
- Any production integration requires separate evidence-based review and explicit approval.

## Continuity
Continue from this branch and the PR #178–#181 evidence above. Preferred provider order is not mandatory: use the provider that can safely perform the next bounded task. If a provider is exhausted, record the reason once, switch providers, and continue without repeated credit-consuming retries.

Repository: https://github.com/afekaye/Recursive-earth-
Netlify project: https://app.netlify.com/projects/recursive-earth-app
Netlify Agent Runner run: https://app.netlify.com/projects/recursive-earth-app/agent-runs/6b1a9495588302a8665fa22a
