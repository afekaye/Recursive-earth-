-- Recursive Earth Additive Ecosystem Extensions (Non-Destructive)
-- Preserves all existing tables, schemas, and rows in 001_recursive_earth_rls.sql

CREATE TABLE IF NOT EXISTS public.re_creation_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text UNIQUE NOT NULL,
  creation_type text NOT NULL,
  title text NOT NULL,
  creator_id text NOT NULL,
  creator_type text NOT NULL,
  ecosystem_face text NOT NULL DEFAULT 'positive',
  sector_code text NOT NULL,
  provenance_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  lifecycle_state text NOT NULL DEFAULT 'operational',
  security_state text NOT NULL DEFAULT 'contained',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_game_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  genre text NOT NULL,
  description text NOT NULL,
  ecosystem_face text NOT NULL DEFAULT 'positive',
  creator_id text NOT NULL,
  version text NOT NULL DEFAULT '1.0.0',
  access_policy text NOT NULL DEFAULT 'authorized_loves',
  status text NOT NULL DEFAULT 'active',
  plays_count integer NOT NULL DEFAULT 0,
  high_score integer NOT NULL DEFAULT 0,
  rules_manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_will_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  user_email text NOT NULL,
  query text NOT NULL,
  context_scope text NOT NULL,
  response_summary text NOT NULL,
  guidance_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  safety_boundaries_applied jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_social_communities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL,
  visibility text NOT NULL DEFAULT 'internal_loves',
  ecosystem_face text NOT NULL DEFAULT 'positive',
  external_bridge_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_sponsorship_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sponsor_name text NOT NULL,
  category text NOT NULL,
  target_scope text NOT NULL,
  requested_support text NOT NULL,
  fit_score integer NOT NULL DEFAULT 80,
  status text NOT NULL DEFAULT 'draft',
  created_by text NOT NULL,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_os_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  architecture_kind text NOT NULL,
  os_family text NOT NULL,
  sandbox_mode text NOT NULL DEFAULT 'strict_isolated',
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'owner_review_required',
  owner_approved boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  last_verified_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.re_recoin_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id text NOT NULL,
  recipient_email text NOT NULL,
  amount numeric NOT NULL DEFAULT 0,
  reason text NOT NULL,
  verified_source_type text NOT NULL,
  verified_source_id text NOT NULL,
  status text NOT NULL DEFAULT 'awarded',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.re_creation_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_game_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_will_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_social_communities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_sponsorship_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_os_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_recoin_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owner full creation registry" ON public.re_creation_registry;
CREATE POLICY "Owner full creation registry" ON public.re_creation_registry
  FOR ALL TO authenticated USING (public.re_is_owner());

DROP POLICY IF EXISTS "Read authorized game modules" ON public.re_game_modules;
CREATE POLICY "Read authorized game modules" ON public.re_game_modules
  FOR SELECT TO authenticated USING (
    public.re_is_owner()
    OR (
      access_policy <> 'owner_only'
      AND EXISTS (
        SELECT 1 FROM public.re_profiles AS profile
        WHERE profile.auth_user_id = (SELECT auth.uid())
          AND profile.role IN ('owner', 'steward', 'love')
      )
    )
  );

DROP POLICY IF EXISTS "Read own will sessions" ON public.re_will_sessions;
CREATE POLICY "Read own will sessions" ON public.re_will_sessions
  FOR SELECT TO authenticated USING (
    public.re_is_owner()
    OR EXISTS (
      SELECT 1 FROM public.re_profiles AS profile
      WHERE profile.auth_user_id = (SELECT auth.uid())
        AND profile.id::text = re_will_sessions.user_id
        AND profile.role IN ('owner', 'steward', 'love')
    )
  );

DROP POLICY IF EXISTS "Read authorized social communities" ON public.re_social_communities;
CREATE POLICY "Read authorized social communities" ON public.re_social_communities
  FOR SELECT TO authenticated USING (
    public.re_is_owner()
    OR (
      visibility <> 'owner_only'
      AND EXISTS (
        SELECT 1 FROM public.re_profiles AS profile
        WHERE profile.auth_user_id = (SELECT auth.uid())
          AND profile.role IN ('owner', 'steward', 'love')
      )
    )
  );

DROP POLICY IF EXISTS "Owner sponsorship access" ON public.re_sponsorship_records;
CREATE POLICY "Owner sponsorship access" ON public.re_sponsorship_records
  FOR ALL TO authenticated USING (public.re_is_owner());

DROP POLICY IF EXISTS "Read authorized OS profiles" ON public.re_os_profiles;
CREATE POLICY "Read authorized OS profiles" ON public.re_os_profiles
  FOR SELECT TO authenticated USING (
    public.re_is_owner()
    OR (
      status = 'authorized'
      AND EXISTS (
        SELECT 1 FROM public.re_profiles AS profile
        WHERE profile.auth_user_id = (SELECT auth.uid())
          AND profile.role IN ('owner', 'steward', 'love')
      )
    )
  );

DROP POLICY IF EXISTS "Read own RECOIN ledger" ON public.re_recoin_ledger;
CREATE POLICY "Read own RECOIN ledger" ON public.re_recoin_ledger
  FOR SELECT TO authenticated USING (
    public.re_is_owner()
    OR EXISTS (
      SELECT 1 FROM public.re_profiles AS profile
      WHERE profile.auth_user_id = (SELECT auth.uid())
        AND profile.id::text = re_recoin_ledger.recipient_id
        AND profile.role IN ('owner', 'steward', 'love')
    )
  );
