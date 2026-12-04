import { getSupabaseAdmin, isSupabaseConfigured } from './security.ts';
import type {
  AfekayeSession,
  AuditLogEntry,
  DescendantApp,
  EcosystemSector,
  EcosystemUser,
  PlatformPolicies,
  QuantumExperimentRecord,
  ReverseEngineeringCase,
} from '../src/types/recursiveEarth.ts';

export interface SupabaseStatusReport {
  configured: boolean;
  connected: boolean;
  tablesReady: boolean;
  missingTables: string[];
  verificationErrors: string[];
  lastSyncAt: string | null;
  lastError: string | null;
}

const REQUIRED_TABLES = [
  're_profiles',
  're_sectors',
  're_descendants',
  're_reverse_engineering_cases',
  're_quantum_experiments',
  're_afekaye_sessions',
  're_platform_policies',
  're_audit_logs',
] as const;

let lastSyncAt: string | null = null;
let lastError: string | null = null;
let schemaReady = false;

export async function probeSupabaseStatus(): Promise<SupabaseStatusReport> {
  schemaReady = false;
  const configured = isSupabaseConfigured();
  if (!configured) {
    return {
      configured: false,
      connected: false,
      tablesReady: false,
      missingTables: [],
      verificationErrors: ['Supabase is not configured; required-table presence cannot be checked.'],
      lastSyncAt,
      lastError: 'Supabase is not configured; required-table presence cannot be checked.',
    };
  }

  const sb = getSupabaseAdmin();
  if (!sb) {
    return {
      configured: true,
      connected: false,
      tablesReady: false,
      missingTables: [],
      verificationErrors: ['Supabase admin client could not be initialized.'],
      lastSyncAt,
      lastError: 'Supabase admin client could not be initialized.',
    };
  }

  const missingTables: string[] = [];
  const verificationErrors: string[] = [];
  let connected = true;

  for (const table of REQUIRED_TABLES) {
    const { error } = await sb.from(table).select('id').limit(1);
    if (!error) continue;

    const code = String((error as { code?: string }).code || '');
    const message = error.message.toLowerCase();

    // Only classify explicit missing-relation/PostgREST schema-cache errors as
    // missing tables. Permission, column, and other API errors are verification
    // failures; they must not be hidden as schema omissions.
    const isMissingTable =
      code === '42P01' ||
      code === 'PGRST205' ||
      (message.includes('could not find the table') && message.includes('schema cache'));

    if (isMissingTable) {
      missingTables.push(table);
    } else {
      verificationErrors.push(`${table}: ${error.message}`);
    }

    // Connectivity failures are distinct from a reachable database returning
    // a permission or schema-contract error.
    const isConnectivityError =
      message.includes('fetch') ||
      message.includes('network') ||
      message.includes('enotfound') ||
      message.includes('timeout') ||
      message.includes('connection refused');

    if (isConnectivityError) {
      connected = false;
      lastError = error.message;
      break;
    }

    lastError = error.message;
  }

  const tablesReady =
    connected && missingTables.length === 0 && verificationErrors.length === 0;
  schemaReady = tablesReady;

  if (tablesReady) lastError = null;

  return {
    configured: true,
    connected,
    tablesReady,
    missingTables,
    verificationErrors,
    lastSyncAt,
    lastError: verificationErrors.length > 0
      ? verificationErrors.join('; ')
      : missingTables.length > 0
        ? `Missing required tables: ${missingTables.join(', ')}`
        : lastError,
  };
}

