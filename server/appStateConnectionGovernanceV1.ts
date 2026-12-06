import crypto from 'node:crypto';

export const APP_STATE_CONNECTION_GOVERNANCE_VERSION = 1 as const;
export const APP_STATE_CONNECTION_MAX_CHANNELS = 500;

type Direction =
  | 'internal_to_internal' | 'positive_to_negative' | 'negative_to_positive'
  | 'internal_to_external' | 'external_to_internal' | 'external_to_external';
type EndpointKind = 'core_sector' | 'descendant_app' | 'external_service';
type Boundary = 'internal_contained' | 'external_gateway';
type Status = 'approved' | 'owner_review_required' | 'suspended' | 'blocked' | 'revoked';

export interface AppStateConnectionGovernanceV1 {
  id: string;
  name: string;
  direction: Direction;
  boundary_type?: Boundary;
  source_kind: EndpointKind;
  source_id: string;
  source_label: string;
  target_kind: EndpointKind;
  target_id: string;
  target_label: string;
  data_scope: string;
  // All remote projections are inert and require a fresh Owner decision.
  status: 'blocked';
  owner_approved: false;
  isolation_enforced: true;
  last_evaluated_at: string;
}

export interface AppStateConnectionProjectionV1 {
  schema_version: 1;
  domains: { connection_channels?: AppStateConnectionGovernanceV1[] };
  source_sha256: string;
}

const DIRECTIONS = new Set<Direction>([
  'internal_to_internal', 'positive_to_negative', 'negative_to_positive',
  'internal_to_external', 'external_to_internal', 'external_to_external',
]);
const KINDS = new Set<EndpointKind>(['core_sector', 'descendant_app', 'external_service']);
const BOUNDARIES = new Set<Boundary>(['internal_contained', 'external_gateway']);
const STATUSES = new Set<Status>(['approved', 'owner_review_required', 'suspended', 'blocked', 'revoked']);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTACT = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?\d[\d .()/-]{7,}\d)|https?:\/\/|-----BEGIN)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEYS = new Set([
  'id', 'name', 'direction', 'boundary_type', 'connector_key', 'auth_mechanism',
  'source_kind', 'source_id', 'source_label', 'target_kind', 'target_id',
  'target_label', 'data_scope', 'can_read', 'can_write', 'allowed_actions',
  'allowed_user_ids', 'allowed_sector_ids', 'allowed_descendant_ids',
  'persistence_mode', 'expires_at', 'rate_limit_rpm', 'daily_usage_quota',
  'usage_count', 'data_sharing_restriction', 'last_connected_at', 'last_error',
  'revoked_at', 'status', 'owner_approved', 'isolation_enforced',
  'last_evaluated_at', 'notes',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      CONTROL.test(value) || (CONTACT.test(value) && !UUID.test(value))) throw new Error(`Invalid connection ${field}.`);
  return value;
}
function opaque(value: unknown, field: string): string {
  const result = text(value, field, 128);
  if (!ID.test(result) || result.includes('@')) throw new Error(`Invalid connection ${field} reference.`);
  return result;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40 || CONTROL.test(value) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new Error('Invalid connection timestamp.');
  return value;
}
function projectChannel(value: unknown): AppStateConnectionGovernanceV1 {
  if (!isRecord(value)) throw new Error('Connection channel must be a plain object.');
  for (const key of Object.keys(value)) if (!KEYS.has(key)) throw new Error(`Unknown connection field: ${key}.`);
  if (typeof value.direction !== 'string' || !DIRECTIONS.has(value.direction as Direction)) {
    throw new Error('Invalid connection direction.');
  }
  if (typeof value.source_kind !== 'string' || !KINDS.has(value.source_kind as EndpointKind) ||
      typeof value.target_kind !== 'string' || !KINDS.has(value.target_kind as EndpointKind)) {
    throw new Error('Invalid connection endpoint kind.');
  }
  if (value.boundary_type !== undefined &&
      (typeof value.boundary_type !== 'string' || !BOUNDARIES.has(value.boundary_type as Boundary))) {
    throw new Error('Invalid connection boundary type.');
  }
  if (typeof value.status !== 'string' || !STATUSES.has(value.status as Status)) {
    throw new Error('Invalid connection status.');
  }
  for (const flag of ['can_read', 'can_write', 'owner_approved', 'isolation_enforced']) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') throw new Error(`Invalid connection ${flag}.`);
  }
  for (const list of ['allowed_actions', 'allowed_user_ids', 'allowed_sector_ids', 'allowed_descendant_ids']) {
    if (value[list] !== undefined && (!Array.isArray(value[list]) || value[list].length > 10_000 ||
        value[list].some((item) => typeof item !== 'string' || !ID.test(item)))) {
      throw new Error(`Invalid connection ${list}.`);
    }
  }
  for (const numeric of ['rate_limit_rpm', 'daily_usage_quota', 'usage_count']) {
    if (value[numeric] !== undefined &&
        (typeof value[numeric] !== 'number' || !Number.isSafeInteger(value[numeric]) || value[numeric] < 0)) {
      throw new Error(`Invalid connection ${numeric}.`);
    }
  }
  if (value.notes !== undefined && (typeof value.notes !== 'string' || value.notes.length > 20_000)) {
    throw new Error('Invalid connection notes.');
  }
  return {
    id: opaque(value.id, 'id'),
    name: text(value.name, 'name', 180),
    direction: value.direction as Direction,
    ...(value.boundary_type === undefined ? {} : { boundary_type: value.boundary_type as Boundary }),
    source_kind: value.source_kind as EndpointKind,
    source_id: opaque(value.source_id, 'source_id'),
    source_label: text(value.source_label, 'source_label', 180),
    target_kind: value.target_kind as EndpointKind,
    target_id: opaque(value.target_id, 'target_id'),
    target_label: text(value.target_label, 'target_label', 180),
    data_scope: text(value.data_scope, 'data_scope', 500),
    status: 'blocked',
    owner_approved: false,
    isolation_enforced: true,
    last_evaluated_at: timestamp(value.last_evaluated_at),
  };
}
function digest(domains: AppStateConnectionProjectionV1['domains']): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ schema_version: 1, domains }), 'utf8').digest('hex');
}

