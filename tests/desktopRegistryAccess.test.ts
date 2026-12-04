import test from 'node:test';
import assert from 'node:assert/strict';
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
