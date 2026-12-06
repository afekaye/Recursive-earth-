export interface CanonicalIdentity {
  id: string;
  email: string;
  role: string;
}

export interface VerifiedAuthIdentity {
  authUserId: string;
  email: string;
}

export interface IdentityResolution {
  internalIdentity: CanonicalIdentity;
  externalAuthUserId: string;
}

/**
 * Identity boundary adapter. The external Auth UUID is accepted only after
 * Supabase has verified its access token and the canonical mapping resolver
 * returns the corresponding internal Recursive Earth identity UUID.
 */
export class IdentityRepository<T extends CanonicalIdentity = CanonicalIdentity> {
  constructor(
    private readonly resolveMappedInternalId: (verifiedAuthUserId: string) => Promise<string | null>,
    private readonly findCanonicalIdentityById: (internalIdentityId: string) => T | null
  ) {}

  async resolveVerifiedAuthIdentity(
    verified: VerifiedAuthIdentity
  ): Promise<{ internalIdentity: T; externalAuthUserId: string } | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(verified.authUserId)) {
      return null;
    }
    const email = verified.email.trim().toLowerCase();
    if (!email) return null;

    const internalId = await this.resolveMappedInternalId(verified.authUserId);
    if (!internalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(internalId)) {
      return null;
    }
    const identity = this.findCanonicalIdentityById(internalId);
    if (!identity || identity.id !== internalId ||
        identity.email.trim().toLowerCase() !== email ||
        identity.role === 'suspended') {
      return null;
    }
    return {
      internalIdentity: identity,
      externalAuthUserId: verified.authUserId,
    };
  }
}
