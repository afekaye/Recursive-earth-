# Recursive Earth — Project Archive, Runtime-State Exclusion and Production Security Header Audit

**Cycle:** 104  
**Main baseline:** b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only source/configuration audit. No archive generated, no live state/secret read, no deployment or configuration change.

## 1. Evidence inspected

- `server/projectArchive.ts`, blob `f50a2bcab1b9209ab1675ce4a0ce711e556b9266`:
  - archive root defaults to `process.cwd()`;
  - directory exclusions are fixed names: node_modules, dist, build, coverage, .git, backups, .tmp and tmp;
  - file exclusions cover .env* except .env.example, names containing .recursive-earth-state, common archive/log/map/keystore/certificate extensions and selected AI Studio assets;
  - symlinks are skipped during traversal and resolved paths are checked against the project root;
  - maximums are 10,000 files and 128 MiB based on sizes observed during traversal;
  - files are opened later by path using `readFileSync`.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: `RECURSIVE_EARTH_DATA_FILE` and `RECURSIVE_EARTH_BACKUP_ROOT` allow custom absolute/relative locations. Backup subdirectories include local, quarantine, staging, audit-archive and displaced-checkpoints.
- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: archive endpoint calls `buildRecursiveEarthProjectZip()` with no explicit root and its audit text states that secrets and live runtime state are excluded. Application security middleware sets X-Content-Type-Options, Referrer-Policy and Permissions-Policy. No CSP, frame-ancestors/X-Frame-Options or HSTS header was found in this application server file.
- `vite.config.ts`, blob `db258d0252e548dc7e7c2ef336449207e617a33a`: production build disables source maps, minifies, drops console/debugger and generates a build-integrity manifest.
- `package.json`, blob `29de41aeaaea5486b4556ac03e3149f699bc618f`: test script has no dedicated project-archive test file.
- `.env.example`, blob `89fa345c153a0069450df26d49ba433364857e0f`: contains placeholder values and instructions, not observed runtime secrets.
- Root configuration listing: no in-repository Netlify, Vercel, Render, Railway, Fly, Docker, Cloudflare or `_headers` ingress/security-header configuration was found in the inspected root listing. External deployment/edge configuration is unavailable and therefore unverified.

## 2. Positive controls

- Default `.recursive-earth-state.json` is excluded by the filename rule.
- Default `backups` directory is excluded.
- `.env` and named certificate/private-key formats are excluded; `.env.example` contains placeholders.
- Symlinks are skipped during traversal; path containment and file-count/raw-size ceilings exist.
- Production Vite build disables source maps and creates a hash manifest.
- No archive was generated and no runtime environment values or user state were read.

## 3. RE-145 — Custom runtime state and backup paths can bypass fixed archive exclusions

### Root cause and evidence

The store permits `RECURSIVE_EARTH_DATA_FILE` and `RECURSIVE_EARTH_BACKUP_ROOT` to point to custom paths. The project ZIP builder does not receive these resolved paths. It excludes only a filename containing `.recursive-earth-state` and a directory literally named `backups`. A custom state file such as `runtime/state.json`, its `.last-good` sibling, or a custom in-project backup directory such as `owner-safety-copies/` can therefore pass the current exclusion rules if located under the project root.

The archive route's audit text says secrets and live runtime state are excluded, but that guarantee is not established for custom configured paths. This is a conditional exposure risk; no actual state file or secret was inspected or found in an archive.

### Solution

Pass the store's resolved runtime paths into the archive builder as explicit exclusions. Canonicalize them with `realpath` where present and exclude the state file, last-good file, backup root and all managed subdirectories (local, quarantine, staging, audit archive and displaced checkpoints), including any path nested under the project root. Prefer a schema-aware source allowlist for archive content rather than relying only on a fixed-name blacklist. Keep path values out of user-facing errors and logs.

### Alternative

Add a centrally maintained exclusion registry that receives every runtime data, backup, staging, cache and secret path from configuration. Validate all entries before archive traversal and fail closed if a configured sensitive path cannot be resolved safely.

### Dependencies/security/data implications

Requires one shared runtime-path configuration object, canonical path handling, explicit export policy and tests for custom path placement. Never delete or move these files; the archive builder must only omit them. Do not remove required source/configuration files or the placeholder `.env.example` without an Owner-approved export policy.

### Verification

Use synthetic temporary project roots with default and custom state/last-good/backup/quarantine/staging/audit-archive paths both inside and outside the root. Inspect archive entry names only. Assert no runtime-state or backup file appears under any custom name, while expected source and placeholder files remain. Include mixed-case directory names and nested paths. No live user data or real secrets in fixtures.

