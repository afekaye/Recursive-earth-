# Proposed Live Supabase Owner-Authorization Hardening

Project: Recursive app (`nekhagvhliunivnqyeje`)  
Status: proposal only — **not applied**  
Scope: three existing public functions; no table or row changes.

## Live findings

The live database currently has:
- `public.is_recursive_earth_owner()` — `SECURITY DEFINER`, fixed empty search path, callable by `authenticated`.
- `public.is_recursive_network_owner(uuid)` — `SECURITY DEFINER`, fixed empty search path, callable by `authenticated`.
- `public.is_recursive_network_loan_owner(uuid)` — `SECURITY DEFINER`, fixed empty search path, callable by `authenticated`; delegates to the network-owner helper.
- `public.create_child_app(...)` already checks `identities.status = 'active'` in its authenticated owner/delegated-access checks.
- The two Owner helper functions do **not** currently require `identities.status = 'active'`. This can make Owner-only RLS checks continue to pass for an identity that has been disabled, even though child creation rejects that identity.
- `public.evaluate_love_generation(uuid)` is `SECURITY INVOKER` but has a mutable search path. Its table references are already schema-qualified.

## Proposed correction

Preserve the current function signatures, return types, `SECURITY DEFINER`/invoker modes, function OIDs, and existing grants. Only add the active-identity predicate and pin the invoker function's search path.

```sql
CREATE OR REPLACE FUNCTION public.is_recursive_earth_owner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.app_owners ao
        JOIN public.identities i
          ON i.id = ao.identity_id
        WHERE ao.app_id = 'a4252bc8-47ab-423b-b391-bd22c7c06c1c'::uuid
          AND ao.ownership_level = 'owner'
          AND i.external_auth_id = (SELECT auth.uid())
          AND i.status = 'active'
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_recursive_network_owner(p_network_root_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.app_owners ao
        JOIN public.identities i
          ON i.id = ao.identity_id
        WHERE ao.app_id = p_network_root_id
          AND ao.ownership_level = 'owner'
          AND i.external_auth_id = (SELECT auth.uid())
          AND i.status = 'active'
    );
$function$;

-- SECURITY INVOKER is retained. All relations are schema-qualified.
CREATE OR REPLACE FUNCTION public.evaluate_love_generation(p_love_id uuid)
RETURNS TABLE(
    love_id uuid,
    generation_depth integer,
    active_children integer,
    decision_score numeric,
    decision_message text
)
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
    v_love public.love_evaluations%ROWTYPE;
    v_profile public.autonomy_profiles%ROWTYPE;
    v_score numeric;
    v_risk_factor numeric;
    v_depth integer;
    v_children integer;
BEGIN
    SELECT *
    INTO v_love
    FROM public.love_evaluations
    WHERE id = p_love_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'LOVE evaluation not found';
    END IF;

    IF v_love.complexity_score IS NULL
       OR v_love.importance_score IS NULL
       OR v_love.opportunity_score IS NULL
       OR v_love.resource_score IS NULL
       OR v_love.risk_score IS NULL
       OR v_love.learning_potential_score IS NULL THEN
        RAISE EXCEPTION 'All six LOVE scores must be supplied first';
    END IF;

    SELECT *
    INTO v_profile
    FROM public.autonomy_profiles
    WHERE app_id = v_love.app_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Autonomy profile not found for this app';
    END IF;

    IF NOT v_profile.adaptive_generation_enabled THEN
        RAISE EXCEPTION 'Adaptive generation is disabled';
    END IF;

    v_score :=
        (v_love.complexity_score * 0.20) +
        (v_love.importance_score * 0.20) +
        (v_love.opportunity_score * 0.20) +
        (v_love.resource_score * 0.15) +
        (v_love.learning_potential_score * 0.25);

    v_risk_factor :=
        GREATEST(0.20, 1 - (v_love.risk_score / 125.0));

    v_depth := LEAST(
        COALESCE(v_profile.hard_max_generation_depth, 5),
        GREATEST(
            0,
            FLOOR(1 + (v_score / 100.0) * 4 * v_risk_factor)::integer
        )
    );

    v_children := LEAST(
        COALESCE(v_profile.hard_max_active_children, 10),
        GREATEST(
            0,
            CEIL(
                (v_score / 100.0) *
                COALESCE(v_profile.hard_max_active_children, 10) *
                v_risk_factor
            )::integer
        )
    );

    IF v_love.resource_score < 20 OR v_love.risk_score >= 90 THEN
        v_depth := 0;
        v_children := 0;
    END IF;

    UPDATE public.love_evaluations
    SET
        recommended_generation_depth = v_depth,
        recommended_active_children = v_children,
        evaluation_status = 'evaluated',
        updated_at = now(),
        evaluation_reasoning = jsonb_build_object(
            'decision_score', ROUND(v_score, 2),
            'risk_factor', ROUND(v_risk_factor, 2),
            'resource_score', v_love.resource_score,
            'risk_score', v_love.risk_score,
            'method', 'adaptive_generation_v1'
        )
    WHERE id = p_love_id;

    RETURN QUERY
    SELECT
        p_love_id,
        v_depth,
        v_children,
        ROUND(v_score, 2),
        'Adaptive recommendation calculated; safety ceilings applied'::text;
END;
$function$;
```

