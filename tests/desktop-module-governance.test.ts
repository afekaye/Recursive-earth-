import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { buildDesktopAppRegistry } from '../src/lib/desktopRegistry';
import type { EcosystemUser } from '../src/types/recursiveEarth';

function appIds(role: string, permissions: Record<string, unknown> = {}) {
  const user = {
    id: `catalogue-${role}`,
    role,
    permissions,
  } as unknown as EcosystemUser;
  return new Set(buildDesktopAppRegistry(user, [], 0).map((app) => app.id));
}

test('read-only sector catalogue is discoverable without granting Owner capabilities', () => {
  for (const role of ['owner', 'steward', 'love', 'restricted']) {
    assert.ok(appIds(role).has('app:sector_catalogue'), `catalogue should be discoverable to ${role}`);
  }
  assert.equal(appIds('love').has('app:owner_authority'), false);
  assert.equal(appIds('restricted').has('app:owner_authority'), false);
});

test('desktop environment mounts the catalogue view through its registered app ID', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/components/desktop/DesktopEnvironment.tsx'),
    'utf8'
  );
  assert.match(source, /import \{ SectorDiscoveryCatalogueView \} from '\.\.\/SectorDiscoveryCatalogueView'/);
  assert.match(source, /app\.id === 'app:sector_catalogue'[\s\S]*?return <SectorDiscoveryCatalogueView \/>/);
});