/** Metadata-only projection: never imports permissions, credentials or active routes. */
export function buildAppStateConnectionProjectionV1(state: unknown): AppStateConnectionProjectionV1 {
  if (!isRecord(state) || Object.keys(state).some((key) => key !== 'connection_channels')) {
    throw new Error('Only connection_channels is approved for this projection.');
  }
  const domains: AppStateConnectionProjectionV1['domains'] = {};
  if (Object.prototype.hasOwnProperty.call(state, 'connection_channels')) {
    const channels = state.connection_channels;
    if (!Array.isArray(channels) || channels.length > APP_STATE_CONNECTION_MAX_CHANNELS) {
      throw new Error('Invalid connection_channels collection.');
    }
    const projected = channels.map(projectChannel);
    const ids = new Set<string>();
    for (const channel of projected) {
      if (ids.has(channel.id)) throw new Error('Duplicate connection channel ID.');
      ids.add(channel.id);
    }
    domains.connection_channels = projected;
  }
  return { schema_version: 1, domains, source_sha256: digest(domains) };
}
export function validateAppStateConnectionProjectionV1(value: unknown): AppStateConnectionProjectionV1 | null {
  if (!isRecord(value) || Object.keys(value).some((key) =>
      key !== 'schema_version' && key !== 'domains' && key !== 'source_sha256') ||
      value.schema_version !== 1 || !isRecord(value.domains) ||
      Object.keys(value.domains).some((key) => key !== 'connection_channels') ||
      typeof value.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  try {
    const domains: AppStateConnectionProjectionV1['domains'] = {};
    if (Object.prototype.hasOwnProperty.call(value.domains, 'connection_channels')) {
      const channels = value.domains.connection_channels;
      if (!Array.isArray(channels) || channels.length > APP_STATE_CONNECTION_MAX_CHANNELS) return null;
      const projected = channels.map(projectChannel);
      if (new Set(projected.map((item) => item.id)).size !== projected.length) return null;
      domains.connection_channels = projected;
      // Serialized data must already be inert; never normalize an enabled route silently.
      if (channels.some((item) => !isRecord(item) || item.status !== 'blocked' ||
          item.owner_approved !== false || item.isolation_enforced !== true)) return null;
    }
    const rebuilt = { schema_version: 1 as const, domains, source_sha256: digest(domains) };
    return rebuilt.source_sha256 === value.source_sha256 ? rebuilt : null;
  } catch {
    return null;
  }
}
