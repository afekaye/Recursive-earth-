import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildDesktopAppRegistry } from '../src/lib/desktopRegistry';
import type { EcosystemUser } from '../src/types/recursiveEarth';

const protectedSectorApps = ['app:game_sector', 'app:recoin_economy', 'app:atomic_earth'];

function registryFor(role: string, permissions: Record<string, unknown>) {
  const user = {
    id: 'registry-test-user',
    role,
    permissions,
  } as unknown as EcosystemUser;
  return buildDesktopAppRegistry(user, [], 0).map((app) => app.id);
}

test('desktop sector apps fail closed when a non-owner permission is missing', () => {
  const visible = registryFor('love', {});
  for (const appId of protectedSectorApps) {
    assert.equal(visible.includes(appId), false, `${appId} must not appear without explicit permission`);
  }
});

test('desktop sector apps appear for a non-owner only with explicit true permission', () => {
  const visible = registryFor('love', {
    can_access_game_sector: true,
    can_access_recoin: true,
    can_access_atomic_earth: true,
  });
  for (const appId of protectedSectorApps) {
    assert.equal(visible.includes(appId), true, `${appId} should appear when explicitly permitted`);
  }
});

test('desktop sector apps remain unavailable to restricted users even if flags are true', () => {
  const visible = registryFor('restricted', {
    can_access_game_sector: true,
    can_access_recoin: true,
    can_access_atomic_earth: true,
  });
  for (const appId of protectedSectorApps) {
    assert.equal(visible.includes(appId), false, `${appId} must remain hidden for restricted users`);
  }
});

test('Owner retains access to Owner-governed sector apps independently of Love flags', () => {
  const visible = registryFor('owner', {
    can_access_game_sector: false,
    can_access_recoin: false,
    can_access_atomic_earth: false,
  });
  for (const appId of protectedSectorApps) {
    assert.equal(visible.includes(appId), true, `${appId} remains Owner-accessible`);
  }
});


