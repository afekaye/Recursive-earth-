-- Recursive Earth Additive & Non-Destructive Schema + Row Level Security (RLS)
-- Safe to apply to an existing Supabase project: uses IF NOT EXISTS and preserves existing tables/data.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Ecosystem Users ("Loves") & Original Owner Profiles
CREATE TABLE IF NOT EXISTS public.re_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'steward', 'love', 'restricted', 'suspended')) DEFAULT 'love',
  clearance_tier INTEGER NOT NULL DEFAULT 1,
  permissions JSONB NOT NULL DEFAULT '{
    "can_create_descendant": true,
    "can_use_reverse_engineering": false,
    "can_run_quantum_sim": true,
    "can_connect_quantum_hardware": false,
    "can_export_protected": false,
    "can_share_external": false,
    "can_modify_sectors": false
  }'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Ecosystem Sectors
CREATE TABLE IF NOT EXISTS public.re_sectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'locked_owner_only', 'maintenance', 'archived')) DEFAULT 'active',
  access_policy TEXT NOT NULL CHECK (access_policy IN ('owner_only', 'authorized_loves', 'public_read')) DEFAULT 'authorized_loves',
  architecture_version TEXT NOT NULL DEFAULT '1.0.0',
  allowed_user_ids UUID[] NOT NULL DEFAULT '{}',
  governance_notes TEXT NOT NULL DEFAULT '',
  updated_by UUID REFERENCES public.re_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Independent Descendant Applications
CREATE TABLE IF NOT EXISTS public.re_descendants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  owner_id UUID NOT NULL REFERENCES public.re_profiles(id),
  sector_id UUID REFERENCES public.re_sectors(id),
  parent_descendant_id UUID REFERENCES public.re_descendants(id),
  lineage_path TEXT[] NOT NULL DEFAULT '{}',
  generation_number INTEGER NOT NULL CHECK (generation_number >= 1) DEFAULT 1,
  version TEXT NOT NULL DEFAULT '1.0.0',
  version_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  access_policy TEXT NOT NULL CHECK (access_policy IN ('owner_only', 'authorized_loves', 'sector_scoped')) DEFAULT 'owner_only',
  permissions JSONB NOT NULL DEFAULT '{
    "allow_fork": false,
    "allow_export": false,
    "allow_reverse_engineering": false,
    "allow_commercialization": false,
    "allow_external_share": false
  }'::jsonb,
  protected_resources TEXT[] NOT NULL DEFAULT '{}',
  export_locked BOOLEAN NOT NULL DEFAULT true,
  blueprint_spec JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Reverse Engineering Department Cases (Authorized Only)
CREATE TABLE IF NOT EXISTS public.re_reverse_engineering_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  analysis_type TEXT NOT NULL CHECK (analysis_type IN ('architecture', 'code', 'screenshot', 'concept', 'prototyping', 'comparative')),
  authorization_scope TEXT NOT NULL CHECK (authorization_scope IN ('self_owned', 'licensed_partner', 'open_source_audited', 'owner_authorized_internal')),
  authorization_reference TEXT NOT NULL,
  owner_verified BOOLEAN NOT NULL DEFAULT false,
  created_by UUID NOT NULL REFERENCES public.re_profiles(id),
  target_descendant_id UUID REFERENCES public.re_descendants(id),
  input_summary TEXT NOT NULL,
  decomposition_report JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('authorized', 'completed', 'blocked')) DEFAULT 'authorized',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Quantum Computation & Problem Solving Records
CREATE TABLE IF NOT EXISTS public.re_quantum_experiments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  paradigm TEXT NOT NULL CHECK (paradigm IN ('classical', 'quantum_simulation', 'hybrid', 'quantum_hardware')),
  hardware_verified BOOLEAN NOT NULL DEFAULT false,
  qubit_count INTEGER NOT NULL DEFAULT 2,
  shots INTEGER NOT NULL DEFAULT 1024,
  seed INTEGER NOT NULL DEFAULT 42,
  error_mitigation TEXT NOT NULL DEFAULT 'none',
  circuit_spec JSONB NOT NULL DEFAULT '{}'::jsonb,
  qiskit_code TEXT NOT NULL DEFAULT '',
  result_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  reproducibility_hash TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES public.re_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. AFEKAYE Owner-Exclusive Sessions
CREATE TABLE IF NOT EXISTS public.re_afekaye_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES public.re_profiles(id),
  query TEXT NOT NULL,
  sector_focus TEXT NOT NULL DEFAULT 'all',
  structured_analysis JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Global Platform Governance Policies (Singleton row)
