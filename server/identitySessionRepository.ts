import fs from 'node:fs';
import path from 'node:path';
import { commitStateFiles, recoverStateCommit } from './stateCommitJournal.ts';

export interface LegacyIdentityState {
  owner_email: string;
  owner_claimed: boolean;
  users: Array<{ id: string; email: string; password_hash?: string | null }>;
}

export interface IdentityAccountCredential {
  user_id: string;
  email: string;
  password_hash: string | null;
  supabase_auth_user_id?: string | null;
}

export interface PersistedAuthSession {
  id: string;
  user_id: string;
  issued_at: string;
  expires_at: string;
  revoked_at: string | null;
}

interface IdentitySessionDocument {
  schema_version: 1;
  owner_email: string;
  owner_claimed: boolean;
  accounts: Array<IdentityAccountCredential & { supabase_auth_user_id: string | null }>;
  sessions: PersistedAuthSession[];
}

const MAX_ACCOUNTS = 10_000;
const MAX_SESSIONS = 100_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function validateDocument(value: unknown): IdentitySessionDocument {
  if (!isRecord(value) || Object.keys(value).some((key) =>
    !['schema_version', 'owner_email', 'owner_claimed', 'accounts', 'sessions'].includes(key)) ||
    value.schema_version !== 1 || typeof value.owner_email !== 'string' ||
    !EMAIL.test(value.owner_email) || typeof value.owner_claimed !== 'boolean' ||
    !Array.isArray(value.accounts) || value.accounts.length > MAX_ACCOUNTS ||
    !Array.isArray(value.sessions) || value.sessions.length > MAX_SESSIONS) {
    throw new Error('Identity/session persistence document is invalid; authentication startup is blocked.');
  }
  const accountIds = new Set<string>();
  const emails = new Set<string>();
  const supabaseAuthIds = new Set<string>();
  const accounts = value.accounts.map((item): IdentityAccountCredential & { supabase_auth_user_id: string | null } => {
    if (!isRecord(item) || Object.keys(item).some((key) =>
      !['user_id', 'email', 'password_hash', 'supabase_auth_user_id'].includes(key)) ||
      typeof item.user_id !== 'string' || !UUID.test(item.user_id) ||
      typeof item.email !== 'string' || !EMAIL.test(item.email) ||
      !(item.password_hash === null || (typeof item.password_hash === 'string' &&
        /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(item.password_hash))) ||
      !(item.supabase_auth_user_id === undefined || item.supabase_auth_user_id === null ||
        (typeof item.supabase_auth_user_id === 'string' && UUID.test(item.supabase_auth_user_id)))) {
      throw new Error('Identity account record is invalid; authentication startup is blocked.');
    }
    const email = item.email.trim().toLowerCase();
    if (accountIds.has(item.user_id) || emails.has(email) ||
        (typeof item.supabase_auth_user_id === 'string' && supabaseAuthIds.has(item.supabase_auth_user_id))) {
      throw new Error('Duplicate identity account; authentication startup is blocked.');
    }
    accountIds.add(item.user_id);
    emails.add(email);
    if (typeof item.supabase_auth_user_id === 'string') supabaseAuthIds.add(item.supabase_auth_user_id);
    return {
      user_id: item.user_id, email, password_hash: item.password_hash,
      supabase_auth_user_id: item.supabase_auth_user_id ?? null,
    };
  });
  const sessionIds = new Set<string>();
  const sessions = value.sessions.map((item): PersistedAuthSession => {
    if (!isRecord(item) || Object.keys(item).some((key) =>
      !['id', 'user_id', 'issued_at', 'expires_at', 'revoked_at'].includes(key)) ||
      typeof item.id !== 'string' || !UUID.test(item.id) ||
      typeof item.user_id !== 'string' || !UUID.test(item.user_id) ||
      !validTimestamp(item.issued_at) || !validTimestamp(item.expires_at) ||
      !(item.revoked_at === null || validTimestamp(item.revoked_at)) ||
      Date.parse(item.expires_at) <= Date.parse(item.issued_at)) {
      throw new Error('Authentication session record is invalid; authentication startup is blocked.');
    }
    if (sessionIds.has(item.id) || !accountIds.has(item.user_id)) {
      throw new Error('Duplicate or orphaned authentication session; startup is blocked.');
    }
    sessionIds.add(item.id);
    return {
      id: item.id, user_id: item.user_id, issued_at: item.issued_at,
      expires_at: item.expires_at, revoked_at: item.revoked_at,
    };
  });
  return {
    schema_version: 1,
    owner_email: value.owner_email.trim().toLowerCase(),
    owner_claimed: value.owner_claimed,
    accounts,
    sessions,
  };
}

