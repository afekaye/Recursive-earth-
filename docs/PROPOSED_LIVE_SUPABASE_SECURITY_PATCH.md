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
