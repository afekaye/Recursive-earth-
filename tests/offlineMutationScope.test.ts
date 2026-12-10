import assert from 'node:assert/strict';
import test from 'node:test';
import { validateOfflineMutationAccountScope } from '../server/offlineMutationScope';

test('offline reconciliation rejects missing or malformed account provenance before writes', () => {
  assert.deepEqual(validateOfflineMutationAccountScope(null, 'account-A'), {
    ok: false, status: 400, error: 'mutations array is required.',
  });
  assert.equal(validateOfflineMutationAccountScope([null], 'account-A').ok, false);
  const missingAccount = validateOfflineMutationAccountScope([{ id: 'm1' }], 'account-A');
  assert.equal(missingAccount.ok, false);
  if (!missingAccount.ok) assert.equal(missingAccount.status, 400);
});

test('offline reconciliation rejects an entire cross-account batch', () => {
  const result = validateOfflineMutationAccountScope([
    { id: 'owned', account_id: 'account-A' },
    { id: 'foreign', account_id: 'account-B' },
  ], 'account-A');
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 403);
});

test('offline reconciliation accepts only mutations originating from the authenticated account', () => {
  assert.deepEqual(validateOfflineMutationAccountScope([
    { id: 'm1', account_id: 'account-A' },
    { id: 'm2', account_id: 'account-A' },
  ], 'account-A'), { ok: true });
});
