    return this.state.users.find((u) => u.role === 'owner')?.id || '10000000-0000-4000-8000-000000000001';
  }

  public isSessionRevoked(sid: string): boolean {
    return this.state.revoked_session_ids.includes(sid);
  }

  public revokeSession(sid: string): boolean {
    if (!sid.trim()) return false;
    if (this.state.revoked_session_ids.includes(sid)) return true;

    // Build a candidate without exposing an uncommitted revocation to the live
    // session checks. persistToDisk writes the primary file atomically; verify
    // that exact primary state before publishing the candidate in memory.
    const candidate = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    candidate.revoked_session_ids.push(sid);
    this.persistToDisk(candidate);

    try {
      const diskState = JSON.parse(fs.readFileSync(this.dataFile, 'utf-8')) as unknown;
      if (isValidLoadedState(diskState) && diskState.revoked_session_ids.includes(sid)) {
        this.state = candidate;
        return true;
      }
    } catch {
      // Missing, unreadable, or invalid primary state is not a durable ack.
    }

    return false;
  }

  public sanitizeUser(u: StoredUser): EcosystemUser {
    const { password_hash: _ph, ...rest } = u;
    return rest;
  }

  public listUsersForOwner(): EcosystemUser[] {
    return this.state.users.map((u) => this.sanitizeUser(u));