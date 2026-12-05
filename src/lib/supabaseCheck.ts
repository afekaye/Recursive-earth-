import { createClient } from '@supabase/supabase-js';

export interface SupabaseReadWriteCheckResult {
  ok: boolean;
  configured: boolean;
  anonKeyConfigured: boolean;
  readOk: boolean;
  writeOk: boolean;
  readBackOk: boolean;
  cleanupOk: boolean;
  latencyMs: number;
  probeAuditId: string | null;
  details: string;
  checkedAt: string;
}

function sanitizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return msg.replace(/(AIza|sk-|eyJ|sbp_)[A-Za-z0-9_\-.]+/g, '[redacted]');
}

function normalizeSupabaseProjectUrl(rawUrl: string | undefined): string | null {
  const raw = rawUrl?.trim();
  if (!raw) return null;
  const unquoted =
    (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
      ? raw.slice(1, -1).trim()
      : raw;
  try {
    const parsed = new URL(unquoted);
    if (parsed.hostname.endsWith('.supabase.co')) {
      return parsed.origin;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return unquoted;
  }
}

/**
 * Server-side connectivity check against the existing Supabase project.
 * Must ONLY execute in Node.js server contexts where privileged env vars exist.
 */
export async function verifySupabaseReadWrite(
  _actorEmail = 'system@recursive.earth'
): Promise<SupabaseReadWriteCheckResult> {
  if (typeof window !== 'undefined') {
    throw new Error('verifySupabaseReadWrite must only execute on the server.');
  }

  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const supabaseUrl = normalizeSupabaseProjectUrl(process.env.SUPABASE_URL);
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const anonKeyConfigured = Boolean(process.env.SUPABASE_ANON_KEY?.trim());

  const base = {
    configured: Boolean(supabaseUrl && serviceRoleKey),
    anonKeyConfigured,
    readOk: false,
    writeOk: false,
    readBackOk: false,
    cleanupOk: false,
    latencyMs: 0,
    probeAuditId: null as string | null,
    checkedAt,
  };

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      ...base,
      ok: false,
      latencyMs: Date.now() - startedAt,
      details: 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured in server environment variables.',
    };
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Read-only checks use the real canonical live schema. The previous probe
  // wrote to re_* tables that do not exist in the connected project.
  const liveChecks = [
    { table: 'identities', column: 'id' },
    { table: 'app_instances', column: 'id' },
    { table: 'app_owners', column: 'app_id' },
    { table: 'app_access', column: 'app_id' },
    { table: 'recursive_earth_root_registry', column: 'id' },
  ] as const;

  try {
    for (const check of liveChecks) {
      const { error } = await supabase.from(check.table).select(check.column).limit(1);
      if (error) {
        return {
          ...base,
          ok: false,
          latencyMs: Date.now() - startedAt,
          details: `Read-only live-schema check failed on ${check.table}: ${sanitizeError(error.message)}`,
        };
      }
    }

    return {
      ...base,
      ok: false,
      readOk: true,
      latencyMs: Date.now() - startedAt,
      details: 'Read-only checks against the canonical live schema succeeded. Write/read-back/cleanup were not attempted because the typed compatibility bridge is not installed; cloud synchronization remains disabled.',
    };
  } catch (err) {
    return {
      ...base,
      ok: false,
      latencyMs: Date.now() - startedAt,
      details: `Supabase read-only compatibility check exception: ${sanitizeError(err)}`,
    };
  }
}

export interface SupabaseUrlShape {
  validSyntax: boolean;
  protocolHttps: boolean;
  hasExtraPath: boolean;
  isSupabaseCoHost: boolean;
  isDashboardUrl: boolean;
  hasSurroundingQuotes: boolean;
}

export function inspectSupabaseUrlShape(): SupabaseUrlShape {
  if (typeof window !== 'undefined') {
    throw new Error('inspectSupabaseUrlShape must only execute on the server.');
  }
  const raw = process.env.SUPABASE_URL?.trim() || '';
  const hasSurroundingQuotes =
    (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"));
  const cleaned = hasSurroundingQuotes ? raw.slice(1, -1).trim() : raw;
  try {
    const parsed = new URL(cleaned);
    return {
      validSyntax: true,
      protocolHttps: parsed.protocol === 'https:',
      hasExtraPath: parsed.pathname !== '/' && parsed.pathname !== '',
      isSupabaseCoHost: parsed.hostname.endsWith('.supabase.co'),
      isDashboardUrl: parsed.hostname === 'supabase.com' || parsed.hostname.endsWith('.supabase.com'),
      hasSurroundingQuotes,
    };
  } catch {
    return {
      validSyntax: false,
      protocolHttps: false,
      hasExtraPath: false,
      isSupabaseCoHost: false,
      isDashboardUrl: false,
      hasSurroundingQuotes,
    };
  }
}

export interface SupabaseRlsCheckResult {
  ok: boolean;
  anonKeyConfigured: boolean;
  anonReadsBlocked: boolean;
  anonWritesBlocked: boolean;
  anonWritesTested: boolean;
  details: string;
}

/**
 * Verifies Row Level Security (RLS) using the unauthenticated anon client.
 * Unauthorized/anonymous clients must receive 0 rows on protected tables and be denied writes
 * specifically by RLS/permission policies (not URL/transport/schema errors).
 */
export async function verifySupabaseRlsProtection(): Promise<SupabaseRlsCheckResult> {
  if (typeof window !== 'undefined') {
    throw new Error('verifySupabaseRlsProtection must only execute on the server.');
  }

  const supabaseUrl = normalizeSupabaseProjectUrl(process.env.SUPABASE_URL);
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !anonKey) {
    return {
      ok: false,
      anonKeyConfigured: false,
      anonReadsBlocked: false,
      anonWritesBlocked: false,
      anonWritesTested: false,
      details: 'SUPABASE_URL or SUPABASE_ANON_KEY is not configured.',
    };
  }

  const anonClient = createClient(supabaseUrl, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  try {
    // Read-only check against the known-populated, Owner-protected root registry.
    // Never issue an anonymous INSERT: a broken policy could create persistent data.
    const { data, error, count } = await anonClient
      .from('recursive_earth_root_registry')
      .select('id', { count: 'exact' })
      .limit(1);

    if (error) {
      const message = error.message.toLowerCase();
      const denied =
        error.code === '42501' ||
        message.includes('permission denied') ||
        message.includes('row-level security') ||
        message.includes('insufficient_privilege');

      return {
        ok: denied,
        anonKeyConfigured: true,
        anonReadsBlocked: denied,
        anonWritesBlocked: false,
        anonWritesTested: false,
        details: denied
          ? 'Anonymous access to the protected root registry is blocked at the database grant/RLS boundary. No write probe was attempted.'
          : `Read-only RLS check could not be completed: ${sanitizeError(error.message)}`,
      };
    }

    if ((count ?? 0) > 0 || (data?.length ?? 0) > 0) {
      return {
        ok: false,
        anonKeyConfigured: true,
        anonReadsBlocked: false,
        anonWritesBlocked: false,
        anonWritesTested: false,
        details: 'Security failure: anonymous access returned protected root-registry rows. No write probe was attempted.',
      };
    }

    return {
      ok: false,
      anonKeyConfigured: true,
      anonReadsBlocked: false,
      anonWritesBlocked: false,
      anonWritesTested: false,
      details: 'The protected root registry returned no rows; an empty result cannot distinguish RLS filtering from an empty table. No write probe was attempted.',
    };
  } catch (err) {
    return {
      ok: false,
      anonKeyConfigured: true,
      anonReadsBlocked: false,
      anonWritesBlocked: false,
      anonWritesTested: false,
      details: `Read-only RLS verification error: ${sanitizeError(err)}`,
    };
  }
}
