import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { RecursiveEarthStore } from '../server/store.ts';
import { validateRecoinCloudSnapshot } from '../server/recoinSupabaseSync.ts';

const root = process.cwd();
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const migration = read('supabase/migrations/20261205200000_recursive_earth_recoin_transactional_sync.sql');
const adapter = read('server/recoinSupabaseSync.ts');
const store = read('server/store.ts');
const server = read('server.ts');
const api = read('src/lib/api.ts');
const ownerView = read('src/components/OwnerAuthorityView.tsx');
const pgTest = read('tests/recoinSupabaseSync.pg.sql');
const workflow = read('.github/workflows/recoin-economy-validation.yml');
const concurrentTest = read('tests/recoinSupabaseSync.concurrent.sh');

test('RECOIN cloud storage is additive, private-schema and server-only', () => {
  assert.match(migration, /create schema if not exists recursive_earth_private/);
  assert.match(migration, /alter table recursive_earth_private\.recoin_sync_state enable row level security/);
  assert.match(migration, /alter table recursive_earth_private\.recoin_sync_mutations enable row level security/);
  assert.match(migration, /revoke all on table recursive_earth_private\.recoin_sync_state\s+from public, anon, authenticated/i);
  assert.match(migration, /grant select, insert, update on table recursive_earth_private\.recoin_sync_state\s+to service_role/i);
  assert.match(migration, /grant select, insert on table recursive_earth_private\.recoin_sync_mutations\s+to service_role/i);
  assert.match(migration, /security invoker/i);
  assert.match(migration, /revoke all on function public\.commit_recursive_earth_recoin_snapshot[\s\S]+from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.commit_recursive_earth_recoin_snapshot[\s\S]+to service_role/i);
  assert.doesNotMatch(migration, /(?:create|alter|drop)\s+table\s+(?:public\.)?(?:re_descendants|recursive_earth_root_registry|app_instances|generation_lineage)/i);
});