/**
 * Authentication-only persistence, outside the general application-state file.
 * This journaled file adapter is suitable for a persistent single host and
 * development. Production requires a durable shared adapter, not ephemeral disk.
 */
export class IdentitySessionRepository {
  private readonly filePath: string;
  private readonly lastGoodPath: string;
  private document: IdentitySessionDocument;

  constructor(options: { filePath: string; legacy?: LegacyIdentityState }) {
    if (process.env.NODE_ENV === 'production' &&
        process.env.RECURSIVE_EARTH_IDENTITY_STORE_MODE !== 'local-persistent') {
      throw new Error(
        'Production startup is blocked: configure a durable shared identity/session adapter. ' +
        'The local file adapter requires explicit RECURSIVE_EARTH_IDENTITY_STORE_MODE=local-persistent ' +
        'and is not suitable for ephemeral or multi-instance hosting.',
      );
    }
    this.filePath = path.resolve(options.filePath);
    this.lastGoodPath = `${this.filePath}.last-good`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    recoverStateCommit(this.filePath, this.lastGoodPath);
    if (fs.existsSync(this.filePath)) {
      let primary: IdentitySessionDocument | null = null;
      let primaryError: unknown = null;
      try {
        primary = validateDocument(JSON.parse(fs.readFileSync(this.filePath, 'utf8')));
      } catch (error) {
        primaryError = error;
      }

      if (primary) {
        this.document = primary;
        if (fs.existsSync(this.lastGoodPath)) {
          let lastGood: IdentitySessionDocument | null = null;
          try {
            lastGood = validateDocument(JSON.parse(fs.readFileSync(this.lastGoodPath, 'utf8')));
          } catch {
            // A validated primary can safely regenerate a damaged mirror.
          }
          if (lastGood && JSON.stringify(lastGood) !== JSON.stringify(primary)) {
            throw new Error('Identity primary and last-good generations do not match; authentication startup is blocked.');
          }
          if (!lastGood) this.persist(primary);
        } else {
          this.persist(primary);
        }
      } else {
        if (!fs.existsSync(this.lastGoodPath)) throw primaryError;
        const recovered = validateDocument(JSON.parse(fs.readFileSync(this.lastGoodPath, 'utf8')));
        this.persist(recovered);
        this.document = recovered;
      }
    } else if (fs.existsSync(this.lastGoodPath)) {
      const recovered = validateDocument(JSON.parse(fs.readFileSync(this.lastGoodPath, 'utf8')));
      this.persist(recovered);
      this.document = recovered;
    } else {
      if (!options.legacy || !Array.isArray(options.legacy.users) ||
          options.legacy.users.length === 0 || !options.legacy.users.some((u) => u.id && u.email)) {
        throw new Error('Identity persistence is missing and no verified legacy identity source is available.');
      }
      this.document = validateDocument({
        schema_version: 1,
        owner_email: options.legacy.owner_email,
        owner_claimed: options.legacy.owner_claimed,
        accounts: options.legacy.users.map((user) => ({
          user_id: user.id,
          email: user.email,
          password_hash: user.password_hash ?? null,
          supabase_auth_user_id: null,
        })),
        sessions: [],
      });
      this.persist();
    }
  }

  private persist(candidate: IdentitySessionDocument = this.document): void {
    commitStateFiles(this.filePath, this.lastGoodPath, JSON.stringify(candidate, null, 2));
  }

  getOwnerIdentity(): { email: string; claimed: boolean } {
    return { email: this.document.owner_email, claimed: this.document.owner_claimed };
  }

