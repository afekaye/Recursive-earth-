# Backup Patch Staging and CI Test-Readiness Audit

**Cycle:** 205  
**Scope:** inspect current backup test coverage, test runner, TypeScript validation and CI workflows; prepare a staged implementation checklist for the no-delete/immutable-manifest patch. Do not modify main, trigger deployment, or access live backup directories.  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473; read-only repository inspection.  
**Method:** inspected package.json, .github/workflows/ci.yml, .github/workflows/recursive-earth-verify.yml, test tree and representative tests. No code or workflow was changed, no CI workflow was dispatched, no test was executed, and no backup path was accessed.

## Existing test and CI capability

- Test runner: Node built-in test API (node:test) executed through tsx --test.
- Assertions: node:assert/strict.
- Existing test pattern: create isolated fixtures with mkdtempSync(tmpdir()), instantiate RecursiveEarthStore with temp data/backup roots, and clean only that test-owned temporary directory in finally blocks.
- package.json test script explicitly lists root hardening tests and tests/*.test.ts; there is no dedicated backupManager test file and no backupManager test entry in the test script.
- TypeScript checks: lint uses tsc --noEmit -p tsconfig.project.json; lint:server and typecheck:server use tsconfig.server.json.
- CI workflows both install locked Bun dependencies and run bun run test, type checking and production build.
- Pull requests to main trigger both .github/workflows/ci.yml and .github/workflows/recursive-earth-verify.yml. Push to main also triggers both. The latter has a concurrency group; ci.yml does not.
- No workflow was run and no PR was opened.

## Finding RE-348 — overlapping CI workflows duplicate the same main-branch test/build workload

**Root cause:** both CI workflows trigger for pull requests targeting main and pushes to main. Both run the full test script, application TypeScript validation and production build; they also each run a server TypeScript validation step. The second workflow adds source-template checks and a concurrency group, while the first also covers the repair branch. The overlap is not fully redundant, but it executes the expensive core verification suite twice for the same main event.

**Impact/evidence:** duplicated tests/builds consume CI time and can produce two independent status sets for one change. ci.yml lacks the concurrency cancellation group present in recursive-earth-verify.yml, so overlapping runs may continue after a newer commit. This is an efficiency/reliability issue, not a test failure. No workflow was triggered.

**Preferred solution:** consolidate the main-branch verification contract into one workflow with one test job, one application/server typecheck matrix or ordered pair, one production build, all required source-template checks, and one concurrency group. Preserve the repair branch trigger explicitly. If two workflows must remain, divide their responsibilities so only one runs the full test/build suite.

**Alternative:** retain both workflows but remove duplicate jobs from one, add the same concurrency group to both, and document which workflow is authoritative for branch protection.

**Dependencies/resources:** Owner approval for CI workflow changes; branch-protection required-check names; preserve current tests and required source-template assertions.

**Security/data implications:** no production or backup data involved. Do not weaken required checks or allow merge when the authoritative workflow fails.

**Verification criteria:** a PR to main produces one authoritative full test/build result; required source-template checks remain enforced; repair branch remains covered; newer commits cancel stale runs; branch protection references the final required status checks.

**Approval/status:** CI workflow consolidation requires Owner approval because it changes merge gates. Inspected; overlap confirmed from workflow triggers/jobs; preferred and alternative solutions designed; no workflow/source change or CI run; not independently verified.

## Staged implementation checklist — Owner review required

### Stage 0 — preserve and review
- [ ] Confirm Owner approval for the exact backup-manager patch scope.
- [ ] Keep work on a dedicated non-main branch; no deployment or merge.
- [ ] Record baseline source hashes and review diff before/after.
- [ ] Do not inspect, create, verify, export, import, restore, move, overwrite, prune or delete any live backup.
- [ ] Keep project root, canonical roots, historical records, Supabase and production unchanged.

### Stage 1 — tests first, isolated only
- [ ] Add tests/backupManager.test.ts using node:test and assert/strict.
- [ ] Use only a disposable temporary directory or mocked filesystem; assert the resolved path is inside the test root.
- [ ] Add no-delete threshold test covering >50 manual and >80 pre-operation fixtures.
- [ ] Add malformed manifest/path traversal/symlink tests.
- [ ] Add immutable manifest and append-only receipt tests.
- [ ] Add verify/read TOCTOU tests.
- [ ] Add quarantine fallback read-back digest test.
- [ ] Add archive bundle inclusion/restore hash test.
- [ ] Add create-only UI/API “unverified” state test.
- [ ] Add malformed inventory diagnostic tests.
- [ ] Add the new test file to the package.json test script only after Owner approval.

### Stage 2 — minimal code patch
- [ ] Replace pruneBackups() with non-destructive retention reporting; no archive/manifest unlink.
- [ ] Enforce manifest ID/filename equality, archive basename, path containment and symlink rejection.
- [ ] Return structured inventory errors instead of silently skipping malformed sidecars.
- [ ] Stop rewriting the original manifest during verification; persist a separate append-only verification receipt.
- [ ] Bind restore read to the exact manifest bytes/hash verified; fail closed on change.
- [ ] Read back and SHA-verify quarantine copy before any source removal.
- [ ] Change create-backup UI/API to say “verification pending” unless full verification and receipt persistence succeeded.
- [ ] Design audit-archive inclusion as a separate versioned encrypted artifact; do not include the entire backups directory in project ZIP.

### Stage 3 — verification and independent review
- [ ] Run focused backup tests in disposable fixtures only.
- [ ] Run the full bun run test suite.
- [ ] Run bun run lint and bun run lint:server/typecheck:server.
- [ ] Run bun run build.
- [ ] Review the complete diff for any unlink/rm/rename/overwrite outside temporary test cleanup.
- [ ] Verify no production/main, live backup, user data, database, Supabase or canonical-root changes.
- [ ] Obtain independent review of no-delete behavior, path containment, manifest immutability and restore integrity.
- [ ] Report exact CI run IDs/results; do not mark fixed until evidence passes.

## Exact test commands identified (not executed)

```sh
bun run test
bun run lint
bun run lint:server
bun run typecheck:server
bun run build
```

The current CI workflow uses bun run test, bun run lint, bun run typecheck:server and bun run build. The alternate verification workflow uses bun run test, bun run lint, bun run lint:server and bun run build. No command was executed in this cycle.

## Remediation and cycle acceptance

- RE-164–168 remain open; the no-delete, immutable-manifest, safe-path, single-snapshot and quarantine-copy patch is staged for Owner review only.
- RE-347 remains open; the UI must not claim verification before a full successful verification receipt exists.
- RE-348: duplicate CI workload identified; consolidation/role-separation proposal documented; Owner approval required.
- No source/workflow/main change, no PR, no CI dispatch, no test run, no backup operation, no live filesystem access, no database/Supabase or production change.
- **Meaningful cycles completed:** 151 (raw ledger tally; provisional pending Cycle 202 reconciliation approval)
- **Target:** 500
- **Last verified documentation checkpoint:** pending ledger update after this report commit.
- **Exact next action:** Cycle 206 — inspect encrypted backup export/import staging and restore confirmation boundaries, focusing on manifest binding, archive completeness, replay/idempotency and pre-restore rollback guarantees. Read-only; do not export/import/restore any backup.

**Cycle acceptance:** a distinct CI/test-readiness deliverable records actual tooling, missing backup tests, overlapping workflow behavior, a staged no-delete implementation checklist and exact verification commands. No test or code change is claimed.