export async function verifySupabaseAccessToken(
  token: string
): Promise<{ authUserId: string; email: string } | null> {
  const sb = getSupabaseAdmin();
  if (!sb) return null;
  try {
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user?.email) return null;
    return {
      authUserId: data.user.id,
      email: data.user.email.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export async function syncProfileToSupabase(
  user: EcosystemUser,
  ignoreDuplicates = false,
  verifiedAuthUserId?: string
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: user.id,
    email: user.email,
    display_name: user.display_name,
    role: user.role,
    clearance_tier: user.clearance_tier,
    permissions: user.permissions,
    ...(verifiedAuthUserId ? { auth_user_id: verifiedAuthUserId } : {}),
    created_at: user.created_at,
    updated_at: user.updated_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_profiles').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_profiles').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncPoliciesToSupabase(
  policies: PlatformPolicies,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: 'global',
    allow_new_descendants: policies.allow_new_descendants,
    allow_external_integrations: policies.allow_external_integrations,
    allow_commercialization: policies.allow_commercialization,
    allow_protected_exports: policies.allow_protected_exports,
    allow_cross_user_sharing: policies.allow_cross_user_sharing,
    allow_quantum_hardware_connectors: policies.allow_quantum_hardware_connectors,
    require_owner_approval_for_re: policies.require_owner_approval_for_re,
    architecture_release_channel: policies.architecture_release_channel,
    updated_at: policies.updated_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_platform_policies').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_platform_policies').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncSectorToSupabase(
  sector: EcosystemSector,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: sector.id,
    code: sector.code,
    name: sector.name,
    description: sector.description,
    status: sector.status,
    access_policy: sector.access_policy,
    architecture_version: sector.architecture_version,
    allowed_user_ids: sector.allowed_user_ids,
    governance_notes: sector.governance_notes,
    updated_at: sector.updated_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_sectors').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_sectors').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncDescendantToSupabase(
  desc: DescendantApp,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: desc.id,
    slug: desc.slug,
    name: desc.name,
    purpose: desc.purpose,
    owner_id: desc.owner_id,
    sector_id: desc.sector_id,
    parent_descendant_id: desc.parent_descendant_id,
    lineage_path: desc.lineage_path,
    generation_number: desc.generation_number,
    version: desc.version,
    version_history: desc.version_history,
    access_policy: desc.access_policy,
    permissions: desc.permissions,
    protected_resources: desc.protected_resources,
    export_locked: desc.export_locked,
    blueprint_spec: desc.blueprint_spec,
    created_at: desc.created_at,
    updated_at: desc.updated_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_descendants').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_descendants').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncReCaseToSupabase(
  reCase: ReverseEngineeringCase,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: reCase.id,
    title: reCase.title,
    analysis_type: reCase.analysis_type,
    authorization_scope: reCase.authorization_scope,
    authorization_reference: reCase.authorization_reference,
    owner_verified: reCase.owner_verified,
    created_by: reCase.created_by,
    target_descendant_id: reCase.target_descendant_id,
    input_summary: reCase.input_summary,
    decomposition_report: reCase.decomposition_report,
    status: reCase.status,
    created_at: reCase.created_at,
  };
  const { error } = ignoreDuplicates
    ? await sb
        .from('re_reverse_engineering_cases')
        .upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_reverse_engineering_cases').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncQuantumExperimentToSupabase(
  exp: QuantumExperimentRecord,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: exp.id,
    title: exp.title,
    paradigm: exp.paradigm,
    hardware_verified: exp.hardware_verified,
    qubit_count: exp.qubit_count,
    shots: exp.shots,
    seed: exp.seed,
    error_mitigation: exp.error_mitigation,
    circuit_spec: exp.gates,
    qiskit_code: exp.result_summary.qiskit_code,
    result_summary: exp.result_summary,
    reproducibility_hash: exp.reproducibility_hash,
    created_by: exp.created_by,
    created_at: exp.created_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_quantum_experiments').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_quantum_experiments').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncAfekayeSessionToSupabase(
  session: AfekayeSession,
  ownerId: string,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: session.id,
    owner_id: ownerId,
    query: session.query,
    sector_focus: session.sector_focus,
    structured_analysis: session.structured_analysis,
    created_at: session.created_at,
  };
  const { error } = ignoreDuplicates
    ? await sb.from('re_afekaye_sessions').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
    : await sb.from('re_afekaye_sessions').upsert(row, { onConflict: 'id' });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncAuditLogToSupabase(entry: AuditLogEntry): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const row = {
    id: entry.id,
    actor_id: entry.actor_id,
    actor_email: entry.actor_email,
    event_type: entry.event_type,
    severity: entry.severity,
    resource_type: entry.resource_type,
    resource_id: entry.resource_id,
    outcome: entry.outcome,
    details: entry.details,
    created_at: entry.created_at,
  };
  const { error } = await sb.from('re_audit_logs').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
  if (error) {
    lastError = error.message;
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export interface HydratedSupabaseSnapshot {
  profiles: EcosystemUser[];
  policies: PlatformPolicies | null;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  reCases: ReverseEngineeringCase[];
  quantumExperiments: QuantumExperimentRecord[];
  afekayeSessions: AfekayeSession[];
  auditLogs: AuditLogEntry[];
}

export async function fetchSupabaseSnapshot(): Promise<HydratedSupabaseSnapshot | null> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return null;

  try {
    const [
      profilesRes,
      policiesRes,
      sectorsRes,
      descendantsRes,
      reCasesRes,
      quantumRes,
      afekayeRes,
      auditRes,
    ] = await Promise.all([
      sb.from('re_profiles').select('*'),
      sb.from('re_platform_policies').select('*').eq('id', 'global').maybeSingle(),
      sb.from('re_sectors').select('*'),
      sb.from('re_descendants').select('*'),
      sb.from('re_reverse_engineering_cases').select('*').order('created_at', { ascending: false }),
      sb.from('re_quantum_experiments').select('*').order('created_at', { ascending: false }),
      sb.from('re_afekaye_sessions').select('*').order('created_at', { ascending: false }),
      sb.from('re_audit_logs').select('*').order('created_at', { ascending: false }).limit(200),
    ]);

    if (profilesRes.error) {
      lastError = profilesRes.error.message;
      return null;
    }

    const profiles = (profilesRes.data || []) as EcosystemUser[];
    const nameById = new Map(profiles.map((p) => [p.id, p.display_name]));

    const descendants: DescendantApp[] = ((descendantsRes.data || []) as Record<string, unknown>[]).map(
      (row) => ({
        id: String(row.id),
        slug: String(row.slug),
        name: String(row.name),
        purpose: String(row.purpose),
        owner_id: String(row.owner_id),
        owner_name: nameById.get(String(row.owner_id)) || 'Ecosystem User',
        sector_id: String(row.sector_id || ''),
        parent_descendant_id: row.parent_descendant_id ? String(row.parent_descendant_id) : null,
        lineage_path: Array.isArray(row.lineage_path) ? (row.lineage_path as string[]) : [],
        generation_number: Number(row.generation_number) || 1,
        version: String(row.version || '1.0.0'),
        version_history: Array.isArray(row.version_history)
          ? (row.version_history as DescendantApp['version_history'])
          : [],
        access_policy: row.access_policy as DescendantApp['access_policy'],
        permissions: row.permissions as DescendantApp['permissions'],
        protected_resources: Array.isArray(row.protected_resources)
          ? (row.protected_resources as string[])
          : [],
        export_locked: Boolean(row.export_locked),
        blueprint_spec: (row.blueprint_spec as DescendantApp['blueprint_spec']) || {
          runtime: 'Cross-Platform',
          modules: [],
          security_invariants: [],
        },
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
      })
    );

    const reCases: ReverseEngineeringCase[] = (
      (reCasesRes.data || []) as Record<string, unknown>[]
    ).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      analysis_type: row.analysis_type as ReverseEngineeringCase['analysis_type'],
      authorization_scope: row.authorization_scope as ReverseEngineeringCase['authorization_scope'],
      authorization_reference: String(row.authorization_reference),
      owner_verified: Boolean(row.owner_verified),
      created_by: String(row.created_by),
      created_by_name: nameById.get(String(row.created_by)) || 'Authorized Analyst',
      target_descendant_id: row.target_descendant_id ? String(row.target_descendant_id) : null,
      input_summary: String(row.input_summary),
      decomposition_report: row.decomposition_report as ReverseEngineeringCase['decomposition_report'],
      status: row.status as ReverseEngineeringCase['status'],
      created_at: String(row.created_at),
    }));

    const quantumExperiments: QuantumExperimentRecord[] = (
      (quantumRes.data || []) as Record<string, unknown>[]
    ).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      paradigm: row.paradigm as QuantumExperimentRecord['paradigm'],
      hardware_verified: Boolean(row.hardware_verified),
      qubit_count: Number(row.qubit_count) || 2,
      shots: Number(row.shots) || 1024,
      seed: Number(row.seed) || 42,
      error_mitigation: row.error_mitigation as QuantumExperimentRecord['error_mitigation'],
      gates: Array.isArray(row.circuit_spec)
        ? (row.circuit_spec as QuantumExperimentRecord['gates'])
        : [],
      result_summary: row.result_summary as QuantumExperimentRecord['result_summary'],
      reproducibility_hash: String(row.reproducibility_hash || ''),
      created_by: String(row.created_by),
      created_at: String(row.created_at),
    }));

    const afekayeSessions: AfekayeSession[] = (
      (afekayeRes.data || []) as Record<string, unknown>[]
    ).map((row) => ({
      id: String(row.id),
      query: String(row.query),
      sector_focus: String(row.sector_focus),
      structured_analysis: row.structured_analysis as AfekayeSession['structured_analysis'],
      created_at: String(row.created_at),
    }));

    lastSyncAt = new Date().toISOString();
    lastError = null;

    return {
      profiles,
      policies: (policiesRes.data as PlatformPolicies | null) || null,
      sectors: (sectorsRes.data || []) as EcosystemSector[],
      descendants,
      reCases,
      quantumExperiments,
      afekayeSessions,
      auditLogs: (auditRes.data || []) as AuditLogEntry[],
    };
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Supabase hydration error';
    return null;
  }
}