  setOwnerClaimed(claimed: boolean): void {
    const candidate = validateDocument({ ...this.document, owner_claimed: claimed });
    this.persist(candidate);
    this.document = candidate;
  }

  getCredential(userId: string): IdentityAccountCredential | null {
    const found = this.document.accounts.find((account) => account.user_id === userId);
    return found ? { ...found } : null;
  }

  getCredentialByEmail(email: string): IdentityAccountCredential | null {
    const normalized = email.trim().toLowerCase();
    const found = this.document.accounts.find((account) => account.email === normalized);
    return found ? { ...found } : null;
  }

  upsertCredential(account: IdentityAccountCredential): void {
    const normalizedEmail = account.email.trim().toLowerCase();
    const emailOwner = this.document.accounts.find((item) =>
      item.email === normalizedEmail && item.user_id !== account.user_id);
    if (emailOwner) {
      throw new Error('Email is already bound to a different local identity.');
    }
    const candidate = validateDocument({
      ...this.document,
      accounts: [
        ...this.document.accounts.filter((item) => item.user_id !== account.user_id),
        { ...account, email: normalizedEmail,
          supabase_auth_user_id: account.supabase_auth_user_id ??
            this.document.accounts.find((item) => item.user_id === account.user_id)?.supabase_auth_user_id ?? null },
      ],
    });
    this.persist(candidate);
    this.document = candidate;
  }

  claimOwnerCredential(account: IdentityAccountCredential): void {
    const normalizedEmail = account.email.trim().toLowerCase();
    if (normalizedEmail !== this.document.owner_email) {
      throw new Error('Owner credential email does not match the registered Owner identity.');
    }
    if (this.document.accounts.some((item) =>
      item.email === normalizedEmail && item.user_id !== account.user_id)) {
      throw new Error('Owner email is already bound to a different local identity.');
    }
    const candidate = validateDocument({
      ...this.document,
      owner_claimed: true,
      accounts: [
        ...this.document.accounts.filter((item) => item.user_id !== account.user_id),
        { ...account, email: normalizedEmail,
          supabase_auth_user_id: account.supabase_auth_user_id ??
            this.document.accounts.find((item) => item.user_id === account.user_id)?.supabase_auth_user_id ?? null },
      ],
    });
    this.persist(candidate);
    this.document = candidate;
  }

  upsertCredentialAndRevokeSessions(
    account: IdentityAccountCredential,
    now = new Date().toISOString(),
  ): void {
    const normalizedEmail = account.email.trim().toLowerCase();
    if (this.document.accounts.some((item) =>
      item.email === normalizedEmail && item.user_id !== account.user_id)) {
      throw new Error('Email is already bound to a different local identity.');
    }
    const candidate = validateDocument({
      ...this.document,
      accounts: [
        ...this.document.accounts.filter((item) => item.user_id !== account.user_id),
        { ...account, email: normalizedEmail,
          supabase_auth_user_id: account.supabase_auth_user_id ??
            this.document.accounts.find((item) => item.user_id === account.user_id)?.supabase_auth_user_id ?? null },
      ],
      sessions: this.document.sessions.map((session) =>
        session.user_id === account.user_id && session.revoked_at === null
          ? { ...session, revoked_at: now } : session),
    });
    this.persist(candidate);
    this.document = candidate;
  }

  removeCredential(userId: string): void {
    const account = this.document.accounts.find((item) => item.user_id === userId);
    if (!account) return;
    if (account.email === this.document.owner_email) {
      throw new Error('The registered Owner identity cannot be removed.');
    }
    if (this.document.sessions.some((session) => session.user_id === userId)) {
      throw new Error('Identity account with session history cannot be removed.');
    }
    const candidate = validateDocument({
      ...this.document,
      accounts: this.document.accounts.filter((item) => item.user_id !== userId),
    });
    this.persist(candidate);
    this.document = candidate;
  }

