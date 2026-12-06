import crypto from 'crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

// Development may use an ephemeral key, but production must provide a stable
// secret so restarts never silently invalidate or re-sign existing sessions.
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

function validateSigningSecret(value: string, name: string): string {
  const secret = value.trim();
  if (secret.length < 32 || /replace-with|change-me|placeholder|example-secret/i.test(secret)) {
    throw new Error(`${name} must contain at least 32 characters.`);
  }
  return secret;
}

function getSigningKey(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured) return validateSigningSecret(configured, 'SESSION_SECRET');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET is required in production; refusing an ephemeral signing key.');
  }
  return EPHEMERAL_SIGNING_KEY;
}

/**
 * SESSION_SECRET signs new tokens. SESSION_SECRET_PREVIOUS is a single,
 * temporary verification-only key during rotation; remove it after the
 * maximum 12-hour token lifetime has elapsed. Never sign with the old key.
 */
function getVerificationKeys(): string[] {
  const current = getSigningKey();
  const previousValue = process.env.SESSION_SECRET_PREVIOUS?.trim();
  if (!previousValue) return [current];
  const previous = validateSigningSecret(previousValue, 'SESSION_SECRET_PREVIOUS');
  if (previous === current) throw new Error('SESSION_SECRET_PREVIOUS must differ from SESSION_SECRET.');
  return [current, previous];
}

export function hashSecret(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifySecret(plain: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(plain, salt, 64);
  const originalBuf = Buffer.from(originalHex, 'hex');
  if (derived.length !== originalBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, originalBuf);
}

export interface SessionTokenPayload {
  uid: string;
  email: string;
  role: string;
  sid: string;
  authProvider?: 'local' | 'supabase';
  externalAuthUserId?: string | null;
  externalAuthSessionId?: string | null;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionTokenPayload, 'exp'>): string {
  const fullPayload: SessionTokenPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;

  const sigBuf = Buffer.from(sig, 'base64url');
  let signatureValid = false;
  try {
    for (const key of getVerificationKeys()) {
      const expected = crypto.createHmac('sha256', key).update(encoded).digest();
      if (sigBuf.length === expected.length && crypto.timingSafeEqual(sigBuf, expected)) {
        signatureValid = true;
      }
    }
  } catch {
    return null;
  }
  if (!signatureValid) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionTokenPayload>;
    const allowedRoles = new Set(['owner', 'steward', 'love', 'restricted', 'suspended']);
    if (
      typeof parsed.uid !== 'string' || !parsed.uid.trim() ||
      typeof parsed.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.email) ||
      typeof parsed.role !== 'string' || !allowedRoles.has(parsed.role) ||
      typeof parsed.sid !== 'string' || !/^[0-9a-f-]{36}$/i.test(parsed.sid) ||
      (parsed.authProvider !== undefined && parsed.authProvider !== 'local' && parsed.authProvider !== 'supabase') ||
      (parsed.externalAuthUserId !== undefined && parsed.externalAuthUserId !== null && (typeof parsed.externalAuthUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.externalAuthUserId))) ||
      (parsed.externalAuthSessionId !== undefined && parsed.externalAuthSessionId !== null && (typeof parsed.externalAuthSessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.externalAuthSessionId))) ||
      (parsed.authProvider === 'supabase' && !parsed.externalAuthUserId) ||
      (parsed.authProvider === 'local' && (parsed.externalAuthUserId != null || parsed.externalAuthSessionId != null)) ||
      (parsed.authProvider === undefined && (parsed.externalAuthUserId != null || parsed.externalAuthSessionId != null)) ||
      !Number.isSafeInteger(parsed.exp) || (parsed.exp as number) <= Date.now()
    ) return null;
    return parsed as SessionTokenPayload;
  } catch {
    return null;
  }
}

let cachedSupabaseAdmin: SupabaseClient | null | undefined = undefined;

export function getNormalizedSupabaseUrl(): string | null {
  const raw = process.env.SUPABASE_URL?.trim();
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

export function getSupabaseAdmin(): SupabaseClient | null {
  if (cachedSupabaseAdmin !== undefined) {
    return cachedSupabaseAdmin;
  }
  const url = getNormalizedSupabaseUrl();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) {
    cachedSupabaseAdmin = null;
    return null;
  }
  cachedSupabaseAdmin = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedSupabaseAdmin;
}

export function getSupabaseAnon(): SupabaseClient | null {
  const url = getNormalizedSupabaseUrl();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    return null;
  }
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getNormalizedSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function getSafeErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    // Strip any accidental env/token patterns before sending to client
    return err.message.replace(/(AIza|sk-|eyJ)[A-Za-z0-9_\-.]+/g, '[redacted]');
  }
  return 'An unexpected server error occurred.';
}
