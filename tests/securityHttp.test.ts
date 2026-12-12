import assert from 'node:assert/strict';
import express from 'express';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { EcosystemUser } from '../src/types/recursiveEarth.ts';
import {
  createRequireOwnerMiddleware,
  createUnmatchedApiHandler,
  type SecurityIncidentRecorder,
} from '../server/securityHttp.ts';

type Outcome = {
  incident: unknown;
  anomalyTriggeredRateLimit: boolean;
  temporaryIsolationApplied: boolean;
  persistenceFailed?: boolean;
};

const nonOwner = {
  id: 'synthetic-love-user',
  email: 'synthetic@example.invalid',
  role: 'love',
} as unknown as EcosystemUser;

const owner = {
  id: 'synthetic-owner',
  email: 'owner@example.invalid',
  role: 'owner',
} as unknown as EcosystemUser;

function recorder(outcome: Outcome): SecurityIncidentRecorder {
  return {
    recordSecurityIncident: () => outcome,
  };
}

function attachActor(app: express.Express, actor?: EcosystemUser): void {
  app.use((req, _res, next) => {
    if (actor) (req as typeof req & { authUser?: EcosystemUser }).authUser = actor;
    next();
  });
}

async function request(
  app: express.Express,
  method: 'GET' | 'POST',
  path: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = app.listen(0);
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('HTTP boundary: Owner-only denial returns 503 when incident persistence fails', async () => {
  const app = express();
  attachActor(app, nonOwner);
  app.get(
    '/owner-only',
    createRequireOwnerMiddleware(
      recorder({ incident: {}, anomalyTriggeredRateLimit: false, temporaryIsolationApplied: false, persistenceFailed: true }),
      () => '127.0.0.1'
    ),
    (_req, res) => res.status(200).json({ allowed: true })
  );
  const response = await request(app, 'GET', '/owner-only');
  assert.equal(response.status, 503);
  assert.equal(response.body.security_incident_persisted, false);
});

test('HTTP boundary: Owner-only denial returns 403 after a durable incident commit', async () => {
  const app = express();
  attachActor(app, nonOwner);
  app.get(
    '/owner-only',
    createRequireOwnerMiddleware(
      recorder({ incident: {}, anomalyTriggeredRateLimit: false, temporaryIsolationApplied: false }),
      () => '127.0.0.1'
    ),
    (_req, res) => res.status(200).json({ allowed: true })
  );
  const response = await request(app, 'GET', '/owner-only');
  assert.equal(response.status, 403);
  assert.equal(response.body.security_incident_persisted, true);
});

test('HTTP boundary: Owner-only denial returns 429 only after durable anomaly commit', async () => {
  const app = express();
  attachActor(app, nonOwner);
  app.get(
    '/owner-only',
    createRequireOwnerMiddleware(
      recorder({ incident: {}, anomalyTriggeredRateLimit: true, temporaryIsolationApplied: true }),
      () => '127.0.0.1'
    ),
    (_req, res) => res.status(200).json({ allowed: true })
  );
  const response = await request(app, 'GET', '/owner-only');
  assert.equal(response.status, 429);
  assert.equal(response.body.security_incident_persisted, true);
});

test('HTTP boundary: verified Owner passes the Owner-only middleware', async () => {
  const app = express();
  attachActor(app, owner);
  app.get(
    '/owner-only',
    createRequireOwnerMiddleware(
      recorder({ incident: {}, anomalyTriggeredRateLimit: false, temporaryIsolationApplied: false, persistenceFailed: true }),
      () => '127.0.0.1'
    ),
    (_req, res) => res.status(200).json({ allowed: true })
  );
  const response = await request(app, 'GET', '/owner-only');
  assert.equal(response.status, 200);
  assert.equal(response.body.allowed, true);
});

test('HTTP boundary: unmatched API returns 503 when enumeration incident persistence fails', async () => {
  const app = express();
  app.all(
    '/api/*',
    createUnmatchedApiHandler(
      recorder({ incident: {}, anomalyTriggeredRateLimit: false, temporaryIsolationApplied: false, persistenceFailed: true }),
      () => '127.0.0.1'
    )
  );
  const response = await request(app, 'GET', '/api/synthetic-missing-route');
  assert.equal(response.status, 503);
  assert.equal(response.body.security_incident_persisted, false);
});

test('HTTP boundary: unmatched API returns 404 after durable incident commit', async () => {
  const app = express();
  app.all(
    '/api/*',
    createUnmatchedApiHandler(
      recorder({ incident: {}, anomalyTriggeredRateLimit: false, temporaryIsolationApplied: false }),
      () => '127.0.0.1'
    )
  );
  const response = await request(app, 'GET', '/api/synthetic-missing-route');
  assert.equal(response.status, 404);
  assert.equal(response.body.security_incident_persisted, true);
});

test('HTTP boundary: unmatched API returns 429 only after durable anomaly commit', async () => {
  const app = express();
  app.all(
    '/api/*',
    createUnmatchedApiHandler(
      recorder({ incident: {}, anomalyTriggeredRateLimit: true, temporaryIsolationApplied: true }),
      () => '127.0.0.1'
    )
  );
  const response = await request(app, 'GET', '/api/synthetic-missing-route');
  assert.equal(response.status, 429);
  assert.equal(response.body.security_incident_persisted, true);
});
