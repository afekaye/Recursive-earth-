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

export interface AppStateV2GovernanceSummary {
  architecture_release_channel: string;
  updated_at: string;
}

export interface AppStateProjectionV2 {
  schema_version: 2;
  domains: {
    sectors?: AppStateV2Sector[];
    governance?: AppStateV2GovernanceSummary;
  };
  source_sha256: string;
}

const POLICY_KEYS = new Set([
  'id', 'allow_new_descendants', 'allow_external_integrations',
  'allow_commercialization', 'allow_protected_exports', 'allow_cross_user_sharing',
  'allow_quantum_hardware_connectors', 'require_owner_approval_for_re',
  'allow_afekaye_collective_answer', 'allow_will_assistant',
  'allow_social_external_bridges', 'allow_sponsorship_intelligence',
  'allow_os_interoperability', 'architecture_release_channel', 'updated_at',
]);

const SECTOR_KEYS = new Set([
  'id', 'code', 'name', 'description', 'status', 'access_policy',
  'architecture_version', 'allowed_user_ids', 'governance_notes', 'updated_at',
]);
const SECTOR_STATUSES = new Set(['active', 'locked_owner_only', 'maintenance', 'archived']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const EMAIL_LIKE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_LIKE = /(?:\+?\d[\d .()/-]{7,}\d)/;
const ID_LIKE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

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

function displayText(value: unknown, field: string, max: number): string {
  const text = boundedText(value, field, max);
  if (EMAIL_LIKE.test(text) || PHONE_LIKE.test(text)) {
    throw new Error(`Invalid sector ${field}: personal contact data is not permitted.`);
  }
  return text;
}

function opaqueReference(value: unknown, field: string, max = 128): string {
  const text = boundedText(value, field, max);
  if (!ID_LIKE.test(text) || text.includes('@')) throw new Error(`Invalid opaque reference: ${field}.`);
  return text;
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
  if (value.access_policy !== 'owner_only' &&
      value.access_policy !== 'authorized_loves' &&
      value.access_policy !== 'public_read') {
    throw new Error('Invalid sector access_policy.');
  }
  if (value.allowed_user_ids !== undefined) {
    if (!Array.isArray(value.allowed_user_ids) || value.allowed_user_ids.length > 10_000) {
      throw new Error('Invalid sector allowed_user_ids field.');
    }
    const refs = new Set<string>();
    for (const id of value.allowed_user_ids) {
      let reference: string;
      try { reference = opaqueReference(id, 'allowed_user_ids'); } catch {
        throw new Error('Invalid sector allowed_user_ids reference.');
      }
      if (refs.has(reference)) throw new Error('Invalid sector allowed_user_ids reference.');
      refs.add(reference);
    }
  }
  if (value.governance_notes !== undefined &&
      (typeof value.governance_notes !== 'string' || value.governance_notes.length > 20_000)) {
    throw new Error('Invalid sector governance_notes field.');
  }
  return {
    id: opaqueReference(value.id, 'id'),
    code: opaqueReference(value.code, 'code', 80),
    name: displayText(value.name, 'name', 160),
    description: displayText(value.description, 'description', 4_000),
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

function projectGovernance(value: unknown): AppStateV2GovernanceSummary {
  if (!isRecord(value)) throw new Error('Governance policy must be a plain object.');
  for (const key of Object.keys(value)) {
    if (!POLICY_KEYS.has(key)) throw new Error('Unknown governance field: ' + key + '.');
  }
  boundedText(value.id, 'governance id', 128);
  const required = ['allow_new_descendants', 'allow_external_integrations', 'allow_commercialization', 'allow_protected_exports', 'allow_cross_user_sharing', 'allow_quantum_hardware_connectors', 'require_owner_approval_for_re'];
  for (const key of required) if (typeof value[key] !== 'boolean') throw new Error('Invalid governance switch: ' + key + '.');
  const optional = ['allow_afekaye_collective_answer', 'allow_will_assistant', 'allow_social_external_bridges', 'allow_sponsorship_intelligence', 'allow_os_interoperability'];
  for (const key of optional) if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error('Invalid governance switch: ' + key + '.');
  return {
    architecture_release_channel: boundedText(value.architecture_release_channel, 'architecture_release_channel', 80),
    updated_at: isoTimestamp(value.updated_at),
  };
}

/**
 * Initial v2 allowlist: privacy-minimized sector catalogue and descriptive
 * governance release metadata. Policy switches never enter the projection.
 * Other v1 domains remain blocked pending dedicated validators.
 */
export function buildAppStateProjectionV2(state: unknown): AppStateProjectionV2 {
  if (!isRecord(state)) throw new Error('Application state must be a plain object.');
  const unknown = Object.keys(state).filter((key) => key !== 'sectors' && key !== 'policies');
  if (unknown.length) throw new Error(`Domain is not yet approved for v2: ${unknown[0]}.`);
  const domains: AppStateProjectionV2['domains'] = {};
  if (Object.prototype.hasOwnProperty.call(state, 'policies')) domains.governance = projectGovernance(state.policies);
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
  if (!isRecord(value) || Object.keys(value).some((key) =>
        key !== 'schema_version' && key !== 'domains' && key !== 'source_sha256') ||
      value.schema_version !== 2 || !isRecord(value.domains) ||
      typeof value.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  try {
    const domainKeys = Object.keys(value.domains);
    if (domainKeys.some((key) => key !== 'sectors' && key !== 'governance')) return null;
    const domains: AppStateProjectionV2['domains'] = {};
    if (Object.prototype.hasOwnProperty.call(value.domains, 'sectors')) {
      const sectors = value.domains.sectors;
      if (!Array.isArray(sectors) || sectors.length > APP_STATE_V2_MAX_SECTORS) return null;
      // A serialized projection is stricter than source input: do not normalize
      // an escalated policy back to owner_only, because that would hide tampering.
      if (sectors.some((sector) => !isRecord(sector) || sector.access_policy !== 'owner_only')) return null;
      const projected = sectors.map(projectSector);
      const ids = new Set<string>();
      for (const sector of projected) { if (ids.has(sector.id)) return null; ids.add(sector.id); }
      domains.sectors = projected;
    }
    if (Object.prototype.hasOwnProperty.call(value.domains, 'governance')) {
      const governance = value.domains.governance;
      if (!isRecord(governance) || Object.keys(governance).some((key) => key !== 'architecture_release_channel' && key !== 'updated_at')) return null;
      domains.governance = {
        architecture_release_channel: boundedText(governance.architecture_release_channel, 'architecture_release_channel', 80),
        updated_at: isoTimestamp(governance.updated_at),
      };
    }
    const rebuilt = { schema_version: 2 as const, domains, source_sha256: digest(domains) };
    if (rebuilt.source_sha256 !== value.source_sha256) return null;
    return rebuilt;
  } catch {
    return null;
  }
}