test('system telemetry is Owner-only in the desktop app registry and server route', async () => {
  const visibleToLove = registryFor('love', {});
  const visibleToOwner = registryFor('owner', {});
  assert.equal(visibleToLove.includes('app:system_monitor'), false);
  assert.equal(visibleToOwner.includes('app:system_monitor'), true);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const serverSource = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(
    serverSource,
    /app\.get\('\/api\/system\/telemetry',\s*requireAuth,\s*requireOwner/,
    'telemetry API must enforce Owner authorization independently of desktop visibility'
  );
});


test('OS Intelligence desktop app requires explicit Owner-granted access', () => {
  assert.equal(registryFor('love', {}).includes('app:os_intelligence'), false);
  assert.equal(
    registryFor('love', { can_use_os_intelligence: true }).includes('app:os_intelligence'),
    true
  );
  assert.equal(
    registryFor('restricted', { can_use_os_intelligence: true }).includes('app:os_intelligence'),
    false
  );
  assert.equal(registryFor('owner', {}).includes('app:os_intelligence'), true);
});

test('System Monitor and telemetry endpoint are Owner-only', () => {
  assert.equal(registryFor('love', {}).includes('app:system_monitor'), false);
  assert.equal(registryFor('owner', {}).includes('app:system_monitor'), true);
  const serverSource = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(
    serverSource,
    /app\.get\('\/api\/system\/telemetry',\s*requireAuth,\s*requireOwner/,
    'system telemetry API must independently enforce Owner authorization'
  );
});


test('restricted roles cannot see privileged desktop apps even with stale capability flags', () => {
  const stalePermissions = {
    can_manage_sponsorship: true,
    can_run_quantum_sim: true,
    can_access_game_sector: true,
    can_use_os_intelligence: true,
    can_use_will: true,
    can_access_recoin: true,
    can_access_atomic_earth: true,
  };
  const restrictedApps = registryFor('restricted', stalePermissions);
  for (const id of [
    'app:neg_sandbox',
    'app:balance',
    'app:quantum',
    'app:reverse_engineering',
    'app:social_hub',
    'app:sponsorship',
    'app:creation_registry',
    'app:game_sector',
    'app:os_intelligence',
    'app:will',
    'app:recoin_economy',
    'app:atomic_earth',
  ]) {
    assert.equal(restrictedApps.includes(id), false, `${id} must remain hidden from Restricted accounts`);
  }
});

test('connection governance and security consoles are Owner-only', () => {
  const loveApps = registryFor('love', {});
  const ownerApps = registryFor('owner', {});
  assert.equal(loveApps.includes('app:connections'), true, 'Loves may submit connection requests for Owner review');
  assert.equal(loveApps.includes('app:security'), false);
  assert.equal(registryFor('restricted', {}).includes('app:connections'), false);
  assert.equal(ownerApps.includes('app:connections'), true);
  assert.equal(ownerApps.includes('app:security'), true);
});


test('Quantum and Reverse Engineering desktop apps require explicit capabilities', () => {
  const loveWithoutClearance = registryFor('love', {});
  const loveWithClearance = registryFor('love', {
    can_run_quantum_sim: true,
    can_use_reverse_engineering: true,
  });
  assert.equal(loveWithoutClearance.includes('app:quantum'), false);
  assert.equal(loveWithoutClearance.includes('app:reverse_engineering'), false);
  assert.equal(loveWithClearance.includes('app:quantum'), true);
  assert.equal(loveWithClearance.includes('app:reverse_engineering'), true);
});


test('RECOIN desktop controls fail closed unless capability is explicitly true', () => {
  const componentSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/desktop/RecoinEconomyView.tsx'),
    'utf8'
  );
  assert.match(
    componentSource,
    /user\.role === 'owner' \|\| user\.permissions\.can_access_recoin === true/,
    'RECOIN controls must require explicit Owner or per-user capability'
  );
  assert.doesNotMatch(
    componentSource,
    /user\.permissions\.can_access_recoin !== false/,
    'missing capability must never default to UI write access'
  );
});


test('WILL and sponsorship desktop apps require boolean true capabilities', () => {
  assert.equal(registryFor('love', { can_use_will: 'true' }).includes('app:will'), false);
  assert.equal(registryFor('love', { can_use_will: true }).includes('app:will'), true);
  assert.equal(registryFor('love', { can_manage_sponsorship: 'true' }).includes('app:sponsorship'), false);
  assert.equal(registryFor('love', { can_manage_sponsorship: true }).includes('app:sponsorship'), true);
  assert.equal(registryFor('restricted', {
    can_use_will: true,
    can_manage_sponsorship: true,
  }).some((id) => id === 'app:will' || id === 'app:sponsorship'), false);
});


test('Project Progress dashboard is Owner-only in the desktop registry', () => {
  assert.equal(registryFor('love', {}).includes('app:project_progress'), false);
  assert.equal(registryFor('restricted', {}).includes('app:project_progress'), false);
  assert.equal(registryFor('suspended', {}).includes('app:project_progress'), false);
  assert.equal(registryFor('owner', {}).includes('app:project_progress'), true);
});

test('Project Progress snapshot reports current accepted-cycle evidence without overstating overall completion', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/components/desktop/ProjectProgressView.tsx'),
    'utf8'
  );
  assert.match(source, /19 Dec 2026 08:58 WAT/);
  assert.match(source, /32\.4% of the 500-cycle acceptance target/);
  assert.match(source, /162 is the accepted count; 219 is the highest accepted numbered cycle/);
  assert.match(source, /Whole-platform development/);
  assert.match(source, /NOT MEASURED/);
  assert.match(source, /f100ae7255375bad9162e2d15610ca987227ac26/);
  assert.match(source, /RE-NAT-PUB-001/);
  assert.doesNotMatch(source, /45%/);
  assert.doesNotMatch(source, /6cf3cdb9c352f712db09b6fcb1771695b0e41e72/);
});
