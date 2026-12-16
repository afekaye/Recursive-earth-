import { createHash } from 'node:crypto';
import { getSupabaseAdmin, isSupabaseConfigured } from './security.ts';
import { appendSyncEvent, readSyncEvents, readSyncRecords, resolveInternalIdentityId, writeSyncRecord } from './supabaseBridge.ts';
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
// Exact read-only column probes for the current live PostgreSQL schema.
// app_owners intentionally has no generic id column; use its composite key.
// Canonical schema inspection is performed by a restricted SECURITY DEFINER
// RPC because the live service_role intentionally has no direct access to core tables.


// Adapter code is implemented. Production cloud writes remain behind a separate
// rollout gate until the additive bridge migration is applied and validated.
const TYPED_LIVE_SCHEMA_ADAPTER_INSTALLED = true;
const CLOUD_SYNC_ENABLED = false;

let lastSyncAt: string | null = null;
let lastError: string | null = null;
// Cloud writes remain disabled by the independent rollout gate above.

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

  // Do not query identities/app_owners/app_instances directly: the live database
  // deliberately grants service_role no direct table privileges on canonical data.
  const { data, error } = await sb.rpc('recursive_earth_sync_schema_status');

  if (error) {
    const message = error.message.toLowerCase();
    const code = String((error as { code?: string }).code || '');
    const isMissingFunction =
      code === 'PGRST202' ||
      code === '42883' ||
      (message.includes('could not find the function') && message.includes('schema cache')) ||
      message.includes('function public.recursive_earth_sync_schema_status');

    if (isMissingFunction) {
      missingTables.push('recursive_earth_sync_schema_status()');
      missingTables.push('recursive_earth_sync_records');
      missingTables.push('recursive_earth_sync_events');
      verificationErrors.push(
        'The additive compatibility bridge migration is not installed; the schema-status RPC and bridge relations are missing.'
      );
    } else {
      verificationErrors.push(`Live schema status RPC failed: ${error.message}`);
    }

    const isConnectivityError =
      message.includes('fetch') ||
      message.includes('network') ||
      message.includes('enotfound') ||
      message.includes('timeout') ||
      message.includes('connection refused');
    if (isConnectivityError) connected = false;
    lastError = verificationErrors.join('; ');
  } else if (!data || typeof data !== 'object' || Array.isArray(data)) {
    verificationErrors.push('Live schema status RPC returned an invalid contract payload.');
    lastError = verificationErrors[0];
  } else {
    const status = data as { ready?: unknown; missing?: unknown };
    if (Array.isArray(status.missing)) {
      for (const item of status.missing) {
        if (typeof item === 'string' && item.trim()) missingTables.push(item);
      }
    }
    if (status.ready !== true) {
      verificationErrors.push('The live schema status RPC reports missing or incompatible required objects.');
    }
  }

  const physicalContractReady =
    connected && missingTables.length === 0 && verificationErrors.length === 0;
  const tablesReady = physicalContractReady && TYPED_LIVE_SCHEMA_ADAPTER_INSTALLED;
  schemaReady = tablesReady && CLOUD_SYNC_ENABLED;

  if (tablesReady && !CLOUD_SYNC_ENABLED) {
    lastError = 'Schema mapping and typed adapter are ready, but cloud writes/hydration remain disabled until the Owner authorizes go-live.';
  } else if (tablesReady) {
    lastError = null;
  }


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
        ? `Missing required tables or columns: ${missingTables.join(', ')}`
        : lastError,
  };
}

/**
 * Bind a direct Supabase bearer token to its own revocable Recursive Earth
 * session. Hashing keeps the raw bearer token out of the persisted revocation
 * registry and keeps logout scoped to this token rather than every device.
 */
export function createSupabaseSessionId(authUserId: string, authSessionId: string): string {
  return `sb_${createHash('sha256').update(`${authUserId}:${authSessionId}`).digest('hex')}`;
}

