const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type IdentityResolver = (
  verifiedAuthUserId: string,
) => Promise<{ data: unknown; error: unknown }>;

/**
 * Resolve a verified Supabase Auth UUID to the separate Recursive Earth
 * internal identity UUID. Never treat the two identity namespaces as equal.
 *
 * The resolver is injected so this boundary can be tested without network,
 * credentials, or a live Supabase project.
 */
export async function resolveInternalActorIdentity(
  verifiedAuthUserId: string,
  resolve: IdentityResolver,
): Promise<string | null> {
  if (!UUID_PATTERN.test(verifiedAuthUserId)) return null;

  try {
    const { data, error } = await resolve(verifiedAuthUserId);
    if (error || typeof data !== "string" || !UUID_PATTERN.test(data)) return null;
    return data;
  } catch {
    return null;
  }
}