**Approval:** export contract/path changes require Owner review. No code changed.  
**Exact next action:** define the shared runtime-path exclusion contract and build isolated archive fixture tests before implementation.

## 4. RE-146 — Production response security-header policy is incomplete in application code and ingress is unverified

### Root cause and evidence

The application middleware sets X-Content-Type-Options, Referrer-Policy and Permissions-Policy, but no CSP, frame-ancestors/X-Frame-Options or HSTS header was found in the inspected server. The repository root listing contains no supported deployment header/ingress configuration. External edge configuration was not accessible.

### Impact

The application source alone does not demonstrate clickjacking protection, a restrictive script/resource policy or HSTS. An external proxy/CDN may add these controls, but that has not been verified. This is an evidence gap and hardening requirement, not proof that the deployed site currently lacks edge headers.

### Solution

Define a production header policy with:
- Content-Security-Policy tailored to actual script/style/font/image/connect sources, initially report-only and then enforced after testing;
- `frame-ancestors 'none'` (or an explicitly approved allowlist if embedding is required);
- HSTS at the trusted HTTPS ingress after confirming domain/subdomain coverage;
- retain X-Content-Type-Options, Referrer-Policy and the least-privilege Permissions-Policy;
- a documented local-development exception that cannot leak into production.

### Alternative

Apply the policy centrally at a verified reverse proxy/CDN while retaining an automated deployment check that fails if required headers are absent.

### Dependencies/security/data implications

Requires verified production hostname, TLS termination point, all legitimate third-party resource origins, embedded-app requirements and deployment ownership. Avoid a speculative CSP that breaks authentication, Vite-built assets or required API connections. Do not enable HSTS preload or includeSubDomains until all affected hostnames are verified.

### Verification

Run a deployed-header scan only after Owner authorizes the target environment; test CSP report-only violations, then enforce in a staging environment. Verify frame embedding policy, HTTPS redirect/HSTS, asset loading, API requests and authentication across supported browsers. Until deployment access/configuration is available, mark external ingress verification blocked.

**Approval:** production ingress/header changes require explicit Owner approval. No deployment or configuration change made.  
**Exact next action:** obtain the approved production URL and ingress topology, then prepare a non-invasive header verification plan.

## 5. RE-147 — Archive traversal has a time-of-check/time-of-use race

### Root cause and evidence

Traversal checks each entry with `lstatSync`, skips symlinks and records its absolute path and size. The ZIP builder later calls `readFileSync(item.absolutePath)` by path without reopening with no-follow semantics or revalidating file identity/size. A concurrently modified file could be replaced by a symlink after the check, or grow after the recorded size was added to the 128 MiB total. The path-prefix check protects the path string at traversal time, not necessarily the object later opened.

### Impact

A process able to modify files inside the project tree during archive generation could race the scan and cause an unintended file to be read or exceed the measured raw-size limit. No race was executed or observed; this is a source-level TOCTOU weakness.

### Solution

Open files during a controlled traversal with no-follow semantics where supported, verify the opened descriptor with `fstat` (regular file, expected device/inode and size), and read from that descriptor under a running byte budget. Revalidate canonical containment and fail closed if file identity or size changes. Avoid following symlinks at any stage. For platforms without equivalent no-follow guarantees, use a platform-specific safe traversal adapter and explicit limitations.

### Alternative

Create a read-only, immutable staging snapshot under a controlled directory, verify it, then archive only that snapshot. Staging must itself exclude runtime state and must not mutate or move user files.

### Dependencies/security/data implications

Requires cross-platform filesystem behavior review, safe file-handle management, byte-stream limits and race-injection tests. Do not broaden filesystem access or include external paths. The archive must remain read-only and preserve all original files.

### Verification

Race a regular file replacement with a symlink, grow a file after enumeration, replace a directory during traversal and test symlink loops. Assert no external target is read, no size ceiling is exceeded, and the archive aborts with a field/path-only diagnostic. Repeat on Linux, Windows and macOS where supported.

**Approval:** archive implementation changes require Owner review. No code changed.  
**Exact next action:** prepare a platform-specific safe-open design and race-injection tests in an isolated fixture.

## 6. Cycle acceptance and preservation

Read-only source/configuration review. No archive generation, live state/backup access, secret read, deployment, HTTP request, code, database, backup, permission, canonical-root or protected-descendant change. No tests run.

RE-145–RE-147 each have root cause, evidence, solution, alternative, dependencies, security/data implications, verification criteria, approval status and exact next action. External ingress remains explicitly unverified.

**Next cycle:** Cycle 105 — inspect the three-layer recovery design and simulator against the required independent failure domains, shared journals/checkpoints, fencing, reconciliation and safe rejoin; identify unmodeled crash/partition cases. No production failover or infrastructure changes.
