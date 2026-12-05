# Recursive Earth — Original Source & Protected Artifact Recovery Register

**Checked:** 2026-12-05  
**Canonical working repository:** `afekaye/Recursive-earth-`  
**Supabase project:** `nekhagvhliunivnqyeje`

## Current source files

The current TypeScript application source is present in the canonical GitHub repository and is the source being repaired. The live repair branch changes only the application integration files and tests; it does not replace the current project with an older archive.

Files involved in the schema repair:
- `server/supabaseSync.ts`
- `server/supabaseBridge.ts` (new typed adapter)
- `src/lib/supabaseCheck.ts`
- `src/types/recursiveEarth.ts` (canonical domain types; currently not replaced)
- `tests/supabaseMigrationContract.test.ts`
- `docs/SUPABASE_LIVE_SCHEMA_MAPPING.md`
- `docs/SUPABASE_COMPATIBILITY_BRIDGE.proposed.sql`

## Original Supabase schema snapshot

Recovered Library artifact: `recursive-earth-schema.sql`  
Dump timestamp: 2026-12-02 05:51 UTC  
PostgreSQL dump/client version: 17.12  
SHA-256: `3560a25703a04729f200d65d04a4554b9c08ee8e96171cb313e3ee6473b31cfe`

The snapshot contains 39 public application tables. It predates the live `recursive_earth_root_registry` table and the two security hardening migrations now recorded in the live migration ledger. It is a historical schema reference, not a production restore file or a migration to replay.

## Google AI Studio protected specifications — not recovered

The current repository's hardening test records the exact expected original filenames and SHA-256 values:

| Original filename | Expected SHA-256 | Recovery status |
|---|---|---|
| `Paste_November_30__2026_-_4_47PM_604b5e9f` | `604b5e9f92b2882578ece5af3caa51279edcafd4e0d25bd30cbadbcc691eea5b` | Not found in accessible Library or canonical GitHub repository |
| `Paste_November_30__2026_-_5_14PM_0d6579b3` | `0d6579b3708496430153d824ee5dd59ff598999681f443cf632b53e4752310bc` | Not found in accessible Library or canonical GitHub repository |

The expected source location is the protected local backup path `backups/protected-specs/aistudio/`. These artifacts are intentionally not committed to public GitHub. Their original bytes cannot be reconstructed from filenames or hashes. Do not create placeholder content, substitute an older prototype, or claim recovery without verifying the exact SHA-256.

## Older reference archives — not canonical source

Previously recovered archives:
- `recursive-earth-full-executable.zip`
- `recursive-earth-replit-prototype.zip`
- `EARTH-v3-supabase-evolution.zip`
- `EARTH-v2-living-ecosystem.zip`
- `EARTH-living-app-prototype.zip`

These are older prototypes/reference material. The executable ZIP contains an older Express/SQLite `server.js`, not the current TypeScript `server.ts`, `server/store.ts`, or `server/supabaseSync.ts`. None is an authorized replacement for the current source.

## Safe recovery route for the missing AI Studio originals

Recover from the original Google AI Studio project/workspace or the Owner's own workstation/cloud backup. Export/download the existing project archive from that original workspace, then restore only the two protected specification files to the protected local path. Verify both SHA-256 values against the table above before marking them recovered. Keep the files out of public static assets and public Git history.

## Preservation record

No protected specification file was fabricated or replaced. No canonical root, historical duplicate root, descendant, live database row, authentication setting, RLS policy, secret, or deployment was changed as part of this recovery register.
