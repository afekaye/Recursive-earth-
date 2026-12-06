import crypto from 'node:crypto';

export const APP_STATE_HARDWARE_PROJECTION_VERSION = 1 as const;
export const APP_STATE_HARDWARE_MAX_PROFILES = 100;

export interface AppStateHardwareProfileV1 {
  id: string;
  provider: string;
  backend_name: string;
  qubit_capacity: number;
  connectivity: string;
  status: 'disconnected';
  requires_owner_approval: true;
}

export interface AppStateHardwareProjectionV1 {
  schema_version: 1;
  domains: { hardware_profiles?: AppStateHardwareProfileV1[] };
  source_sha256: string;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,119}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTACT = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?\d[\d .()/-]{7,}\d)|https?:\/\/|-----BEGIN)/i;
const SOURCE_STATUSES = new Set(['disconnected', 'policy_blocked', 'authorized_ready']);

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value) || CONTROL.test(value)) {
    throw new Error('Invalid hardware profile identifier.');
  }
  return value;
}

function label(value: unknown, field: string): string {
  if (typeof value !== 'string' || !LABEL.test(value) || CONTROL.test(value) || CONTACT.test(value)) {
    throw new Error(`Invalid hardware profile ${field}.`);
  }
  return value;
}

function projectProfile(value: unknown): AppStateHardwareProfileV1 {
  if (!record(value)) throw new Error('Hardware profile must be a plain object.');
  const allowed = new Set([
    'id', 'provider', 'backend_name', 'qubit_capacity', 'connectivity',
    'status', 'requires_owner_approval', 'notes',
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Unknown hardware profile field: ${key}.`);
  }
  if (typeof value.status !== 'string' || !SOURCE_STATUSES.has(value.status)) {
    throw new Error('Invalid hardware profile status.');
  }
  if (typeof value.requires_owner_approval !== 'boolean') {
    throw new Error('Invalid hardware profile approval flag.');
  }
  if (!Number.isSafeInteger(value.qubit_capacity) || (value.qubit_capacity as number) < 1 ||
      (value.qubit_capacity as number) > 10_000) {
    throw new Error('Invalid hardware profile qubit capacity.');
  }
  if (value.notes !== undefined && (typeof value.notes !== 'string' || value.notes.length > 20_000)) {
    throw new Error('Invalid hardware profile notes.');
  }
  return {
    id: identifier(value.id),
    provider: label(value.provider, 'provider'),
    backend_name: label(value.backend_name, 'backend_name'),
    qubit_capacity: value.qubit_capacity as number,
    connectivity: label(value.connectivity, 'connectivity'),
    // A downloaded snapshot can describe hardware but cannot connect to it.
    status: 'disconnected',
    requires_owner_approval: true,
  };
}

function digest(domains: AppStateHardwareProjectionV1['domains']): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ schema_version: 1, domains }), 'utf8')
    .digest('hex');
}

/** Metadata-only projection. It is not wired to persistence or hydration. */
export function buildAppStateHardwareProjectionV1(state: unknown): AppStateHardwareProjectionV1 {
  if (!record(state)) throw new Error('Application state must be a plain object.');
  const unknown = Object.keys(state).filter((key) => key !== 'hardware_profiles');
  if (unknown.length) throw new Error(`Domain is not approved for hardware projection: ${unknown[0]}.`);
  const domains: AppStateHardwareProjectionV1['domains'] = {};
  if (Object.prototype.hasOwnProperty.call(state, 'hardware_profiles')) {
    const profiles = state.hardware_profiles;
    if (!Array.isArray(profiles) || profiles.length > APP_STATE_HARDWARE_MAX_PROFILES) {
      throw new Error('Invalid hardware profiles collection.');
    }
    const projected = profiles.map(projectProfile);
    const ids = new Set<string>();
    for (const profile of projected) {
      if (ids.has(profile.id)) throw new Error('Duplicate hardware profile id.');
      ids.add(profile.id);
    }
    domains.hardware_profiles = projected;
  }
  return { schema_version: 1, domains, source_sha256: digest(domains) };
}

export function validateAppStateHardwareProjectionV1(value: unknown): AppStateHardwareProjectionV1 | null {
  if (!record(value) || Object.keys(value).some((key) =>
      key !== 'schema_version' && key !== 'domains' && key !== 'source_sha256') ||
      value.schema_version !== 1 || !record(value.domains) ||
      typeof value.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  try {
    if (Object.keys(value.domains).some((key) => key !== 'hardware_profiles')) return null;
    const domains: AppStateHardwareProjectionV1['domains'] = {};
    if (Object.prototype.hasOwnProperty.call(value.domains, 'hardware_profiles')) {
      const profiles = value.domains.hardware_profiles;
      if (!Array.isArray(profiles) || profiles.length > APP_STATE_HARDWARE_MAX_PROFILES) return null;
      // Serialized envelopes must already carry restrictive values; do not normalize tampering.
      if (profiles.some((profile) => !record(profile) ||
          profile.status !== 'disconnected' || profile.requires_owner_approval !== true ||
          Object.prototype.hasOwnProperty.call(profile, 'notes'))) return null;
      const projected = profiles.map(projectProfile);
      const ids = new Set<string>();
      for (const profile of projected) {
        if (ids.has(profile.id)) return null;
        ids.add(profile.id);
      }
      domains.hardware_profiles = projected;
    }
    const rebuilt = { schema_version: 1 as const, domains, source_sha256: digest(domains) };
    return rebuilt.source_sha256 === value.source_sha256 ? rebuilt : null;
  } catch {
    return null;
  }
}
