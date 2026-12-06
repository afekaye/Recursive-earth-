import crypto from 'node:crypto';

export interface SupabaseRpcClient {
  rpc(
    functionName: string,
    args: Record<string, unknown>
  ): Promise<{ data: unknown; error: unknown }>;
}

export interface SupabaseSessionInput {
  sid: string;
  userId: string;
  token: string;
  expiresAt: number;
  authProvider: 'local' | 'supabase';
  externalAuthUserId?: string | null;
  externalAuthSessionId?: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function tokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validInput(input: SupabaseSessionInput): boolean {
  if (!UUID_PATTERN.test(input.sid) || !UUID_PATTERN.test(input.userId) ||
      typeof input.token !== 'string' || input.token.length === 0 ||
      !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now()) return false;
  if (input.authProvider === 'local') {
    return !input.externalAuthUserId && !input.externalAuthSessionId;
  }
  return input.authProvider === 'supabase' &&
    typeof input.externalAuthUserId === 'string' && UUID_PATTERN.test(input.externalAuthUserId) &&
    (input.externalAuthSessionId == null || (typeof input.externalAuthSessionId === 'string' && UUID_PATTERN.test(input.externalAuthSessionId)));
}

/**
 * Supabase-backed implementation of the dedicated authentication-session
 * boundary. This adapter is intentionally not wired into server middleware
 * until its proposal migrations are separately approved and installed.
 *
 * It sends only token SHA-256 fingerprints to RPCs, never raw credentials.
 */
export class SupabaseSessionRepository {
  constructor(private readonly client: SupabaseRpcClient) {}

  async resolveInternalIdentityId(externalAuthUserId: string): Promise<string | null> {
    if (!UUID_PATTERN.test(externalAuthUserId)) return null;
    try {
      const { data, error } = await this.client.rpc('re_recursive_earth_resolve_identity', {
        p_external_auth_user_id: externalAuthUserId,
      });
      return !error && typeof data === 'string' && UUID_PATTERN.test(data) ? data : null;
    } catch {
      return null;
    }
  }

  async issue(input: SupabaseSessionInput): Promise<boolean> {
    if (!validInput(input)) return false;
    const issuedAt = new Date().toISOString();
    try {
      const { data, error } = await this.client.rpc('re_recursive_earth_session_issue', {
        p_session_id: input.sid,
        p_identity_id: input.userId,
        p_auth_provider: input.authProvider,
        p_external_auth_user_id: input.externalAuthUserId ?? null,
        p_external_auth_session_id: input.externalAuthSessionId ?? null,
        p_token_sha256: tokenFingerprint(input.token),
        p_issued_at: issuedAt,
        p_expires_at: new Date(input.expiresAt).toISOString(),
      });
      return !error && data === true;
    } catch {
      return false;
    }
  }

  async authorize(input: SupabaseSessionInput): Promise<boolean> {
    if (!validInput(input)) return false;
    try {
      const { data, error } = await this.client.rpc('re_recursive_earth_session_authorize', {
        p_session_id: input.sid,
        p_identity_id: input.userId,
        p_auth_provider: input.authProvider,
        p_external_auth_user_id: input.externalAuthUserId ?? null,
        p_external_auth_session_id: input.externalAuthSessionId ?? null,
        p_token_sha256: tokenFingerprint(input.token),
      });
      return !error && data === true;
    } catch {
      return false;
    }
  }

  async revoke(input: Pick<SupabaseSessionInput, 'sid' | 'userId' | 'token'>): Promise<boolean> {
    if (!UUID_PATTERN.test(input.sid) || !UUID_PATTERN.test(input.userId) ||
        typeof input.token !== 'string' || input.token.length === 0) return false;
    try {
      const { data, error } = await this.client.rpc('re_recursive_earth_session_revoke', {
        p_session_id: input.sid,
        p_identity_id: input.userId,
        p_token_sha256: tokenFingerprint(input.token),
      });
      return !error && data === true;
    } catch {
      return false;
    }
  }

  async revokeExternalAuthSession(
    externalAuthUserId: string,
    externalAuthSessionId: string
  ): Promise<number> {
    if (!UUID_PATTERN.test(externalAuthUserId) || !UUID_PATTERN.test(externalAuthSessionId)) return 0;
    try {
      const { data, error } = await this.client.rpc('re_recursive_earth_session_revoke_auth_session', {
        p_external_auth_user_id: externalAuthUserId,
        p_external_auth_session_id: externalAuthSessionId,
      });
      return !error && Number.isSafeInteger(data) && Number(data) >= 0 ? Number(data) : 0;
    } catch {
      return 0;
    }
  }
}
