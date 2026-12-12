# Recursive Earth

**Recursive Earth** is an owner-governed, offline-first ecosystem application. It brings together sector and descendant governance, desktop environments, intelligence and AI-assisted workflows, reverse engineering, quantum simulation, RECOIN-related capabilities, and controlled synchronization.

The existing application is preserved in this repository. This project is not a replacement app or a new database.

- **Repository:** [afekaye/Recursive-earth-](https://github.com/afekaye/Recursive-earth-)
- **Existing Google AI Studio workspace:** [Open Recursive Earth in AI Studio](https://ai.studio/apps/1761c73c-83ae-4c41-a14a-bd651035ef07)
- **Project-wide status and integration register:** [docs/PROJECT_WIDE_CONSOLIDATION_2026-12-12.md](docs/PROJECT_WIDE_CONSOLIDATION_2026-12-12.md)
- **Master Blueprint additions:** [docs/MASTER_BLUEPRINT_ADDITIONS.md](docs/MASTER_BLUEPRINT_ADDITIONS.md)

## Architecture at a glance

- **Client:** React, TypeScript, Vite, Tailwind CSS, and the existing desktop/window system.
- **Server:** Express and TypeScript, including Owner authorization, local durable state, backup/recovery, and API routes.
- **AI:** Google GenAI SDK through the server-side `server/gemini.ts` module.
- **Data:** local durable/offline-first state plus a typed Supabase compatibility adapter.
- **Verification:** GitHub Actions runs the persistence/authorization tests, TypeScript checks, and production build.

The repository contains implemented features, partially completed workflows, isolated test prototypes, and architecture-only Blueprint requirements. A feature in the Blueprint or an unmerged pull request must not be described as production-complete.

## Run locally

**Recommended prerequisites:** Bun (the repository includes `bun.lock`, and GitHub Actions uses Bun). A compatible Node.js runtime is also required for deployment targets that run the Express server.

1. Install dependencies from the committed lockfile:

   ```sh
   bun install --frozen-lockfile
   ```

2. Create a private local environment file from the template:

   ```sh
   cp .env.example .env
   ```

3. Add your `GEMINI_API_KEY` to `.env` if you want to use AI-assisted reasoning. Keep all secrets server-side. Never commit `.env`, service-role keys, database URLs, passcodes, or tokens.

4. Start the existing Express/Vite application:

   ```sh
   bun run dev
   ```

Useful verification commands:

```sh
bun run test
bun run lint
bun run typecheck:server
bun run build
```

CI uses Bun and the committed lockfile. The GitHub Actions result remains the authoritative evidence for the configured CI environment.

## Supabase synchronization boundary

The current server has a typed live-schema adapter in `server/supabaseBridge.ts` and `server/supabaseSync.ts`. Cloud synchronization is deliberately disabled in the current code until the additive bridge schema, identity mapping, authorization, and conflict semantics are reviewed and approved.

Do not apply the historical root-level SQL files wholesale to the live Supabase project. The live database already contains a substantial application registry, identity, lineage, capability, resource, and governance schema. See the live-schema mapping and migration-risk documents under `docs/` before proposing database changes.

## Owner bootstrap and trusted proxy security

For a runtime whose Original Owner has not yet claimed the account, first-run claiming is disabled unless the server has a strong one-time secret configured:

1. Generate a secret with `openssl rand -hex 32`.
2. Set it as `RECURSIVE_EARTH_OWNER_CLAIM_SECRET` in the server's private environment/hosting secrets. Do not commit it or place it in client-side variables.
3. Reload the application. The first-run Owner form will request the secret. It is compared server-side in constant time and is not stored in the database. After the one-time claim succeeds, normal sign-in uses the Owner password; the claim secret is no longer needed.
4. If Owner authority is already claimed, or `RECURSIVE_EARTH_OWNER_PASSCODE` is configured, this first-run secret is not required.

For deployments behind a reverse proxy, set `RECURSIVE_EARTH_TRUST_PROXY_HOPS` to the exact trusted proxy hop count (1–3). Leave it unset for direct connections. The server does not trust raw client-supplied `X-Forwarded-For` or `X-Forwarded-Proto` values; HTTPS cookie behavior follows Express's trusted-proxy resolution. Failed sign-in and Owner-claim attempts are sent through the configured anomaly rate limiter.

## Deployment and release status

The existing Netlify site is `recursive-earth-app`, but it is currently an unconfigured shell with no GitHub repository link, build settings, environment variables, or published deploy. The app is an Express server with local durable state; a static-only Vite deployment would omit its API, and ephemeral server storage must not be treated as durable. Netlify Server (Early Access) is a possible long-lived Express hosting path to evaluate, but it requires Node.js 24+ and a separately approved durable-storage/authority design. Do not infer that a public production release exists from the presence of a Netlify project or AI Studio workspace.

Use a review branch and pull request for changes. Keep draft prototypes unmerged and production integrations disabled until their dependencies, preservation checks, tests, and Owner approval gates are satisfied. Never deploy a prototype or change live database state as a shortcut to make a status indicator appear green.
