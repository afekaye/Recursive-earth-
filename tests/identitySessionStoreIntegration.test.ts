import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RecursiveEarthStore } from '../server/store.ts';

function makeStore(root: string): RecursiveEarthStore {
  return new RecursiveEarthStore({
    dataFile: join(root, 'state.json'),
    backupRoot: join(root, 'backups'),
  });
}

test('store migrates credentials out of app state and authenticates from separate identity file after restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-identity-boundary-'));
  try {
    const first = makeStore(root);
    const owner = first.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = first.listUsersForOwner().find((user) => user.role === 'steward')!;
    const provisioned = first.createLoveUser({
      email: 'identity-boundary@example.test',
      display_name: 'Identity Boundary Test',
      role: 'love',
      clearance_tier: 1,
      password: 'StrongTestPassword123!',
      permissions: steward.permissions,
      actor: owner,
    });
    assert.equal(provisioned.ok, true);
    const user = provisioned.user!;
    const authUserId = '30000000-0000-4000-8000-000000000011';
    first.linkSupabaseAuthIdentity(user.id, user.email, authUserId);
    assert.throws(() => first.linkSupabaseAuthIdentity(steward.id, steward.email, authUserId));
    const sid = '20000000-0000-4000-8000-000000000011';
    first.createSession(user.id, sid);

    const appState = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
    assert.equal(appState.owner_claimed, false);
    assert.deepEqual(appState.revoked_session_ids, []);
    assert.ok(appState.users.every((item: { password_hash: string | null }) => item.password_hash === null));

    const identity = JSON.parse(readFileSync(join(root, 'state.json.identity.json'), 'utf8'));
    const account = identity.accounts.find((item: { user_id: string }) => item.user_id === user.id);
    assert.match(account.password_hash, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
    assert.equal(account.supabase_auth_user_id, authUserId);
    assert.equal(identity.sessions.length, 1);

    const restarted = makeStore(root);
    assert.equal(restarted.authenticateUser(user.email, 'StrongTestPassword123!').ok, true);
    assert.equal(restarted.isSessionActive(sid, user.id), true);
    restarted.revokeSession(sid);
    const afterLogout = makeStore(root);
    assert.equal(afterLogout.isSessionActive(sid, user.id), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Owner claim authority and password survive restart without being serialized into app state', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-owner-identity-boundary-'));
  const previousSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const previousPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  try {
    process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = 'recursive-earth-identity-boundary-owner-secret';
    delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    const first = makeStore(root);
    const owner = first.listUsersForOwner().find((user) => user.role === 'owner')!;
    const claimed = first.claimOwnerPassword(owner.email, 'StrongOwnerPassword123!', process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET);
    assert.equal(claimed.ok, true);
    assert.equal(first.isOwnerAuthConfigured().ownerClaimed, true);
    const appState = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
    assert.equal(appState.owner_claimed, false);
    assert.ok(appState.users.every((item: { password_hash: string | null }) => item.password_hash === null));

    const restarted = makeStore(root);
    assert.equal(restarted.isOwnerAuthConfigured().ownerClaimed, true);
    assert.equal(restarted.authenticateUser(owner.email, 'StrongOwnerPassword123!').ok, true);
  } finally {
    if (previousSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = previousSecret;
    if (previousPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = previousPasscode;
    rmSync(root, { recursive: true, force: true });
  }
});

test('password changes and account suspension revoke all previously issued local sessions durably', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-identity-revocation-'));
  try {
    const first = makeStore(root);
    const owner = first.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = first.listUsersForOwner().find((user) => user.role === 'steward')!;
    const created = first.createLoveUser({
      email: 'revocation-boundary@example.test',
      display_name: 'Revocation Boundary Test',
      role: 'love',
      clearance_tier: 1,
      password: 'OriginalTestPassword123!',
      permissions: steward.permissions,
      actor: owner,
    });
    assert.equal(created.ok, true);
    const user = created.user!;
    const sid = '20000000-0000-4000-8000-000000000012';
    first.createSession(user.id, sid);
    const changed = first.updateUserGovernance(user.id, {
      new_password: 'ReplacementPassword123!',
    }, owner);
    assert.equal(changed.ok, true);
    assert.equal(first.isSessionActive(sid, user.id), false);
    assert.equal(first.authenticateUser(user.email, 'OriginalTestPassword123!').ok, false);
    assert.equal(first.authenticateUser(user.email, 'ReplacementPassword123!').ok, true);
    const restarted = makeStore(root);
    assert.equal(restarted.isSessionActive(sid, user.id), false);
    assert.equal(restarted.authenticateUser(user.email, 'ReplacementPassword123!').ok, true);

    const secondSid = '20000000-0000-4000-8000-000000000013';
    restarted.createSession(user.id, secondSid);
    const suspended = restarted.updateUserGovernance(user.id, { role: 'suspended' }, owner);
    assert.equal(suspended.ok, true);
    assert.equal(restarted.isSessionActive(secondSid, user.id), false);
    const afterSuspension = makeStore(root);
    assert.equal(afterSuspension.isSessionActive(secondSid, user.id), false);
    assert.equal(afterSuspension.authenticateUser(user.email, 'ReplacementPassword123!').ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP authentication requires durable sessions and maps verified Supabase identities before access', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(source, /store\.isSessionActive\(payload\.sid, payload\.uid\)/);
  assert.equal((source.match(/store\.createSession\(/g) || []).length, 3);
  assert.match(source, /store\.linkSupabaseAuthIdentity\(user\.id, user\.email, sbIdentity\.authUserId\)/);
  assert.match(source, /store\.linkSupabaseAuthIdentity\(profile\.id, profile\.email, data\.user\.id\)/);
});

test('unrecoverable application-state corruption never seeds a new identity repository from emergency profiles', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-corrupt-identity-bootstrap-'));
  const stateFile = join(root, 'state.json');
  try {
    writeFileSync(stateFile, '{corrupt application state');
    const store = makeStore(root);
    assert.equal(existsSync(`${stateFile}.identity.json`), false);
    assert.throws(() => store.createSession(
      store.getOwnerId(),
      '20000000-0000-4000-8000-000000000099',
    ));
    assert.equal(store.isOwnerAuthConfigured().ownerClaimed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed profile persistence rolls back the new identity credential instead of leaving an orphan account', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-identity-create-rollback-'));
  try {
    const store = makeStore(root);
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    (store as unknown as { persistenceBlockedOnCorruption: boolean }).persistenceBlockedOnCorruption = true;
    const result = store.createLoveUser({
      email: 'rolled-back-identity@example.test',
      display_name: 'Rolled Back Identity',
      role: 'love',
      clearance_tier: 1,
      password: 'StrongTestPassword123!',
      permissions: steward.permissions,
      actor: owner,
    });
    assert.equal(result.ok, false);
    assert.equal(store.getUserByEmail('rolled-back-identity@example.test'), null);
    const identity = JSON.parse(readFileSync(join(root, 'state.json.identity.json'), 'utf8'));
    assert.equal(identity.accounts.some((item: { email: string }) =>
      item.email === 'rolled-back-identity@example.test'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
