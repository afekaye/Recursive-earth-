import { createHash } from 'node:crypto';

export type OwnerSessionProvider = 'local_hmac_session' | 'supabase_verified_session';

/**
 * Trusted in-process authentication context. This must be constructed only by
 * the application authentication middleware after token verification. Never
 * deserialize this shape from an HTTP/IPC request.
 */
export interface TrustedOwnerSessionContext {
  readonly provider: OwnerSessionProvider;
  readonly internalUserId: string;
  readonly sessionId: string;
  /** Present only when verifySupabaseAccessToken produced it from verified claims. */
  readonly verifiedAuthUserId?: string;
}

export interface OwnerArchiveScope {
  readonly operation: string;
  readonly archiveId: string;
  readonly generation: number;
  readonly manifestSha256: string;
  readonly targetIdentity: string;
  readonly expectedPredecessorSha256: string | null;
  readonly expiresAtMs: number;
  readonly nonce: string;
  readonly authorizationId: string;
}

export interface CurrentOwnerUser {
  readonly id: string;
  readonly role: string;
}

export interface OwnerSessionAdapterDependencies {
  getCurrentUser(internalUserId: string): Promise<CurrentOwnerUser | null> | CurrentOwnerUser | null;
  isSessionRevoked(sessionId: string): Promise<boolean> | boolean;
  /** Required for Supabase provenance; resolves verified Auth UUID to canonical internal ID. */
  resolveSupabaseIdentity?(verifiedAuthUserId: string): Promise<string | null> | string | null;
  now?: () => number;
}

export interface OwnerSessionAuthorization {
  readonly ok: true;
  readonly principalId: string;
  readonly provider: OwnerSessionProvider;
  readonly sessionBindingSha256: string;
  readonly operation: string;
  readonly archiveId: string;
  readonly generation: number;
  readonly manifestSha256: string;
  readonly targetIdentity: string;
  readonly expectedPredecessorSha256: string | null;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly nonce: string;
  readonly authorizationId: string;
}

export type OwnerSessionAuthorizationResult =
  | OwnerSessionAuthorization
  | { readonly ok: false; readonly reason:
      | 'invalid_context'
      | 'invalid_scope'
      | 'expired_or_excessive_scope'
      | 'user_unavailable'
      | 'not_owner'
      | 'session_revoked'
      | 'session_state_unavailable'
      | 'identity_mismatch'
      | 'identity_unavailable' };

const MAX_AUTHORIZATION_TTL_MS = 60_000;
const trustedAuthorizationObjects = new WeakSet<object>();

/** Runtime provenance check: a structurally forged/deserialized authorization is not trusted. */
export function isTrustedOwnerSessionAuthorization(value: unknown): value is OwnerSessionAuthorization {
  return !!value && typeof value === 'object' && trustedAuthorizationObjects.has(value as object);
}
const SHA256_HEX = /^[a-f0-9]{64}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/;

/**
 * Revalidates a trusted application session immediately before a privileged
 * archive operation. It is intentionally a pure adapter: it does not create
 * credentials, sign capabilities, consume nonces, open IPC, or persist state.
 */
export async function authorizeOwnerArchiveSession(
  context: TrustedOwnerSessionContext,
  scope: OwnerArchiveScope,
  dependencies: OwnerSessionAdapterDependencies
): Promise<OwnerSessionAuthorizationResult> {
  if (
    !context ||
    (context.provider !== 'local_hmac_session' && context.provider !== 'supabase_verified_session') ||
    typeof context.internalUserId !== 'string' ||
    !context.internalUserId.trim() ||
    typeof context.sessionId !== 'string' ||
    !context.sessionId.trim()
  ) return { ok: false, reason: 'invalid_context' };

  if (
    !scope ||
    !SAFE_ID.test(scope.operation) ||
    !SAFE_ID.test(scope.archiveId) ||
    !Number.isSafeInteger(scope.generation) ||
    scope.generation < 0 ||
    !SHA256_HEX.test(scope.manifestSha256) ||
    !SAFE_ID.test(scope.targetIdentity) ||
    (scope.expectedPredecessorSha256 !== null && !SHA256_HEX.test(scope.expectedPredecessorSha256)) ||
    !SAFE_ID.test(scope.nonce) ||
    !SAFE_ID.test(scope.authorizationId) ||
    !Number.isSafeInteger(scope.expiresAtMs)
  ) return { ok: false, reason: 'invalid_scope' };

  const now = (dependencies.now || Date.now)();
  if (scope.expiresAtMs <= now || scope.expiresAtMs > now + MAX_AUTHORIZATION_TTL_MS) {
    return { ok: false, reason: 'expired_or_excessive_scope' };
  }

  // Re-fetch current role and revocation state at authorization time. Neither
  // the role claim nor the initial middleware decision is treated as current.
  let user: CurrentOwnerUser | null;
  try {
    user = await dependencies.getCurrentUser(context.internalUserId);
  } catch {
    return { ok: false, reason: 'user_unavailable' };
  }
  if (!user || user.id !== context.internalUserId) {
    return { ok: false, reason: 'user_unavailable' };
  }
  if (user.role !== 'owner') return { ok: false, reason: 'not_owner' };
  let revoked: boolean;
  try {
    revoked = await dependencies.isSessionRevoked(context.sessionId);
  } catch {
    return { ok: false, reason: 'session_state_unavailable' };
  }
  if (revoked) return { ok: false, reason: 'session_revoked' };

  if (context.provider === 'supabase_verified_session') {
    if (
      typeof context.verifiedAuthUserId !== 'string' ||
      !context.verifiedAuthUserId.trim() ||
      !dependencies.resolveSupabaseIdentity
    ) return { ok: false, reason: 'identity_unavailable' };
    let canonicalId: string | null;
    try {
      canonicalId = await dependencies.resolveSupabaseIdentity(context.verifiedAuthUserId);
    } catch {
      return { ok: false, reason: 'identity_unavailable' };
    }
    if (!canonicalId) return { ok: false, reason: 'identity_unavailable' };
    if (canonicalId !== context.internalUserId) {
      return { ok: false, reason: 'identity_mismatch' };
    }
  } else if (context.verifiedAuthUserId !== undefined) {
    // Do not permit provider downgrade or mixed provenance.
    return { ok: false, reason: 'invalid_context' };
  }

  const sessionBindingSha256 = createHash('sha256')
    .update('recursive-earth:owner-archive-session:v1\0')
    .update(context.provider)
    .update('\0')
    .update(context.internalUserId)
    .update('\0')
    .update(context.sessionId)
    .update('\0')
    .update(context.provider === 'supabase_verified_session' ? context.verifiedAuthUserId! : 'local')
    .digest('hex');

  const authorization: OwnerSessionAuthorization = Object.freeze({
    ok: true,
    principalId: context.internalUserId,
    provider: context.provider,
    sessionBindingSha256,
    operation: scope.operation,
    archiveId: scope.archiveId,
    generation: scope.generation,
    manifestSha256: scope.manifestSha256.toLowerCase(),
    targetIdentity: scope.targetIdentity,
    expectedPredecessorSha256: scope.expectedPredecessorSha256,
    issuedAtMs: now,
    expiresAtMs: scope.expiresAtMs,
    nonce: scope.nonce,
    authorizationId: scope.authorizationId,
  });
  trustedAuthorizationObjects.add(authorization);
  return authorization;
}
