import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SessionRecord {
  sid: string;
  userId: string;
  tokenSha256: string;
  createdAt: string;
  expiresAt: number;
  revokedAt: string | null;
  authProvider: 'local' | 'supabase';
  externalAuthUserId: string | null;
  externalAuthSessionId: string | null;
}

interface SessionFile {
  schemaVersion: 1;
  sessions: SessionRecord[];
}

const DEFAULT_SESSION_FILE = path.resolve(
  process.env.RECURSIVE_EARTH_SESSION_FILE || '.recursive-earth-sessions.json'
);

function validRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.sid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.sid) &&
    typeof r.userId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.userId) &&
    typeof r.tokenSha256 === 'string' && /^[a-f0-9]{64}$/.test(r.tokenSha256) &&
    typeof r.createdAt === 'string' && Number.isSafeInteger(r.expiresAt) &&
    (r.revokedAt === null || typeof r.revokedAt === 'string') &&
    (r.authProvider === 'local' || r.authProvider === 'supabase') &&
    (r.externalAuthUserId === null || (typeof r.externalAuthUserId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.externalAuthUserId))) &&
    ((r.authProvider === 'local' && r.externalAuthUserId === null && r.externalAuthSessionId === null) || (r.authProvider === 'supabase' && r.externalAuthUserId !== null && (r.externalAuthSessionId === null || (typeof r.externalAuthSessionId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.externalAuthSessionId)))));
}

/**
 * Authentication-session persistence is deliberately separate from the
 * general Recursive Earth application-state file. Raw bearer tokens are never
 * written; only SHA-256 token fingerprints and lifecycle metadata are stored.
 */
export class SessionRepository {
  private readonly filePath: string;
  private records: SessionRecord[];
  private blocked = false;

  constructor(filePath = DEFAULT_SESSION_FILE) {
    this.filePath = path.resolve(filePath);
    this.records = this.load();
  }

