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

// These are the verified canonical relations in the live Supabase project.
// The legacy re_* relations are not part of this database and must not be probed
// as if they were the live contract.
const REQUIRED_TABLES = [
  'identities',
  'app_owners',
  'app_access',
  'app_instances',
  'app_versions',
  'generation_lineage',
  'recursive_earth_root_registry',
  'experiments',
  'reverse_engineering_operations',
  'intelligence_sessions',
] as const;

let lastSyncAt: string | null = null;
let lastError: string | null = null;
// Keep cloud sync fail-closed until the live-schema identity and domain mapping is
// reviewed and explicitly implemented. Similar table names do not prove compatibility.
const LIVE_SCHEMA_COMPATIBILITY_APPROVED = false;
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

  const physicalContractReady =
    connected && missingTables.length === 0 && verificationErrors.length === 0;
  if (physicalContractReady && !LIVE_SCHEMA_COMPATIBILITY_APPROVED) {
    verificationErrors.push(
      'Canonical live-schema relations are present, but the typed compatibility bridge is not installed; domain cloud synchronization and snapshot hydration remain disabled.'
    );
  }
  const tablesReady = physicalContractReady && LIVE_SCHEMA_COMPATIBILITY_APPROVED;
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
  _desc: DescendantApp,
  _ignoreDuplicates = false
): Promise<boolean> {
  // The live descendant registry is protected. This adapter must not write to,
  // upsert, delete, or reconcile re_descendants.
  lastError = 'Descendant cloud synchronization is disabled by the Owner preservation boundary.';
  return false;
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
  if (!sb || !schemaReady || !LIVE_SCHEMA_COMPATIBILITY_APPROVED) return null;

  try {
    const [
      profilesRes,
      policiesRes,
      sectorsRes,
      reCasesRes,
      quantumRes,
      afekayeRes,
      auditRes,
    ] = await Promise.all([
      sb.from('re_profiles').select('*'),
      sb.from('re_platform_policies').select('*').eq('id', 'global').maybeSingle(),
      sb.from('re_sectors').select('*'),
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

    // Descendants remain in the protected canonical/local registry; this adapter
    // deliberately does not hydrate them from a parallel re_* table.
    const descendants: DescendantApp[] = [];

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