CREATE TABLE IF NOT EXISTS public.re_platform_policies (
  id TEXT PRIMARY KEY DEFAULT 'global',
  allow_new_descendants BOOLEAN NOT NULL DEFAULT true,
  allow_external_integrations BOOLEAN NOT NULL DEFAULT false,
  allow_commercialization BOOLEAN NOT NULL DEFAULT false,
  allow_protected_exports BOOLEAN NOT NULL DEFAULT false,
  allow_cross_user_sharing BOOLEAN NOT NULL DEFAULT false,
  allow_quantum_hardware_connectors BOOLEAN NOT NULL DEFAULT false,
  require_owner_approval_for_re BOOLEAN NOT NULL DEFAULT true,
  architecture_release_channel TEXT NOT NULL DEFAULT '1.4.0-verified',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. Immutable Security & Governance Audit Logs
CREATE TABLE IF NOT EXISTS public.re_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.re_profiles(id),
  actor_email TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')) DEFAULT 'info',
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'recorded')) DEFAULT 'recorded',
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Helper: Verify Original Owner in RLS
CREATE OR REPLACE FUNCTION public.re_is_owner()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.re_profiles AS profile
    WHERE profile.auth_user_id = (SELECT auth.uid())
      AND profile.role = 'owner'
  );
$$;

-- The helper is used by authenticated RLS policies. Do not expose it to anon/PUBLIC.
REVOKE ALL ON FUNCTION public.re_is_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.re_is_owner() TO authenticated, service_role;

-- Enable Row Level Security on all Recursive Earth tables
ALTER TABLE public.re_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_sectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_descendants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_reverse_engineering_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_quantum_experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_afekaye_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_platform_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_audit_logs ENABLE ROW LEVEL SECURITY;

-- Policies: Profiles
DROP POLICY IF EXISTS re_profiles_owner_all ON public.re_profiles;
CREATE POLICY re_profiles_owner_all ON public.re_profiles
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_profiles_self_read ON public.re_profiles;
CREATE POLICY re_profiles_self_read ON public.re_profiles
  FOR SELECT USING (auth_user_id = auth.uid());

-- Policies: Sectors
DROP POLICY IF EXISTS re_sectors_owner_all ON public.re_sectors;
CREATE POLICY re_sectors_owner_all ON public.re_sectors
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_sectors_authorized_read ON public.re_sectors;
CREATE POLICY re_sectors_authorized_read ON public.re_sectors
  FOR SELECT USING (
    status != 'archived'
    AND (
      access_policy = 'public_read'
      OR (access_policy = 'authorized_loves' AND EXISTS (
        SELECT 1 FROM public.re_profiles p
        WHERE p.auth_user_id = auth.uid()
          AND p.role IN ('owner', 'steward', 'love')
          AND (cardinality(allowed_user_ids) = 0 OR p.id = ANY(allowed_user_ids))
      ))
    )
  );

-- Policies: Descendants
DROP POLICY IF EXISTS re_descendants_owner_all ON public.re_descendants;
CREATE POLICY re_descendants_owner_all ON public.re_descendants
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_descendants_love_read ON public.re_descendants;
CREATE POLICY re_descendants_love_read ON public.re_descendants
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.re_profiles p
      WHERE p.auth_user_id = auth.uid()
        AND p.role IN ('owner', 'steward', 'love')
        AND (
          owner_id = p.id
          OR access_policy IN ('authorized_loves', 'sector_scoped')
        )
    )
  );

-- Policies: Reverse Engineering
DROP POLICY IF EXISTS re_re_cases_owner_all ON public.re_reverse_engineering_cases;
CREATE POLICY re_re_cases_owner_all ON public.re_reverse_engineering_cases
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_re_cases_self_authorized ON public.re_reverse_engineering_cases;
CREATE POLICY re_re_cases_self_authorized ON public.re_reverse_engineering_cases
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.re_profiles p
      WHERE p.auth_user_id = auth.uid()
        AND p.id = created_by
        AND (p.permissions->>'can_use_reverse_engineering')::boolean = true
    )
  );

-- Policies: Quantum Experiments
DROP POLICY IF EXISTS re_quantum_owner_all ON public.re_quantum_experiments;
CREATE POLICY re_quantum_owner_all ON public.re_quantum_experiments
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_quantum_self_read ON public.re_quantum_experiments;
CREATE POLICY re_quantum_self_read ON public.re_quantum_experiments
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.re_profiles p
      WHERE p.auth_user_id = auth.uid() AND p.id = created_by
    )
  );

-- Policies: AFEKAYE (Strictly Owner-Exclusive)
DROP POLICY IF EXISTS re_afekaye_owner_only ON public.re_afekaye_sessions;
CREATE POLICY re_afekaye_owner_only ON public.re_afekaye_sessions
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

-- Policies: Platform Policies (Owner modifies, authenticated reads)
DROP POLICY IF EXISTS re_policies_owner_write ON public.re_platform_policies;
CREATE POLICY re_policies_owner_write ON public.re_platform_policies
  FOR ALL TO authenticated USING (public.re_is_owner()) WITH CHECK (public.re_is_owner());

DROP POLICY IF EXISTS re_policies_auth_read ON public.re_platform_policies;
CREATE POLICY re_policies_auth_read ON public.re_platform_policies
  FOR SELECT USING (auth.uid() IS NOT NULL);

-- Policies: Audit Logs (Owner reads all, service role writes)
DROP POLICY IF EXISTS re_audit_owner_read ON public.re_audit_logs;
CREATE POLICY re_audit_owner_read ON public.re_audit_logs
  FOR SELECT TO authenticated USING (public.re_is_owner());
