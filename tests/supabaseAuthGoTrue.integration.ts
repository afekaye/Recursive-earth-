import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { GoTrueClient } from '@supabase/auth-js';

const url = process.env.RE_AUTH_URL ?? 'http://127.0.0.1:9999';
const jwtSecret = process.env.RE_AUTH_JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32) throw new Error('RE_AUTH_JWT_SECRET must be at least 32 characters.');

function apiKey(role: 'anon' | 'service_role'): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: url,
    aud: 'authenticated',
    role,
    iat: now,
    exp: now + 60 * 60,
  })).toString('base64url');
  const input = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', jwtSecret).update(input).digest('base64url');
  return `${input}.${signature}`;
}

function client(key: string) {
  // GoTrueClient is the Auth client itself (unlike SupabaseClient.auth).
  // The standalone GoTrue container serves Auth routes at its root.
  // GoTrue's admin endpoints require the role JWT as both apikey and bearer auth.
  return new GoTrueClient({
    url,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  });
}

async function main() {
  const anon = apiKey('anon');
  const serviceRole = apiKey('service_role');
  const admin = client(serviceRole);
  const user = client(anon);
  const secondDevice = client(anon);
  const email = `identity-session-${crypto.randomUUID()}@example.test`;
  const password = `Test-${crypto.randomBytes(24).toString('base64url')}!`;
  let userId: string | null = null;

  try {
    const created = await admin.admin.createUser({ email, password, email_confirm: true });
    assert.equal(created.error, null, `GoTrue user creation failed: ${created.error?.message ?? 'unknown'}`);
    assert.ok(created.data.user?.id, 'GoTrue must return a user UUID');
    userId = created.data.user.id;

    const first = await user.signInWithPassword({ email, password });
    assert.equal(first.error, null, `first password login failed: ${first.error?.message ?? 'unknown'}`);
    assert.ok(first.data.session?.access_token && first.data.session.refresh_token, 'first login must issue access and refresh tokens');

    const second = await secondDevice.signInWithPassword({ email, password });
    assert.equal(second.error, null, `second password login failed: ${second.error?.message ?? 'unknown'}`);
    assert.ok(second.data.session?.access_token && second.data.session.refresh_token, 'second login must issue an independent session');

    const signedOut = await admin.admin.signOut(first.data.session.access_token, 'local');
    assert.equal(signedOut.error, null, `local-scope sign-out failed: ${signedOut.error?.message ?? 'unknown'}`);

    const revokedRefresh = await user.refreshSession({ refresh_token: first.data.session.refresh_token });
    assert.ok(revokedRefresh.error, 'refresh token from the signed-out session must be rejected');

    const unaffectedRefresh = await secondDevice.refreshSession({ refresh_token: second.data.session.refresh_token });
    assert.equal(unaffectedRefresh.error, null, `local sign-out must preserve the other session: ${unaffectedRefresh.error?.message ?? 'unknown'}`);
    assert.ok(unaffectedRefresh.data.session?.access_token, 'unaffected session must successfully refresh');

    process.stdout.write('PASS: GoTrue password login, two independent sessions, local-scope sign-out, revoked refresh-token rejection, and other-session preservation.\\n');
  } finally {
    if (userId) {
      const deleted = await admin.admin.deleteUser(userId);
      if (deleted.error) throw new Error(`GoTrue fixture cleanup failed: ${deleted.error.message}`);
    }
  }
}

main().catch((error) => {
  process.stderr.write(`FAIL: ${error instanceof Error ? error.message : String(error)}\\n`);
  process.exitCode = 1;
});
