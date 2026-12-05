import React, { useEffect, useMemo, useState } from 'react';
import { useDirtySignal } from '../../lib/useDirtySignal';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Coins,
  HeartHandshake,
  Lock,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  EconomicIntelligenceSnapshot,
  EcosystemUser,
  LoveCategory,
  LoveContributionRecord,
  RecoinLedgerEntry,
  RecoinPolicy,
  RecoinWallet,
  RecoinLovedOnesRelationship,
  RecoinLoanRecord,
  RecoinVerificationTier,
  UlveesExchangeRecord,
  UniversalValueRegistryItem,
} from '../../types/recursiveEarth';

interface RecoinEconomyViewProps {
  onDirtyChange?: (dirty: boolean) => void;
  user: EcosystemUser;
  recoinState: {
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  } | null;
  wallets: RecoinWallet[];
  loveContributions: LoveContributionRecord[];
  valueRegistry: UniversalValueRegistryItem[];
  ulveesExchanges: UlveesExchangeRecord[];
  intelligence: EconomicIntelligenceSnapshot | null;
  walletFocusKey?: number;
  onRefresh: () => Promise<void>;
}

const LOVE_CATEGORIES: LoveCategory[] = [
  'question',
  'problem',
  'idea',
  'information',
  'invention',
  'discovery',
  'knowledge',
  'creation',
  'solution',
  'cooperation',
];

