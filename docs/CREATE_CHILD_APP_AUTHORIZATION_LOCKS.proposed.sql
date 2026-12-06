-- PROPOSAL ONLY: reviewed replacement for the live create_child_app function.
-- Do not apply to the hosted project until the complete disposable integration
-- suite and controlled multi-connection tests pass and the Owner approves.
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
SET search_path TO ''
AS $function$
DECLARE
    v_parent public.app_instances%ROWTYPE;
    v_profile public.autonomy_profiles%ROWTYPE;
    v_child_id uuid;
    v_child_count integer;
    v_child_depth integer;
    v_is_owner boolean := false;
    v_has_delegated_access boolean := false;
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

    -- Serialize authorization against grant revocation and identity
    -- deactivation. FOR SHARE is held until this transaction ends.
    IF COALESCE((auth.jwt() ->> 'role'), '') <> 'service_role' THEN
        PERFORM 1
        FROM public.app_owners o
        JOIN public.identities i ON i.id = o.identity_id
        WHERE o.app_id = p_parent_app_id
          AND o.ownership_level = 'owner'
          AND i.external_auth_id = auth.uid()
          AND i.status = 'active'
        FOR SHARE OF o, i;
        v_is_owner := FOUND;

        IF NOT v_is_owner THEN
            PERFORM 1
            FROM public.app_access a
            JOIN public.identities i ON i.id = a.identity_id
            WHERE a.app_id = p_parent_app_id
              AND i.external_auth_id = auth.uid()
              AND i.status = 'active'
              AND a.status = 'active'
              AND (
                  a.access_level IN ('owner', 'admin')
                  OR a.permissions @>
                     '{"create_descendants": true}'::jsonb
              )
              AND (
                  a.expires_at IS NULL
                  OR a.expires_at > statement_timestamp()
              )
            FOR SHARE OF a, i;
            v_has_delegated_access := FOUND;
        END IF;

        IF NOT (v_is_owner OR v_has_delegated_access) THEN
            RAISE EXCEPTION
                'You are not authorised to create descendants for this application';
        END IF;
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
        app_id,
        can_create_descendants,
        can_evolve_independently,
        can_create_prototypes,
        can_cooperate,
        max_generation_depth,
        max_active_children,
        autonomy_level,
        restrictions,
        adaptive_generation_enabled,
        hard_max_generation_depth,
        hard_max_active_children
    )
    VALUES (
        v_child_id,
        v_profile.can_create_descendants,
        v_profile.can_evolve_independently,
        v_profile.can_create_prototypes,
        v_profile.can_cooperate,
        v_profile.max_generation_depth,
        v_profile.max_active_children,
        v_profile.autonomy_level,
        v_profile.restrictions,
        v_profile.adaptive_generation_enabled,
        v_profile.hard_max_generation_depth,
        v_profile.hard_max_active_children
    );

    INSERT INTO public.generation_lineage (
        parent_app_id, child_app_id, generation, creation_method, differences
    )
    VALUES (
        v_parent.id,
        v_child_id,
        v_child_depth,
        p_creation_method,
        COALESCE(p_specification, '{}'::jsonb)
    );

    INSERT INTO public.descendant_creation_events (
        creator_app_id,
        descendant_app_id,
        generation,
        creation_reason,
        creation_specification,
        status
    )
    VALUES (
        v_parent.id,
        v_child_id,
        v_child_depth,
        p_purpose,
        COALESCE(p_specification, '{}'::jsonb),
        'created'
    );

    INSERT INTO public.evolution_events (
        app_id, parent_app_id, generation, event_type, description
    )
    VALUES (
        v_child_id,
        v_parent.id,
        v_child_depth,
        'child_generation_created',
        'New autonomous descendant created'
    );

    RETURN v_child_id;
END;
$function$;

-- Preserve the currently verified function grants. Do not alter ACLs here.
