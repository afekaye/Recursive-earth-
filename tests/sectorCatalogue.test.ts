import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { SECTOR_CATALOGUE } from '../src/data/sectorCatalogue';
import { SectorCatalogueVisual } from '../src/components/SectorCatalogueVisual';
import { buildDesktopAppRegistry } from '../src/lib/desktopRegistry';
import type { EcosystemUser } from '../src/types/recursiveEarth';

const owner = {
  id: 'catalogue-test-owner',
  role: 'owner',
  permissions: {},
} as unknown as EcosystemUser;

test('sector catalogue identifiers are unique and every entry has a meaningful description', () => {
  const ids = SECTOR_CATALOGUE.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, 'catalogue IDs must be unique');
  for (const entry of SECTOR_CATALOGUE) {
    assert.ok(entry.id.trim().length > 0);
    assert.ok(entry.name.trim().length > 0);
    assert.ok(entry.description.trim().length > 0);
  }
});

test('persisted sectors retain their existing sector codes and desktop application links', () => {
  const persisted = SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'persisted_sector');
  assert.equal(persisted.length, 8);
  for (const entry of persisted) {
    assert.ok(entry.persistedCode, `${entry.id} must retain its persisted sector code`);
    assert.ok(entry.desktopAppId, `${entry.id} must link to its existing desktop app`);
  }

  const registryIds = new Set(buildDesktopAppRegistry(owner, [], 0).map((app) => app.id));
  for (const entry of persisted) {
    assert.ok(registryIds.has(entry.desktopAppId!), `${entry.id} points to an unregistered desktop app`);
  }
});

test('approved medical and business plans remain plans, not falsely reported as persisted sectors', () => {
  const required = [
    'medical',
    'medical-healthcare',
    'hospital',
    'medical-workforce',
    'pharmaceutical',
    'organic-medicine',
    'medical-translation',
    'global-business-intelligence',
    'business-sustainability',
    'architecture-coordination',
    'data-governance-interoperability',
    'owner-command-centre',
    'dual-validation-framework',
    'verified-loved-ones-network',
    'positive-values-framework',
    'vote-application',
  ];
  for (const id of required) {
    const entry = SECTOR_CATALOGUE.find((item) => item.id === id);
    assert.ok(entry, `${id} must remain in the catalogue`);
    assert.equal(entry.lifecycle, 'approved_planned', `${id} must not be misrepresented as implemented`);
    assert.equal(entry.persistedCode, undefined, `${id} must not claim a database sector code`);
  }
});

test('Medical Sector and healthcare delivery have distinct responsibilities', () => {
  const medical = SECTOR_CATALOGUE.find((entry) => entry.id === 'medical');
  const healthcare = SECTOR_CATALOGUE.find((entry) => entry.id === 'medical-healthcare');
  assert.ok(medical?.description.includes('umbrella medical'));
  assert.ok(healthcare?.description.includes('Healthcare delivery'));
  assert.notEqual(medical?.description, healthcare?.description);
});

test('runtime capabilities and discovery domains remain distinct lifecycle categories', () => {
  assert.ok(SECTOR_CATALOGUE.some((entry) => entry.lifecycle === 'runtime_capability'));
  assert.ok(SECTOR_CATALOGUE.some((entry) => entry.lifecycle === 'discovery_domain'));
});

test('every catalogue entry resolves to a stable, accessible sector visual treatment', () => {
  for (const entry of SECTOR_CATALOGUE) {
    const visual = SectorCatalogueVisual({ entry });
    assert.ok(React.isValidElement(visual));
    const props = (visual as React.ReactElement<{ 'data-sector-visual': string; className: string }>).props;
    assert.equal(props['data-sector-visual'], entry.id);
    assert.ok(props.className.includes('re-sector-art'));
    assert.ok(props.className.includes('bg-gradient-to-br'));
  }
});

test('verified project artwork is assigned only to matching core and Owner identities', () => {
  const core = SectorCatalogueVisual({ entry: SECTOR_CATALOGUE.find((entry) => entry.id === 'core-governance')! });
  const quantum = SectorCatalogueVisual({ entry: SECTOR_CATALOGUE.find((entry) => entry.id === 'quantum-solver')! });
  const owner = SectorCatalogueVisual({ entry: SECTOR_CATALOGUE.find((entry) => entry.id === 'afekaye')! });
  assert.ok(JSON.stringify(core).includes('recursive_earth_core_1795870514535.jpg'));
  assert.ok(JSON.stringify(quantum).includes('quantum_cryostat_lattice_1795870514322.jpg'));
  assert.ok(JSON.stringify(owner).includes('afekaye_monolith_emblem_1795870515323.jpg'));
});