export const RecoinEconomyView: React.FC<RecoinEconomyViewProps> = ({
  user,
  recoinState,
  wallets,
  loveContributions,
  valueRegistry,
  ulveesExchanges,
  intelligence,
  walletFocusKey = 0,
  onRefresh,
  onDirtyChange,
}) => {
  const [activeTab, setActiveTab] = useState<'wallets' | 'love_ulvees' | 'value_registry' | 'ledger' | 'loved_ones'>('wallets');

  useEffect(() => {
    if (walletFocusKey > 0) {
      setActiveTab('wallets');
    }
  }, [walletFocusKey]);

  const refreshLovedOnes = async () => {
    const data = await apiRequest<{ relationships: RecoinLovedOnesRelationship[]; loans: RecoinLoanRecord[] }>('/api/economy/loved-ones');
    setRelationships(data.relationships || []);
    setLoans(data.loans || []);
    if (!loanRelationshipId && data.relationships?.some((item) => item.status === 'active')) {
      setLoanRelationshipId(data.relationships.find((item) => item.status === 'active')!.id);
    }
  };

  useEffect(() => {
    let active = true;
    apiRequest<{ relationships: RecoinLovedOnesRelationship[]; loans: RecoinLoanRecord[] }>('/api/economy/loved-ones')
      .then((data) => {
        if (!active) return;
        setRelationships(data.relationships || []);
        setLoans(data.loans || []);
        const activeRelationship = data.relationships?.find((item) => item.status === 'active');
        if (activeRelationship) setLoanRelationshipId(activeRelationship.id);
      })
      .catch(() => {
        // The RECOIN workspace remains usable if the optional Loved Ones service is unavailable.
      });
    return () => { active = false; };
  }, [user.id]);

  useEffect(() => {
    const policy = recoinState?.policy;
    if (!policy) return;
    setPolicyDraft({
      positive_reward_amount: policy.positive_reward_amount ?? 12,
      negative_challenge_reward: policy.negative_challenge_reward ?? 15,
      balance_judgment_reward: policy.balance_judgment_reward ?? 10,
      love_contribution_base_reward: policy.love_contribution_base_reward ?? 18,
      require_owner_approval_above: policy.require_owner_approval_above,
      treasury_reserve_ratio_pct: policy.treasury_reserve_ratio_pct ?? 25,
      generosity_allocation_per_user: policy.generosity_allocation_per_user ?? 100000,
      generosity_years_total: policy.generosity_years_total ?? 15,
    });
  }, [recoinState?.policy.updated_at]);
  const [loveCategory, setLoveCategory] = useState<LoveCategory>('idea');
  const [loveTitle, setLoveTitle] = useState('');
  const [loveDesc, setLoveDesc] = useState('');
  const [loveReviewScore, setLoveReviewScore] = useState(75);
  const [relationships, setRelationships] = useState<RecoinLovedOnesRelationship[]>([]);
  const [loans, setLoans] = useState<RecoinLoanRecord[]>([]);
  const [relationshipOtherUser, setRelationshipOtherUser] = useState('');
  const [verificationTier, setVerificationTier] = useState<RecoinVerificationTier>('Basic');
  const [verificationHash, setVerificationHash] = useState('');
  const [loanRelationshipId, setLoanRelationshipId] = useState('');
  const [loanAmount, setLoanAmount] = useState(100);
  const [loanPurpose, setLoanPurpose] = useState('');
  const [loanDueAt, setLoanDueAt] = useState('');
  const [repaymentAmount, setRepaymentAmount] = useState(10);
  const [policyDraft, setPolicyDraft] = useState<Partial<RecoinPolicy>>({});

  const [assetTitle, setAssetTitle] = useState('');
  const [assetKind, setAssetKind] = useState<UniversalValueRegistryItem['asset_kind']>('creation');
  const [assetUnits, setAssetUnits] = useState(5000);
  const [assetMethod, setAssetMethod] = useState('Internal Ecosystem Unit Reference Model');

  const [transferTo, setTransferTo] = useState('wallet-treasury');
  const [transferAmount, setTransferAmount] = useState(5);
  const [transferNote, setTransferNote] = useState('Ecosystem collaboration settlement');

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const hasLoveDraft = Boolean(loveTitle.trim() || loveDesc.trim());
  const hasAssetDraft =
    Boolean(assetTitle.trim()) ||
    assetKind !== 'creation' ||
    assetUnits !== 5000 ||
    assetMethod !== 'Internal Ecosystem Unit Reference Model';
  const hasTransferDraft =
    transferTo !== 'wallet-treasury' ||
    transferAmount !== 5 ||
    transferNote !== 'Ecosystem collaboration settlement';
  const currentPolicyDraftValues: Partial<RecoinPolicy> = {
    positive_reward_amount: recoinState?.policy.positive_reward_amount ?? 12,
    negative_challenge_reward: recoinState?.policy.negative_challenge_reward ?? 15,
    balance_judgment_reward: recoinState?.policy.balance_judgment_reward ?? 10,
    love_contribution_base_reward: recoinState?.policy.love_contribution_base_reward ?? 18,
    require_owner_approval_above: recoinState?.policy.require_owner_approval_above,
    treasury_reserve_ratio_pct: recoinState?.policy.treasury_reserve_ratio_pct ?? 25,
    generosity_allocation_per_user: recoinState?.policy.generosity_allocation_per_user ?? 100000,
    generosity_years_total: recoinState?.policy.generosity_years_total ?? 15,
  };
  const hasPolicyDraft = Object.keys(policyDraft).some((key) =>
    policyDraft[key as keyof RecoinPolicy] !== currentPolicyDraftValues[key as keyof RecoinPolicy]
  );
  useDirtySignal(
    hasLoveDraft || hasAssetDraft || hasTransferDraft ||
    Boolean(relationshipOtherUser.trim()) || Boolean(loanPurpose.trim()) ||
    Boolean(verificationHash.trim()) || Boolean(loanDueAt.trim()) ||
    loanAmount !== 100 || verificationTier !== 'Basic' ||
    loveReviewScore !== 75 || repaymentAmount !== 10 || hasPolicyDraft,
    onDirtyChange
  );

  const hasSectorWriteAccess = user.role === 'owner' || user.permissions.can_access_recoin === true;
  const userWallet = useMemo(
    () => wallets.find((w) => w.owner_type === 'user' && w.owner_id === user.id) || null,
    [wallets, user.id]
  );
  const personalLedger = useMemo(() => {
    const raw = recoinState?.ledger || [];
    const ownWalletId = `wallet-user-${user.id}`;
    return raw.filter(
      (e) =>
        e.recipient_id === user.id ||
        e.wallet_id === ownWalletId ||
        e.verified_source_id === ownWalletId ||
        e.counterparty_wallet_id === ownWalletId
    );
  }, [recoinState?.ledger, user.id]);

  if (!hasSectorWriteAccess) {
    return (
      <div className="space-y-4 text-xs">
        <div className="bg-[#0D111A] border border-amber-500/35 rounded-xl p-5 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
              <Wallet className="w-4 h-4" />
              <span>Your Personal RECOIN Wallet &amp; History</span>
            </div>
            <span className="font-mono text-amber-300 font-bold text-base tabular-nums">
              {(userWallet?.balance ?? recoinState?.balances?.[user.email] ?? 0).toLocaleString()} RC
            </span>
          </div>
          <p className="text-slate-400">
            Account: {user.display_name} · Earned: {userWallet?.earned_balance ?? 0} RC · Login Rewards:{' '}
            {userWallet?.login_rewards_balance ?? 0} RC · 15-Year Generosity:{' '}
            {(userWallet?.generosity_balance ?? 0).toLocaleString()} RC. Ecosystem transfers and LOVE/ULVEES
            submissions require <code>can_access_recoin</code> Owner clearance.
          </p>
        </div>
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-2">
          <p className="font-semibold text-slate-100">Your Personal Transaction History ({personalLedger.length})</p>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {personalLedger.map((e) => (
              <div
                key={e.id}
                className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-3 font-mono"
              >
                <div>
                  <p className="text-slate-100">[{e.issuance_category || e.verified_source_type}] {e.reason}</p>
                  <p className="text-[11px] text-slate-500">{new Date(e.created_at).toLocaleString()}</p>
                </div>
                <span className={e.status === 'awarded' ? 'text-emerald-400 font-bold' : 'text-rose-400'}>
                  {e.status === 'awarded' ? e.direction === 'debit' ? `−${e.amount} RC` : e.direction === 'opening' ? `Opening ${e.amount} RC` : `+${e.amount} RC` : e.status}
                </span>
              </div>
            ))}
            {personalLedger.length === 0 && (
              <p className="text-slate-500 py-4 text-center">No personal RECOIN transactions recorded yet.</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const handleSubmitLove = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{
        contribution?: LoveContributionRecord;
        ulvees_record?: UlveesExchangeRecord;
      }>('/api/economy/love-contributions', {
        method: 'POST',
        body: { love_category: loveCategory, title: loveTitle, description: loveDesc },
      });
      setLoveTitle('');
      setLoveDesc('');
      setMsg(
        `LOVE (${loveCategory}) submitted for Owner review. No RECOIN is issued until evidence is approved.`
      );
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to submit LOVE contribution.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ item: UniversalValueRegistryItem }>('/api/economy/value-registry', {
        method: 'POST',
        body: {
          title: assetTitle,
          asset_kind: assetKind,
          valuation_units: assetUnits,
          valuation_method: assetMethod,
          evidence: ['Owner/Steward submitted internal unit record'],
        },
      });
      setAssetTitle('');
      setMsg(
        `Registered "${res.item.title}" (${res.item.valuation_units} internal units; external_market_claim=false).`
      );
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to register value item.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await apiRequest('/api/economy/transfer', {
        method: 'POST',
        body: { to_wallet_id: transferTo, amount: transferAmount, note: transferNote },
      });
      setMsg(`Transferred ${transferAmount} earned RECOIN to ${transferTo}.`);
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Transfer failed.');
    } finally {
      setBusy(false);
    }
  };

  const runLovedOnesAction = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      await action();
      setMsg(success);
      await refreshLovedOnes();
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Verified Loved Ones action failed.');
    } finally { setBusy(false); }
  };

  const createLovedOnesRequest = () => runLovedOnesAction(async () => {
    await apiRequest('/api/economy/loved-ones/relationships', {
      method: 'POST', body: { other_user_id: relationshipOtherUser.trim() },
    });
    setRelationshipOtherUser('');
  }, 'Relationship request sent. It is inactive until the other participant consents and the Owner verifies it.');

  const consentLovedOnes = (id: string, consent: boolean) => runLovedOnesAction(async () => {
    await apiRequest(`/api/economy/loved-ones/relationships/${id}/consent`, {
      method: 'PATCH', body: { consent },
    });
  }, consent ? 'Consent recorded. Owner verification is still required.' : 'Relationship request declined.');

  const verifyLovedOnes = (id: string) => runLovedOnesAction(async () => {
    await apiRequest(`/api/owner/economy/loved-ones/relationships/${id}/verify`, {
      method: 'PATCH', body: { verification_tier: verificationTier, verification_reference_hash: verificationHash.trim() },
    });
    setVerificationHash('');
  }, `Relationship verified at ${verificationTier} tier with capped internal RECOIN limits.`);

  const revokeLovedOnes = (id: string) => runLovedOnesAction(async () => {
    await apiRequest(`/api/owner/economy/loved-ones/relationships/${id}/revoke`, {
      method: 'PATCH', body: { reason: 'Owner governance review' },
    });
  }, 'Relationship revoked. Future transfers and new loans are blocked; existing loan repayment remains available.');

  const requestLovedOnesLoan = () => runLovedOnesAction(async () => {
    const relationship = relationships.find((item) => item.id === loanRelationshipId && item.status === 'active');
    if (!relationship) throw new Error('Select an active verified Loved Ones relationship.');
    const lenderId = relationship.participant_a_id === user.id ? relationship.participant_b_id : relationship.participant_a_id;
    await apiRequest('/api/economy/loved-ones/loans', {
      method: 'POST',
      body: { relationship_id: relationship.id, lender_id: lenderId, amount: loanAmount, purpose: loanPurpose, due_at: loanDueAt || null },
    });
    setLoanPurpose('');
  }, 'Loan request sent to the named lender. No RECOIN moves until lender consent and Owner approval.');

  const respondLovedOnesLoan = (id: string, accept: boolean) => runLovedOnesAction(async () => {
    await apiRequest(`/api/economy/loved-ones/loans/${id}/consent`, {
      method: 'PATCH', body: { accept },
    });
  }, accept ? 'Lender consent recorded. Loan awaits Owner funding approval.' : 'Loan request declined.');

  const approveLovedOnesLoan = (id: string) => runLovedOnesAction(async () => {
    await apiRequest(`/api/owner/economy/loved-ones/loans/${id}/approve`, { method: 'PATCH', body: {} });
  }, 'Zero-interest loan funded from the lender’s earned RECOIN balance.');

  const repayLovedOnesLoan = (id: string) => runLovedOnesAction(async () => {
    await apiRequest(`/api/economy/loved-ones/loans/${id}/repay`, {
      method: 'POST', body: { amount: repaymentAmount },
    });
  }, 'Loan repayment transferred and recorded. No interest was charged.');

  const handleReviewLove = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      const result = await apiRequest<{ contribution: LoveContributionRecord }>(`/api/owner/economy/love-contributions/${id}/review`, {
        method: 'PATCH', body: { decision, value_score: loveReviewScore },
      });
      setMsg(decision === 'approve'
        ? `Owner verified contribution; Treasury-funded reward: ${result.contribution.recoin_awarded} RC.`
        : 'LOVE contribution rejected; no RECOIN was issued.');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'LOVE review failed.');
    } finally { setBusy(false); }
  };

  const handleReviewLedger = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      await apiRequest(`/api/owner/recoin/ledger/${id}/review`, {
        method: 'PATCH', body: { decision },
      });
      setMsg(decision === 'approve' ? 'Pending RECOIN award approved and funded from Treasury.' : 'Pending RECOIN award rejected.');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Pending award review failed.');
    } finally { setBusy(false); }
  };

  const handleOwnerPolicyPatch = async (patch: Partial<RecoinPolicy>) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await apiRequest('/api/owner/recoin/policy', {
        method: 'PATCH',
        body: patch,
      });
      setMsg('Updated Owner RECOIN Economic Policy.');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Policy update failed.');
    } finally {
      setBusy(false);
    }
  };

  const policy = recoinState?.policy;
  const ledger = recoinState?.ledger || [];

  return (
    <div className="space-y-5 text-xs">
      {/* Header Banner */}
      <div className="bg-[#0D111A] border border-amber-500/35 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2 font-mono text-amber-300 font-semibold">
            <Coins className="w-4 h-4" />
            <span>RECOIN-SECTOR · Universal Economic Intelligence &amp; ULVEES</span>
          </div>
          <p className="text-slate-400 leading-relaxed">
            Universal internal economy uniting Login Coin rewards, POSITIVE/NEGATIVE/BALANCE intelligence
            earnings, LOVE inputs via ULVEES, the Universal Value Registry, and the Owner-governed 15-Year
            Generosity Programme.
          </p>
        </div>
        <div className="text-right font-mono space-y-1">
          <div className="text-emerald-400 font-semibold">
            {intelligence?.billing_status || '15-Year Generosity Programme Active (Billing Disabled)'}
          </div>
          <div className="text-slate-400">
            Launch Reference:{' '}
            {(intelligence?.launch_day_unit_reference ?? policy?.launch_day_project_valuation_units ?? 10000000).toLocaleString()}{' '}
            Internal Units (No External Market Claim)
          </div>
        </div>
      </div>

      {err && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{err}</span>
        </div>
      )}
      {msg && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{msg}</span>
        </div>
      )}

      {/* Top Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums">
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">Your Total Balance</p>
          <p className="text-xl font-bold text-amber-300 mt-1">
            {(userWallet?.balance ?? 0).toLocaleString()} RC
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Earned: {userWallet?.earned_balance ?? 0} · Login: {userWallet?.login_rewards_balance ?? 0}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">15-Year Generosity Ring-Fence</p>
          <p className="text-xl font-bold text-emerald-300 mt-1">
            {(userWallet?.generosity_balance ?? 0).toLocaleString()}{' '}
            RC
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Non-transferable participation grant
          </p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">Verified Intelligence Rewards</p>
          <p className="text-base font-bold text-cyan-300 mt-1">
            +{intelligence?.positive_earnings ?? 0} POS / +{intelligence?.negative_earnings ?? 0} NEG / +
            {intelligence?.balance_earnings ?? 0} BAL
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Login Coins: {intelligence?.login_coins_issued ?? 0} · LOVE: {intelligence?.love_earnings ?? 0} · Attribution totals; no duplicate pool minting
          </p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">Treasury &amp; Reserve</p>
          <p className="text-xl font-bold text-slate-100 mt-1">
            {(intelligence?.treasury_reserve ?? 0).toLocaleString()} RC
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Fraud Flags: {intelligence?.fraud_flags_count ?? 0} · Reserve Coverage Score{' '}
            {intelligence?.sustainability_index ?? 96}%
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1 bg-slate-900/90 border border-slate-800 rounded-xl">
        {(
          [
            ['wallets', 'Wallets, Generosity & Transfers'],
            ['love_ulvees', 'LOVE Economy & ULVEES'],
            ['value_registry', 'Universal Value Registry'],
            ['ledger', 'Ledger & Owner Economic Control'],
            ['loved_ones', 'Verified Loved Ones & Loans'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`px-3.5 py-2 rounded-lg font-medium transition-colors ${
              activeTab === id
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'wallets' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <Wallet className="w-4 h-4 text-amber-400" />
              <span>Authorized Wallets ({wallets.length})</span>
            </div>
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {wallets.map((w) => (
                <div
                  key={w.id}
                  className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2 font-mono">
                      <span className="text-amber-300 font-semibold">{w.owner_label}</span>
                      <span className="text-slate-500">[{w.owner_type}]</span>
                    </div>
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                      ID: {w.id} · Earned: {w.earned_balance} · Login: {w.login_rewards_balance} ·
                      Generosity: {w.generosity_balance}
                    </p>
                  </div>
                  <div className="font-mono text-right">
                    <div className="text-sm font-bold text-slate-100">
                      {w.balance.toLocaleString()} RC
                    </div>
                    <div className={w.frozen ? 'text-rose-400 text-[11px]' : 'text-emerald-400 text-[11px]'}>
                      {w.frozen ? 'FROZEN' : 'ACTIVE'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleTransfer}
            className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <ArrowRightLeft className="w-4 h-4 text-cyan-400" />
              <span>Transfer Earned RECOIN</span>
            </div>
            <p className="text-slate-400">
              Only verified <strong>earned RECOIN</strong> ({userWallet?.earned_balance ?? 0} RC
              available) can be transferred. Non-Owner transfers are limited to the canonical Treasury.
              Peer-to-peer transfers remain paused until Verified Loved Ones relationship verification,
              recipient consent, and Owner authorization are recorded. 15-Year Generosity balances stay
              ring-fenced inside your ecosystem account.
            </p>
            <div>
              <label className="block text-slate-400 mb-1">Destination Wallet ID</label>
              <select
                value={transferTo}
                onChange={(e) => setTransferTo(e.target.value)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
              >
                {user.role !== 'owner' && (
                  <option value="wallet-treasury">Ecosystem Treasury (contribution)</option>
                )}
                {wallets
                  .filter((w) => w.id !== userWallet?.id && w.owner_type !== 'user')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.owner_label} ({w.id})
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Amount (RC)</label>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, userWallet?.earned_balance ?? 1)}
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Note</label>
                <input
                  type="text"
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy || (userWallet?.earned_balance ?? 0) < 1}
              className="w-full py-2 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold rounded-lg"
            >
              Execute Audited Transfer
            </button>
          </form>

          <div className="lg:col-span-12 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-slate-100">
                Your Personal Wallet Transaction History ({personalLedger.length})
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                Private to {user.email}
              </span>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {personalLedger.map((e) => (
                <div
                  key={e.id}
                  className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3 font-mono"
                >
                  <div>
                    <p className="text-slate-100">
                      [{e.issuance_category || e.verified_source_type}] {e.reason}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Wallet: {e.wallet_id || `wallet-user-${user.id}`} · {new Date(e.created_at).toLocaleString()}
                    </p>
                  </div>
                  <div className={e.status === 'awarded' ? 'text-emerald-400 font-bold' : 'text-rose-400'}>
                    {e.status === 'awarded' ? `+${e.amount} RC` : e.status}
                  </div>
                </div>
              ))}
              {personalLedger.length === 0 && (
                <p className="text-slate-500 text-center py-5">
                  Verified Login Coin rewards, contributions, and transfers for your wallet will appear here.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'love_ulvees' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleSubmitLove}
            className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center gap-2 font-semibold text-pink-300">
              <HeartHandshake className="w-4 h-4" />
              <span>Submit LOVE Input to ULVEES</span>
            </div>
            <p className="text-slate-400">
              Submissions enter a review queue. Owner evidence review is required before any valuation or Treasury-funded RECOIN reward; text length alone never establishes value.
            </p>
            <div>
              <label className="block text-slate-400 mb-1">LOVE Input Category</label>
              <select
                value={loveCategory}
                onChange={(e) => setLoveCategory(e.target.value as LoveCategory)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                {LOVE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Title</label>
              <input
                type="text"
                required
                minLength={4}
                value={loveTitle}
                onChange={(e) => setLoveTitle(e.target.value)}
                placeholder="e.g., Multi-scale energy dissipation hypothesis"
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Substantive Evidence / Details</label>
              <textarea
                required
                minLength={12}
                rows={3}
                value={loveDesc}
                onChange={(e) => setLoveDesc(e.target.value)}
                placeholder="Describe problem, hypothesis, design, or cooperative contribution..."
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 bg-pink-500 hover:bg-pink-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
            >
              Submit for Owner review
            </button>
          </form>

          <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-100 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400" />
                <span>ULVEES Exchanges &amp; LOVE Ledger ({ulveesExchanges.length})</span>
              </span>
            </div>
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {loveContributions.map((c) => (
                <div key={c.id} className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1">
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-pink-300 font-semibold">
                      LOVE[{c.love_category.toUpperCase()}] · {c.title}
                    </span>
                    <span className={c.recoin_awarded > 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      +{c.recoin_awarded} RC ({c.status})
                    </span>
                  </div>
                  <p className="text-slate-300">{c.description}</p>
                  <p className="text-[11px] font-mono text-slate-500">
                    Contributor: {c.contributor_email} · Score {c.verified_value_score}/100 · ULVEES:{' '}
                    {c.ulvees_record_id?.slice(0, 8) || 'none'}
                  </p>
                  {user.role === 'owner' && c.status === 'pending_review' && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <label className="text-slate-400">Evidence score / 100
                        <input type="number" min={1} max={100} step={1} value={loveReviewScore}
                          onChange={(event) => setLoveReviewScore(Number(event.target.value))}
                          className="ml-2 w-20 rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" />
                      </label>
                      <button type="button" disabled={busy || loveReviewScore < 1 || loveReviewScore > 100 || !Number.isInteger(loveReviewScore)}
                        onClick={() => void handleReviewLove(c.id, 'approve')}
                        className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Approve &amp; value</button>
                      <button type="button" disabled={busy} onClick={() => void handleReviewLove(c.id, 'reject')}
                        className="rounded-lg border border-rose-700 px-3 py-2 text-xs text-rose-300 disabled:opacity-40">Reject</button>
                    </div>
                  )}
                </div>
              ))}
              {loveContributions.length === 0 && (
                <p className="text-slate-500 text-center py-6">
                  No LOVE contributions submitted yet. Submit a verified idea, question, or invention to
                  settle via ULVEES.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'value_registry' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleRegisterAsset}
            className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <TrendingUp className="w-4 h-4" />
              <span>Register Universal Value Asset</span>
            </div>
            <p className="text-slate-400">
              Launch-day valuation units are strictly internal ecosystem accounting references pending
              formal legal and financial review (<code>external_market_claim: false</code>).
            </p>
            <div>
              <label className="block text-slate-400 mb-1">Asset / Valuation Title</label>
              <input
                type="text"
                required
                value={assetTitle}
                onChange={(e) => setAssetTitle(e.target.value)}
                placeholder="Quantum Lattice Optimizer Module"
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Asset Kind</label>
                <select
                  value={assetKind}
                  onChange={(e) =>
                    setAssetKind(e.target.value as UniversalValueRegistryItem['asset_kind'])
                  }
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                >
                  <option value="creation">Creation</option>
                  <option value="love_input">LOVE Input</option>
                  <option value="project_valuation">Project Valuation</option>
                  <option value="exchange_rule">Exchange Rule</option>
                  <option value="reinvestment_pool">Reinvestment Pool</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Internal Valuation Units</label>
                <input
                  type="number"
                  min={0}
                  value={assetUnits}
                  onChange={(e) => setAssetUnits(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Valuation Basis</label>
              <input
                type="text"
                required
                value={assetMethod}
                onChange={(e) => setAssetMethod(e.target.value)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
            >
              Record in Value Registry
            </button>
          </form>

          <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <span className="font-semibold text-slate-100">
              Universal Value Registry ({valueRegistry.length})
            </span>
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {valueRegistry.map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1"
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-amber-300 font-semibold">{item.title}</span>
                    <span className="text-slate-100 font-bold">
                      {item.valuation_units.toLocaleString()} Units
                    </span>
                  </div>
                  <p className="text-slate-400">
                    Method: {item.valuation_method} · Attribution: {item.attribution}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500">
                    Hash: #{item.provenance_hash} · Market Claim:{' '}
                    {item.external_market_claim ? 'TRUE' : 'FALSE (Internal Unit Only)'} · Legal:{' '}
                    {item.legal_review_status}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'loved_ones' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-cyan-800/60 bg-[#0D111A] p-5 space-y-3">
            <div className="font-semibold text-cyan-300">Verified Loved Ones Network</div>
            <p className="text-slate-400">
              Relationships require both participants’ consent and Owner verification. Only a SHA-256 attestation reference is stored here; do not upload identity documents. Basic, Standard and Enhanced tiers have different internal RECOIN limits. These are not external identity-provider certifications unless the Owner has separately validated the attestation.
            </p>
            {hasSectorWriteAccess && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex-1 min-w-56 text-slate-400">Other participant account email or user ID
                  <input value={relationshipOtherUser} onChange={(event) => setRelationshipOtherUser(event.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" placeholder="Account email or user ID" />
                </label>
                <button type="button" disabled={busy || !relationshipOtherUser.trim()} onClick={() => void createLovedOnesRequest()} className="rounded-lg bg-cyan-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-40">Request relationship</button>
              </div>
            )}
            <div className="space-y-3">
              {relationships.map((relationship) => (
                <div key={relationship.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-slate-100">{relationship.participant_a_email} ↔ {relationship.participant_b_email}</div>
                    <span className="text-cyan-300">{relationship.status.toUpperCase()}</span>
                  </div>
                  <p className="text-slate-400 text-[11px]">
                    Tier: {relationship.verification_tier || 'not verified'} · Transfer: {relationship.transfer_limit_per_transaction.toLocaleString()} RC/transaction, {relationship.transfer_daily_limit.toLocaleString()} RC/day · Loan cap: {relationship.loan_limit.toLocaleString()} RC
                  </p>
                  {relationship.status === 'pending_consent' && user.id === relationship.participant_b_id && !relationship.consent_b_at && (
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void consentLovedOnes(relationship.id, true)} className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950">Consent</button>
                      <button type="button" disabled={busy} onClick={() => void consentLovedOnes(relationship.id, false)} className="rounded-lg border border-rose-700 px-3 py-2 text-xs text-rose-300">Decline</button>
                    </div>
                  )}
                  {user.role === 'owner' && relationship.status === 'pending_owner_verification' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                      <label className="text-slate-400">Verification tier
                        <select value={verificationTier} onChange={(event) => setVerificationTier(event.target.value as RecoinVerificationTier)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100">
                          <option value="Basic">Basic</option><option value="Standard">Standard</option><option value="Enhanced">Enhanced</option>
                        </select>
                      </label>
                      <label className="text-slate-400 sm:col-span-2">64-character attestation SHA-256
                        <input value={verificationHash} onChange={(event) => setVerificationHash(event.target.value)} maxLength={64} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 font-mono text-slate-100" placeholder="Hash only — no identity documents" />
                      </label>
                      <button type="button" disabled={busy || !/^[a-f0-9]{64}$/i.test(verificationHash)} onClick={() => void verifyLovedOnes(relationship.id)} className="rounded-lg bg-amber-400 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Verify &amp; authorize</button>
                    </div>
                  )}
                  {user.role === 'owner' && relationship.status === 'active' && (
                    <button type="button" disabled={busy} onClick={() => void revokeLovedOnes(relationship.id)} className="rounded-lg border border-rose-700 px-3 py-2 text-xs text-rose-300">Revoke relationship</button>
                  )}
                </div>
              ))}
              {relationships.length === 0 && <p className="text-slate-500 py-4 text-center">No Loved Ones relationship requests yet.</p>}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0D111A] p-5 space-y-3">
            <div className="font-semibold text-amber-300">Borrowing &amp; Lending — internal RECOIN only</div>
            <p className="text-slate-400">Loans are zero-interest, funded from the lender’s earned balance, and require borrower request, lender consent and Owner funding approval. Repayments return earned RECOIN to the lender. No cash, external payment, or new RECOIN issuance occurs.</p>
            {hasSectorWriteAccess && relationships.some((item) => item.status === 'active' && (item.participant_a_id === user.id || item.participant_b_id === user.id)) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
                <label className="text-slate-400">Verified relationship
                  <select value={loanRelationshipId} onChange={(event) => setLoanRelationshipId(event.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100">
                    {relationships.filter((item) => item.status === 'active' && (item.participant_a_id === user.id || item.participant_b_id === user.id)).map((item) => (
                      <option key={item.id} value={item.id}>{item.participant_a_email} ↔ {item.participant_b_email} · {item.verification_tier}</option>
                    ))}
                  </select>
                </label>
                <label className="text-slate-400">Amount (RC)
                  <input type="number" min={1} step={1} value={loanAmount} onChange={(event) => setLoanAmount(Number(event.target.value))} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" />
                </label>
                <label className="text-slate-400">Purpose
                  <input value={loanPurpose} onChange={(event) => setLoanPurpose(event.target.value)} maxLength={500} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" placeholder="Explain the purpose (8+ characters)" />
                </label>
                <label className="text-slate-400">Optional due date
                  <input type="date" value={loanDueAt} onChange={(event) => setLoanDueAt(event.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" />
                </label>
                <button type="button" disabled={busy || !loanPurpose.trim() || !Number.isSafeInteger(loanAmount) || loanAmount <= 0} onClick={() => void requestLovedOnesLoan()} className="rounded-lg bg-cyan-500 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Request zero-interest loan</button>
              </div>
            )}
            <div className="space-y-2">
              {loans.map((loan) => (
                <div key={loan.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-slate-100">{loan.borrower_email} ← {loan.lender_email}</span>
                    <span className="text-amber-300">{loan.status.toUpperCase()}</span>
                  </div>
                  <p className="text-slate-400 text-[11px]">{loan.principal.toLocaleString()} RC principal · {loan.outstanding_balance.toLocaleString()} RC outstanding · 0% interest · {loan.purpose}</p>
                  {loan.due_at && <p className="text-[11px] text-slate-500">Due: {new Date(loan.due_at).toLocaleDateString()}</p>}
                  {user.id === loan.lender_id && loan.status === 'requested' && (
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void respondLovedOnesLoan(loan.id, true)} className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950">Accept</button>
                      <button type="button" disabled={busy} onClick={() => void respondLovedOnesLoan(loan.id, false)} className="rounded-lg border border-rose-700 px-3 py-2 text-xs text-rose-300">Decline</button>
                    </div>
                  )}
                  {user.role === 'owner' && loan.status === 'pending_owner_approval' && (
                    <button type="button" disabled={busy} onClick={() => void approveLovedOnesLoan(loan.id)} className="rounded-lg bg-amber-400 px-3 py-2 text-xs font-semibold text-slate-950">Approve &amp; fund loan</button>
                  )}
                  {user.id === loan.borrower_id && loan.status === 'active' && (
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="text-slate-400">Repayment amount (RC)
                        <input type="number" min={1} max={loan.outstanding_balance} step={1} value={repaymentAmount} onChange={(event) => setRepaymentAmount(Number(event.target.value))} className="mt-1 w-28 rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100" />
                      </label>
                      <button type="button" disabled={busy || repaymentAmount <= 0 || repaymentAmount > loan.outstanding_balance || !Number.isSafeInteger(repaymentAmount)} onClick={() => void repayLovedOnesLoan(loan.id)} className="rounded-lg bg-cyan-500 px-3 py-2 text-xs font-semibold text-slate-950">Repay</button>
                    </div>
                  )}
                </div>
              ))}
              {loans.length === 0 && <p className="text-slate-500 py-4 text-center">No Loved Ones loans or requests recorded.</p>}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'ledger' && (
        <div className="space-y-4">
          {user.role === 'owner' && policy && (
            <div className="bg-[#0D111A] border border-amber-500/35 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <ShieldCheck className="w-4 h-4" />
                <span>Owner Economic Control Centre</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
                <div className="p-3 rounded-lg bg-slate-900 border border-slate-700 text-left">
                  <div className="text-slate-400">External Billing</div>
                  <div className="text-emerald-300">LOCKED · DISABLED</div>
                  <div className="text-[10px] text-slate-500 mt-1">Requires separate legal, payment and Owner release gates.</div>
                </div>
                <button type="button" disabled={busy}
                  onClick={() => void handleOwnerPolicyPatch({ enabled: !policy.enabled })}
                  className="p-3 rounded-lg bg-slate-900 border border-slate-700 text-left">
                  <div className="text-slate-400">RECOIN Issuance</div>
                  <div className={policy.enabled ? 'text-emerald-300' : 'text-rose-300'}>
                    {policy.enabled ? 'ACTIVE · PAUSE' : 'PAUSED · ACTIVATE'}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleOwnerPolicyPatch({
                      login_coin_reward: (policy.login_coin_reward ?? 5) === 5 ? 10 : 5,
                    })
                  }
                  className="p-3 rounded-lg bg-slate-900 border border-slate-700 text-left"
                >
                  <div className="text-slate-400">Login Coin Reward</div>
                  <div className="text-cyan-300">+{policy.login_coin_reward ?? 5} RC (Click Toggle 5/10)</div>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleOwnerPolicyPatch({
                      daily_user_cap: policy.daily_user_cap === 250 ? 500 : 250,
                    })
                  }
                  className="p-3 rounded-lg bg-slate-900 border border-slate-700 text-left"
                >
                  <div className="text-slate-400">Daily User Reward Cap</div>
                  <div className="text-amber-300">{policy.daily_user_cap} RC (Click Toggle 250/500)</div>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleOwnerPolicyPatch({
                      reject_manufactured_disputes: !policy.reject_manufactured_disputes,
                    })
                  }
                  className="p-3 rounded-lg bg-slate-900 border border-slate-700 text-left"
                >
                  <div className="text-slate-400">Anti-Gaming Filter</div>
                  <div className="text-emerald-300">
                    {policy.reject_manufactured_disputes ? 'ACTIVE' : 'PAUSED'}
                  </div>
                </button>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <div className="font-semibold text-slate-200">Owner Reward, Generosity &amp; Reserve Policy</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {([
                    ['positive_reward_amount', 'POSITIVE reward', 0, 500],
                    ['negative_challenge_reward', 'NEGATIVE challenge reward', 0, 500],
                    ['balance_judgment_reward', 'BALANCE reward', 0, 500],
                    ['love_contribution_base_reward', 'LOVE base reward', 0, 500],
                    ['require_owner_approval_above', 'Owner approval threshold', 1, 1000],
                    ['treasury_reserve_ratio_pct', 'Minimum reserve coverage %', 0, 100],
                    ['generosity_allocation_per_user', 'Initial generosity per user', 0, 10000000],
                    ['generosity_years_total', 'Generosity programme years', 1, 100],
                  ] as const).map(([key, label, min, max]) => (
                    <label key={key} className="text-slate-400">
                      {label}
                      <input type="number" min={min} max={max} step={1}
                        value={Number(policyDraft[key] ?? 0)}
                        onChange={(event) => setPolicyDraft((current) => ({ ...current, [key]: Number(event.target.value) }))}
                        className="mt-1 w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100" />
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-500">Changing generosity allocation affects future wallet creation only. Existing balances and issued RECOIN are not rewritten.</p>
                  <button type="button" disabled={busy} onClick={() => void handleOwnerPolicyPatch(policyDraft)}
                    className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Save economic policy</button>
                </div>
              </div>
              {intelligence && (
                <div className="pt-2 border-t border-slate-800 text-slate-400">
                  Economic Intelligence Advisory: {intelligence.recommendations.join(' | ')}
                </div>
              )}
            </div>
          )}

          <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <span className="font-semibold text-slate-100">
              Recent RECOIN Ledger Entries (latest {ledger.length} shown)
            </span>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {ledger.map((e) => (
                <div
                  key={e.id}
                  className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3 font-mono"
                >
                  <div>
                    <p className="text-slate-100">
                      [{e.issuance_category || e.verified_source_type}] {e.reason}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Recipient: {e.recipient_email} · Wallet: {e.wallet_id || 'legacy'} ·{' '}
                      {new Date(e.created_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="text-right">
                    <div className={e.status === 'awarded' ? (e.direction === 'debit' ? 'text-amber-300 font-bold' : 'text-emerald-400 font-bold') : 'text-rose-400'}>
                      {e.status === 'awarded'
                        ? e.direction === 'debit' ? `−${e.amount} RC` : e.direction === 'opening' ? `Opening ${e.amount} RC` : `+${e.amount} RC`
                        : e.status === 'pending_owner_approval' || e.status === 'blocked_insufficient_funds'
                          ? `${e.status} · ${e.requested_amount ?? e.amount} RC requested`
                          : e.status}
                    </div>
                    {user.role === 'owner' && (e.status === 'pending_owner_approval' || e.status === 'blocked_insufficient_funds') && (
                      <div className="flex gap-1 mt-2 justify-end">
                        <button type="button" disabled={busy} onClick={() => void handleReviewLedger(e.id, 'approve')} className="rounded border border-emerald-700 px-2 py-1 text-[10px] text-emerald-300 disabled:opacity-40">Approve &amp; fund</button>
                        <button type="button" disabled={busy} onClick={() => void handleReviewLedger(e.id, 'reject')} className="rounded border border-rose-700 px-2 py-1 text-[10px] text-rose-300 disabled:opacity-40">Reject</button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {ledger.length === 0 && (
                <p className="text-slate-500 text-center py-6">
                  Ledger transactions will appear on verified Login Coin, POSITIVE/NEGATIVE/BALANCE, or
                  ULVEES rewards.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
