import crypto from 'node:crypto';

export const APP_STATE_PROJECTION_V2_SCHEMA_VERSION = 2 as const;
export const APP_STATE_V2_MAX_SECTORS = 500;

export interface AppStateV2Sector {
  id: string;
  code: string;
  name: string;
  description: string;
  status: 'active' | 'locked_owner_only' | 'maintenance' | 'archived';
  architecture_version: string;
  updated_at: string;
  // Hydration is always restrictive; remote policy never grants access.
  access_policy: 'owner_only';
}

export interface AppStateProjectionV2 {
  schema_version: 2;
  domains: {
    sectors?: AppStateV2Sector[];
  };
  source_sha256: string;
}

const SECTOR_KEYS = new Set([
  'id', 'code', 'name', 'description', 'status', 'access_policy',
  'architecture_version', 'allowed_user_ids', 'governance_notes', 'updated_at',
]);
const SECTOR_STATUSES = new Set(['active', 'locked_owner_only', 'maintenance', 'archived']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function boundedText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || CONTROL_CHARS.test(value)) {
    throw new Error(`Invalid sector ${field}.`);
  }
  return value;
}

function isoTimestamp(value: unknown): string {
  const text = boundedText(value, 'updated_at', 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(text) ||
      !Number.isFinite(Date.parse(text))) throw new Error('Invalid sector updated_at.');
  return text;
}

function projectSector(value: unknown): AppStateV2Sector {
  if (!isRecord(value)) throw new Error('Sector must be a plain object.');
  for (const key of Object.keys(value)) {
    if (!SECTOR_KEYS.has(key)) throw new Error(`Unknown sector field: ${key}.`);
  }
  const status = value.status;
  if (typeof status !== 'string' || !SECTOR_STATUSES.has(status)) {
    throw new Error('Invalid sector status.');
  }
  // These fields are deliberately validated but never copied. User allowlists
  // are identity/authorization data; governance notes are unstructured text.
  if (value.allowed_user_ids !== undefined &&
      (!Array.isArray(value.allowed_user_ids) ||
       value.allowed_user_ids.length > 10_000 ||
       value.allowed_user_ids.some((id) => typeof id !== 'string' || id.length > 256))) {
    throw new Error('Invalid sector allowed_user_ids field.');
  }
  if (value.governance_notes !== undefined &&
      (typeof value.governance_notes !== 'string' || value.governance_notes.length > 20_000)) {
    throw new Error('Invalid sector governance_notes field.');
  }
  return {
    id: boundedText(value.id, 'id', 128),
    code: boundedText(value.code, 'code', 80),
    name: boundedText(value.name, 'name', 160),
    description: boundedText(value.description, 'description', 4_000),
    status: status as AppStateV2Sector['status'],
    architecture_version: boundedText(value.architecture_version, 'architecture_version', 80),
    updated_at: isoTimestamp(value.updated_at),
    access_policy: 'owner_only',
  };
}

function digest(domains: AppStateProjectionV2['domains']): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ schema_version: 2, domains }), 'utf8')
    .digest('hex');
}

/**
 * Initial v2 allowlist. Only sector catalogue metadata is currently approved.
 * Other v1 domains are intentionally not accepted until their own validators
 * and privacy-minimized projection contracts have passed review.
 */
export function buildAppStateProjectionV2(state: unknown): AppStateProjectionV2 {
  if (!isRecord(state)) throw new Error('Application state must be a plain object.');
  const unknown = Object.keys(state).filter((key) => key !== 'sectors');
  if (unknown.length) throw new Error(`Domain is not yet approved for v2: ${unknown[0]}.`);
  const domains: AppStateProjectionV2['domains'] = {};
  if (Object.prototype.hasOwnProperty.call(state, 'sectors')) {
    const sectors = state.sectors;
    if (!Array.isArray(sectors) || sectors.length > APP_STATE_V2_MAX_SECTORS) {
      throw new Error('Invalid sectors collection.');
    }
    const projected = sectors.map(projectSector);
    const ids = new Set<string>();
    for (const sector of projected) {
      if (ids.has(sector.id)) throw new Error('Duplicate sector id.');
      ids.add(sector.id);
    }
    domains.sectors = projected;
  }
  return { schema_version: 2, domains, source_sha256: digest(domains) };
}

export function validateAppStateProjectionV2(value: unknown): AppStateProjectionV2 | null {
  if (!isRecord(value) || value.schema_version !== 2 || !isRecord(value.domains) ||
      typeof value.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  try {
    const rebuilt = buildAppStateProjectionV2(value.domains);
    if (rebuilt.source_sha256 !== value.source_sha256) return null;
    return rebuilt;
  } catch {
    return null;
  }
}
