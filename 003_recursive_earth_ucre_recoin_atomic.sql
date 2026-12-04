-- Additive Master Ecosystem Extensions (UCRE, Wallets/RECOIN, Value Registry, Atomic Earth, Digital Twins)
-- Safe, non-destructive migration; preserves all existing tables and data.

CREATE TABLE IF NOT EXISTS public.re_ucre_records (
  id UUID PRIMARY KEY,
  creation_id TEXT NOT NULL,
  creation_title TEXT NOT NULL,
  creation_type TEXT NOT NULL,
  domain_classification TEXT NOT NULL CHECK (domain_classification IN ('digital', 'physical', 'hybrid')),
  purpose TEXT NOT NULL,
  structure JSONB NOT NULL DEFAULT '{}'::jsonb,
  creator_id TEXT NOT NULL,
  lineage_path JSONB NOT NULL DEFAULT '[]'::jsonb,
  version TEXT NOT NULL,
  lifecycle_stage TEXT NOT NULL,
  provenance_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.re_wallets (
  id UUID PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'descendant', 'intelligence', 'treasury', 'reserve')),
  owner_id TEXT NOT NULL,
  owner_label TEXT NOT NULL,
  balance NUMERIC NOT NULL DEFAULT 0,
  generosity_balance NUMERIC NOT NULL DEFAULT 0,
  earned_balance NUMERIC NOT NULL DEFAULT 0,
  login_rewards_balance NUMERIC NOT NULL DEFAULT 0,
  intelligence_balance NUMERIC NOT NULL DEFAULT 0,
  frozen BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.re_value_registry (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  asset_kind TEXT NOT NULL,
  ucre_id UUID NULL,
  valuation_units NUMERIC NOT NULL DEFAULT 0,
  valuation_method TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  attribution TEXT NOT NULL,
  provenance_hash TEXT NOT NULL,
  owner_approved BOOLEAN NOT NULL DEFAULT FALSE,
  external_market_claim BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.re_atomic_projects (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  scale_level TEXT NOT NULL CHECK (scale_level IN ('atomic', 'human', 'planetary')),
  epistemic_status TEXT NOT NULL,
  lifecycle_stage TEXT NOT NULL,
  physical_capability_status TEXT NOT NULL,
  ucre_id UUID NOT NULL,
  materials_spec JSONB NOT NULL DEFAULT '[]'::jsonb,
  safety_constraints JSONB NOT NULL DEFAULT '[]'::jsonb,
  machine_design JSONB NOT NULL DEFAULT '{}'::jsonb,
  owner_validated BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.re_digital_twins (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL,
  twin_name TEXT NOT NULL,
  data_source TEXT NOT NULL,
  physical_hardware_connected BOOLEAN NOT NULL DEFAULT FALSE,
  operating_state TEXT NOT NULL,
  telemetry_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  provenance_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.re_ucre_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_value_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_atomic_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.re_digital_twins ENABLE ROW LEVEL SECURITY;

-- All user-facing policies resolve the Supabase Auth UUID through the
-- canonical re_profiles.auth_user_id mapping. re_profiles.id remains the
-- ecosystem's internal identity and must never be compared directly to auth.uid().
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='re_ucre_records' AND policyname='re_ucre_owner_read') THEN
    CREATE POLICY re_ucre_owner_read ON public.re_ucre_records
      FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.re_profiles AS profile
          WHERE profile.auth_user_id = (SELECT auth.uid())
            AND profile.role IN ('owner', 'steward', 'love')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='re_wallets' AND policyname='re_wallets_self_or_owner') THEN
    CREATE POLICY re_wallets_self_or_owner ON public.re_wallets
      FOR SELECT TO authenticated
      USING (
        public.re_is_owner()
        OR (
          owner_type = 'user'
          AND EXISTS (
            SELECT 1 FROM public.re_profiles AS profile
            WHERE profile.auth_user_id = (SELECT auth.uid())
              AND profile.id::text = re_wallets.owner_id
              AND profile.role IN ('owner', 'steward', 'love')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='re_value_registry' AND policyname='re_value_auth_read') THEN
    CREATE POLICY re_value_auth_read ON public.re_value_registry
      FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.re_profiles AS profile
          WHERE profile.auth_user_id = (SELECT auth.uid())
            AND profile.role IN ('owner', 'steward', 'love')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='re_atomic_projects' AND policyname='re_atomic_auth_read') THEN
    CREATE POLICY re_atomic_auth_read ON public.re_atomic_projects
      FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.re_profiles AS profile
          WHERE profile.auth_user_id = (SELECT auth.uid())
            AND profile.role IN ('owner', 'steward', 'love')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='re_digital_twins' AND policyname='re_twins_auth_read') THEN
    CREATE POLICY re_twins_auth_read ON public.re_digital_twins
      FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.re_profiles AS profile
          WHERE profile.auth_user_id = (SELECT auth.uid())
            AND profile.role IN ('owner', 'steward', 'love')
        )
      );
  END IF;
END $$;
