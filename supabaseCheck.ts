import crypto from 'crypto';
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
  actorEmail = 'system@recursive.earth'
): Promise<SupabaseReadWriteCheckResult> {
  if (typeof window !== 'undefined') {
    throw new Error('verifySupabaseReadWrite must only execute on the server.');
  }

  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const supabaseUrl = normalizeSupabaseProjectUrl(process.env.SUPABASE_URL);
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const anonKeyConfigured = Boolean(process.env.SUPABASE_ANON_KEY?.trim());

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      ok: false,
      configured: false,
      anonKeyConfigured,
      readOk: false,
      writeOk: false,
      readBackOk: false,
      cleanupOk: false,
      latencyMs: Date.now() - startedAt,
      probeAuditId: null,
      details:
        'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured in server environment variables.',
      checkedAt,
    };
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  let readOk = false;
  let writeOk = false;
  let readBackOk = false;
  let cleanupOk = false;
  let probeAuditId: string | null = null;

  try {
    // 1. Non-destructive READ verification across core governance tables
    const { error: policyReadError } = await supabase
      .from('re_platform_policies')
      .select('id, updated_at')
      .limit(1);

    if (policyReadError) {
      return {
        ok: false,
        configured: true,
        anonKeyConfigured,
        readOk: false,
        writeOk: false,
        readBackOk: false,
        cleanupOk: false,
        latencyMs: Date.now() - startedAt,
        probeAuditId: null,
        details: `Read check failed on re_platform_policies: ${sanitizeError(policyReadError.message)}`,
        checkedAt,
      };
    }

    const { error: profileReadError } = await supabase
      .from('re_profiles')
      .select('id')
      .limit(1);

    if (profileReadError) {
      return {
        ok: false,
        configured: true,
        anonKeyConfigured,
        readOk: false,
        writeOk: false,
        readBackOk: false,
        cleanupOk: false,
        latencyMs: Date.now() - startedAt,
        probeAuditId: null,
        details: `Read check failed on re_profiles: ${sanitizeError(profileReadError.message)}`,
        checkedAt,
      };
    }

    readOk = true;

    // 2. Non-destructive WRITE verification (temporary diagnostic probe in re_audit_logs)
    const candidateId = crypto.randomUUID();
    const { error: writeError } = await supabase.from('re_audit_logs').insert({
      id: candidateId,
      actor_id: null,
      actor_email: actorEmail,
      event_type: 'SUPABASE_CONNECTIVITY_VERIFIED',
      severity: 'info',
      resource_type: 'database',
      resource_id: 'supabase_check',
      outcome: 'recorded',
      details: 'Server-side read/write connectivity check succeeded.',
      created_at: checkedAt,
    });

    if (writeError) {
      return {
        ok: false,
        configured: true,
        anonKeyConfigured,
        readOk: true,
        writeOk: false,
        readBackOk: false,
        cleanupOk: false,
        latencyMs: Date.now() - startedAt,
        probeAuditId: null,
        details: `Write check failed on re_audit_logs: ${sanitizeError(writeError.message)}`,
        checkedAt,
      };
    }

    writeOk = true;
    probeAuditId = candidateId;

    // 3. Read-back verification confirming persisted record visibility
    const { data: readBackRow, error: readBackError } = await supabase
      .from('re_audit_logs')
      .select('id, event_type')
      .eq('id', candidateId)
      .single();

    if (readBackError || !readBackRow || readBackRow.id !== candidateId) {
      return {
        ok: false,
        configured: true,
        anonKeyConfigured,
        readOk: true,
        writeOk: true,
        readBackOk: false,
        cleanupOk: false,
        latencyMs: Date.now() - startedAt,
        probeAuditId,
        details: `Read-back check failed after insert: ${sanitizeError(
          readBackError?.message || 'Probe record not returned'
        )}`,
        checkedAt,
      };
    }

    readBackOk = true;

    // 4. Safe cleanup of ONLY the temporary diagnostic probe row by exact UUID
    const { error: deleteError } = await supabase
      .from('re_audit_logs')
      .delete()
      .eq('id', candidateId)
      .eq('event_type', 'SUPABASE_CONNECTIVITY_VERIFIED')
      .eq('resource_id', 'supabase_check');

    cleanupOk = !deleteError;

    return {
      ok: true,
      configured: true,
      anonKeyConfigured,
      readOk,
      writeOk,
      readBackOk,
      cleanupOk,
      latencyMs: Date.now() - startedAt,
      probeAuditId,
      details: cleanupOk
        ? 'Supabase read, non-destructive write, read-back, and safe probe cleanup succeeded.'
        : `Supabase read, write, and read-back succeeded; probe cleanup warning: ${sanitizeError(deleteError?.message)}`,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      anonKeyConfigured,
      readOk,
      writeOk,
      readBackOk,
      cleanupOk,
      latencyMs: Date.now() - startedAt,
      probeAuditId,
      details: `Supabase connectivity exception: ${sanitizeError(err)}`,
      checkedAt,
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
    const protectedTables = [
      're_profiles',
      're_afekaye_sessions',
      're_audit_logs',
      're_descendants',
      're_platform_policies',
    ];

    let anonReadsBlocked = true;
    for (const table of protectedTables) {
      const { data, error } = await anonClient.from(table).select('id').limit(1);
      if (error) {
        const msg = error.message.toLowerCase();
        const isRlsOrAuthDenial =
          error.code === '42501' ||
          msg.includes('permission denied') ||
          msg.includes('row-level security') ||
          msg.includes('insufficient_privilege');

        if (!isRlsOrAuthDenial) {
          return {
            ok: false,
            anonKeyConfigured: true,
            anonReadsBlocked: false,
            anonWritesBlocked: false,
            details: `RLS verification aborted on ${table} due to non-RLS error: ${sanitizeError(error.message)}`,
          };
        }
      } else if (Array.isArray(data) && data.length > 0) {
        anonReadsBlocked = false;
      }
    }

    // Verify anon write rejection specifically by RLS/permission policy on re_audit_logs
    const { error: writeErr } = await anonClient.from('re_audit_logs').insert({
      id: crypto.randomUUID(),
      actor_email: 'anon-probe@recursive.earth',
      event_type: 'RLS_ANON_WRITE_PROBE',
      severity: 'info',
      resource_type: 'database',
      outcome: 'denied',
      details: 'Should be rejected by RLS',
    });

    if (!writeErr) {
      return {
        ok: false,
        anonKeyConfigured: true,
        anonReadsBlocked,
        anonWritesBlocked: false,
        details: 'RLS warning: unauthenticated anon client write succeeded when it must be rejected.',
      };
    }

    const writeMsg = writeErr.message.toLowerCase();
    const isWriteRlsDenial =
      writeErr.code === '42501' ||
      writeMsg.includes('row-level security') ||
      writeMsg.includes('permission denied') ||
      writeMsg.includes('violates row-level security policy');

    if (!isWriteRlsDenial) {
      return {
        ok: false,
        anonKeyConfigured: true,
        anonReadsBlocked: false,
        anonWritesBlocked: false,
        details: `RLS write probe failed with non-RLS error: ${sanitizeError(writeErr.message)}`,
      };
    }

    return {
      ok: anonReadsBlocked,
      anonKeyConfigured: true,
      anonReadsBlocked,
      anonWritesBlocked: true,
      details: anonReadsBlocked
        ? 'RLS verified: unauthenticated anon client received 0 protected rows and write attempt was rejected by row-level security.'
        : 'RLS warning: anon client read returned protected rows.',
    };
  } catch (err) {
    return {
      ok: false,
      anonKeyConfigured: true,
      anonReadsBlocked: false,
      anonWritesBlocked: false,
      details: `RLS verification error: ${sanitizeError(err)}`,
    };
  }
}

