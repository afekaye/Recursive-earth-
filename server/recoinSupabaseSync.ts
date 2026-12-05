import crypto from 'node:crypto';
import { getNormalizedSupabaseUrl, getSupabaseAdmin } from './security.ts';
import type {
  LoveContributionRecord,
  CompetitionProgram,
  NegativeChallengeRecord,
  RecoinLedgerEntry,
  RecoinLoanRecord,
  RecoinLovedOnesRelationship,
  RecoinPolicy,
  RecoinWallet,
  ReinvestmentRecord,
  UlveesExchangeRecord,
  UniversalValueRegistryItem,
} from '../src/types/recursiveEarth.ts';

export interface RecoinCloudSnapshot {
  schema_version: 1;
  policy: RecoinPolicy;
  wallets: RecoinWallet[];
  ledger: RecoinLedgerEntry[];
  ledger_initialized_at: string | null;
  relationships: RecoinLovedOnesRelationship[];
  loans: RecoinLoanRecord[];
  love_contributions: LoveContributionRecord[];
  value_registry: UniversalValueRegistryItem[];
  ulvees_exchanges: UlveesExchangeRecord[];
  negative_challenges: NegativeChallengeRecord[];
  reinvestments: ReinvestmentRecord[];
  login_award_timestamps: Record<string, string>;
  awarded_login_session_ids: string[];
  competitions?: CompetitionProgram[];
}

export interface RecoinCloudRead {
  exists: boolean;
  revision: number;
  snapshot: RecoinCloudSnapshot | null;
  updated_at: string | null;
}

export type RecoinCloudCommit =
  | { ok: true; revision: number; duplicate: boolean }
  | { ok: false; conflict: boolean; reason: string; current_revision?: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isObjectArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isObject);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function validateRecoinCloudSnapshot(value: unknown): RecoinCloudSnapshot | null {
  if (!isObject(value) || value.schema_version !== 1 || !isObject(value.policy)) return null;
  const arrays = [
    'wallets', 'ledger', 'relationships', 'loans', 'love_contributions',
    'value_registry', 'ulvees_exchanges', 'negative_challenges', 'reinvestments',
  ] as const;
  if (!arrays.every((key) => isObjectArray(value[key]))) return null;
  if (value.competitions !== undefined && !isObjectArray(value.competitions)) return null;
  if (Array.isArray(value.competitions)) {
    if (value.competitions.length > 600) return null;
    let totalCompetitionEntries = 0;
    const validKinds = ['currency_artwork', 'monthly_advertiser', 'video_ambassador', 'farmer_of_the_year'];
    const validStatuses = ['draft', 'active', 'closed', 'archived'];
    for (const program of value.competitions as Record<string, unknown>[]) {
      if (typeof program.id !== 'string' || typeof program.title !== 'string' ||
          typeof program.period_key !== 'string' || !validKinds.includes(String(program.kind)) ||
          !validStatuses.includes(String(program.status)) ||
          !isFiniteNumber(program.prize_pool) || !isFiniteNumber(program.paid_total) ||
          !Array.isArray(program.entries) || !program.entries.every(isObject)) return null;
      totalCompetitionEntries += program.entries.length;
      if (totalCompetitionEntries > 1000 || String(program.title).length > 120 ||
          String(program.period_key).length > 64 || (typeof program.description === 'string' && program.description.length > 2000)) return null;
      for (const entry of program.entries as Record<string, unknown>[]) {
        if (typeof entry.id !== 'string' || typeof entry.participant_id !== 'string' ||
            !['submitted', 'under_review', 'approved_for_payout', 'paid', 'rejected'].includes(String(entry.status)) ||
            !isFiniteNumber(entry.proposed_prize) ||
            typeof entry.title !== 'string' || entry.title.length > 120 ||
            typeof entry.description !== 'string' || entry.description.length > 2000 ||
            typeof entry.submission_url !== 'string' || entry.submission_url.length > 2048 ||
            !Array.isArray(entry.evidence_refs) || entry.evidence_refs.length > 5 ||
            !entry.evidence_refs.every((ref) => typeof ref === 'string' && ref.length <= 512 && /^https:\/\//i.test(ref)) ||
            (entry.performance_metrics !== undefined && (!isObject(entry.performance_metrics) ||
              Object.keys(entry.performance_metrics).length > 5 ||
              !Object.values(entry.performance_metrics).every(isFiniteNumber)))) return null;
      }
    }
  }
  if (!isObject(value.login_award_timestamps) ||
      !Object.values(value.login_award_timestamps).every((item) => typeof item === 'string') ||
      !Array.isArray(value.awarded_login_session_ids) ||
      !value.awarded_login_session_ids.every((item) => typeof item === 'string') ||
      !(value.ledger_initialized_at === null || typeof value.ledger_initialized_at === 'string')) {
    return null;
  }
  if (typeof value.policy.updated_at !== 'string' ||
      typeof value.policy.enabled !== 'boolean' ||
      !isFiniteNumber(value.policy.daily_user_cap)) return null;

  for (const wallet of value.wallets as unknown as Record<string, unknown>[]) {
    if (typeof wallet.id !== 'string' || typeof wallet.owner_id !== 'string' ||
        !isFiniteNumber(wallet.balance) || !isFiniteNumber(wallet.earned_balance) ||
        !isFiniteNumber(wallet.generosity_balance) || typeof wallet.frozen !== 'boolean') return null;
  }
  for (const entry of value.ledger as unknown as Record<string, unknown>[]) {
    if (typeof entry.id !== 'string' || typeof entry.recipient_id !== 'string' ||
        !isFiniteNumber(entry.amount) || typeof entry.created_at !== 'string') return null;
  }
  for (const relationship of value.relationships as unknown as Record<string, unknown>[]) {
    if (typeof relationship.id !== 'string' ||
        typeof relationship.participant_a_id !== 'string' ||
        typeof relationship.participant_b_id !== 'string' ||
        !['pending_consent', 'pending_owner_verification', 'active', 'rejected', 'revoked']
          .includes(String(relationship.status))) return null;
  }
  for (const loan of value.loans as unknown as Record<string, unknown>[]) {
    if (typeof loan.id !== 'string' || typeof loan.relationship_id !== 'string' ||
        typeof loan.lender_id !== 'string' || typeof loan.borrower_id !== 'string' ||
        !isFiniteNumber(loan.principal) || !isFiniteNumber(loan.outstanding_balance)) return null;
  }

  return structuredClone(value) as unknown as RecoinCloudSnapshot;
}

export function isRecoinCloudSyncEnabled(): boolean {
  return process.env.RECURSIVE_EARTH_RECOIN_CLOUD_SYNC === 'true';
}

interface BridgeResponse {
  configured: boolean;
  ok: boolean;
  data?: unknown;
}

async function callRecoinBridge(payload: Record<string, unknown>): Promise<BridgeResponse> {
  const secret = process.env.RECOIN_BRIDGE_SECRET?.trim();
  if (!secret) return { configured: false, ok: false };

  const baseUrl = process.env.RECOIN_BRIDGE_URL?.trim() || getNormalizedSupabaseUrl();
  if (!baseUrl) return { configured: true, ok: false };
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/functions/v1/recoin-private-bridge`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${secret}`,
        'cache-control': 'no-store',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { configured: true, ok: false };
    const result: unknown = await response.json();
    if (!isObject(result) || !Object.prototype.hasOwnProperty.call(result, 'data')) {
      return { configured: true, ok: false };
    }
    return { configured: true, ok: true, data: result.data };
  } catch {
    return { configured: true, ok: false };
  }
}