  private load(): SessionRecord[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as SessionFile;
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.sessions) ||
          !parsed.sessions.every(validRecord)) {
        this.blocked = true;
        throw new Error('Session repository schema validation failed.');
      }
      return parsed.sessions;
    } catch (error) {
      this.blocked = true;
      throw new Error('Session repository is unreadable; authentication is blocked to protect session integrity.', { cause: error });
    }
  }

  private persist(next: SessionRecord[]): void {
    if (this.blocked) throw new Error('Session repository is blocked after an integrity failure.');
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    const body = JSON.stringify({ schemaVersion: 1, sessions: next } satisfies SessionFile);
    try {
      const fd = fs.openSync(temp, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, body, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, this.filePath);
      try { fs.chmodSync(this.filePath, 0o600); } catch { /* platform may not support chmod */ }
      this.records = next;
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  create(input: Omit<SessionRecord, 'createdAt' | 'revokedAt'> & { createdAt?: string }): void {
    if (!validRecord({ ...input, createdAt: input.createdAt ?? new Date().toISOString(), revokedAt: null })) {
      throw new Error('Invalid session record.');
    }
    if (this.records.some((r) => r.sid === input.sid)) {
      throw new Error('Session ID already exists.');
    }
    this.persist([...this.records, {
      ...input,
      createdAt: input.createdAt ?? new Date().toISOString(),
      revokedAt: null,
    }]);
  }

  /** Adopt a previously issued signed session once, preserving existing users during staged migration. */
  /** Persist a newly issued application session. This is the only normal creation path. */
  issue(input: {
    sid: string;
    userId: string;
    token: string;
    expiresAt: number;
    authProvider?: 'local' | 'supabase';
    externalAuthUserId?: string | null;
    externalAuthSessionId?: string | null;
  }): boolean {
    if (!input.sid || !input.userId || !input.token || !Number.isSafeInteger(input.expiresAt) ||
        input.expiresAt <= Date.now()) return false;
    const authProvider = input.authProvider ?? 'local';
    const externalAuthUserId = input.externalAuthUserId ?? null;
    const externalAuthSessionId = input.externalAuthSessionId ?? null;
    if (authProvider === 'supabase' && (!externalAuthUserId || (externalAuthSessionId !== null && this.isExternalAuthSessionRevoked(externalAuthSessionId)))) return false;
    const tokenSha256 = crypto.createHash('sha256').update(input.token).digest('hex');
    try {
      this.create({
        sid: input.sid,
        userId: input.userId,
        tokenSha256,
        expiresAt: input.expiresAt,
        authProvider,
        externalAuthUserId,
        externalAuthSessionId,
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Verify an existing session. Legacy adoption is explicitly opt-in and temporary. */
  authorize(input: {
    sid: string;
    userId: string;
    token: string;
    expiresAt: number;
    authProvider?: 'local' | 'supabase';
    externalAuthUserId?: string | null;
    externalAuthSessionId?: string | null;
  }): boolean {
    if (!input.sid || !input.userId || !input.token || !Number.isSafeInteger(input.expiresAt) ||
        input.expiresAt <= Date.now()) return false;
    const authProvider = input.authProvider ?? 'local';
    const externalAuthUserId = input.externalAuthUserId ?? null;
    const externalAuthSessionId = input.externalAuthSessionId ?? null;
    if (authProvider === 'supabase' && (!externalAuthUserId || (externalAuthSessionId !== null && this.isExternalAuthSessionRevoked(externalAuthSessionId)))) return false;
    const fingerprint = crypto.createHash('sha256').update(input.token).digest('hex');
    const existing = this.records.find((r) => r.sid === input.sid);
    if (existing) {
      return existing.userId === input.userId &&
        existing.tokenSha256 === fingerprint &&
        existing.revokedAt === null &&
        existing.authProvider === authProvider &&
        existing.externalAuthUserId === externalAuthUserId &&
        existing.externalAuthSessionId === externalAuthSessionId &&
        existing.expiresAt === input.expiresAt &&
        existing.expiresAt > Date.now();
    }
    if (process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION !== 'true') return false;
    return this.issue(input);
  }

  /** Revoke only when the caller presents the exact persisted session identity and token. */
  revokeExact(input: { sid: string; userId: string; token: string }): boolean {
    if (!input.sid || !input.userId || typeof input.token !== 'string' || input.token.length === 0) return false;
    const fingerprint = crypto.createHash('sha256').update(input.token).digest('hex');
    const existing = this.records.find((r) => r.sid === input.sid);
    if (!existing || existing.userId !== input.userId || existing.tokenSha256 !== fingerprint) return false;
    if (existing.revokedAt) return true;
    this.persist(this.records.map((r) => r.sid === input.sid
      ? { ...r, revokedAt: new Date().toISOString() }
      : r));
    return true;
  }

  revoke(sid: string): boolean {
    const existing = this.records.find((r) => r.sid === sid);
    if (!existing || existing.revokedAt) return Boolean(existing?.revokedAt);
    this.persist(this.records.map((r) => r.sid === sid
      ? { ...r, revokedAt: new Date().toISOString() }
      : r));
    return true;
  }

  isRevoked(sid: string): boolean {
    return this.records.some((r) => r.sid === sid && r.revokedAt !== null);
  }

  /** Revokes every application access token issued from one verified Supabase Auth session. */
  revokeExternalAuthSession(externalAuthSessionId: string, externalAuthUserId?: string): number {
    if (!externalAuthSessionId) return 0;
    const matching = this.records.filter((r) =>
      r.authProvider === 'supabase' &&
      r.externalAuthSessionId === externalAuthSessionId &&
      (externalAuthUserId === undefined || r.externalAuthUserId === externalAuthUserId) &&
      r.revokedAt === null
    );
    if (matching.length === 0) return 0;
    const revokedAt = new Date().toISOString();
    this.persist(this.records.map((r) =>
      r.authProvider === 'supabase' &&
      r.externalAuthSessionId === externalAuthSessionId &&
      (externalAuthUserId === undefined || r.externalAuthUserId === externalAuthUserId) &&
      r.revokedAt === null
        ? { ...r, revokedAt }
        : r
    ));
    return matching.length;
  }

  isExternalAuthSessionRevoked(externalAuthSessionId: string): boolean {
    return this.records.some((r) =>
      r.authProvider === 'supabase' &&
      r.externalAuthSessionId === externalAuthSessionId &&
      r.revokedAt !== null
    );
  }

  getStatus(): { blocked: boolean; active: number; revoked: number; filePath: string } {
    return {
      blocked: this.blocked,
      active: this.records.filter((r) => r.revokedAt === null && r.expiresAt > Date.now()).length,
      revoked: this.records.filter((r) => r.revokedAt !== null).length,
      filePath: this.filePath,
    };
  }
}
