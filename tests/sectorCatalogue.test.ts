import assert from 'node:assert/strict';
import test from 'node:test';
import { SECTOR_CATALOGUE } from '../src/data/sectorCatalogue';

test('sector catalogue preserves all 47 reconciled entries with unique stable IDs', () => {
  assert.equal(SECTOR_CATALOGUE.length, 47);
  const ids = SECTOR_CATALOGUE.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('sector catalogue keeps runtime, approved and discovery lifecycles distinct', () => {
  const count = (lifecycle: string) =>
    SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === lifecycle).length;

  assert.equal(count('reported_runtime'), 12);
  assert.equal(count('approved_planned'), 8);
  assert.equal(count('discovery_domain'), 27);
});

test('priority planned medical and business domains remain discoverable', () => {
  const names = new Set(SECTOR_CATALOGUE.map((entry) => entry.name));
  for (const name of [
    'Hospital Sector / Flagship Hospital',
    'Pharmaceutical Sector',
    'Organic Medicine & Natural Solutions Sector',
    'Global Scientific & Medical Translation Unit',
    'Global Business Intelligence & Ecosystem Engine',
    'Business Ecosystem & Sustainability Sector',
  ]) {
    assert.ok(names.has(name), `Missing catalogue entry: ${name}`);
  }
});
