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


test('restricted owners of existing descendants cannot evolve, edit policy, or receive mutation-capable launch actions', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-restricted-descendant-mutation-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const creator = {
      ...steward,
      permissions: { ...steward.permissions, can_create_descendant: true },
    } as EcosystemUser;
    const sector = store.listSectorsForUser(creator).find((item) => item.status === 'active');
    assert.ok(sector, 'creator must have at least one active visible sector');

    const created = store.createDescendant({
      name: 'Restricted Mutation Test Descendant',
      purpose: 'Verifies that a restricted creator cannot mutate an existing descendant.',
      sector_id: sector.id,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: true,
        allow_export: true,
        allow_reverse_engineering: true,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'contained-test',
      modules: ['test'],
    }, creator);
    assert.equal(created.ok, true);
    const descendantId = created.descendant!.id;
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    assert.equal(store.updateUserGovernance(steward.id, { role: 'restricted' }, owner).ok, true);
    const restricted = store.listUsersForOwner().find((user) => user.id === steward.id)!;

    assert.equal(
      store.evolveDescendantVersion(descendantId, {
        new_version: '1.0.1',
        changelog: 'Must be denied for restricted role.',
      }, restricted).ok,
      false
    );
    assert.equal(
      store.updateDescendantPolicy(descendantId, {
        access_policy: 'owner_only',
        permissions: { allow_fork: false },
      }, restricted).ok,
      false
    );

    const launch = store.launchDescendantContained(descendantId, restricted);
    assert.equal(launch.ok, true, 'read-only contained launch may remain available for the creator');
    assert.equal(launch.launch?.allowed_actions.can_evolve, false);
    assert.equal(launch.launch?.allowed_actions.can_fork, false);
    assert.equal(launch.launch?.allowed_actions.can_export, false);
    assert.equal(launch.launch?.allowed_actions.can_edit_policy, false);
    assert.equal(launch.launch?.allowed_actions.can_request_external_bridge, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});



