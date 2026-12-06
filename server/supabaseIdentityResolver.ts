import type { getSupabaseAdmin } from './security.ts';

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolve a previously verified Supabase Auth UUID to the distinct canonical
 * Recursive Earth identity UUID. This module contains no application-state
 * synchronization behavior.
 */
export async function resolveInternalIdentityId(
  sb: AdminClient,
  verifiedAuthUserId: string
): Promise<string | null> {
  if (!UUID_PATTERN.test(verifiedAuthUserId)) return null;
  try {
    const { data, error } = await sb.rpc('re_recursive_earth_resolve_identity', {
      p_external_auth_user_id: verifiedAuthUserId,
    });
    return !error && typeof data === 'string' && UUID_PATTERN.test(data) ? data : null;
  } catch {
    return null;
  }
}
