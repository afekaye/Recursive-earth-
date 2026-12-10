import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountScopedSyncGuard, acquireAccountSyncIfOnline, isCurrentAccountSession } from '../src/lib/accountScopedSync';

test('same-account reconciliation is synchronously single-flight', () => {
  const guard = new AccountScopedSyncGuard();
  assert.equal(guard.acquire('account-A'), true);
  assert.equal(guard.acquire('account-A'), false);
  assert.equal(guard.size, 1);
  guard.release('account-A');
  assert.equal(guard.acquire('account-A'), true, 'release in finally permits a retry');
});

test('different accounts may reconcile independently without sharing a lock', () => {
  const guard = new AccountScopedSyncGuard();
  assert.equal(guard.acquire('account-A'), true);
  assert.equal(guard.acquire('account-B'), true);
  assert.equal(guard.acquire('account-A'), false);
  guard.release('account-A');
  assert.equal(guard.acquire('account-B'), false, 'releasing A must not release B');
  assert.equal(guard.acquire('account-A'), true);
  assert.equal(guard.size, 2);
});

test('delayed account A responses cannot update account B visible state', () => {
  assert.equal(isCurrentAccountSession('account-B', 'account-A'), false);
  assert.equal(isCurrentAccountSession('account-A', 'account-A'), true);
  assert.equal(isCurrentAccountSession(null, 'account-A'), false);
});

test('offline reconciliation does not acquire the account lock and reconnect can retry', () => {
  const guard = new AccountScopedSyncGuard();
  assert.equal(acquireAccountSyncIfOnline(false, 'account-A', guard), false);
  assert.equal(guard.size, 0, 'offline early return must not leave a lock behind');
  assert.equal(acquireAccountSyncIfOnline(true, 'account-A', guard), true);
  assert.equal(guard.size, 1, 'reconnect must be able to acquire the account lock');
  guard.release('account-A');
  assert.equal(guard.size, 0);
});