## Preconditions before production execution

1. Confirm that `identities.status = 'active'` is the intended single active-state criterion for all Owner and network-owner checks.
2. Confirm the canonical root Owner row and active identity mapping without changing either.
3. Verify the current `EXECUTE` ACLs before and after replacement; `CREATE OR REPLACE` should preserve existing grants, but assert this explicitly.
4. Test authenticated Owner, authenticated non-Owner, inactive Owner identity, active network Owner, inactive network Owner, and service-role calls.
5. Test every RLS policy that depends on these helpers, including `resource_loans`.
6. Verify `create_child_app` behavior remains unchanged for active Owner, inactive Owner, and delegated access.
7. Run the migration in a development clone first and retain a rollback script containing the exact original function definitions.
8. Obtain explicit Owner approval before applying to the connected production project.

## Other security settings

Leaked-password protection is currently disabled according to the Supabase security advisor. This is an Auth configuration change rather than SQL. Review the expected sign-up/password-reset behavior and explicitly approve it before enabling.

No live Supabase setting, function, grant, RLS policy, table, or row was changed while preparing this proposal.


## Expanded live review — 2026-12-04 09:11 UTC

The live function bodies and current relationship values were inspected read-only.

### Confirmed additional authorization gap in `create_child_app`

The function checks that a caller has a matching active identity in `app_owners`, but its owner branch does **not** constrain `app_owners.ownership_level = 'owner'`. The separate `app_access` branch intentionally recognizes an explicit `owner`/`admin` access level or a `create_descendants` capability.

Current live data contains three `app_owners` rows and all three currently have `ownership_level = 'owner'`; `app_access` currently has zero rows. Therefore, this is a **latent authorization defect**, not evidence of an existing non-owner exploiting the function. The function should distinguish true ownership from delegated capability so a future delegated `app_owners` row cannot silently acquire creation authority.

Required owner-branch predicate:

```sql
WHERE o.app_id = p_parent_app_id
  AND o.ownership_level = 'owner'
  AND i.external_auth_id = (SELECT auth.uid())
  AND i.status = 'active'
```

Keep the explicit `app_access` branch as a separately governed delegation path; do not equate `admin` or a capability grant with ownership.

### Active-identity consistency

The live `is_recursive_earth_owner()` and `is_recursive_network_owner(uuid)` helpers compare the verified Supabase Auth UUID to `identities.external_auth_id` and require `ownership_level = 'owner'`, but omit `identities.status = 'active'`. The `create_child_app` path already checks active identity status. This inconsistency can leave Owner-only RLS policies accepting a disabled identity.

Add `AND i.status = 'active'` to both helpers. The loan-owner helper delegates to the network-owner helper, so it inherits the correction. Preserve signatures, return types, empty search paths, SECURITY DEFINER mode and existing grants. All dependent RLS policies must be tested before production replacement.

### Live security advisor snapshot

- One mutable search-path warning: `evaluate_love_generation(uuid)` (currently SECURITY INVOKER). Pin its search path to the empty string; retain invoker rights and its schema-qualified table references.
- Four authenticated-executable SECURITY DEFINER functions: `create_child_app`, `is_recursive_earth_owner`, `is_recursive_network_owner`, `is_recursive_network_loan_owner`. Their exposure is intentional only if their authorization checks are sound; do not blanket-revoke them because the RLS policies depend on the Owner helpers.
- Leaked-password protection is disabled. This is an Auth configuration change requiring a separate behavior review and approval.
- Performance advisor reports 61 foreign keys without covering indexes. The FK columns were independently enumerated. Many affected tables are currently empty; the core live tables have only three app instances, three owner rows, three version rows, one identity, and three root-registry rows. Do not blindly add 61 indexes: prioritize actual query/delete paths, inspect existing index definitions and expected growth, then propose a staged index migration with `CREATE INDEX CONCURRENTLY` where supported.
- Health advisor returned no findings at this snapshot.