test('descendant evolution and policy edits require the current persisted management capability', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-management-capability-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    const sector = store.listSectorsForUser(steward).find((item) => item.status === 'active');
    assert.ok(sector, 'creator must have an active visible sector');

    const created = store.createDescendant({
      name: 'Management Capability Regression',
      purpose: 'Tests independently granted descendant mutation authority.',
      sector_id: sector.id,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: true,
        allow_export: false,
        allow_reverse_engineering: false,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: [],
      runtime: 'contained-test',
      modules: ['test'],
    }, steward);
    assert.equal(created.ok, true);
    const descendantId = created.descendant!.id;

    const forgedGrant = {
      ...steward,
      permissions: { ...steward.permissions, can_manage_descendants: true },
    } as EcosystemUser;
    assert.equal(store.evolveDescendantVersion(descendantId, {
      new_version: '1.0.1',
      changelog: 'Caller-supplied grant must not authorize evolution.',
    }, forgedGrant).ok, false, 'store must use the persisted Owner grant, not caller-supplied permissions');
    assert.equal(store.updateDescendantPolicy(descendantId, {
      access_policy: 'owner_only',
    }, forgedGrant).ok, false, 'caller-supplied capability must not authorize policy changes');

    const deniedLaunch = store.launchDescendantContained(descendantId, steward);
    assert.equal(deniedLaunch.ok, true, 'read-only contained launch remains available');
    assert.equal(deniedLaunch.launch?.allowed_actions.can_evolve, false);
    assert.equal(deniedLaunch.launch?.allowed_actions.can_edit_policy, false);

    assert.equal(store.updateUserGovernance(steward.id, {
      permissions: { can_manage_descendants: true },
    }, owner).ok, true, 'Owner can grant the independent management capability');
    const grantedActor = store.listUsersForOwner().find((user) => user.id === steward.id)!;
    assert.equal(store.evolveDescendantVersion(descendantId, {
      new_version: '1.0.1',
      changelog: 'Explicitly granted management capability.',
    }, grantedActor).ok, true);
    assert.equal(store.updateDescendantPolicy(descendantId, {
      access_policy: 'owner_only',
    }, grantedActor).ok, true);
    const grantedLaunch = store.launchDescendantContained(descendantId, grantedActor);
    assert.equal(grantedLaunch.launch?.allowed_actions.can_evolve, true);
    assert.equal(grantedLaunch.launch?.allowed_actions.can_edit_policy, true);

    assert.equal(store.updateUserGovernance(steward.id, {
      permissions: { can_manage_descendants: false },
    }, owner).ok, true, 'Owner can revoke the independent management capability');
    const revokedActor = store.listUsersForOwner().find((user) => user.id === steward.id)!;
    assert.equal(store.evolveDescendantVersion(descendantId, {
      new_version: '1.0.2',
      changelog: 'Must be denied after revocation.',
    }, revokedActor).ok, false);
    assert.equal(store.updateDescendantPolicy(descendantId, {
      access_policy: 'authorized_loves',
    }, revokedActor).ok, false);
    assert.equal(store.evolveDescendantVersion(descendantId, {
      new_version: '1.0.3',
      changelog: 'A stale pre-revocation actor must also be denied.',
    }, grantedActor).ok, false, 'persisted revocation must override stale request snapshots');
    assert.equal(store.updateDescendantPolicy(descendantId, {
      access_policy: 'authorized_loves',
    }, grantedActor).ok, false, 'stale actor snapshots cannot retain management authority');
    const revokedLaunch = store.launchDescendantContained(descendantId, revokedActor);
    assert.equal(revokedLaunch.launch?.allowed_actions.can_evolve, false);
    assert.equal(revokedLaunch.launch?.allowed_actions.can_edit_policy, false);

    assert.equal(store.updateUserGovernance(owner.id, {
      permissions: { can_manage_descendants: false },
    }, owner).ok, true);
    const ownerAfterGrantRemoval = store.listUsersForOwner().find((user) => user.id === owner.id)!;
    assert.equal(store.updateDescendantPolicy(descendantId, {
      access_policy: 'owner_only',
    }, ownerAfterGrantRemoval).ok, true, 'Original Owner authority is independent of the optional capability flag');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('client IP security decisions trust only the configured Express proxy chain', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const ipStart = source.indexOf('function getClientIp');
  const ipEnd = source.indexOf('function extractBearerToken', ipStart);
  assert.ok(ipStart >= 0 && ipEnd > ipStart);
  const ipHelper = source.slice(ipStart, ipEnd);
  assert.match(ipHelper, /req\.ip/);
  assert.doesNotMatch(ipHelper, /headers\[['"]x-forwarded-for['"]\]/i);
  assert.match(source, /RECURSIVE_EARTH_TRUST_PROXY_HOPS/);
  assert.match(source, /app\.set\('trust proxy',\s*trustedProxyHops\)/);
  const cookieStart = source.indexOf('function setArchiveSessionCookie');
  const cookieEnd = source.indexOf('\n}', cookieStart);
  assert.ok(cookieStart >= 0 && cookieEnd > cookieStart);
  const cookieHelper = source.slice(cookieStart, cookieEnd);
  assert.match(cookieHelper, /req\.secure/);
  assert.doesNotMatch(cookieHelper, /headers\[['"]x-forwarded-proto['"]\]/i);
});

test('failed sign-ins feed the anomaly rate limiter and return 429 when triggered', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const loginStart = source.indexOf("app.post('/api/auth/login'");
  const logoutStart = source.indexOf("app.post('/api/auth/logout'", loginStart);
  assert.ok(loginStart >= 0 && logoutStart > loginStart);
  const loginRoute = source.slice(loginStart, logoutStart);
  assert.match(loginRoute, /category: 'authentication_failure'/);
  assert.match(loginRoute, /trackAnomaly: true/);
  assert.match(loginRoute, /anomalyTriggeredRateLimit \|\| failedSignIn\.temporaryIsolationApplied/);
  assert.match(loginRoute, /res\.status\(429\)/);
});


test('first-run Owner claim requires a strong environment secret and verifies it in constant time', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-owner-claim-secret-'));
  const previousSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
  const previousPasscode = process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
  try {
    delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    const unconfigured = new RecursiveEarthStore({
      dataFile: join(root, 'unconfigured-state.json'),
      backupRoot: join(root, 'unconfigured-backups'),
    });
    const owner = unconfigured.listUsersForOwner().find((user) => user.role === 'owner')!;
    assert.equal(unconfigured.isOwnerAuthConfigured().claimSecretConfigured, false);
    assert.equal(
      unconfigured.claimOwnerPassword(owner.email, 'StrongOwnerPassword123!', 'guess').ok,
      false
    );

    const secret = 'recursive-earth-first-run-claim-secret-2026';
    process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = secret;
    const configured = new RecursiveEarthStore({
      dataFile: join(root, 'configured-state.json'),
      backupRoot: join(root, 'configured-backups'),
    });
    const configuredOwner = configured.listUsersForOwner().find((user) => user.role === 'owner')!;
    assert.equal(configured.isOwnerAuthConfigured().claimSecretConfigured, true);
    assert.equal(
      configured.claimOwnerPassword(configuredOwner.email, 'StrongOwnerPassword123!', 'wrong-secret').ok,
      false
    );
    assert.equal(
      configured.claimOwnerPassword(configuredOwner.email, 'StrongOwnerPassword123!', secret).ok,
      true
    );
    assert.equal(configured.isOwnerAuthConfigured().ownerClaimed, true);
  } finally {
    if (previousSecret === undefined) delete process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET;
    else process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET = previousSecret;
    if (previousPasscode === undefined) delete process.env.RECURSIVE_EARTH_OWNER_PASSCODE;
    else process.env.RECURSIVE_EARTH_OWNER_PASSCODE = previousPasscode;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Owner claim route never accepts email and password alone', () => {
  const source = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');
  const start = source.indexOf("app.post('/api/auth/claim-owner'");
  const end = source.indexOf("app.post('/api/auth/login'", start);
  assert.ok(start >= 0 && end > start);
  const route = source.slice(start, end);
  assert.match(route, /req\.body\?\.claim_secret/);
  assert.match(route, /claimOwnerPassword\(email, password, claimSecret\)/);
  assert.match(route, /category: 'authentication_failure'/);
  assert.match(route, /trackAnomaly: true/);
});


test('WILL and sponsorship server authorization reject non-boolean truthy capability values', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-strict-boolean-capabilities-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const malformed = {
      ...steward,
      permissions: {
        ...steward.permissions,
        can_use_will: 'true',
        can_manage_sponsorship: 'true',
      },
    } as unknown as EcosystemUser;
    assert.equal(store.hasWillAccess(malformed), false);
    assert.equal(store.createSponsorshipRequest({
      sponsor_name: 'Malformed capability test',
      category: 'research_grant',
      target_scope: 'isolated regression test',
      requested_support: 'No external request is submitted by this test.',
    }, malformed).ok, false);
    const explicitlyGranted = {
      ...steward,
      permissions: {
        ...steward.permissions,
        can_use_will: true,
        can_manage_sponsorship: true,
      },
    } as EcosystemUser;
    assert.equal(store.hasWillAccess(explicitlyGranted), true);
    assert.equal(store.createSponsorshipRequest({
      sponsor_name: 'Explicit capability test',
      category: 'research_grant',
      target_scope: 'isolated regression test',
      requested_support: 'Local test fixture only.',
    }, explicitlyGranted).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('server capability gates reject malformed truthy values across descendant, export, bridge, quantum, and sponsorship paths', () => {
  const storeSource = readFileSync(join(process.cwd(), 'server/store.ts'), 'utf8');
  const serverSource = readFileSync(join(process.cwd(), 'server.ts'), 'utf8');

  assert.match(storeSource, /actor\.permissions\.can_create_descendant !== true/);
  assert.match(storeSource, /parent\.permissions\.allow_fork !== true/);
  assert.match(storeSource, /desc\.permissions\.allow_export !== true/);
  assert.match(storeSource, /actor\.permissions\.can_export_protected !== true/);
  assert.match(storeSource, /user\.permissions\.can_use_reverse_engineering !== true/);
  assert.match(storeSource, /desc\.permissions\.allow_fork === true && currentActor\.permissions\.can_create_descendant === true/);
  assert.match(storeSource, /desc\.permissions\.allow_external_share === true/);
  assert.match(storeSource, /currentActor\.permissions\.can_share_external === true/);
  assert.match(storeSource, /actor\.permissions\.can_share_external !== true/);
  assert.match(storeSource, /allow_fork: params\.permissions\.allow_fork === true/);
  assert.match(storeSource, /allow_reverse_engineering: params\.permissions\.allow_reverse_engineering === true/);
  assert.match(serverSource, /targetDesc\.permissions\.allow_reverse_engineering !== true/);
  assert.doesNotMatch(serverSource, /Boolean\(body\.permissions\?/);
  assert.match(serverSource, /policies\.allow_afekaye_collective_answer === true && enable_collective_answer === true/);
  assert.match(serverSource, /const moderated = req\.body\?\.moderated === true/);
  assert.match(serverSource, /physical_validation_required: body\.physical_validation_required === true/);
  assert.match(storeSource, /billing_enabled:[\s\S]*?: current\.billing_enabled === true/);
  assert.match(storeSource, /physical_validation_required:[\s\S]*?input\.physical_validation_required === true \|\| input\.domain_classification !== 'digital'/);
  assert.doesNotMatch(storeSource, /Boolean\(\(p\.permissions as Record<string, unknown>\)\?\.allow_fork\)/);
  assert.doesNotMatch(serverSource, /Boolean\(body\.permissions\?/);
  assert.doesNotMatch(storeSource, /Boolean\(\(p\.permissions as Record<string, unknown>\)\?\.allow_fork\)/);

  const overviewStart = serverSource.indexOf("app.get('/api/ecosystem/overview'");
  const overviewEnd = serverSource.indexOf("\n  });", overviewStart);
  assert.ok(overviewStart >= 0 && overviewEnd > overviewStart);
  const overviewRoute = serverSource.slice(overviewStart, overviewEnd);
  assert.match(overviewRoute, /user\.role === 'owner' \|\| user\.permissions\.can_manage_sponsorship === true/);

  const computeStart = serverSource.indexOf("app.post('/api/descendants/:id/compute'");
  const computeEnd = serverSource.indexOf("//", computeStart + 1);
  assert.ok(computeStart >= 0 && computeEnd > computeStart);
  const computeRoute = serverSource.slice(computeStart, computeEnd);
  assert.match(computeRoute, /user\.permissions\.can_run_quantum_sim !== true/);

  const sponsorshipStart = serverSource.indexOf("app.get('/api/sponsorship/overview'");
  const sponsorshipEnd = serverSource.indexOf("app.post('/api/owner/launch-governance'", sponsorshipStart);
  assert.ok(sponsorshipStart >= 0 && sponsorshipEnd > sponsorshipStart);
  const sponsorshipRoute = serverSource.slice(sponsorshipStart, sponsorshipEnd);
  assert.match(sponsorshipRoute, /user\.permissions\.can_manage_sponsorship !== true/);
});


test('descendant creation never promotes malformed truthy permission values', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-strict-permissions-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const steward = store.listUsersForOwner().find((user) => user.role === 'steward')!;
    const actor = {
      ...steward,
      permissions: { ...steward.permissions, can_create_descendant: true },
    } as EcosystemUser;
    const sector = store.listSectorsForUser(actor).find((item) => item.status === 'active');
    assert.ok(sector, 'fixture actor must have an active visible sector');

    const created = store.createDescendant({
      name: 'Malformed Permission Payload Test',
      purpose: 'Verifies string booleans never become descendant grants.',
      sector_id: sector.id,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: 'true',
        allow_export: 'true',
        allow_reverse_engineering: 'true',
        allow_commercialization: 'true',
        allow_external_share: 'true',
      } as unknown as {
        allow_fork: boolean;
        allow_export: boolean;
        allow_reverse_engineering: boolean;
        allow_commercialization: boolean;
        allow_external_share: boolean;
      },
      protected_resources: [],
      runtime: 'contained-test',
      modules: ['test'],
    }, actor);

    assert.equal(created.ok, true);
    assert.deepEqual(created.descendant?.permissions, {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    });
    assert.equal(created.descendant?.export_locked, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('desktop permission indicators and editors fail closed on malformed capability values', () => {
  const overview = readFileSync(join(process.cwd(), 'src/components/OverviewSectorsView.tsx'), 'utf8');
  const reverseEngineering = readFileSync(join(process.cwd(), 'src/components/ReverseEngineeringView.tsx'), 'utf8');
  const descendantForge = readFileSync(join(process.cwd(), 'src/components/DescendantForgeView.tsx'), 'utf8');
  const ownerAuthority = readFileSync(join(process.cwd(), 'src/components/OwnerAuthorityView.tsx'), 'utf8');
  const containedDescendant = readFileSync(join(process.cwd(), 'src/components/desktop/ContainedDescendantAppView.tsx'), 'utf8');

  assert.match(overview, /user\.permissions\.can_use_reverse_engineering === true/);
  assert.match(reverseEngineering, /user\.permissions\.can_use_reverse_engineering === true/);
  assert.match(reverseEngineering, /d\.permissions\.allow_reverse_engineering === true/);
  assert.match(descendantForge, /selected\.permissions\.allow_fork === true/);
  assert.match(descendantForge, /selected\.permissions\.allow_export === true/);
  assert.match(ownerAuthority, /u\.permissions\.can_access_game_sector === true/);
  assert.match(ownerAuthority, /u\.permissions\.can_access_recoin === true/);
  assert.match(ownerAuthority, /u\.permissions\.can_access_atomic_earth === true/);
  assert.doesNotMatch(ownerAuthority, /permissions\.can_(?:access_game_sector|access_recoin|access_atomic_earth) !== false/);
  assert.match(containedDescendant, /setAllowFork\(d\.permissions\.allow_fork === true\)/);
  assert.match(containedDescendant, /setAllowExport\(d\.permissions\.allow_export === true\)/);
});


test('Owner governance rejects malformed permission updates before mutating stored users', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-owner-permission-validation-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const users = store.listUsersForOwner();
    const owner = users.find((user) => user.role === 'owner')!;
    const steward = users.find((user) => user.role === 'steward')!;
    assert.ok(owner && steward, 'seeded Owner and Steward fixtures must exist');
    const originalExternalShare = steward.permissions.can_share_external;

    const malformed = store.updateUserGovernance(steward.id, {
      permissions: { can_share_external: 'true' } as never,
    }, owner);
    assert.equal(malformed.ok, false);
    assert.equal(
      store.listUsersForOwner().find((user) => user.id === steward.id)?.permissions.can_share_external,
      originalExternalShare,
      'malformed permission payload must not mutate stored grants'
    );

    const unknownKey = store.updateUserGovernance(steward.id, {
      permissions: { is_superuser: true } as never,
    }, owner);
    assert.equal(unknownKey.ok, false);

    const invalidRole = store.updateUserGovernance(steward.id, {
      role: 'superuser' as never,
    }, owner);
    assert.equal(invalidRole.ok, false);

    const valid = store.updateUserGovernance(steward.id, {
      permissions: { can_share_external: true },
    }, owner);
    assert.equal(valid.ok, true);
    assert.equal(valid.user?.permissions.can_share_external, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('descendant policy edits never promote malformed truthy permission values', () => {
  const root = mkdtempSync(join(tmpdir(), 'recursive-earth-descendant-policy-strict-permissions-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: join(root, 'state.json'),
      backupRoot: join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const sector = store.listSectorsForUser(owner).find((item) => item.status === 'active');
    assert.ok(sector, 'Owner fixture must have an active sector');

    const created = store.createDescendant({
      name: 'Malformed Policy Update Test',
      purpose: 'Verifies policy edits reject string-valued grants.',
      sector_id: sector.id,
      access_policy: 'authorized_loves',
      permissions: {
        allow_fork: true,
        allow_export: true,
        allow_reverse_engineering: true,
        allow_commercialization: true,
        allow_external_share: true,
      },
      protected_resources: [],
      runtime: 'contained-test',
      modules: ['test'],
    }, owner);
    assert.equal(created.ok, true);

    const updated = store.updateDescendantPolicy(created.descendant!.id, {
      permissions: {
        allow_fork: 'true',
        allow_export: 'true',
        allow_reverse_engineering: 'true',
        allow_commercialization: 'true',
        allow_external_share: 'true',
      } as never,
    }, owner);
    assert.equal(updated.ok, true);
    assert.deepEqual(updated.descendant?.permissions, {
      allow_fork: false,
      allow_export: false,
      allow_reverse_engineering: false,
      allow_commercialization: false,
      allow_external_share: false,
    });
    assert.equal(updated.descendant?.export_locked, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
