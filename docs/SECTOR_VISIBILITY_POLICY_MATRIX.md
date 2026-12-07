# Recursive Earth — Negative, Social, UCRE and Sponsorship Visibility Matrix

**Cycle:** 70  
**Baseline:** main at b26e12c1ec15377759ac540bac60be9c15c77473  
**Status:** Read-only visibility-policy audit; no access controls changed.

## 1. Consumer and policy matrix

| Resource | API route | Store-level filtering | Finding |
|---|---|---|---|
| Negative challenges | GET /api/negative/challenges | listNegativeChallenges() returns full first 60; no actor parameter | RE-076 remains open: hidden weaknesses/contradictions exposed to any authenticated user; Owner policy clarification needed |
| Social communities | GET /api/social/overview | listSocialCommunities(user) filters restricted/suspended, owner_only, stewards_and_owner, archived | Role-aware visibility observed |
| Social messages | GET /api/social/overview | listSocialMessages() first builds allowed community set; hides moderated messages from non-Owner | Community and moderation filtering observed |
| UCRE records | GET /api/ucre | listUcreRecords(actor) returns none to restricted/suspended; Owner sees all; non-Owner sees own, authorized descendant-linked and non-descendant creation types | Explicit actor-aware filtering observed; broad non-descendant visibility should remain an Owner-approved data classification |
| Sponsorship overview | GET /api/sponsorship/overview | Route checks restricted/suspended and requires Owner or can_manage_sponsorship=true before returning snapshot | Explicit permission gate observed |
| Sponsorship request creation | POST /api/sponsorship/requests | Store checks role, can_manage_sponsorship, Owner policy and sunset rule | Explicit server-side creation gate observed |

## 2. Evidence

- `server.ts`, blob `3342b3c8422bfbcc060c236d071ca68e5b3f853b`: Negative route around line 2730; Social route around 2513; UCRE route around 2665; sponsorship overview around 2579.
- `server/store.ts`, blob `030aee399229c5a0a5975eac80343fec101173f3`: listNegativeChallenges around 7717; listSocialCommunities/listSocialMessages around 6740–6753; listUcreRecords around 7620; getSponsorshipSnapshot around 6873; createSponsorshipRequest around 6946.
- `src/types/recursiveEarth.ts`, blob `63d8080a99b1c85dc54f77008f1e11fa5ac2f216`: NegativeChallengeRecord includes hidden_weaknesses and contradictions; SponsorshipRecord includes sponsor_name, target_scope, requested_support and notes.

## 3. RE-076 refinement and next steps

The targeted comparison confirms that Social, UCRE and Sponsorship implement actor/role/permission checks in the inspected routes/store methods, while Negative challenge listing does not. This narrows the immediate concern to the Negative challenge read path; no general claim of authorization failure across these sectors is supported.

**Solution remains:** define an Owner-approved audience/field matrix for Negative challenge details; pass actor to store query; return full or redacted DTO based on server-side policy; test restricted, Love, Steward and Owner roles.

**Alternative:** if full visibility to all authenticated users is intentional, record that policy and add explicit tests proving the intended audience.

**Exact next action:** Owner confirms the visibility policy for hidden_weaknesses and contradictions. No source change until clarified.

## 4. Verification and preservation

Static source inspection only. No runtime HTTP requests or role impersonation tests were run. No source code, permissions, user data, database, backups, financial state, canonical roots or protected descendants changed.

**Cycle acceptance:** distinct cross-sector visibility matrix verifies positive role-aware controls for Social/UCRE/Sponsorship and narrows RE-076 to one endpoint. No issue is marked fixed.

**Next cycle:** Cycle 71 — inspect the AFEKAYE/WILL access and standby-related API surfaces, verify Owner/user boundaries, and identify safe standby scheduling constraints without enabling background execution.
