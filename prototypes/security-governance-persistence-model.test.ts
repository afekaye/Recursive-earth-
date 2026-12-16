/**
 * Synthetic failure-injection model for security-governance persistence.
 *
 * This is not RecursiveEarthStore or a production authorization authority.
 * It tests candidate-state commit ordering for roles, permissions, channel
 * revocation, IP exceptions, isolation and policy restrictions. It also makes
 * the cross-process limitation of a failed durable revocation explicit.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type SecurityState = {
  generation: number;
  role: 'love' | 'steward' | 'restricted';
  permissions: { canShareExternal: boolean; canUseOsIntelligence: boolean };
  channel: { status: 'approved' | 'revoked'; ownerApproved: boolean };
  ipException: { active: boolean };
  isolation: { active: boolean };
  antiRe: { blockExternalAiExtraction: boolean };
  audit: string[];
  outbox: string[];
};

class SecurityDurabilityAdapter {
  durable: SecurityState = {
    generation: 0,
    role: 'steward',
    permissions: { canShareExternal: true, canUseOsIntelligence: true },
    channel: { status: 'approved', ownerApproved: true },
    ipException: { active: true },
    isolation: { active: false },
    antiRe: { blockExternalAiExtraction: false },
    audit: [],
    outbox: [],
  };
  failNextCommit = false;
  commits = 0;

  read(): SecurityState {
    return structuredClone(this.durable);
  }

  commit(candidate: SecurityState): void {
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('security-state-commit-failed');
    }
    candidate.generation = this.durable.generation + 1;
    this.durable = structuredClone(candidate);
    this.commits += 1;
  }
}

type Result =
  | { status: 'committed'; generation: number }
  | { status: 'not_committed'; error: string; recoveryRequired: true };

class SecurityGovernanceModel {
  state: SecurityState;
  recoveryRequired = false;
  readonly immediateDenyOverlay = new Set<string>();

  constructor(readonly adapter: SecurityDurabilityAdapter) {
    this.state = adapter.read();
  }

  async transact(
    event: string,
    mutate: (candidate: SecurityState) => void,
    options: { backupOk?: boolean; denyKey?: string } = {},
  ): Promise<Result> {
    if (this.recoveryRequired) {
      return { status: 'not_committed', error: 'recovery-required', recoveryRequired: true };
    }
    if (options.denyKey) this.immediateDenyOverlay.add(options.denyKey);
    if (options.backupOk === false) {
      this.recoveryRequired = true;
      return { status: 'not_committed', error: 'pre-operation-backup-failed', recoveryRequired: true };
    }

    const candidate = this.adapter.read();
    mutate(candidate);
    candidate.audit.push(event);
    candidate.outbox.push(`deliver-audit:${event}`);
    try {
      this.adapter.commit(candidate);
      this.state = this.adapter.read();
      return { status: 'committed', generation: this.state.generation };
    } catch (error) {
      this.recoveryRequired = true;
      return {
        status: 'not_committed',
        error: error instanceof Error ? error.message : 'unknown',
        recoveryRequired: true,
      };
    }
  }

  canUseProtectedCapability(key: string, durableAllowed: boolean): boolean {
    if (this.recoveryRequired || this.immediateDenyOverlay.has(key)) return false;
    return durableAllowed;
  }

  restart(): SecurityGovernanceModel {
    // A new process loses the in-memory deny overlay. This deliberately
    // exposes why a failed durable revocation needs an independent barrier.
    return new SecurityGovernanceModel(this.adapter);
  }
}

test('role downgrade and permission removal commit with audit/outbox as one generation', async () => {
  const adapter = new SecurityDurabilityAdapter();
  const model = new SecurityGovernanceModel(adapter);
  const result = await model.transact('user-governance-revoked', (candidate) => {
    candidate.role = 'restricted';
    candidate.permissions.canShareExternal = false;
    candidate.permissions.canUseOsIntelligence = false;
  });

  assert.equal(result.status, 'committed');
  const restarted = model.restart();
  assert.equal(restarted.state.role, 'restricted');
  assert.equal(restarted.state.permissions.canShareExternal, false);
  assert.equal(restarted.state.permissions.canUseOsIntelligence, false);
  assert.deepEqual(restarted.state.audit, ['user-governance-revoked']);
  assert.deepEqual(restarted.state.outbox, ['deliver-audit:user-governance-revoked']);
});

test('failed channel and IP-exception revocation publishes no partial state or remote audit', async () => {
  const adapter = new SecurityDurabilityAdapter();
  const model = new SecurityGovernanceModel(adapter);
  adapter.failNextCommit = true;

  const result = await model.transact(
    'channel-and-ip-revoked',
    (candidate) => {
      candidate.channel = { status: 'revoked', ownerApproved: false };
      candidate.ipException.active = false;
    },
    { denyKey: 'external-channel' },
  );

  assert.equal(result.status, 'not_committed');
  assert.equal(model.canUseProtectedCapability('external-channel', true), false);
  assert.equal(adapter.durable.channel.status, 'approved');
  assert.equal(adapter.durable.ipException.active, true);
  assert.deepEqual(adapter.durable.audit, []);
  assert.deepEqual(adapter.durable.outbox, []);
  assert.equal(adapter.commits, 0);
});

test('policy tightening and temporary isolation are committed together and survive restart', async () => {
  const adapter = new SecurityDurabilityAdapter();
  const model = new SecurityGovernanceModel(adapter);
  const result = await model.transact('security-policy-tightened', (candidate) => {
    candidate.antiRe.blockExternalAiExtraction = true;
    candidate.isolation.active = true;
    candidate.permissions.canShareExternal = false;
  });

  assert.equal(result.status, 'committed');
  const restarted = model.restart();
  assert.equal(restarted.state.antiRe.blockExternalAiExtraction, true);
  assert.equal(restarted.state.isolation.active, true);
  assert.equal(restarted.state.permissions.canShareExternal, false);
  assert.equal(restarted.state.audit.includes('security-policy-tightened'), true);
});

test('mandatory backup failure blocks security-policy mutation and outbox publication', async () => {
  const adapter = new SecurityDurabilityAdapter();
  const model = new SecurityGovernanceModel(adapter);
  const result = await model.transact(
    'security-policy-change',
    (candidate) => { candidate.antiRe.blockExternalAiExtraction = true; },
    { backupOk: false },
  );

  assert.equal(result.status, 'not_committed');
  assert.equal(adapter.durable.antiRe.blockExternalAiExtraction, false);
  assert.deepEqual(adapter.durable.audit, []);
  assert.deepEqual(adapter.durable.outbox, []);
});

test('failed durable revocation requires recovery mode; a fresh process otherwise sees the prior grant', async () => {
  const adapter = new SecurityDurabilityAdapter();
  const model = new SecurityGovernanceModel(adapter);
  adapter.failNextCommit = true;

  const result = await model.transact(
    'owner-revoked-channel',
    (candidate) => {
      candidate.channel = { status: 'revoked', ownerApproved: false };
    },
    { denyKey: 'external-channel' },
  );

  assert.equal(result.status, 'not_committed');
  assert.equal(model.canUseProtectedCapability('external-channel', true), false);
  assert.equal(model.canUseProtectedCapability('other-protected-capability', true), false);

  const restarted = model.restart();
  // Known model limitation: the prior durable grant remains. A production
  // system needs an independent startup/recovery barrier or revocation authority.
  assert.equal(restarted.state.channel.status, 'approved');
  assert.equal(restarted.canUseProtectedCapability('external-channel', true), true);
});
