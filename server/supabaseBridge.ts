import type { getSupabaseAdmin } from './security.ts';

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export type SyncRecordType =
  | 'profile_projection'
  | 'sector'
  | 'reverse_engineering_case'
  | 'quantum_experiment_projection'
  | 'afekaye_session_projection'
  | 'platform_policy_projection';

export interface SyncRecordRow {
  record_type: SyncRecordType;
  record_id: string;
  identity_id: string | null;
  payload: Record<string, unknown>;
  schema_version: number;
  record_version: number;
  source_updated_at: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function canonicalJson(value: unknown): string | null {
  try {
    const parsed = JSON.parse(JSON.stringify(value));
    const normalize = (item: unknown): unknown => {
      if (Array.isArray(item)) return item.map(normalize);
      if (item && typeof item === 'object') {
        const source = item as Record<string, unknown>;
        return Object.fromEntries(
          Object.keys(source).sort().map((key) => [key, normalize(source[key])])
        );
      }
      return item;
    };
    return JSON.stringify(normalize(parsed));
  } catch {
    return null;
  }
}

function normalizedTimestamp(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Resolve a verified Supabase Auth UUID to the separate Recursive Earth
 * internal identity UUID. Never assume the two UUIDs are interchangeable.
 */
export async function resolveInternalIdentityId(
  sb: AdminClient,
  verifiedAuthUserId: string
): Promise<string | null> {
  if (!isUuid(verifiedAuthUserId)) return null;

  // The live service_role intentionally has no direct SELECT on identities.
  // Resolve through a SECURITY DEFINER RPC with EXECUTE granted only to
  // service_role; the RPC returns only the active internal identity UUID.
  const { data, error } = await sb.rpc('resolve_recursive_earth_sync_identity', {
    p_external_auth_id: verifiedAuthUserId,
  });

  if (error || typeof data !== 'string' || !isUuid(data)) return null;
  return data;
}

/**
 * Revision-aware write to the additive JSONB bridge.
 * Inserts begin at revision 1. Updates compare the previously observed revision;
 * a concurrent writer causes a clean conflict instead of last-write-wins.
 */
export async function writeSyncRecord(
  sb: AdminClient,
  input: {
    recordType: SyncRecordType;
    recordId: string;
    payload: Record<string, unknown>;
    identityId?: string | null;
    sourceUpdatedAt?: string | null;
    ignoreDuplicates?: boolean;
  }
): Promise<boolean> {
  const allowedRecordTypes: readonly SyncRecordType[] = [
    'profile_projection',
    'sector',
    'reverse_engineering_case',
    'quantum_experiment_projection',
    'afekaye_session_projection',
    'platform_policy_projection',
  ];
  if (
    !allowedRecordTypes.includes(input.recordType) ||
    typeof input.recordId !== 'string' ||
    !input.recordId.trim() ||
    input.recordId.length > 256 ||
    !input.payload ||
    typeof input.payload !== 'object' ||
    Array.isArray(input.payload) ||
    (Object.getPrototypeOf(input.payload) !== Object.prototype &&
      Object.getPrototypeOf(input.payload) !== null) ||
    (input.identityId != null && !isUuid(input.identityId))
  ) {
    return false;
  }
  try {
    if (typeof JSON.stringify(input.payload) !== 'string') return false;
  } catch {
    return false;
  }
  if (input.sourceUpdatedAt != null && !normalizedTimestamp(input.sourceUpdatedAt)) return false;

  const key = {
    record_type: input.recordType,
    record_id: input.recordId,
  };

  const { data: existing, error: readError } = await sb
    .from('recursive_earth_sync_records')
    .select('record_version,schema_version,identity_id,payload,source_updated_at')
    .match(key)
    .maybeSingle();

  if (readError) return false;

  const now = new Date().toISOString();
  if (!existing) {
    const { error } = await sb.from('recursive_earth_sync_records').insert({
      ...key,
      identity_id: input.identityId ?? null,
      payload: input.payload,
      schema_version: 1,
      record_version: 1,
      source_updated_at: input.sourceUpdatedAt ?? now,
      created_at: now,
      updated_at: now,
    });
    if (!error) return true;
    // Concurrent first writers may race on the unique key. Re-read the winner
    // and accept only a semantically identical projection.
    if (String((error as { code?: string }).code || '') !== '23505') return false;
    const { data: winner, error: winnerReadError } = await sb
      .from('recursive_earth_sync_records')
      .select('schema_version,record_version,identity_id,payload,source_updated_at')
      .match(key)
      .maybeSingle();
    if (winnerReadError || !winner || Number(winner.schema_version) !== 1 ||
        !Number.isSafeInteger(Number(winner.record_version)) ||
        Number(winner.record_version) < 1) return false;
    const winnerPayload = canonicalJson(winner.payload);
    const attemptedPayload = canonicalJson(input.payload);
    return winnerPayload !== null && winnerPayload === attemptedPayload &&
      (winner.identity_id ?? null) === (input.identityId ?? null) &&
      (input.sourceUpdatedAt == null ||
        normalizedTimestamp(winner.source_updated_at) === normalizedTimestamp(input.sourceUpdatedAt));
  }

  // Validate stored schema/revision metadata before treating an existing
  // row as an idempotent duplicate. Unknown versions must always fail closed.
  if (Number(existing.schema_version) !== 1) return false;

  const expectedVersion = Number(existing.record_version);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return false;

  const attemptedPayload = canonicalJson(input.payload);
  const storedPayload = canonicalJson(existing.payload);
  if (attemptedPayload === null || storedPayload === null) return false;
  const attemptedIdentity = input.identityId ?? null;
  const storedIdentity = existing.identity_id ?? null;
  const requestedSourceAt = input.sourceUpdatedAt == null
    ? null
    : normalizedTimestamp(input.sourceUpdatedAt);
  const storedSourceAt = normalizedTimestamp(existing.source_updated_at);
  if (existing.source_updated_at != null && storedSourceAt === null) return false;

  if (input.ignoreDuplicates) {
    return attemptedPayload === storedPayload &&
      attemptedIdentity === storedIdentity &&
      (requestedSourceAt === null || requestedSourceAt === storedSourceAt);
  }

  // A delayed source event must never replace a newer projection. Equal source
  // timestamps with different content are ambiguous and fail closed.
  if (requestedSourceAt && storedSourceAt) {
    if (requestedSourceAt < storedSourceAt) return false;
    if (requestedSourceAt === storedSourceAt) {
      return attemptedPayload === storedPayload && attemptedIdentity === storedIdentity;
    }
  }

  const { data: updated, error: updateError } = await sb
    .from('recursive_earth_sync_records')
    .update({
      identity_id: input.identityId ?? null,
      payload: input.payload,
      record_version: expectedVersion + 1,
      source_updated_at: input.sourceUpdatedAt ?? now,
      updated_at: now,
    })
    .match(key)
    .eq('record_version', expectedVersion)
    .select('record_version')
    .maybeSingle();

  return !updateError && Boolean(updated);
}

/** Append-only audit insertion. There is intentionally no upsert/update path. */
export async function appendSyncEvent(
  sb: AdminClient,
  input: {
    id: string;
    actorEmail: string;
    eventType: string;
    severity: 'info' | 'warning' | 'critical';
    resourceType: string;
    resourceId: string | null;
    outcome: 'allowed' | 'denied' | 'recorded';
    details: Record<string, unknown>;
    occurredAt: string;
  }
): Promise<boolean> {
  const allowedSeverities = ['info', 'warning', 'critical'] as const;
  const allowedOutcomes = ['allowed', 'denied', 'recorded'] as const;
  if (
    !isUuid(input.id) ||
    typeof input.actorEmail !== 'string' ||
    !input.actorEmail.trim() ||
    input.actorEmail.length > 320 ||
    typeof input.eventType !== 'string' ||
    !input.eventType.trim() ||
    input.eventType.length > 128 ||
    !allowedSeverities.includes(input.severity) ||
    typeof input.resourceType !== 'string' ||
    !input.resourceType.trim() ||
    input.resourceType.length > 128 ||
    (input.resourceId !== null &&
      (typeof input.resourceId !== 'string' || input.resourceId.length > 256)) ||
    !allowedOutcomes.includes(input.outcome) ||
    !input.details ||
    typeof input.details !== 'object' ||
    Array.isArray(input.details) ||
    (Object.getPrototypeOf(input.details) !== Object.prototype &&
      Object.getPrototypeOf(input.details) !== null) ||
    typeof input.occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(input.occurredAt))
  ) {
    return false;
  }
  try {
    if (typeof JSON.stringify(input.details) !== 'string') return false;
  } catch {
    return false;
  }

  const { error } = await sb.from('recursive_earth_sync_events').insert({
    id: input.id,
    actor_identity_id: null,
    actor_email: input.actorEmail,
    event_type: input.eventType,
    severity: input.severity,
    resource_type: input.resourceType,
    resource_id: input.resourceId,
    outcome: input.outcome,
    details: input.details,
    occurred_at: input.occurredAt,
  });

  if (!error) return true;
  // Retry-safe idempotency: a duplicate event ID is accepted only when the
  // immutable stored event exactly matches the attempted event.
  if (String((error as { code?: string }).code || '') !== '23505') return false;

  const { data: existing, error: readError } = await sb
    .from('recursive_earth_sync_events')
    .select('actor_email,event_type,severity,resource_type,resource_id,outcome,details,occurred_at')
    .eq('id', input.id)
    .maybeSingle();

  return !readError && Boolean(
    existing &&
    existing.actor_email === input.actorEmail &&
    existing.event_type === input.eventType &&
    existing.severity === input.severity &&
    existing.resource_type === input.resourceType &&
    existing.resource_id === input.resourceId &&
    existing.outcome === input.outcome &&
    normalizedTimestamp(existing.occurred_at) === normalizedTimestamp(input.occurredAt) &&
    canonicalJson(existing.details) !== null &&
    canonicalJson(existing.details) === canonicalJson(input.details)
  );
}

export async function readSyncRecords(
  sb: AdminClient,
  recordTypes: SyncRecordType[]
): Promise<SyncRecordRow[] | null> {
  const { data, error } = await sb
    .from('recursive_earth_sync_records')
    .select('record_type,record_id,identity_id,payload,schema_version,record_version,source_updated_at')
    .in('record_type', recordTypes);

  if (error || !Array.isArray(data)) return null;

  const rows: SyncRecordRow[] = [];
  for (const raw of data) {
    if (
      raw.schema_version !== 1 ||
      typeof raw.record_type !== 'string' ||
      typeof raw.record_id !== 'string' ||
      !raw.payload ||
      typeof raw.payload !== 'object' ||
      Array.isArray(raw.payload)
    ) {
      // Unknown schema versions and malformed payloads fail closed.
      return null;
    }
    rows.push(raw as SyncRecordRow);
  }
  return rows;
}

export interface SyncEventRow {
  id: string;
  actor_identity_id: string | null;
  actor_email: string;
  event_type: string;
  severity: 'info' | 'warning' | 'critical';
  resource_type: string;
  resource_id: string | null;
  outcome: 'allowed' | 'denied' | 'recorded';
  details: Record<string, unknown>;
  occurred_at: string;
}

export async function readSyncEvents(sb: AdminClient): Promise<SyncEventRow[] | null> {
  const { data, error } = await sb
    .from('recursive_earth_sync_events')
    .select('id,actor_identity_id,actor_email,event_type,severity,resource_type,resource_id,outcome,details,occurred_at')
    .order('occurred_at', { ascending: false })
    .limit(200);

  if (error || !Array.isArray(data)) return null;

  const rows: SyncEventRow[] = [];
  for (const raw of data) {
    if (
      typeof raw.id !== 'string' || !isUuid(raw.id) ||
      typeof raw.actor_email !== 'string' ||
      typeof raw.event_type !== 'string' ||
      !['info', 'warning', 'critical'].includes(String(raw.severity)) ||
      typeof raw.resource_type !== 'string' ||
      !(raw.resource_id === null || typeof raw.resource_id === 'string') ||
      !['allowed', 'denied', 'recorded'].includes(String(raw.outcome)) ||
      !raw.details || typeof raw.details !== 'object' || Array.isArray(raw.details) ||
      typeof raw.occurred_at !== 'string'
    ) return null;
    rows.push(raw as SyncEventRow);
  }
  return rows;
}