### Preservation and execution boundary

This review has not changed any live function, grant, policy, table, row, index, Auth setting, root record, or descendant. Production execution remains gated on an isolated development test, explicit backup/rollback verification, Owner sign-off, and a post-change RLS/function/ACL regression pass.


### Proposed `create_child_app` correction (preserve delegated access)

The following is the minimal authorization correction to the live function body. It retains the current signature, locking, canonical-root validation, autonomy ceilings, inserts, and separate explicit `app_access` delegation path. The only authorization change is requiring true owner-level status in the `app_owners` branch.

```sql
CREATE OR REPLACE FUNCTION public.create_child_app(
    p_parent_app_id uuid,
    p_name text,
    p_purpose text DEFAULT NULL::text,
    p_creation_method text DEFAULT 'autonomous'::text,
    p_specification jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_parent public.app_instances%ROWTYPE;
    v_profile public.autonomy_profiles%ROWTYPE;
    v_child_id uuid;
    v_child_count integer;
    v_child_depth integer;
BEGIN
    IF p_name IS NULL OR length(trim(p_name)) = 0 THEN
        RAISE EXCEPTION 'A child application name is required';
    END IF;

    SELECT *
    INTO v_parent
    FROM public.app_instances
    WHERE id = p_parent_app_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Parent application not found';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.recursive_earth_root_registry r
        WHERE r.root_id = COALESCE(v_parent.root_id, v_parent.id)
          AND r.record_role = 'canonical'
          AND r.canonical_root_id = r.root_id
    ) THEN
        RAISE EXCEPTION
            'This application does not belong to the canonical Recursive Earth root';
    END IF;

    IF v_parent.status <> 'active' THEN
        RAISE EXCEPTION 'Parent application is not active';
    END IF;

    SELECT *
    INTO v_profile
    FROM public.autonomy_profiles
    WHERE app_id = p_parent_app_id;

    IF NOT FOUND OR NOT v_profile.can_create_descendants THEN
        RAISE EXCEPTION
            'Parent does not have descendant creation permission';
    END IF;

    IF COALESCE(auth.role(), '') <> 'service_role'
       AND NOT EXISTS (
            SELECT 1
            FROM public.app_owners o
            JOIN public.identities i
              ON i.id = o.identity_id
            WHERE o.app_id = p_parent_app_id
              AND o.ownership_level = 'owner'
              AND i.external_auth_id = auth.uid()
              AND i.status = 'active'
       )
       AND NOT EXISTS (
            SELECT 1
            FROM public.app_access a
            JOIN public.identities i
              ON i.id = a.identity_id
            WHERE a.app_id = p_parent_app_id
              AND i.external_auth_id = auth.uid()
              AND i.status = 'active'
              AND a.status = 'active'
              AND (
                  a.access_level IN ('owner', 'admin')
                  OR a.permissions @>
                     '{"create_descendants": true}'::jsonb
              )
       )
    THEN
        RAISE EXCEPTION
            'You are not authorised to create descendants for this application';
    END IF;

    v_child_depth := v_parent.generation + 1;

    IF v_profile.max_generation_depth IS NOT NULL
       AND v_child_depth > v_profile.max_generation_depth
    THEN
        RAISE EXCEPTION 'Maximum generation depth reached';
    END IF;

    IF v_profile.hard_max_generation_depth IS NOT NULL
       AND v_child_depth > v_profile.hard_max_generation_depth
    THEN
        RAISE EXCEPTION 'Hard maximum generation depth reached';
    END IF;

    SELECT count(*)::integer
    INTO v_child_count
    FROM public.app_instances
    WHERE parent_id = p_parent_app_id
      AND status = 'active';

    IF v_profile.max_active_children IS NOT NULL
       AND v_child_count >= v_profile.max_active_children
    THEN
        RAISE EXCEPTION 'Maximum active children limit reached';
    END IF;

    IF v_profile.hard_max_active_children IS NOT NULL
       AND v_child_count >= v_profile.hard_max_active_children
    THEN
        RAISE EXCEPTION
            'Hard maximum active descendant limit reached';
    END IF;

    INSERT INTO public.app_instances (
        parent_id, root_id, name, generation, instance_type, purpose, status
    )
    VALUES (
        v_parent.id,
        COALESCE(v_parent.root_id, v_parent.id),
        trim(p_name),
        v_child_depth,
        'generated',
        p_purpose,
        'active'
    )
    RETURNING id INTO v_child_id;

    INSERT INTO public.autonomy_profiles (
        app_id, can_create_descendants, can_evolve_independently,
        can_create_prototypes, can_cooperate, max_generation_depth,
        max_active_children, autonomy_level, restrictions,
        adaptive_generation_enabled, hard_max_generation_depth,
        hard_max_active_children
    )
    VALUES (
        v_child_id, v_profile.can_create_descendants,
        v_profile.can_evolve_independently, v_profile.can_create_prototypes,
        v_profile.can_cooperate, v_profile.max_generation_depth,
        v_profile.max_active_children, v_profile.autonomy_level,
        v_profile.restrictions, v_profile.adaptive_generation_enabled,
        v_profile.hard_max_generation_depth, v_profile.hard_max_active_children
    );

    INSERT INTO public.generation_lineage (
        parent_app_id, child_app_id, generation, creation_method, differences
    )
    VALUES (
        v_parent.id, v_child_id, v_child_depth, p_creation_method,
        COALESCE(p_specification, '{}'::jsonb)
    );

    INSERT INTO public.descendant_creation_events (
        creator_app_id, descendant_app_id, generation, creation_reason,
        creation_specification, status
    )
    VALUES (
        v_parent.id, v_child_id, v_child_depth, p_purpose,
        COALESCE(p_specification, '{}'::jsonb), 'created'
    );

    INSERT INTO public.evolution_events (
        app_id, parent_app_id, generation, event_type, description
    )
    VALUES (
        v_child_id, v_parent.id, v_child_depth,
        'child_generation_created', 'New autonomous descendant created'
    );

    RETURN v_child_id;
END;
$function$;
```