  linkSupabaseAuthIdentity(userId: string, email: string, authUserId: string): void {
    const normalizedEmail = email.trim().toLowerCase();
    if (!UUID.test(userId) || !UUID.test(authUserId) || !EMAIL.test(normalizedEmail)) {
      throw new Error('Verified Supabase identity mapping contains an invalid identifier.');
    }
    const current = this.document.accounts.find((item) => item.user_id === userId);
    if (current && current.email !== normalizedEmail) {
      throw new Error('Verified Supabase email does not match the local identity record.');
    }
    if (current?.supabase_auth_user_id && current.supabase_auth_user_id !== authUserId) {
      throw new Error('Local identity is already linked to a different Supabase Auth identity.');
    }
    if (current?.supabase_auth_user_id === authUserId) return;
    if (this.document.accounts.some((item) =>
      item.supabase_auth_user_id === authUserId && item.user_id !== userId)) {
      throw new Error('Supabase Auth identity is already linked to a different local identity.');
    }
    const candidate = validateDocument({
      ...this.document,
      accounts: [
        ...this.document.accounts.filter((item) => item.user_id !== userId),
        {
          user_id: userId, email: normalizedEmail,
          password_hash: current?.password_hash ?? null,
          supabase_auth_user_id: authUserId,
        },
      ],
    });
    this.persist(candidate);
    this.document = candidate;
  }

  createSession(userId: string, sessionId: string, issuedAt: string, expiresAt: string): void {
    if (!UUID.test(sessionId) || !UUID.test(userId) || !validTimestamp(issuedAt) ||
        !validTimestamp(expiresAt) || Date.parse(expiresAt) <= Date.parse(issuedAt) ||
        !this.document.accounts.some((account) => account.user_id === userId)) {
      throw new Error('Cannot persist an invalid or unlinked authentication session.');
    }
    if (this.document.sessions.some((session) => session.id === sessionId)) {
      throw new Error('Authentication session ID already exists.');
    }
    const retained = this.document.sessions.filter((session) =>
      session.revoked_at === null && Date.parse(session.expires_at) > Date.now());
    if (retained.length >= MAX_SESSIONS) {
      throw new Error('Authentication session capacity reached; refusing to discard active sessions.');
    }
    const candidate = validateDocument({
      ...this.document,
      sessions: [...retained, {
        id: sessionId, user_id: userId, issued_at: issuedAt,
        expires_at: expiresAt, revoked_at: null,
      }],
    });
    this.persist(candidate);
    this.document = candidate;
  }

  isSessionActive(sessionId: string, userId: string, now = Date.now()): boolean {
    const session = this.document.sessions.find((item) => item.id === sessionId);
    return Boolean(session && session.user_id === userId && session.revoked_at === null &&
      Date.parse(session.expires_at) > now);
  }

  isSessionRevoked(sessionId: string): boolean {
    return this.document.sessions.some((session) => session.id === sessionId &&
      session.revoked_at !== null);
  }

  revokeSession(sessionId: string, now = new Date().toISOString()): void {
    const session = this.document.sessions.find((item) => item.id === sessionId);
    if (!session || session.revoked_at !== null) return;
    const candidate = validateDocument({
      ...this.document,
      sessions: this.document.sessions.map((item) => item.id === sessionId
        ? { ...item, revoked_at: now } : item),
    });
    this.persist(candidate);
    this.document = candidate;
  }

  revokeAllSessions(userId: string, now = new Date().toISOString()): void {
    const changed = this.document.sessions.some((session) =>
      session.user_id === userId && session.revoked_at === null);
    if (!changed) return;
    const candidate = validateDocument({
      ...this.document,
      sessions: this.document.sessions.map((session) =>
        session.user_id === userId && session.revoked_at === null
          ? { ...session, revoked_at: now } : session),
    });
    this.persist(candidate);
    this.document = candidate;
  }

  getStatus(): { accounts: number; active_sessions: number; revoked_sessions: number } {
    const now = Date.now();
    return {
      accounts: this.document.accounts.length,
      active_sessions: this.document.sessions.filter((session) =>
        session.revoked_at === null && Date.parse(session.expires_at) > now).length,
      revoked_sessions: this.document.sessions.filter((session) => session.revoked_at !== null).length,
    };
  }
}