export function getSupabaseSessionIdFromVerifiedClaims(
  authUserId: string,
  claims: unknown
): string | null {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
  const verifiedClaims = claims as Record<string, unknown>;
  if (
    verifiedClaims.sub !== authUserId ||
    typeof verifiedClaims.session_id !== 'string' ||
    !verifiedClaims.session_id.trim()
  ) return null;
  return createSupabaseSessionId(authUserId, verifiedClaims.session_id);
}

export async function verifySupabaseAccessToken(
  token: string
): Promise<{ authUserId: string; email: string; internalUserId: string; sessionId: string } | null> {
  const sb = getSupabaseAdmin();
  if (!sb) return null;
  try {
    const [
      { data: userData, error: userError },
      { data: claimsData, error: claimsError },
    ] = await Promise.all([
      sb.auth.getUser(token),
      sb.auth.getClaims(token),
    ]);
    if (userError || claimsError || !userData?.user?.id || !userData.user.email) return null;

    const sessionId = getSupabaseSessionIdFromVerifiedClaims(
      userData.user.id,
      claimsData?.claims
    );
    if (!sessionId) return null;

    // Email is descriptive only. Privileges are bound exclusively through the
    // active, verified Auth-UUID -> Recursive Earth internal identity mapping.
    const internalUserId = await resolveInternalIdentityId(sb, userData.user.id);
    if (!internalUserId) return null;

    return {
      authUserId: userData.user.id,
      email: userData.user.email.toLowerCase(),
      internalUserId,
      // The verified Supabase session_id survives access-token refreshes, so
      // logout revokes that login session across its rotated bearer tokens.
      sessionId,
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
  if (!sb || !schemaReady || !verifiedAuthUserId) return false;

  const identityId = await resolveInternalIdentityId(sb, verifiedAuthUserId);
  if (!identityId) {
    lastError = 'Profile sync rejected: verified Auth UUID has no active canonical identities.external_auth_id mapping.';
    return false;
  }

  const ok = await writeSyncRecord(sb, {
    recordType: 'profile_projection',
    recordId: user.id,
    identityId,
    payload: { ...user },
    sourceUpdatedAt: user.updated_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'Profile projection write failed or encountered a revision conflict.';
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
  const ok = await writeSyncRecord(sb, {
    recordType: 'platform_policy_projection',
    recordId: 'global',
    payload: { ...policies },
    sourceUpdatedAt: policies.updated_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'Platform policy projection write failed or encountered a revision conflict.';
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
  const ok = await writeSyncRecord(sb, {
    recordType: 'sector',
    recordId: sector.id,
    payload: { ...sector },
    sourceUpdatedAt: sector.updated_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'Sector projection write failed or encountered a revision conflict.';
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncDescendantToSupabase(
  _desc: DescendantApp,
  _ignoreDuplicates = false
): Promise<boolean> {
  // Canonical descendant/root registry remains protected and is never bridged
  // into a parallel table or hydrated into a competing local representation.
  lastError = 'Descendant cloud synchronization is excluded by the Owner preservation boundary.';
  return false;
}

export async function syncReCaseToSupabase(
  reCase: ReverseEngineeringCase,
  ignoreDuplicates = false
): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const ok = await writeSyncRecord(sb, {
    recordType: 'reverse_engineering_case',
    recordId: reCase.id,
    payload: { ...reCase },
    sourceUpdatedAt: reCase.created_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'Reverse-engineering projection write failed or encountered a revision conflict.';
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
  const ok = await writeSyncRecord(sb, {
    recordType: 'quantum_experiment_projection',
    recordId: exp.id,
    payload: { ...exp },
    sourceUpdatedAt: exp.created_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'Quantum experiment projection write failed or encountered a revision conflict.';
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
  const ok = await writeSyncRecord(sb, {
    recordType: 'afekaye_session_projection',
    recordId: session.id,
    payload: { ...session, owner_local_id: ownerId },
    sourceUpdatedAt: session.created_at,
    ignoreDuplicates,
  });
  if (!ok) {
    lastError = 'AFEKAYE session projection write failed or encountered a revision conflict.';
    return false;
  }
  lastSyncAt = new Date().toISOString();
  return true;
}

export async function syncAuditLogToSupabase(entry: AuditLogEntry): Promise<boolean> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady) return false;
  const ok = await appendSyncEvent(sb, {
    id: entry.id,
    actorEmail: entry.actor_email,
    eventType: entry.event_type,
    severity: entry.severity,
    resourceType: entry.resource_type,
    resourceId: entry.resource_id,
    outcome: entry.outcome,
    details: { actor_local_id: entry.actor_id, details: entry.details },
    occurredAt: entry.created_at,
  });
  if (!ok) {
    lastError = 'Audit event append failed; events are append-only and are never upserted.';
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

function isObjectPayload(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasString(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'string';
}

function hasBoolean(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'boolean';
}

function isUserPayload(value: unknown): value is EcosystemUser {
  if (!isObjectPayload(value) || !isObjectPayload(value.permissions)) return false;
  const permissions = value.permissions;
  const permissionKeys = [
    'can_create_descendant', 'can_use_reverse_engineering', 'can_run_quantum_sim',
    'can_connect_quantum_hardware', 'can_export_protected', 'can_share_external',
    'can_modify_sectors',
  ];
  return (
    hasString(value, 'id') && hasString(value, 'email') &&
    hasString(value, 'display_name') &&
    ['owner', 'steward', 'love', 'restricted', 'suspended'].includes(String(value.role)) &&
    typeof value.clearance_tier === 'number' &&
    permissionKeys.every((key) => hasBoolean(permissions, key)) &&
    hasString(value, 'created_at') && hasString(value, 'updated_at')
  );
}

function isPolicyPayload(value: unknown): value is PlatformPolicies {
  return isObjectPayload(value) &&
    hasString(value, 'id') &&
    ['allow_new_descendants', 'allow_external_integrations', 'allow_commercialization',
      'allow_protected_exports', 'allow_cross_user_sharing',
      'allow_quantum_hardware_connectors', 'require_owner_approval_for_re']
      .every((key) => hasBoolean(value, key)) &&
    hasString(value, 'architecture_release_channel') &&
    hasString(value, 'updated_at');
}

function isSectorPayload(value: unknown): value is EcosystemSector {
  return isObjectPayload(value) &&
    ['id', 'code', 'name', 'description', 'architecture_version', 'governance_notes', 'updated_at']
      .every((key) => hasString(value, key)) &&
    ['active', 'locked_owner_only', 'maintenance', 'archived'].includes(String(value.status)) &&
    ['owner_only', 'authorized_loves', 'public_read'].includes(String(value.access_policy)) &&
    Array.isArray(value.allowed_user_ids) &&
    value.allowed_user_ids.every((id) => typeof id === 'string');
}

function isReCasePayload(value: unknown): value is ReverseEngineeringCase {
  return isObjectPayload(value) &&
    ['id', 'title', 'authorization_reference', 'created_by', 'created_by_name', 'input_summary', 'created_at']
      .every((key) => hasString(value, key)) &&
    ['architecture', 'code', 'screenshot', 'concept', 'prototyping', 'comparative']
      .includes(String(value.analysis_type)) &&
    ['self_owned', 'licensed_partner', 'open_source_audited', 'owner_authorized_internal']
      .includes(String(value.authorization_scope)) &&
    hasBoolean(value, 'owner_verified') &&
    isObjectPayload(value.decomposition_report) &&
    (value.target_descendant_id === null || typeof value.target_descendant_id === 'string') &&
    ['authorized', 'completed', 'blocked'].includes(String(value.status));
}

function isQuantumPayload(value: unknown): value is QuantumExperimentRecord {
  return isObjectPayload(value) &&
    ['id', 'title', 'created_by', 'created_at', 'reproducibility_hash']
      .every((key) => hasString(value, key)) &&
    ['classical', 'quantum_simulation', 'hybrid', 'quantum_hardware']
      .includes(String(value.paradigm)) &&
    hasBoolean(value, 'hardware_verified') &&
    ['qubit_count', 'shots', 'seed'].every((key) => typeof value[key] === 'number') &&
    ['none', 'zne_linear', 'measurement_m3', 'pauli_twirling', 'dynamical_decoupling']
      .includes(String(value.error_mitigation)) &&
    Array.isArray(value.gates) && isObjectPayload(value.result_summary);
}

function isAfekayeSessionPayload(value: unknown): value is AfekayeSession {
  return isObjectPayload(value) &&
    ['id', 'query', 'sector_focus', 'created_at'].every((key) => hasString(value, key)) &&
    isObjectPayload(value.structured_analysis);
}

export async function fetchSupabaseSnapshot(): Promise<HydratedSupabaseSnapshot | null> {
  const sb = getSupabaseAdmin();
  if (!sb || !schemaReady || !CLOUD_SYNC_ENABLED) return null;

  try {
    const records = await readSyncRecords(sb, [
      'profile_projection',
      'platform_policy_projection',
      'sector',
      'reverse_engineering_case',
      'quantum_experiment_projection',
      'afekaye_session_projection',
    ]);
    const events = await readSyncEvents(sb);
    if (!records || !events) {
      lastError = 'Bridge hydration failed validation or read access; local state was not changed.';
      return null;
    }

    const byType = (type: string) => records.filter((row) => row.record_type === type);
    const mapValidated = <T>(
      rows: typeof records,
      validator: (payload: unknown) => payload is T
    ): T[] | null => {
      const result: T[] = [];
      for (const row of rows) {
        if (!validator(row.payload)) return null;
        result.push(row.payload);
      }
      return result;
    };

    const profiles = mapValidated(byType('profile_projection'), isUserPayload);
    const sectors = mapValidated(byType('sector'), isSectorPayload);
    const reCases = mapValidated(byType('reverse_engineering_case'), isReCasePayload);
    const quantumExperiments = mapValidated(
      byType('quantum_experiment_projection'),
      isQuantumPayload
    );
    const afekayeSessions = mapValidated(
      byType('afekaye_session_projection'),
      isAfekayeSessionPayload
    );
    const policyRows = byType('platform_policy_projection');
    const policyRow = policyRows.find((row) => row.record_id === 'global');
    const policies = policyRow ? (isPolicyPayload(policyRow.payload) ? policyRow.payload : null) : null;

    if (!profiles || !sectors || !reCases || !quantumExperiments || !afekayeSessions ||
        (policyRow && !policies)) {
      lastError = 'Bridge hydration rejected a malformed or unsupported domain payload; local state was not changed.';
      return null;
    }

    const auditLogs: AuditLogEntry[] = events.map((event) => ({
      id: event.id,
      actor_id: typeof event.details.actor_local_id === 'string'
        ? event.details.actor_local_id
        : null,
      actor_email: event.actor_email,
      event_type: event.event_type,
      severity: event.severity,
      resource_type: event.resource_type,
      resource_id: event.resource_id,
      outcome: event.outcome,
      details: typeof event.details.details === 'string'
        ? event.details.details
        : JSON.stringify(event.details.details ?? event.details),
      created_at: event.occurred_at,
    }));

    lastSyncAt = new Date().toISOString();
    lastError = null;

    return {
      profiles,
      policies,
      sectors,
      // Canonical descendant registry is intentionally not hydrated by this adapter.
      descendants: [],
      reCases,
      quantumExperiments,
      afekayeSessions,
      auditLogs,
    };
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Supabase bridge hydration error';
    return null;
  }
}
