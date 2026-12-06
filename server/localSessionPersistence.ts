import { SessionRepository } from './sessionRepository.ts';
import type { ApplicationSessionInput, ApplicationSessionRevocationInput, SessionPersistence } from './sessionPersistence.ts';

/** Async boundary adapter over the existing durable single-instance file store. */
export class LocalSessionPersistence implements SessionPersistence {
  constructor(private readonly repository: SessionRepository) {}

  async issue(input: ApplicationSessionInput): Promise<boolean> {
    return this.repository.issue(input);
  }

  async authorize(input: ApplicationSessionInput): Promise<boolean> {
    return this.repository.authorize(input);
  }

  async revoke(input: ApplicationSessionRevocationInput): Promise<boolean> {
    return this.repository.revokeExact(input);
  }

  async revokeExternalAuthSession(externalAuthUserId: string, externalAuthSessionId: string): Promise<number> {
    // Legacy session-linked rows only. New Supabase password logins revoke
    // their temporary upstream Auth session before issuing the app session.
    const records = this.repository.getRecordsForAuthSession(externalAuthUserId, externalAuthSessionId);
    return records ? this.repository.revokeExternalAuthSession(externalAuthSessionId) : 0;
  }
}
