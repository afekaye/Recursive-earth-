/**
 * Ends the short-lived Supabase Auth session created only to verify a
 * password login. Recursive Earth then issues its own independent session.
 * No access or refresh token is persisted by this module.
 */
export interface SupabaseAuthAdminSignOutClient {
  auth: {
    admin: {
      signOut(jwt: string, scope: 'local'): Promise<{ data?: unknown; error: unknown }>;
    };
  };
}

export async function revokeTemporarySupabaseLoginSession(
  client: SupabaseAuthAdminSignOutClient | null,
  verifiedAccessToken: string
): Promise<boolean> {
  if (!client || typeof verifiedAccessToken !== 'string' || verifiedAccessToken.length < 20 ||
      verifiedAccessToken.length > 8192 || verifiedAccessToken.split('.').length !== 3) {
    return false;
  }
  try {
    const { error } = await client.auth.admin.signOut(verifiedAccessToken, 'local');
    return !error;
  } catch {
    return false;
  }
}
