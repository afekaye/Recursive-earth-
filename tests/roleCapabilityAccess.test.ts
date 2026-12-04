import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecursiveEarthStore } from '../server/store';
import type { EcosystemUser } from '../src/types/recursiveEarth';

test('OS Intelligence registration requires explicit per-user capability', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-os-capability-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');

    const missing = {
      ...steward,
      permissions: { ...steward.permissions },
    } as EcosystemUser;
    delete (missing.permissions as unknown as Record<string, unknown>).can_use_os_intelligence;
    assert.equal(store.hasOsIntelligenceAccess(missing), false);
    assert.equal(
      store.registerOsProfile({
        name: 'Denied OS Profile',
        architecture_kind: 'desktop',
        os_family: 'TestOS',
        sandbox_mode: 'strict_container',
        capabilities: ['metadata'],
        notes: 'Must be denied without explicit access.',
      }, missing).ok,
      false
    );

    const allowed = {
      ...steward,
      permissions: { ...steward.permissions, can_use_os_intelligence: true },
    } as EcosystemUser;
    assert.equal(store.hasOsIntelligenceAccess(allowed), true);
    assert.equal(
      store.registerOsProfile({
        name: 'Allowed OS Profile',
        architecture_kind: 'desktop',
        os_family: 'TestOS',
        sandbox_mode: 'strict_container',
        capabilities: ['metadata'],
        notes: 'Owner-reviewed profile.',
      }, allowed).ok,
      true
    );
    assert.equal(store.hasOsIntelligenceAccess({ ...allowed, role: 'restricted' } as EcosystemUser), false);
    assert.equal(store.hasOsIntelligenceAccess(owner), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Quantum simulation, advisor, and hardware routes enforce separate capabilities', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const simulateStart = source.indexOf("app.post('/api/quantum/simulate'");
  const adaptersStart = source.indexOf("app.get('/api/quantum/adapters'");
  const adviseStart = source.indexOf("app.post('/api/quantum/advise'");
  const reverseEngineeringStart = source.indexOf('// Authorized Reverse Engineering Department Routes', adviseStart);
  assert.ok(
    simulateStart >= 0 &&
    adaptersStart > simulateStart &&
    adviseStart > adaptersStart &&
    reverseEngineeringStart > adviseStart
  );
  const simulateRoute = source.slice(simulateStart, adaptersStart);
  const adviseRoute = source.slice(adviseStart, reverseEngineeringStart);
  assert.match(simulateRoute, /can_run_quantum_sim !== true/);
  assert.match(simulateRoute, /can_connect_quantum_hardware !== true/);
  assert.match(adviseRoute, /can_run_quantum_sim !== true/);
  assert.match(
    source,
    /can_use_os_intelligence:[\s\S]*?body\.role === 'owner' \|\| body\.role === 'steward'/
  );
});