export async function readRecoinCloudSnapshot(): Promise<RecoinCloudRead | null> {
  if (!isRecoinCloudSyncEnabled()) return null;

  const bridge = await callRecoinBridge({ action: 'read' });
  let data: unknown;
  if (bridge.configured) {
    if (!bridge.ok) return null;
    data = bridge.data;
  } else {
    const sb = getSupabaseAdmin();
    if (!sb) return null;
    const result = await sb.rpc('read_recursive_earth_recoin_snapshot');
    if (result.error) return null;
    data = result.data;
  }

  if (!isObject(data) || typeof data.exists !== 'boolean' ||
      !Number.isSafeInteger(data.revision) || (data.revision as number) < 0) return null;

  if (data.exists === false) {
    return { exists: false, revision: 0, snapshot: null, updated_at: null };
  }
  const snapshot = validateRecoinCloudSnapshot(data.snapshot);
  if (!snapshot || data.schema_version !== 1 ||
      typeof data.updated_at !== 'string') return null;
  return {
    exists: true,
    revision: data.revision as number,
    snapshot,
    updated_at: data.updated_at,
  };
}

export async function commitRecoinCloudSnapshot(input: {
  expectedRevision: number;
  snapshot: RecoinCloudSnapshot;
  actorId: string;
  actorEmail: string;
  action: string;
  mutationId?: string;
}): Promise<RecoinCloudCommit> {
  if (!isRecoinCloudSyncEnabled()) {
    return { ok: false, conflict: false, reason: 'recoin_cloud_sync_disabled' };
  }
  const snapshot = validateRecoinCloudSnapshot(input.snapshot);
  if (!snapshot || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
      !input.actorId.trim() || !input.actorEmail.trim() || !input.action.trim()) {
    return { ok: false, conflict: false, reason: 'invalid_recoin_snapshot_or_actor' };
  }

  const mutationId = input.mutationId || crypto.randomUUID();
  const bridge = await callRecoinBridge({
    action: 'commit',
    expectedRevision: input.expectedRevision,
    mutationId,
    snapshot,
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    auditAction: input.action,
  });

  let data: unknown;
  if (bridge.configured) {
    if (!bridge.ok) {
      return { ok: false, conflict: false, reason: 'recoin_bridge_unavailable_or_rejected' };
    }
    data = bridge.data;
  } else {
    const sb = getSupabaseAdmin();
    if (!sb) return { ok: false, conflict: false, reason: 'supabase_not_configured' };
    const result = await sb.rpc('commit_recursive_earth_recoin_snapshot', {
      p_expected_revision: input.expectedRevision,
      p_mutation_id: mutationId,
      p_snapshot: snapshot,
      p_actor_local_id: input.actorId,
      p_actor_email: input.actorEmail,
      p_action: input.action,
    });
    if (result.error) {
      return { ok: false, conflict: false, reason: result.error.message || 'supabase_commit_failed' };
    }
    data = result.data;
  }

  if (!isObject(data) || typeof data.ok !== 'boolean') {
    return { ok: false, conflict: false, reason: 'invalid_supabase_commit_response' };
  }
  if (data.ok === true && Number.isSafeInteger(data.revision) && (data.revision as number) >= 1) {
    return {
      ok: true,
      revision: data.revision as number,
      duplicate: data.duplicate === true,
    };
  }
  return {
    ok: false,
    conflict: data.conflict === true,
    reason: typeof data.reason === 'string' ? data.reason : 'recoin_snapshot_commit_rejected',
    ...(Number.isSafeInteger(data.current_revision)
      ? { current_revision: data.current_revision as number }
      : {}),
  };
}
