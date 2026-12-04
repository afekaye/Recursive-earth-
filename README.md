<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/1761c73c-83ae-4c41-a14a-bd651035ef07

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`


## Owner bootstrap and trusted proxy security

For a runtime whose Original Owner has not yet claimed the account, first-run claiming is disabled unless the server has a strong one-time secret configured:

1. Generate a secret with `openssl rand -hex 32`.
2. Set it as `RECURSIVE_EARTH_OWNER_CLAIM_SECRET` in the server's private environment/hosting secrets. Do not commit it or place it in client-side variables.
3. Reload the application. The first-run Owner form will request the secret. It is compared server-side in constant time and is not stored in the database. After the one-time claim succeeds, normal sign-in uses the Owner password; the claim secret is no longer needed.
4. If Owner authority is already claimed, or `RECURSIVE_EARTH_OWNER_PASSCODE` is configured, this first-run secret is not required.

For deployments behind a reverse proxy, set `RECURSIVE_EARTH_TRUST_PROXY_HOPS` to the exact trusted proxy hop count (1–3). Leave it unset for direct connections. The server does not trust raw client-supplied `X-Forwarded-For` or `X-Forwarded-Proto` values; HTTPS cookie behavior follows Express's trusted-proxy resolution. Failed sign-in and Owner-claim attempts are sent through the configured anomaly rate limiter.
