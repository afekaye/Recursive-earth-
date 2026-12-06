import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SessionRecord {
  sid: string; userId: string; tokenSha256: string; createdAt: string; expiresAt: number;
  revokedAt: string | null; authProvider: 'local' | 'supabase';
  externalAuthUserId: string | null; externalAuthSessionId: string | null;
}
interface SessionFile { schemaVersion: 1; sessions: SessionRecord[]; }
const DEFAULT_SESSION_FILE = path.resolve(process.env.RECURSIVE_EARTH_SESSION_FILE || '.recursive-earth-sessions.json');
const LOCK_TIMEOUT_MS = 15_000;
const STALE_LOCK_MS = 30_000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function validRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
  return uuid(r.sid) && uuid(r.userId) && typeof r.tokenSha256 === 'string' && /^[a-f0-9]{64}$/.test(r.tokenSha256) &&
    typeof r.createdAt === 'string' && Number.isSafeInteger(r.expiresAt) &&
    (r.revokedAt === null || typeof r.revokedAt === 'string') &&
    (r.authProvider === 'local' || r.authProvider === 'supabase') &&
    (r.externalAuthUserId === null || uuid(r.externalAuthUserId)) &&
    ((r.authProvider === 'local' && r.externalAuthUserId === null && r.externalAuthSessionId === null) ||
      (r.authProvider === 'supabase' && r.externalAuthUserId !== null &&
       (r.externalAuthSessionId === null || uuid(r.externalAuthSessionId))));
}

/**
 * File-backed session repository with cross-process serialization. Every read
 * and read/modify/write operation takes the same exclusive lock and reloads
 * disk state while holding it. This prevents stale-instance authorization,
 * lost updates, and revocation being overwritten by another process.
 */
export class SessionRepository {
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly recoveryMarkerPath: string;
  private records: SessionRecord[] = [];
  private blocked = false;

  constructor(filePath = DEFAULT_SESSION_FILE) {
    this.filePath = path.resolve(filePath);
    this.lockPath = this.filePath + '.lock';
    this.recoveryMarkerPath = this.filePath + '.recovery-required';
    this.withLock(() => undefined);
  }