Test the following identities before production application: active canonical Owner succeeds; inactive Owner fails; active non-owner without a delegated capability fails; active `app_access` delegate with explicit `create_descendants` succeeds within the same resource/generation ceilings; unrelated app owner fails; service-role behavior is unchanged. Also verify the three root-registry records and descendant counts remain unchanged.


## Live recheck — 4 December 2026, 10:23 UTC

Read-only revalidation against project nekhagvhliunivnqyeje confirms:
- 40 public tables; RLS enabled on all 40; no public table has RLS disabled.
- No public tables with the re_ prefix exist, so the eight re_* tables expected by the current Recursive Earth sync adapter are still absent.
- recursive_earth_root_registry still contains exactly three records: canonical root a4252bc8-47ab-423b-b391-bd22c7c06c1c and historical duplicates 85d5804d-64d8-456a-af45-faf925095bcf and 719a93a6-6468-4847-a143-68086c88169c. All three app_owners rows remain ownership_level='owner'; the single linked identity remains active; app_access has zero rows.
- Security advisors still report four authenticated-executable SECURITY DEFINER functions, one mutable search_path warning on evaluate_love_generation, and leaked-password protection disabled. The function bodies confirm create_child_app still omits ownership_level='owner' in its app_owners branch; both owner helper functions still omit identities.status='active'.
- Performance advisors still report 61 unindexed foreign keys and two unused indexes. Health advisors report no findings.
- No SQL, DDL, data, RLS, grant, Auth setting, or deployment changes were made. The proposed fixes remain documentation-only pending explicit approval.


## Live advisor refresh — 2026-12-04 11:36 UTC

A fresh Supabase issues check completed all three categories (security, performance, health). The current findings remain:

- Leaked-password protection disabled (warning).
- Four authenticated-executable `SECURITY DEFINER` functions: `create_child_app`, `is_recursive_earth_owner()`, `is_recursive_network_owner(uuid)`, and `is_recursive_network_loan_owner(uuid)`.
- Mutable search path on `evaluate_love_generation(uuid)`.
- 61 unindexed foreign keys and 2 unused indexes.
- No health findings.

Read-only inspection reconfirmed that the `create_child_app` owner branch does not test `app_owners.ownership_level = 'owner'`, while its separate `app_access` delegation branch has explicit access-level/capability checks. Current `app_owners` rows are all Owner-level, so the defect is latent. The two Owner helper functions still omit active-identity status; the loan-owner helper delegates to the network-owner helper.

No live SQL or Auth configuration was changed. These are still proposed corrections only; follow the preconditions and explicit approval gate above.
