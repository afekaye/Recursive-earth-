export interface ApplicationSessionInput {
  sid: string;
  userId: string;
  token: string;
  expiresAt: number;
  authProvider: 'local' | 'supabase';
  externalAuthUserId?: string | null;
  externalAuthSessionId?: string | null;
}

export interface ApplicationSessionRevocationInput {
  sid: string;
  userId: string;
  token: string;
}

/**
 * Async persistence contract shared by the local durable adapter and the
 * proposal-only Supabase adapter. This boundary owns login sessions only;
 * it must never become the general application-state repository.
 */
export interface SessionPersistence {
  issue(input: ApplicationSessionInput): Promise<boolean>;
  authorize(input: ApplicationSessionInput): Promise<boolean>;
  revoke(input: ApplicationSessionRevocationInput): Promise<boolean>;
  revokeExternalAuthSession(externalAuthUserId: string, externalAuthSessionId: string): Promise<number>;
}