  /** A leftover marker means a prior commit may have stopped mid-flight. */
  private assertNoRecoveryMarker(): void {
    try {
      fs.lstatSync(this.recoveryMarkerPath);
      this.blocked = true;
      throw new Error('Session repository has an unfinished durable commit marker; authentication is blocked pending operator recovery.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.blocked = true;
      throw error;
    }
  }

  /** Directory fsync is mandatory for the recovery protocol; no unsupported fallback is safe. */
  private syncDirectory(): void {
    const dirFd = fs.openSync(path.dirname(this.filePath), 'r');
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  }

  private load(): SessionRecord[] {
    let fd: number;
    try {
      // Open without following symlinks, then validate, chmod and read through
      // the same descriptor. This closes the lstat/chmod/read path-replacement
      // window present when each operation independently resolves the pathname.
      const noFollow = fs.constants.O_NOFOLLOW;
      if (typeof noFollow !== 'number') {
        throw new Error('This platform cannot safely open the session repository without following symlinks.');
      }
      fd = fs.openSync(this.filePath, fs.constants.O_RDONLY | noFollow);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      this.blocked = true;
      throw new Error('Session repository is unreadable; authentication is blocked to protect session integrity.', { cause: error });
    }

    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('Session repository must be a regular file.');
      // Session metadata is sensitive even though raw bearer tokens are never
      // stored. Apply owner-only permissions to the opened file, not its path.
      fs.fchmodSync(fd, 0o600);
      const parsed = JSON.parse(fs.readFileSync(fd, 'utf8')) as SessionFile;
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.sessions) || !parsed.sessions.every(validRecord)) {
        throw new Error('Session repository schema validation failed.');
      }
      return parsed.sessions;
    } catch (error) {
      this.blocked = true;
      throw new Error('Session repository is unreadable; authentication is blocked to protect session integrity.', { cause: error });
    } finally {
      fs.closeSync(fd);
    }
  }

  private acquireLock(): () => void {
    const started = Date.now();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    while (true) {
      try {
        fs.mkdirSync(this.lockPath, { mode: 0o700 });
        fs.writeFileSync(path.join(this.lockPath, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { flag: 'wx', mode: 0o600 });
        return () => { fs.rmSync(this.lockPath, { recursive: true, force: true }); };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          try { fs.rmSync(this.lockPath, { recursive: true, force: true }); } catch { /* leave lock for timeout */ }
          throw error;
        }
        // Reclaim only demonstrably abandoned locks. Rename is the atomic claim:
        // only one waiter can move a stale lock out of the canonical lock path.
        try {
          const stat = fs.statSync(this.lockPath);
          const ownerPath = path.join(this.lockPath, 'owner.json');
          let owner: { pid?: number; createdAt?: number } = {};
          try { owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8')); } catch { /* incomplete owner record */ }
          const age = Date.now() - (Number.isFinite(owner.createdAt) ? Number(owner.createdAt) : stat.mtimeMs);
          let alive = true;
          if (Number.isInteger(owner.pid) && Number(owner.pid) > 0) {
            try { process.kill(Number(owner.pid), 0); } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
          } else alive = age < 5_000;
          if (!alive && age > STALE_LOCK_MS) {
            const abandoned = this.lockPath + '.stale.' + crypto.randomUUID();
            try { fs.renameSync(this.lockPath, abandoned); fs.rmSync(abandoned, { recursive: true, force: true }); } catch { /* another waiter won */ }
            continue;
          }
        } catch { /* lock may have been released between checks */ }
        if (Date.now() - started > LOCK_TIMEOUT_MS) throw new Error('Timed out acquiring session repository lock; authentication operation failed closed.');
        Atomics.wait(sleepCell, 0, 0, 10);
      }
    }
  }

  private withLock<T>(operation: () => T): T {
    const release = this.acquireLock();
    try {
      if (this.blocked) throw new Error('Session repository is blocked after an integrity failure.');
      this.assertNoRecoveryMarker();
      this.records = this.load();
      return operation();
    } finally { release(); }
  }

  private persist(next: SessionRecord[]): void {
    if (this.blocked) throw new Error('Session repository is blocked after an integrity failure.');
    const temp = this.filePath + '.' + crypto.randomUUID() + '.tmp';
    const body = JSON.stringify({ schemaVersion: 1, sessions: next } satisfies SessionFile);
    let markerCreated = false;
    let renameAttempted = false;
    try {
      // The marker itself must be durable before the data-file rename is allowed.
      const markerFd = fs.openSync(this.recoveryMarkerPath, 'wx', 0o600);
      markerCreated = true;
      try {
        fs.writeFileSync(markerFd, JSON.stringify({ schemaVersion: 1, pid: process.pid, createdAt: new Date().toISOString() }), 'utf8');
        fs.fsyncSync(markerFd);
      } finally {
        fs.closeSync(markerFd);
      }
      this.syncDirectory();

      const fd = fs.openSync(temp, 'wx', 0o600);
      try { fs.writeFileSync(fd, body, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      renameAttempted = true;
      fs.renameSync(temp, this.filePath);

      // The new session file is durable before the marker can be removed.
      this.syncDirectory();
      fs.unlinkSync(this.recoveryMarkerPath);
      this.syncDirectory();
      markerCreated = false;
      this.records = next;
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* preserve original failure */ }
      if (renameAttempted) {
        // The new file may be visible. Keep the marker and require restart-time
        // operator recovery rather than guessing whether the commit completed.
        this.blocked = true;
      } else if (markerCreated) {
        // No rename occurred, so the old session file is authoritative. Remove
        // the marker only if that removal itself can be directory-synchronized.
        try {
          fs.unlinkSync(this.recoveryMarkerPath);
          this.syncDirectory();
          markerCreated = false;
        } catch {
          // If unlink durability is uncertain, recreate a visible marker where
          // possible. No data rename occurred, so either marker outcome still
          // leaves the old session file authoritative.
          this.blocked = true;
          try {
            const recoveryFd = fs.openSync(this.recoveryMarkerPath, 'wx', 0o600);
            try {
              fs.writeFileSync(recoveryFd, JSON.stringify({ schemaVersion: 1, pid: process.pid, createdAt: new Date().toISOString() }), 'utf8');
              fs.fsyncSync(recoveryFd);
            } finally { fs.closeSync(recoveryFd); }
          } catch { /* retain any marker already present; repository stays blocked */ }
        }
      } else if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        this.blocked = true;
      }
      throw error;
    }
  }

  private createUnlocked(input: Omit<SessionRecord, 'createdAt' | 'revokedAt'> & { createdAt?: string }): void {
    const record = { ...input, createdAt: input.createdAt ?? new Date().toISOString(), revokedAt: null };
    if (!validRecord(record)) throw new Error('Invalid session record.');
    if (this.records.some(r => r.sid === input.sid)) throw new Error('Session ID already exists.');
    this.persist([...this.records, record]);
  }

  create(input: Omit<SessionRecord, 'createdAt' | 'revokedAt'> & { createdAt?: string }): void {
    this.withLock(() => this.createUnlocked(input));
  }

  issue(input: { sid: string; userId: string; token: string; expiresAt: number; authProvider?: 'local' | 'supabase'; externalAuthUserId?: string | null; externalAuthSessionId?: string | null }): boolean {
    return this.withLock(() => {
      if (!input.sid || !input.userId || !input.token || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now()) return false;
      const authProvider = input.authProvider ?? 'local';
      const externalAuthUserId = input.externalAuthUserId ?? null;
      const externalAuthSessionId = input.externalAuthSessionId ?? null;
      if (authProvider === 'supabase' && (!externalAuthUserId || (externalAuthSessionId !== null && this.externalRevokedUnlocked(externalAuthSessionId)))) return false;
      try {
        this.createUnlocked({ sid: input.sid, userId: input.userId, tokenSha256: crypto.createHash('sha256').update(input.token).digest('hex'), expiresAt: input.expiresAt, authProvider, externalAuthUserId, externalAuthSessionId });
        return true;
      } catch { return false; }
    });
  }

  authorize(input: { sid: string; userId: string; token: string; expiresAt: number; authProvider?: 'local' | 'supabase'; externalAuthUserId?: string | null; externalAuthSessionId?: string | null }): boolean {
    return this.withLock(() => {
      if (!input.sid || !input.userId || !input.token || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now()) return false;
      const authProvider = input.authProvider ?? 'local';
      const externalAuthUserId = input.externalAuthUserId ?? null;
      const externalAuthSessionId = input.externalAuthSessionId ?? null;
      if (authProvider === 'supabase' && (!externalAuthUserId || (externalAuthSessionId !== null && this.externalRevokedUnlocked(externalAuthSessionId)))) return false;
      const fingerprint = crypto.createHash('sha256').update(input.token).digest('hex');
      const existing = this.records.find(r => r.sid === input.sid);
      if (existing) return existing.userId === input.userId && existing.tokenSha256 === fingerprint &&
        existing.revokedAt === null && existing.authProvider === authProvider &&
        existing.externalAuthUserId === externalAuthUserId && existing.externalAuthSessionId === externalAuthSessionId &&
        existing.expiresAt === input.expiresAt && existing.expiresAt > Date.now();
      if (process.env.RECURSIVE_EARTH_ALLOW_LEGACY_SESSION_ADOPTION !== 'true') return false;
      return this.issueUnlocked(input);
    });
  }

  private issueUnlocked(input: { sid: string; userId: string; token: string; expiresAt: number; authProvider?: 'local' | 'supabase'; externalAuthUserId?: string | null; externalAuthSessionId?: string | null }): boolean {
    if (!input.sid || !input.userId || !input.token || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now()) return false;
    const authProvider = input.authProvider ?? 'local';
    const externalAuthUserId = input.externalAuthUserId ?? null;
    const externalAuthSessionId = input.externalAuthSessionId ?? null;
    if (authProvider === 'supabase' && (!externalAuthUserId || (externalAuthSessionId !== null && this.externalRevokedUnlocked(externalAuthSessionId)))) return false;
    try {
      this.createUnlocked({ sid: input.sid, userId: input.userId, tokenSha256: crypto.createHash('sha256').update(input.token).digest('hex'), expiresAt: input.expiresAt, authProvider, externalAuthUserId, externalAuthSessionId });
      return true;
    } catch { return false; }
  }

  revokeExact(input: { sid: string; userId: string; token: string }): boolean {
    return this.withLock(() => {
      if (!input.sid || !input.userId || typeof input.token !== 'string' || !input.token) return false;
      const fingerprint = crypto.createHash('sha256').update(input.token).digest('hex');
      const existing = this.records.find(r => r.sid === input.sid);
      if (!existing || existing.userId !== input.userId || existing.tokenSha256 !== fingerprint) return false;
      if (existing.revokedAt) return true;
      this.persist(this.records.map(r => r.sid === input.sid ? { ...r, revokedAt: new Date().toISOString() } : r));
      return true;
    });
  }

  revoke(sid: string): boolean {
    return this.withLock(() => {
      const existing = this.records.find(r => r.sid === sid);
      if (!existing) return false;
      if (existing.revokedAt) return true;
      this.persist(this.records.map(r => r.sid === sid ? { ...r, revokedAt: new Date().toISOString() } : r));
      return true;
    });
  }

  isRevoked(sid: string): boolean {
    return this.withLock(() => this.records.some(r => r.sid === sid && r.revokedAt !== null));
  }

  revokeExternalAuthSession(externalAuthSessionId: string, externalAuthUserId?: string): number {
    return this.withLock(() => {
      if (!externalAuthSessionId) return 0;
      const matching = this.records.filter(r => r.authProvider === 'supabase' && r.externalAuthSessionId === externalAuthSessionId &&
        (externalAuthUserId === undefined || r.externalAuthUserId === externalAuthUserId) && r.revokedAt === null);
      if (!matching.length) return 0;
      const revokedAt = new Date().toISOString();
      this.persist(this.records.map(r => r.authProvider === 'supabase' && r.externalAuthSessionId === externalAuthSessionId &&
        (externalAuthUserId === undefined || r.externalAuthUserId === externalAuthUserId) && r.revokedAt === null ? { ...r, revokedAt } : r));
      return matching.length;
    });
  }

  private externalRevokedUnlocked(id: string): boolean {
    return this.records.some(r => r.authProvider === 'supabase' && r.externalAuthSessionId === id && r.revokedAt !== null);
  }

  isExternalAuthSessionRevoked(externalAuthSessionId: string): boolean {
    return this.withLock(() => this.externalRevokedUnlocked(externalAuthSessionId));
  }

  getStatus(): { blocked: boolean; active: number; revoked: number; filePath: string } {
    return this.withLock(() => ({ blocked: this.blocked,
      active: this.records.filter(r => r.revokedAt === null && r.expiresAt > Date.now()).length,
      revoked: this.records.filter(r => r.revokedAt !== null).length, filePath: this.filePath }));
  }
}
