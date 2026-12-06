import crypto from 'node:crypto';

export const APP_STATE_PROJECTION_SCHEMA_VERSION = 1;
export const MAX_APP_STATE_PROJECTION_DEPTH = 32;
export const MAX_APP_STATE_PROJECTION_NODES = 100_000;

export const APP_STATE_INCLUDED_DOMAINS = [
  'sectors',
  'reverse_engineering_cases',
  'quantum_experiments',
  'hardware_profiles',
  'connection_channels',
  'desktop_preferences',
  'anti_re_policy',
  'security_incidents',
  'actor_isolations',
  'ip_exceptions',
  'ecosystem_configs',
  'sandbox_simulations',
  'balance_reports',
  'ecosystem_checkpoints',
  'game_modules',
  'os_profiles',
  'social_communities',
  'launch_governance',
  'sponsorship_records',
  'creation_overrides',
  'ucre_records',
  'atomic_projects',
  'digital_twins',
] as const;

export const APP_STATE_EXCLUDED_DOMAINS = new Set([
  'owner_email', 'owner_claimed', 'users', 'descendants', 'afekaye_sessions',
  'audit_logs', 'revoked_session_ids', 'recoin_policy', 'competitions',
  'recoin_cloud_revision', 'recoin_ledger', 'recoin_ledger_initialized_at',
  'recoin_loved_ones_relationships', 'recoin_loans', 'will_sessions',
  'game_sessions', 'social_messages', 'sync_revisions', 'processed_tx_ids',
  'negative_challenges', 'recoin_wallets', 'love_contributions', 'value_registry',
  'ulvees_exchanges', 'reinvestments', 'owner_passkeys', 'login_award_timestamps',
  'awarded_login_session_ids', 'sync_conflicts', 'displaced_checkpoint_archives',
  'policies',
]);

const KNOWN_STATE_DOMAINS = new Set<string>([
  ...APP_STATE_INCLUDED_DOMAINS,
  ...APP_STATE_EXCLUDED_DOMAINS,
]);

const FORBIDDEN_KEY = /(?:^|_)(?:password|passwd|secret|token|credential|passkey|authenticator|bearer|session|private_key|signing_key|api_key|access_key|email|phone|telephone|mobile|address|date_of_birth|birth_date|government_id|national_id|passport|biometric|ip|ip_address|source_ip|device_id|user_id|owner_id|actor_id|creator_id|created_by|updated_by|member_id|allowed_user_ids|participant_id|recipient_id|sender_id|assigned_user_id|user_email|actor_email|participant_email|member_ids|created_by_name|creator_name|owner_name|participant_name|sender_name|display_name|full_name|first_name|last_name)(?:_|$)/i;

export interface AppStateProjection {
  schema_version: 1;
  domains: Partial<Record<(typeof APP_STATE_INCLUDED_DOMAINS)[number], unknown>>;
  source_sha256: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateJsonTree(value: unknown, path: string, depth: number, budget: { nodes: number }): void {
  budget.nodes += 1;
  if (budget.nodes > MAX_APP_STATE_PROJECTION_NODES) {
    throw new Error('Application-state projection exceeds the node limit.');
  }
  if (depth > MAX_APP_STATE_PROJECTION_DEPTH) {
    throw new Error(`Application-state projection exceeds maximum nesting at ${path}.`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number in application-state projection at ${path}.`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      validateJsonTree(value[i], `${path}[${i}]`, depth + 1, budget);
    }
    return;
  }
  if (!isPlainObject(value)) {
    throw new Error(`Non-JSON object in application-state projection at ${path}.`);
  }
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    if (FORBIDDEN_KEY.test(normalizedKey)) {
      throw new Error(`Credential or runtime field is prohibited in application-state projection: ${path}.${key}`);
    }
    validateJsonTree(child, `${path}.${key}`, depth + 1, budget);
  }
}

export function buildAppStateProjection(state: unknown): AppStateProjection {
  if (!isPlainObject(state)) throw new Error('Application state must be a plain object.');
  for (const key of Object.keys(state)) {
    if (!KNOWN_STATE_DOMAINS.has(key)) {
      throw new Error(`Unclassified application-state field: ${key}. Update the reviewed serialization contract first.`);
    }
  }

  const domains: AppStateProjection['domains'] = {};
  const budget = { nodes: 0 };
  for (const key of APP_STATE_INCLUDED_DOMAINS) {
    if (!Object.prototype.hasOwnProperty.call(state, key)) continue;
    const value = state[key];
    if (value === undefined) continue;
    validateJsonTree(value, key, 0, budget);
    domains[key] = structuredClone(value);
  }

  const canonical = JSON.stringify({ schema_version: APP_STATE_PROJECTION_SCHEMA_VERSION, domains });
  const source_sha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { schema_version: 1, domains, source_sha256 };
}

export function validateAppStateProjection(value: unknown): AppStateProjection | null {
  if (!isPlainObject(value) || Object.keys(value).some((key) =>
        key !== 'schema_version' && key !== 'domains' && key !== 'source_sha256') ||
      value.schema_version !== APP_STATE_PROJECTION_SCHEMA_VERSION ||
      !isPlainObject(value.domains) || typeof value.source_sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  const domains = value.domains;
  if (Object.keys(domains).some((key) => !APP_STATE_INCLUDED_DOMAINS.includes(key as (typeof APP_STATE_INCLUDED_DOMAINS)[number]))) {
    return null;
  }
  try {
    const rebuilt = buildAppStateProjection(domains);
    if (rebuilt.source_sha256 !== value.source_sha256) return null;
    return { schema_version: 1, domains: rebuilt.domains, source_sha256: rebuilt.source_sha256 };
  } catch {
    return null;
  }
}
