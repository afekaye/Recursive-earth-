import assert from 'node:assert/strict';
import test from 'node:test';
import { SECTOR_CATALOGUE } from '../src/data/sectorCatalogue';

test('sector catalogue preserves all 49 reconciled entries with unique stable IDs', () => {
  assert.equal(SECTOR_CATALOGUE.length, 49);
  const ids = SECTOR_CATALOGUE.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('persisted sectors, runtime capabilities, approved plans and discovery domains stay distinct', () => {
  const count = (lifecycle: string) =>
    SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === lifecycle).length;

  assert.equal(count('persisted_sector'), 8);
  assert.equal(count('runtime_capability'), 5);
  assert.equal(count('approved_planned'), 9);
  assert.equal(count('discovery_domain'), 27);
});

test('priority medical and business domains remain discoverable as planned', () => {
  const byName = new Map(SECTOR_CATALOGUE.map((entry) => [entry.name, entry]));
  for (const name of [
    'Medical Sector',
    'Hospital Sector / Flagship Hospital',
    'Pharmaceutical Sector',
    'Organic Medicine & Natural Solutions Sector',
    'Global Scientific & Medical Translation Unit',
    'Global Business Intelligence & Ecosystem Engine',
    'Business Ecosystem & Sustainability Sector',
  ]) {
    assert.equal(byName.get(name)?.lifecycle, 'approved_planned', `Unexpected lifecycle for ${name}`);
  }
});

test('all eight persisted core sector codes map to their existing desktop routes', () => {
  const persisted = SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'persisted_sector');
  assert.equal(persisted.length, 8);
  assert.ok(persisted.every((entry) => Boolean(entry.persistedCode && entry.desktopAppId)));
  assert.equal(new Set(persisted.map((entry) => entry.persistedCode)).size, 8);
  assert.deepEqual(
    new Set(persisted.map((entry) => entry.persistedCode)),
    new Set([
      'CORE-GOVERNANCE',
      'DESCENDANT-FORGE',
      'QUANTUM-SOLVER',
      'REVERSE-ENG-DEPT',
      'GAME-SECTOR',
      'RECOIN-SECTOR',
      'ATOMIC-EARTH',
      'NEG-CORE',
    ])
  );
});
