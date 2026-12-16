import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {
  createOfflineReconcileJsonParser,
  OFFLINE_RECONCILE_REQUEST_LIMIT,
} from '../server/offlineReconcileValidation';

test('reconciliation JSON parser rejects oversized request bodies before route handling', async () => {
  const app = express();
  app.post('/api/sync/reconcile', createOfflineReconcileJsonParser(), (_req, res) => {
    res.status(200).json({ reachedRoute: true });
  });
  app.use((error: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status === 413 ? 413 : 400).json({ rejected: true });
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sync/reconcile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mutations: [], padding: 'x'.repeat(1400 * 1024) }),
    });
    assert.equal(response.status, 413);
    assert.equal(OFFLINE_RECONCILE_REQUEST_LIMIT, '1280kb');
    const body = await response.json() as { reachedRoute?: boolean };
    assert.notEqual(body.reachedRoute, true, 'oversized request must be rejected before route handler');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
