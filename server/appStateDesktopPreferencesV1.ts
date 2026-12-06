import crypto from 'node:crypto';

export const APP_STATE_DESKTOP_PREFERENCES_VERSION = 1 as const;
export const APP_STATE_DESKTOP_MAX_USERS = 1_000;

export type DesktopThemeV1 =
  | 'sovereign-obsidian'
  | 'quantum-cryostat'
  | 'afekaye-amber'
  | 'lunar-slate';

export interface AppStateDesktopPreferencesV1 {
  theme: DesktopThemeV1;
  pinned_app_ids: string[];
  desktop_shortcut_ids: string[];
  recent_app_ids: string[];
  favorite_app_ids: string[];
  compact_dock: boolean;
  show_desktop_clock_widget: boolean;
  updated_at: string;
}

export interface AppStateDesktopProjectionV1 {
  schema_version: 1;
  domains: { desktop_preferences?: Record<string, AppStateDesktopPreferencesV1> };
  source_sha256: string;
}

const THEMES = new Set<DesktopThemeV1>([
  'sovereign-obsidian', 'quantum-cryostat', 'afekaye-amber', 'lunar-slate',
]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTACT = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?\d[\d .()/-]{7,}\d)|https?:\/\/|-----BEGIN)/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const KEYS = new Set([
  'theme', 'pinned_app_ids', 'desktop_shortcut_ids', 'recent_app_ids',
  'favorite_app_ids', 'compact_dock', 'show_desktop_clock_widget', 'updated_at',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID.test(value) || CONTROL.test(value) || CONTACT.test(value)) {
    throw new Error(`Invalid desktop preference ${field}.`);
  }
  return value;
}

function validList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) {
    throw new Error(`Invalid desktop preference ${field} collection.`);
  }
  const result = value.map((item) => validId(item, field));
  if (new Set(result).size !== result.length) {
    throw new Error(`Duplicate desktop preference ${field} entry.`);
  }
  return result;
}

function validTimestamp(value: unknown): string {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) {
    throw new Error('Invalid desktop preference updated_at.');
  }
  return value;
}

function projectPreferences(value: unknown): AppStateDesktopPreferencesV1 {
  if (!isRecord(value)) throw new Error('Desktop preferences must be a plain object.');
  for (const key of Object.keys(value)) {
    if (!KEYS.has(key)) throw new Error(`Unknown desktop preference field: ${key}.`);
  }
  if (typeof value.theme !== 'string' || !THEMES.has(value.theme as DesktopThemeV1)) {
    throw new Error('Invalid desktop preference theme.');
  }
  if (typeof value.compact_dock !== 'boolean' || typeof value.show_desktop_clock_widget !== 'boolean') {
    throw new Error('Invalid desktop preference display flags.');
  }
  return {
    theme: value.theme as DesktopThemeV1,
    pinned_app_ids: validList(value.pinned_app_ids, 'pinned_app_ids', 24),
    desktop_shortcut_ids: validList(value.desktop_shortcut_ids, 'desktop_shortcut_ids', 32),
    recent_app_ids: validList(value.recent_app_ids, 'recent_app_ids', 24),
    favorite_app_ids: validList(value.favorite_app_ids, 'favorite_app_ids', 32),
    compact_dock: value.compact_dock,
    show_desktop_clock_widget: value.show_desktop_clock_widget,
    updated_at: validTimestamp(value.updated_at),
  };
}

function digest(domains: AppStateDesktopProjectionV1['domains']): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ schema_version: 1, domains }), 'utf8')
    .digest('hex');
}

/** User-keyed UI preferences only; no identity records or device credentials. */
export function buildAppStateDesktopProjectionV1(state: unknown): AppStateDesktopProjectionV1 {
  if (!isRecord(state) || Object.keys(state).some((key) => key !== 'desktop_preferences')) {
    throw new Error('Only desktop_preferences is approved for this projection.');
  }
  const domains: AppStateDesktopProjectionV1['domains'] = {};
  if (Object.prototype.hasOwnProperty.call(state, 'desktop_preferences')) {
    const source = state.desktop_preferences;
    if (!isRecord(source) || Object.keys(source).length > APP_STATE_DESKTOP_MAX_USERS) {
      throw new Error('Invalid desktop_preferences user map.');
    }
    const projected: Record<string, AppStateDesktopPreferencesV1> = {};
    for (const [userId, preferences] of Object.entries(source)) {
      const id = validId(userId, 'user reference');
      projected[id] = projectPreferences(preferences);
    }
    domains.desktop_preferences = projected;
  }
  return { schema_version: 1, domains, source_sha256: digest(domains) };
}

export function validateAppStateDesktopProjectionV1(value: unknown): AppStateDesktopProjectionV1 | null {
  if (!isRecord(value) || Object.keys(value).some((key) =>
        key !== 'schema_version' && key !== 'domains' && key !== 'source_sha256') ||
      value.schema_version !== 1 || !isRecord(value.domains) ||
      Object.keys(value.domains).some((key) => key !== 'desktop_preferences') ||
      typeof value.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.source_sha256)) return null;
  try {
    const domains: AppStateDesktopProjectionV1['domains'] = {};
    if (Object.prototype.hasOwnProperty.call(value.domains, 'desktop_preferences')) {
      const source = value.domains.desktop_preferences;
      if (!isRecord(source) || Object.keys(source).length > APP_STATE_DESKTOP_MAX_USERS) return null;
      const projected: Record<string, AppStateDesktopPreferencesV1> = {};
      for (const [userId, preferences] of Object.entries(source)) {
        projected[validId(userId, 'user reference')] = projectPreferences(preferences);
      }
      domains.desktop_preferences = projected;
    }
    const rebuilt = { schema_version: 1 as const, domains, source_sha256: digest(domains) };
    return rebuilt.source_sha256 === value.source_sha256 ? rebuilt : null;
  } catch {
    return null;
  }
}