test('RECOIN cloud commit is atomic compare-and-swap with row locking', () => {
  assert.match(migration, /for update/i);
  assert.match(migration, /current_revision <> p_expected_revision/i);
  assert.match(migration, /revision = p_expected_revision/i);
  assert.match(migration, /p_expected_revision = 0 and p_action <> 'owner_bootstrap'/i);
  assert.match(migration, /snapshot_already_initialized/i);
  assert.match(migration, /idempotency_key_reused/i);
  assert.match(migration, /create extension if not exists pgcrypto with schema extensions/i);
  assert.match(migration, /extensions\.digest\([\s\S]*'sha256'/i);
  assert.match(migration, /grant usage on schema extensions to service_role/i);
  assert.match(migration, /jsonb_build_array\(p_snapshot, p_actor_local_id, p_actor_email, p_action\)/i);
  assert.match(migration, /\{64\}/);
  assert.doesNotMatch(migration, /pg_catalog\.md5/i);
  assert.match(migration, /octet_length\(p_snapshot::text\) > 8388608/i);
});

test('RECOIN cloud adapter validates snapshot payloads and uses only restricted RPCs', () => {
  assert.match(adapter, /validateRecoinCloudSnapshot/);
  assert.match(adapter, /RECURSIVE_EARTH_RECOIN_CLOUD_SYNC === 'true'/);
  assert.match(adapter, /rpc\('read_recursive_earth_recoin_snapshot'/);
  assert.match(adapter, /rpc\('commit_recursive_earth_recoin_snapshot'/);
  assert.doesNotMatch(adapter, /\.from\(/);
  assert.doesNotMatch(adapter, /CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE/i);
});

test('cloud snapshot includes wallets, immutable ledger, Loved Ones, loans and RECOIN-linked registries', () => {
  for (const key of [
    'policy:', 'wallets:', 'ledger:', 'ledger_initialized_at:', 'relationships:', 'loans:',
    'love_contributions:', 'value_registry:', 'ulvees_exchanges:', 'negative_challenges:',
    'reinvestments:', 'login_award_timestamps:', 'awarded_login_session_ids:', 'competitions:',
  ]) assert.ok(store.includes(key), key);
  assert.match(store, /getRecoinCloudRevision/);
  assert.match(store, /getRecoinCloudSnapshot/);
  assert.match(store, /applyRecoinCloudSnapshot/);
});

test('financial mutations use the shared serialized CAS coordinator and reads hydrate remote state', () => {
  assert.match(server, /runRecoinCloudMutation/);
  assert.match(server, /recoinCloudMutationTail/);
  assert.match(server, /refreshRecoinCloudState/);
  for (const action of [
    'wallet_transfer', 'loan_request', 'loan_repayment', 'loan_owner_approval',
    'loved_ones_request', 'loved_ones_consent', 'loved_ones_owner_verification',
    'loved_ones_revoke', 'loan_lender_response', 'pending_award_review', 'love_contribution_submit',
    'love_contribution_review', 'value_registry_register', 'negative_challenge', 'negative_sandbox_reward',
    'balance_evaluation_reward', 'positive_descendant_creation_reward', 'login_reward', 'policy_update',
    'user_wallet_initial_allocation',
    'reinvestment_record', 'checkpoint_restore_wallet_reconciliation',
    'competition_create', 'competition_calendar_generate', 'competition_status', 'competition_entry_submit',
    'competition_entry_judge', 'competition_results_publication', 'competition_prize',
  ]) assert.ok(server.includes(`'${action}'`), action);
});

test('cloud seeding is an explicit Owner-only first-time operation', () => {
  assert.match(server, /\/api\/owner\/recoin\/sync\/initialize/);
  assert.match(server, /requireAuth, requireOwner, async \(req: AuthenticatedRequest, res\)/);
  assert.match(server, /req\.body\?\.confirm !== true/);
  assert.match(server, /action: 'owner_bootstrap'/);
});

test('every mutating API request receives a UUID idempotency key', () => {
  assert.match(api, /function createIdempotencyKey/);
  assert.match(api, /method !== 'GET'/);
  assert.match(api, /headers\['Idempotency-Key'\]/);
  assert.match(api, /idempotencyKey\?: string/);
});

test('RECOIN overview reads never auto-create or reseed missing wallets', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'recursive-earth-recoin-readonly-'));
  try {
    const store = new RecursiveEarthStore({
      dataFile: path.join(root, 'state.json'),
      backupRoot: path.join(root, 'backups'),
    });
    const owner = store.listUsersForOwner().find((user) => user.role === 'owner')!;
    const internal = store as unknown as {
      state: { recoin_wallets: Array<{ owner_id: string; owner_type: string }> };
    };
    internal.state.recoin_wallets = internal.state.recoin_wallets.filter(
      (wallet) => !(wallet.owner_type === 'user' && wallet.owner_id === owner.id)
    );
    assert.equal(
      internal.state.recoin_wallets.some((wallet) => wallet.owner_type === 'user' && wallet.owner_id === owner.id),
      false
    );
    const previousSyncFlag = process.env.RECURSIVE_EARTH_RECOIN_CLOUD_SYNC;
    process.env.RECURSIVE_EARTH_RECOIN_CLOUD_SYNC = 'true';
    try {
      store.getEconomyOverview(owner);
      assert.equal(
        internal.state.recoin_wallets.some((wallet) => wallet.owner_type === 'user' && wallet.owner_id === owner.id),
        false,
        'a cloud-mode read must not silently create or reissue a missing wallet'
      );
    } finally {
      if (previousSyncFlag === undefined) delete process.env.RECURSIVE_EARTH_RECOIN_CLOUD_SYNC;
      else process.env.RECURSIVE_EARTH_RECOIN_CLOUD_SYNC = previousSyncFlag;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('competition programmes are validated in cloud snapshots and legacy snapshots preserve local competition state', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'recursive-earth-competition-cloud-'));
  try {
    const localStore = new RecursiveEarthStore({
      dataFile: path.join(root, 'state.json'),
      backupRoot: path.join(root, 'backups'),
    });
    const owner = localStore.listUsersForOwner().find((user) => user.role === 'owner')!;
    const base = localStore.getRecoinCloudSnapshot();
    const programme = {
      id: 'competition-1', kind: 'currency_artwork' as const, title: 'Artwork', period_key: '2026-12',
      start_at: '2026-12-01T00:00:00.000Z', end_at: '2026-12-31T23:59:59.000Z',
      prize_pool: 100, paid_total: 0, status: 'draft' as const, entries: [],
      created_by: owner.id, created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
    };
    const current = { ...base, competitions: [programme] };
    assert.ok(validateRecoinCloudSnapshot(current), 'well-formed competition programme should validate');
    assert.equal(validateRecoinCloudSnapshot({ ...base, competitions: [{ ...programme, status: 'tampered' }] }), null);

    const legacy = { ...base } as Record<string, unknown>;
    delete legacy.competitions;
    assert.ok(validateRecoinCloudSnapshot(legacy), 'pre-competition cloud snapshots remain compatible');

    const internal = localStore as unknown as { state: { competitions?: Array<typeof programme> } };
    internal.state.competitions = [programme];
    assert.equal(localStore.applyRecoinCloudSnapshot(legacy as never, 1), true);
    assert.deepEqual(localStore.listCompetitions(owner).map((item) => item.id), ['competition-1']);
    assert.equal(localStore.applyRecoinCloudSnapshot(current as never, 2), true);
    assert.deepEqual(localStore.listCompetitions(owner).map((item) => item.id), ['competition-1']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Owner UI requires explicit confirmation before the one-time RECOIN seed', () => {
  assert.match(ownerView, /RECOIN Shared Supabase Synchronization/);
  assert.match(ownerView, /window\.confirm/);
  assert.match(ownerView, /body: \{ confirm: true \}/);
  assert.match(ownerView, /Initialize Supabase from existing local RECOIN state/);
});

test('CI executes the migration and CAS contract against disposable PostgreSQL', () => {
  assert.match(workflow, /image: postgres:17/);
  assert.match(workflow, /Apply RECOIN migration to disposable PostgreSQL/);
  assert.match(workflow, /-f supabase\/migrations\/20261205200000_recursive_earth_recoin_transactional_sync\.sql/);
  assert.match(workflow, /-f tests\/recoinSupabaseSync\.pg\.sql/);
  assert.match(pgTest, /SET ROLE service_role/);
  assert.match(pgTest, /idempotency_key_reused/);
  assert.match(pgTest, /revision_mismatch/);
  assert.match(pgTest, /has_function_privilege/);
  assert.match(pgTest, /must have RLS enabled/);
});


test('all RECOIN domain collections receive field-level validation', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'recursive-earth-recoin-domain-validation-'));
  try {
    const localStore = new RecursiveEarthStore({
      dataFile: path.join(root, 'state.json'),
      backupRoot: path.join(root, 'backups'),
    });
    const owner = localStore.listUsersForOwner().find((user) => user.role === 'owner')!;
    const base = localStore.getRecoinCloudSnapshot();
    const valid = {
      ...base,
      love_contributions: [{
        id: 'love-1', contributor_id: owner.id, contributor_email: owner.email,
        love_category: 'idea', title: 'Validated idea', description: 'A contribution',
        verified_value_score: 1, recoin_awarded: 0, ulvees_record_id: null,
        status: 'pending_review', created_at: new Date().toISOString(),
      }],
      value_registry: [{
        id: 'value-1', title: 'Internal value', asset_kind: 'creation', ucre_id: null,
        valuation_units: 10, valuation_method: 'Internal review', evidence: [],
        attribution: owner.id, provenance_hash: 'sha256:test', owner_approved: false,
        external_market_claim: false, legal_review_status: 'internal_unit_only',
        created_at: new Date().toISOString(),
      }],
      ulvees_exchanges: [{
        id: 'exchange-1', source_type: 'love_input', source_id: 'love-1',
        love_input_id: 'love-1', value_registry_id: 'value-1', from_wallet_id: 'wallet-a',
        to_wallet_id: 'wallet-b', recoin_amount: 1, multiplier_note: 'Test exchange',
        status: 'pending_review', created_at: new Date().toISOString(),
      }],
      negative_challenges: [{
        id: 'challenge-1', target_scope: 'sector', target_title: 'Test target',
        challenge_thesis: 'Review the assumption', hidden_weaknesses: [],
        contradictions: [], alternative_proposal: 'Use a tested alternative',
        manufactured_risk_check: 'verified_genuine', severity: 'medium',
        recoin_awarded: 0, challenged_by: owner.id, created_at: new Date().toISOString(),
      }],
      reinvestments: [{
        id: 'reinvest-1', source_creation: 'creation-1', created_by: owner.id,
        income_units: 10, reinvestment_target: 'reserve', allocation_pct: 25,
        owner_approved: false, approved_by: null, notes: 'Test allocation',
        created_at: new Date().toISOString(),
      }],
    };
    assert.ok(validateRecoinCloudSnapshot(valid), 'well-formed domain records should validate');

    const invalidCases: Array<[string, (snapshot: typeof valid) => void]> = [
      ['love contribution category', (snapshot) => { snapshot.love_contributions[0].love_category = 'forged' as never; }],
      ['value registry external claim', (snapshot) => { snapshot.value_registry[0].external_market_claim = true as never; }],
      ['ULVEES self-transfer', (snapshot) => { snapshot.ulvees_exchanges[0].to_wallet_id = 'wallet-a'; }],
      ['negative challenge severity', (snapshot) => { snapshot.negative_challenges[0].severity = 'extreme' as never; }],
      ['reinvestment allocation bound', (snapshot) => { snapshot.reinvestments[0].allocation_pct = 101; }],
      ['negative numeric amount', (snapshot) => { snapshot.love_contributions[0].recoin_awarded = -1; }],
      ['invalid timestamp', (snapshot) => { snapshot.value_registry[0].created_at = 'not-a-date'; }],
    ];
    for (const [label, mutate] of invalidCases) {
      const candidate = structuredClone(valid);
      mutate(candidate);
      assert.equal(validateRecoinCloudSnapshot(candidate), null, label);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commitStateFiles, recoverStateCommit } from '../server/stateCommitJournal.ts';

test('two-file state commit rolls back when the last-good replacement fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-state-commit-'));
  const primary = path.join(dir, 'state.json');
  const lastGood = `${primary}.last-good`;
  fs.writeFileSync(primary, 'old-primary');
  fs.writeFileSync(lastGood, 'old-last-good');
  let writes = 0;
  const failOnce: (filePath: string, content: string | Buffer) => void = (filePath, content) => {
    writes += 1;
    if (writes === 3) throw new Error('injected last-good failure');
    const targetDir = path.dirname(filePath);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(filePath, content);
  };

  assert.throws(() => commitStateFiles(primary, lastGood, 'new-generation', failOnce), /injected last-good failure/);
  assert.equal(fs.readFileSync(primary, 'utf8'), 'old-primary');
  assert.equal(fs.readFileSync(lastGood, 'utf8'), 'old-last-good');
  assert.equal(fs.existsSync(`${primary}.commit-journal`), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('startup recovery restores prior generation after interrupted rollback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-state-recover-'));
  const primary = path.join(dir, 'state.json');
  const lastGood = `${primary}.last-good`;
  fs.writeFileSync(primary, 'old-primary');
  fs.writeFileSync(lastGood, 'old-last-good');
  let writes = 0;
  const failCommitAndFirstRollback: (filePath: string, content: string | Buffer) => void = (filePath, content) => {
    writes += 1;
    if (writes === 3 || writes === 4) throw new Error('injected disk failure');
    fs.writeFileSync(filePath, content);
  };

  assert.throws(
    () => commitStateFiles(primary, lastGood, 'new-generation', failCommitAndFirstRollback),
    /startup recovery is required/
  );
  assert.equal(fs.existsSync(`${primary}.commit-journal`), true);
  assert.equal(recoverStateCommit(primary, lastGood), 'rolled_back');
  assert.equal(fs.readFileSync(primary, 'utf8'), 'old-primary');
  assert.equal(fs.readFileSync(lastGood, 'utf8'), 'old-last-good');
  assert.equal(fs.existsSync(`${primary}.commit-journal`), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
