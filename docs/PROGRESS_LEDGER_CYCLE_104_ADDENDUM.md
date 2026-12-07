# Progress Ledger Addendum — Cycle 104

**Repository:** afekaye/Recursive-earth-  
**Ledger branch:** docs/recursive-earth-500-cycle-ledger-2026-12-06

## Cycle 104 — Middleware ordering, API rate limits and path confinement audit

**Objective:** inspect parser/security/rate-limit ordering, protected path handling, route fallback and development middleware exposure.

### Evidence
- server.ts blob 3342b3c8422bfbcc060c236d071ca68e5b3f853b:
  - standard JSON parser at lines ~261–270 (10 MiB);
  - security headers/path confinement/API rate ceiling at ~272–378;
  - backup import preview uses requireAuth + requireOwner before 64 MiB parser;
  - unmatched /api/* handler before Vite/static fallback;
  - Vite middleware mounted whenever NODE_ENV !== production; app.listen binds 0.0.0.0.

### Findings
- RE-146: ordinary JSON parsing precedes security headers and API rate limiting; malformed/oversized requests may bypass those later controls and consume parse resources before rate checks. No custom global error handler found.
- RE-147: non-production NODE_ENV mounts Vite dev middleware while server binds 0.0.0.0; public deployment misconfiguration could expose dev middleware/source.
- RE-148: path confinement has single-decode deny checks and explicit backup/archive allowlists, but no dedicated canonicalization regression matrix found.

### Positive controls
Backup import preview authenticates Owner before 64 MiB parsing; protected server/Supabase/.env/backup/state/key paths are blocked; unmatched API routes are handled before SPA fallback; production mode serves dist.

### Deliverable
Created docs/MIDDLEWARE_RATE_LIMIT_PATH_CONFINEMENT_AUDIT.md, commit 85d107963b788da8cce64e81ce6e57c349d9fa51. Full remedies and test criteria recorded.

### Preservation
Read-only source review. No route, parser, middleware, proxy, environment, deployment, database, permission, backup, secret, canonical root or protected descendant changed. No runtime HTTP tests executed.

### Next checkpoint
Cycle 105 — inspect existing tests/workflows for persistence, authentication, route authorization and backup coverage; map high-priority findings to regression tests and verify CI claims.

### Ledger synchronization
Main ledger updates continue to conflict on blob SHA; this addendum preserves Cycle 104 until the main ledger can be safely synchronized.
