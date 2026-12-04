import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('reverse-engineering target IDs enforce visibility, self-ownership, and per-descendant permission', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const routeStart = source.indexOf("app.post('/api/reverse-engineering/analyze'");
  const routeEnd = source.indexOf('// ---------------------------------------------------------------------------\n  // Offline Synchronization Reconciliation Route', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'reverse-engineering route must exist');
  const route = source.slice(routeStart, routeEnd);

  assert.match(route, /user\.role === 'restricted'[\s\S]*?user\.role === 'suspended'/);
  assert.match(route, /if \(targetDescendantId\)[\s\S]*?getDescendantById\(targetDescendantId\)/);
  assert.match(route, /if \(!targetDesc\)[\s\S]*?status\(404\)/);
  assert.match(route, /visibleToActor = store[\s\S]*?listDescendantsForUser\(user\)/);
  assert.match(route, /authorizationScope === 'self_owned' && !isCreator/);
  assert.match(route, /!isCreator && targetDesc\.permissions\.allow_reverse_engineering !== true/);
  assert.match(route, /recordSecurityIncident\([\s\S]*?source_extraction_attempt/);
});


test('descendant integrity endpoint requires visibility before returning integrity metadata', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const routeStart = source.indexOf("app.get('/api/descendants/:id/verify-integrity'");
  const routeEnd = source.indexOf("app.post('/api/descendants/:id/bridge-call'", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'descendant integrity route must exist');
  const route = source.slice(routeStart, routeEnd);
  assert.match(route, /user\.role === 'restricted'[\s\S]*?user\.role === 'suspended'/);
  assert.match(route, /user\.role !== 'owner'/);
  assert.match(route, /listDescendantsForUser\(user\)[\s\S]*?descendant\.id === id/);
  assert.match(route, /status\(404\)[\s\S]*?verifyDescendantIntegrity\(id\)/);
});
