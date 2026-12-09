import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Flame,
  FlaskConical,
  GitBranch,
  PauseCircle,
  Play,
  RotateCcw,
  Scale,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useDirtySignal } from '../../lib/useDirtySignal';
import type {
  BalanceComparisonReport,
  BalanceEvaluationScope,
  ConnectionGovernanceChannel,
  DescendantApp,
  EcosystemCheckpoint,
  EcosystemFaceConfig,
  EcosystemSector,
  EcosystemUser,
  NegativeChallengeRecord,
  PrimaryEcosystemId,
  QuantumExperimentRecord,
  RecoinLedgerEntry,
  RecoinPolicy,
  ReverseEngineeringCase,
  SandboxSimulationRun,
} from '../../types/recursiveEarth';

/* ============================================================================
 * 1. NEGATIVE ECOSYSTEM WORKSPACE OVERVIEW
 * ========================================================================== */
export const NegativeLabOverviewApp: React.FC<{
  user: EcosystemUser;
  negativeConfig: EcosystemFaceConfig;
  sectors: EcosystemSector[];
  negativeDescendants: DescendantApp[];
  negativeExperiments: QuantumExperimentRecord[];
  negativeReCases: ReverseEngineeringCase[];
  sandboxRuns: SandboxSimulationRun[];
  challenges?: NegativeChallengeRecord[];
  onRefresh?: () => Promise<void>;
  onOpenApp: (appId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}> = ({
  user,
  negativeConfig,
  sectors,
  negativeDescendants,
  negativeExperiments,
  negativeReCases,
  sandboxRuns,
  challenges = [],
  onRefresh,
  onOpenApp,
  onDirtyChange,
}) => {
  const [targetScope, setTargetScope] = useState('POSITIVE Assumption');
  const [targetTitle, setTargetTitle] = useState('');
  const [challengeThesis, setChallengeThesis] = useState('');
  const [severity, setSeverity] = useState<NegativeChallengeRecord['severity']>('high');
  const [chalBusy, setChalBusy] = useState(false);
  const [chalMsg, setChalMsg] = useState<string | null>(null);
  const [chalErr, setChalErr] = useState<string | null>(null);
  useDirtySignal(
    targetScope !== 'POSITIVE Assumption' || targetTitle.trim().length > 0 || challengeThesis.trim().length > 0 || severity !== 'high',
    onDirtyChange
  );

  const handleSubmitChallenge = async (e: React.FormEvent) => {
    e.preventDefault();
    setChalBusy(true);
    setChalMsg(null);
    setChalErr(null);
    try {
      const res = await apiRequest<{ challenge: NegativeChallengeRecord }>(
        '/api/negative/challenges',
        {
          method: 'POST',
          body: {
            target_scope: targetScope,
            target_title: targetTitle,
            challenge_thesis: challengeThesis,
            severity,
          },
        }
      );
      setTargetTitle('');
      setChallengeThesis('');
      setTargetScope('POSITIVE Assumption');
      setSeverity('high');
      setChalMsg(
        `NEGATIVE challenge recorded for independent validation; no RECOIN awarded.`
      );
      if (onRefresh) await onRefresh();
    } catch (error) {
      setChalErr(error instanceof Error ? error.message : 'Unable to record challenge submission.');
    } finally {
      setChalBusy(false);
    }
  };

  const negSectors = sectors.filter(
    (s) => s.code.startsWith('NEG') || s.name.toLowerCase().includes('negative')
  );

  return (
    <div className="space-y-5">
      <div className="bg-[#0D111A] border border-rose-500/35 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="text-rose-400 font-semibold">NEGATIVE ECOSYSTEM</span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span
              className={
                negativeConfig.status === 'active' ? 'text-emerald-400' : 'text-amber-400'
              }
            >
              Status: {negativeConfig.status.toUpperCase()}
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className="text-slate-400">
              Quota {negativeConfig.cpu_quota_pct}% CPU / {negativeConfig.memory_quota_mb} MB RAM
            </span>
          </div>
          <h1 className="font-display text-xl font-bold text-slate-50">
            Independent Adversarial, Failure &amp; Counter-Research Workspace
          </h1>
          <p className="text-xs text-slate-400 leading-relaxed">{negativeConfig.mandate}</p>
        </div>

        <div className="flex flex-wrap gap-2 text-xs shrink-0">
          <button
            type="button"
            onClick={() => onOpenApp('app:neg_sandbox')}
            className="px-3.5 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-semibold flex items-center gap-1.5"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>Open Scenario Requests</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenApp('app:descendants')}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-medium flex items-center gap-1.5"
          >
            <GitBranch className="w-3.5 h-3.5 text-rose-400" />
            <span>NEGATIVE Descendants</span>
          </button>
        </div>
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">NEGATIVE Descendants</p>
          <p className="text-xl font-bold text-rose-300 mt-1">{negativeDescendants.length}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Contained internal lineage</p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">Scenario Requests</p>
          <p className="text-xl font-bold text-amber-300 mt-1">{sandboxRuns.length}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Zero production writes</p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">Compute Manifests</p>
          <p className="text-xl font-bold text-cyan-300 mt-1">{negativeExperiments.length}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Adversarial &amp; counterfactual</p>
        </div>
        <div className="p-4 rounded-xl bg-[#0D111A] border border-slate-800">
          <p className="text-slate-500">RE Stress Audits</p>
          <p className="text-xl font-bold text-slate-100 mt-1">{negativeReCases.length}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Clearance verified ({user.role})</p>
        </div>
      </div>

      {/* Independent Sectors & Contained Descendants */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-4 space-y-3">
          <p className="font-semibold text-slate-200">
            NEGATIVE Sectors ({negSectors.length})
          </p>
          {negSectors.map((sec) => (
            <div key={sec.id} className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1">
              <div className="flex items-center justify-between font-mono">
                <span className="text-rose-300 font-semibold">{sec.code}</span>
                <span className="text-slate-400">v{sec.architecture_version}</span>
              </div>
              <p className="font-medium text-slate-100">{sec.name}</p>
              <p className="text-slate-400">{sec.description}</p>
            </div>
          ))}
        </div>

        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-4 space-y-3">
          <p className="font-semibold text-slate-200">
            NEGATIVE Cloned / Descendant Apps ({negativeDescendants.length})
          </p>
          {negativeDescendants.map((desc) => (
            <button
              key={desc.id}
              type="button"
              onClick={() => onOpenApp(`descendant:${desc.id}`)}
              className="w-full text-left p-3 rounded-lg bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-rose-500/40 transition-colors space-y-1"
            >
              <div className="flex items-center justify-between font-mono">
                <span className="text-slate-100 font-semibold">{desc.name}</span>
                <span className="text-rose-300">
                  Gen {desc.generation_number} · v{desc.version}
                </span>
              </div>
              <p className="text-slate-400">{desc.purpose}</p>
            </button>
          ))}
          {negativeDescendants.length === 0 && (
            <p className="text-slate-500">
              No NEGATIVE descendants spawned yet. Open Descendant Forge while in NEGATIVE face to create one.
            </p>
          )}
        </div>
      </div>

      {/* Permanent Rebellious Challenger Panel */}
      <div className="bg-[#0D111A] border border-rose-500/30 rounded-xl p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-rose-300">
            <Flame className="w-4 h-4" />
            <span>NEGATIVE Permanent Rebellious Challenger (Owner-Governed Boundaries)</span>
          </div>
          <span className="font-mono text-slate-400">
            Challenges Awaiting Independent Validation · No Automatic Rewards
          </span>
        </div>

        {chalErr && (
          <div className="p-2.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200">
            {chalErr}
          </div>
        )}
        {chalMsg && (
          <div className="p-2.5 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200">
            {chalMsg}
          </div>
        )}

        <form onSubmit={handleSubmitChallenge} className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="text"
            required
            value={targetScope}
            onChange={(e) => setTargetScope(e.target.value)}
            placeholder="Target Scope (e.g. POSITIVE Assumption)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            required
            value={targetTitle}
            onChange={(e) => setTargetTitle(e.target.value)}
            placeholder="Target Proposal / Rule Title"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            required
            minLength={15}
            value={challengeThesis}
            onChange={(e) => setChallengeThesis(e.target.value)}
            placeholder="Technical challenge thesis; evidence is reviewed separately (min 15 chars)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <div className="flex gap-2">
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as NegativeChallengeRecord['severity'])}
              className="px-2 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
            <button
              type="submit"
              disabled={chalBusy}
              className="flex-1 px-3 py-2 bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
            >
              Challenge
            </button>
          </div>
        </form>

        <div className="space-y-2 max-h-60 overflow-y-auto">
          {challenges.map((ch) => (
            <div key={ch.id} className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1">
              <div className="flex items-center justify-between font-mono">
                <span className="text-rose-300 font-semibold">
                  [{ch.severity.toUpperCase()}] {ch.target_title} ({ch.target_scope})
                </span>
                <span
                  className={ch.validation_status === 'verified' ? 'text-emerald-400' : 'text-amber-300'}
                >
                  {ch.validation_status === 'verified'
                    ? 'Independently verified'
                    : ch.validation_status === 'rejected'
                      ? 'Rejected after review'
                      : 'Pending validation'} · {ch.recoin_awarded} RC
                </span>
              </div>
              <p className="text-slate-200">{ch.challenge_thesis}</p>
              <p className="text-[11px] text-slate-400">
                {ch.validation_status === 'verified'
                  ? `Verified weaknesses: ${ch.hidden_weaknesses.join('; ')}`
                  : 'No weaknesses or contradictions have been independently validated.'}
                {ch.validation_note ? ` Review note: ${ch.validation_note}` : ''}
                {' '}Alternative: {ch.alternative_proposal}
              </p>
            </div>
          ))}
          {challenges.length === 0 && (
            <p className="text-slate-500 text-center py-4">
              No challenge submissions recorded yet. New submissions remain pending until evidence is independently validated.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. NEGATIVE ISOLATED DESTRUCTIVE / FAILURE SANDBOX LAB
 * ========================================================================== */
export const NegativeSandboxApp: React.FC<{
  negativeConfig: EcosystemFaceConfig;
  sandboxRuns: SandboxSimulationRun[];
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}> = ({ negativeConfig, sandboxRuns, onRefresh, onDirtyChange }) => {
  const [scenarioType, setScenarioType] =
    useState<SandboxSimulationRun['scenario_type']>('failure_cascade');
  const [title, setTitle] = useState('Cascading Node Desync & Rollback Verification');
  const [targetModel, setTargetModel] = useState('ViperShield Synthetic Topology');
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useDirtySignal(
    scenarioType !== 'failure_cascade' ||
      title !== 'Cascading Node Desync & Rollback Verification' ||
      targetModel !== 'ViperShield Synthetic Topology',
    onDirtyChange
  );

  const handleRunSandbox = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ simulation: SandboxSimulationRun }>(
        '/api/negative/sandbox-simulate',
        {
          method: 'POST',
          body: { scenario_type: scenarioType, title, target_model: targetModel },
        }
      );
      setMsg(
        `Scenario request recorded. No simulation executed, no rollback verified and no RECOIN issued.`
      );
      setScenarioType('failure_cascade');
      setTitle('Cascading Node Desync & Rollback Verification');
      setTargetModel('ViperShield Synthetic Topology');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Scenario request could not be recorded.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FlaskConical className="w-4 h-4 text-rose-400" />
          <h2 className="font-display text-lg font-semibold text-slate-100">
            NEGATIVE Scenario Requests &amp; Evidence Runner
          </h2>
        </div>
        <span className="text-xs font-mono text-emerald-400">
          Scenario request only · runner not connected · no RECOIN issuance
        </span>
      </div>

      {err && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{err}</span>
        </div>
      )}
      {msg && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{msg}</span>
        </div>
      )}

      <form
        onSubmit={handleRunSandbox}
        className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4 text-xs"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Adversarial / Failure Scenario</label>
            <select
              value={scenarioType}
              onChange={(e) =>
                setScenarioType(e.target.value as SandboxSimulationRun['scenario_type'])
              }
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="failure_cascade">Failure Cascade Stress</option>
              <option value="resource_exhaustion">Resource Exhaustion Surge</option>
              <option value="corruption_recovery">Manifest Corruption &amp; Seal Recovery</option>
              <option value="adversarial_stress">Adversarial Extraction Probe</option>
              <option value="permission_probe">Cross-Ecosystem Permission Probe</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Experiment Title</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Synthetic Target Model</label>
            <input
              type="text"
              required
              value={targetModel}
              onChange={(e) => setTargetModel(e.target.value)}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="font-mono text-slate-400">
            Face Status: {negativeConfig.status} · No execution runner connected
          </span>
          <button
            type="submit"
            disabled={running}
            className="px-4 py-2 bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Recording Scenario Request…' : 'Queue Scenario Request'}</span>
          </button>
        </div>
      </form>

      <div className="space-y-3 text-xs">
        <p className="font-medium text-slate-300">
          Scenario Requests / Runs ({sandboxRuns.length})
        </p>
        {sandboxRuns.map((run) => (
          <div
            key={run.id}
            className="p-4 rounded-xl bg-[#0D111A] border border-slate-800 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-slate-100">{run.title}</p>
                <p className="font-mono text-slate-500">
                  {run.scenario_type} · Target: {run.target_model}
                </p>
              </div>
              <div className="text-right font-mono">
                <div className={run.execution_status === 'executed' && run.validation_status === 'verified' ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                  {run.execution_status === 'executed' && run.validation_status === 'verified'
                    ? `Resilience ${run.resilience_score}%`
                    : 'Resilience not verified'}
                </div>
                <div className="text-[11px] text-slate-400">
                  {run.execution_status ?? 'legacy/unverified'} · {run.validation_status ?? 'validation not recorded'}
                </div>
                <div className="text-[11px] text-slate-400">
                  {run.execution_status === 'executed' && run.validation_status === 'verified' && run.rollback_verified
                    ? 'Rollback verified'
                    : 'Rollback not verified'}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
              <div>
                <p className="text-rose-300 font-medium mb-1">Findings</p>
                {run.execution_status === 'executed' && run.validation_status === 'verified' ? (
                  <ul className="space-y-1 text-slate-300">
                    {run.findings.map((f) => (
                      <li key={f}>· {f}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-400">No independently validated findings. Legacy claims, if any, are not proof of execution.</p>
                )}
              </div>
              <div>
                <p className="text-emerald-300 font-medium mb-1">Recovery &amp; Rollback</p>
                {run.execution_status === 'executed' && run.validation_status === 'verified' && run.rollback_verified ? (
                  <ul className="space-y-1 text-slate-300">
                    {run.recovery_steps.map((s) => (
                      <li key={s}>· {s}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-400">No recovery or rollback test has been independently verified.</p>
                )}
              </div>
            </div>
          </div>
        ))}
        {sandboxRuns.length === 0 && (
          <div className="p-6 rounded-xl bg-[#0D111A] border border-slate-800 text-center text-slate-500">
            No scenario requests recorded yet. A real isolated runner must execute and validate a scenario before findings or rewards can be confirmed.
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. BALANCE LAYER — NEUTRAL EVALUATION, QUOTAS & OWNER CHECKPOINTS
 * ========================================================================== */
export const BalanceEvaluationApp: React.FC<{
  user: EcosystemUser;
  ecosystemConfigs: Record<PrimaryEcosystemId, EcosystemFaceConfig>;
  balanceReports: BalanceComparisonReport[];
  checkpoints: EcosystemCheckpoint[];
  channels: ConnectionGovernanceChannel[];
  recoinState?: {
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  } | null;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}> = ({ user, ecosystemConfigs, balanceReports, checkpoints, channels, recoinState, onRefresh, onDirtyChange }) => {
  const [title, setTitle] = useState('Cross-Ecosystem Architecture & Resilience Comparison');
  const [topic, setTopic] = useState('Constructive Release Readiness vs. Failure Stress Margins');
  const [evaluationScope, setEvaluationScope] = useState<BalanceEvaluationScope>('ecosystem');
  const [targetRef, setTargetRef] = useState('ALL-ECOSYSTEM');
  const [busy, setBusy] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState('Pre-Evolution Descendant Snapshot');
  const [checkpointFace, setCheckpointFace] = useState<PrimaryEcosystemId>('positive');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useDirtySignal(
    title !== 'Cross-Ecosystem Architecture & Resilience Comparison' ||
      topic !== 'Constructive Release Readiness vs. Failure Stress Margins' ||
      evaluationScope !== 'ecosystem' ||
      targetRef !== 'ALL-ECOSYSTEM' ||
      checkpointLabel !== 'Pre-Evolution Descendant Snapshot' ||
      checkpointFace !== 'positive',
    onDirtyChange
  );

  const pos = ecosystemConfigs.positive;
  const neg = ecosystemConfigs.negative;
  const crossChannels = channels.filter(
    (c) => c.direction === 'positive_to_negative' || c.direction === 'negative_to_positive'
  );
  const userRecoinBalance = recoinState?.balances?.[user.email] || 0;

  const handleRunBalanceEval = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ report: BalanceComparisonReport }>('/api/balance/evaluate', {
        method: 'POST',
        body: {
          title,
          topic,
          evaluation_scope: evaluationScope,
          target_ref: targetRef,
        },
      });
      setMsg(
        `BALANCE snapshot "${res.report.title}" recorded as provisional; validation pending; no RECOIN issued.`
      );
      setTitle('Cross-Ecosystem Architecture & Resilience Comparison');
      setTopic('Constructive Release Readiness vs. Failure Stress Margins');
      setEvaluationScope('ecosystem');
      setTargetRef('ALL-ECOSYSTEM');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to record provisional BALANCE snapshot.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateFace = async (
    face: PrimaryEcosystemId,
    patch: Partial<EcosystemFaceConfig>
  ) => {
    setErr(null);
    setMsg(null);
    try {
      await apiRequest(`/api/owner/ecosystems/${face}`, {
        method: 'PATCH',
        body: patch,
      });
      setMsg(`Owner updated ${face.toUpperCase()} governance parameters.`);
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to update ecosystem config.');
    }
  };

  const handleCreateCheckpoint = async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ checkpoint: EcosystemCheckpoint }>(
        `/api/owner/ecosystems/${checkpointFace}/checkpoints`,
        {
          method: 'POST',
          body: { label: checkpointLabel },
        }
      );
      setMsg(
        `Created descendants-only snapshot "${res.checkpoint.label}" (${res.checkpoint.snapshot_summary.descendants_count} descendants). Hash recorded; restore not yet verified.`
      );
      setCheckpointLabel('Pre-Evolution Descendant Snapshot');
      setCheckpointFace('positive');
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to create checkpoint.');
    }
  };

  const handleRestoreCheckpoint = async (id: string) => {
    setErr(null);
    setMsg(null);
    try {
      const res = await apiRequest<{ checkpoint: EcosystemCheckpoint }>(
        `/api/owner/ecosystems/checkpoints/${id}/restore`,
        { method: 'POST' }
      );
      setMsg(
        `Restored descendants from hash-verified snapshot "${res.checkpoint.label}". Excluded ecosystem components were not restored.`
      );
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Checkpoint restore failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-violet-400" />
          <h2 className="font-display text-lg font-semibold text-slate-100">
            BALANCE · Provisional Comparison &amp; Cross-Ecosystem Coordination
          </h2>
        </div>
        <span className="text-xs font-mono text-slate-400">
          Internal snapshot only · Independent validation pending
        </span>
      </div>

      {err && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs">
          {err}
        </div>
      )}
      {msg && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs">
          {msg}
        </div>
      )}

      {/* Side-by-Side Ecosystem Status & Quotas */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        {[pos, neg].map((cfg) => {
          const isPos = cfg.id === 'positive';
          return (
            <div
              key={cfg.id}
              className={`p-5 rounded-xl bg-[#0D111A] border space-y-3 ${
                isPos ? 'border-cyan-500/35' : 'border-rose-500/35'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`font-display text-base font-bold ${
                    isPos ? 'text-cyan-300' : 'text-rose-300'
                  }`}
                >
                  {cfg.name}
                </span>
                <span
                  className={`font-mono font-semibold ${
                    cfg.status === 'active'
                      ? 'text-emerald-400'
                      : cfg.status === 'paused'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                  }`}
                >
                  {cfg.status.toUpperCase()}
                </span>
              </div>
              <p className="text-slate-400">{cfg.mandate}</p>
              <div className="grid grid-cols-3 gap-2 font-mono text-slate-200 pt-1">
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="text-slate-500">CPU Quota</div>
                  <div className="font-bold">{cfg.cpu_quota_pct}%</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="text-slate-500">Memory</div>
                  <div className="font-bold">{cfg.memory_quota_mb} MB</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="text-slate-500">Storage</div>
                  <div className="font-bold">{cfg.storage_quota_mb} MB</div>
                </div>
              </div>

              {user.role === 'owner' && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => void handleUpdateFace(cfg.id, { status: 'active' })}
                    className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300"
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUpdateFace(cfg.id, { status: 'paused' })}
                    className="px-2.5 py-1 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 flex items-center gap-1"
                  >
                    <PauseCircle className="w-3 h-3" />
                    <span>Pause</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUpdateFace(cfg.id, { status: 'isolated' })}
                    className="px-2.5 py-1 rounded bg-rose-500/15 border border-rose-500/40 text-rose-300"
                  >
                    Isolate
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleUpdateFace(cfg.id, {
                        cpu_quota_pct: cfg.cpu_quota_pct === 50 ? (isPos ? 55 : 45) : 50,
                      })
                    }
                    className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-300 flex items-center gap-1 ml-auto"
                  >
                    <Sliders className="w-3 h-3" />
                    <span>Rebalance 50%</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Provisional Snapshot Generator · No Automatic RECOIN */}
      <form
        onSubmit={handleRunBalanceEval}
        className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-200 flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-violet-400" />
            <span>Record 3-Level Provisional Snapshot</span>
          </span>
          <span className="font-mono text-amber-300">
            RECOIN Balance: {userRecoinBalance} · Cap:{' '}
            {recoinState?.policy.daily_user_cap ?? 200}/day · Cross Channels: {crossChannels.length}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <select
            aria-label="Evaluation scope level"
            value={evaluationScope}
            onChange={(e) => {
              const val = e.target.value as BalanceEvaluationScope;
              setEvaluationScope(val);
              setTargetRef(
                val === 'individual' ? user.email : val === 'sector' ? 'DESCENDANT-FORGE' : 'ALL-ECOSYSTEM'
              );
            }}
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          >
            <option value="individual">Level 1: Individual</option>
            <option value="sector">Level 2: Sector</option>
            <option value="ecosystem">Level 3: Ecosystem</option>
          </select>
          <input
            type="text"
            value={targetRef}
            onChange={(e) => setTargetRef(e.target.value)}
            placeholder="Target ID / Sector / Email"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
          />
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Report title"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            required
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Evaluation focus"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="px-4 py-2 bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
        >
          {busy ? 'Recording Snapshot…' : 'Record Provisional BALANCE Snapshot'}
        </button>
      </form>

      {/* Recorded Comparative Reports */}
      <div className="space-y-3 text-xs">
        {balanceReports.map((rep) => (
          <div
            key={rep.id}
            className="p-4 rounded-xl bg-[#0D111A] border border-slate-800 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-slate-100">
                  [{String(rep.evaluation_scope || 'ecosystem').toUpperCase()}] {rep.title}
                </h3>
                <p className="text-slate-400">
                  {rep.target_ref ? `${rep.target_ref} · ` : ''}
                  {rep.topic}
                </p>
              </div>
              <div className="text-right font-mono">
                <div className="text-violet-300">{new Date(rep.created_at).toLocaleString()}</div>
                <div className="text-[11px] font-semibold text-amber-300">
                  {rep.validation_status === 'verified' && rep.neutral_observer_enforced
                    ? 'Independently validated'
                    : rep.validation_status === 'rejected'
                      ? 'Rejected after review'
                      : rep.validation_status === 'pending_review'
                        ? 'Pending validation'
                        : 'Legacy / unverified'}
                </div>
                <div className="text-[11px] text-slate-400">
                  {rep.validation_status === 'verified'
                    ? `RECOIN issued: ${rep.recoin_awarded ?? 0}`
                    : `RECOIN recorded: ${rep.recoin_awarded ?? 0} (not independently validated)`}
                </div>
              </div>
            </div>

            {rep.validation_note && (
              <p className="text-[11px] text-amber-300">{rep.validation_note}</p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 rounded-lg bg-slate-900/70 border border-cyan-500/25 space-y-1.5">
                <div className="flex justify-between font-mono text-cyan-300 font-semibold">
                  <span>POSITIVE Snapshot Facts</span>
                  <span>
                    {rep.validation_status === 'verified' && rep.neutral_observer_enforced
                      ? `Rel ${rep.positive_metrics.reliability_score}% · Sec ${rep.positive_metrics.security_score}%`
                      : 'Scores not validated'}
                  </span>
                </div>
                {rep.positive_evidence.map((line) => (
                  <p key={line} className="text-slate-300">
                    · {line}
                  </p>
                ))}
              </div>

              <div className="p-3 rounded-lg bg-slate-900/70 border border-rose-500/25 space-y-1.5">
                <div className="flex justify-between font-mono text-rose-300 font-semibold">
                  <span>NEGATIVE Snapshot Facts</span>
                  <span>
                    {rep.validation_status === 'verified' && rep.neutral_observer_enforced
                      ? `Rel ${rep.negative_metrics.reliability_score}% · Sec ${rep.negative_metrics.security_score}%`
                      : 'Scores not validated'}
                  </span>
                </div>
                {rep.negative_evidence.map((line) => (
                  <p key={line} className="text-slate-300">
                    · {line}
                  </p>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1">
              <p className="text-amber-300 font-medium">
                Potential conflicts (pending validation): {rep.conflicts_identified.join(' | ')}
              </p>
              <p className="text-slate-200">
                Provisional recommendation (not validated): {rep.recommendation}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Owner-Created Descendant Snapshots & Restore */}
      {user.role === 'owner' && (
        <div className="bg-[#0D111A] border border-amber-500/35 rounded-xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-amber-200 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-amber-400" />
              <span>Owner-Created Descendant Snapshots &amp; Restore</span>
            </span>
            <span className="font-mono text-slate-400">{checkpoints.length} Saved</span>
          </div>
          <p className="text-[10px] leading-relaxed text-slate-400">
            This snapshot contains descendant records only. Quantum experiments, connection channels,
            RECOIN balances/ledger history, UCRE records and backup archives are excluded; only safe zero-balance descendant wallet shells may be created. It is not a full ecosystem backup.
            A SHA-256 content hash detects payload mismatch but is not a signed/authenticated backup or a restore test.
          </p>

          <div className="flex flex-wrap gap-2.5">
            <select
              value={checkpointFace}
              onChange={(e) => setCheckpointFace(e.target.value as PrimaryEcosystemId)}
              className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="positive">POSITIVE Ecosystem</option>
              <option value="negative">NEGATIVE Ecosystem</option>
            </select>
            <input
              type="text"
              value={checkpointLabel}
              onChange={(e) => setCheckpointLabel(e.target.value)}
              placeholder="Descendant snapshot label"
              className="flex-1 min-w-[200px] px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
            <button
              type="button"
              onClick={() => void handleCreateCheckpoint()}
              className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold rounded-lg flex items-center gap-1.5"
            >
              <ArchiveRestore className="w-3.5 h-3.5" />
              <span>Create Descendant Snapshot</span>
            </button>
          </div>

          {checkpoints.length > 0 && (
            <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg">
              {checkpoints.map((cp) => (
                <div
                  key={cp.id}
                  className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <p className="font-medium text-slate-100">
                      [{cp.ecosystem_face.toUpperCase()}] {cp.label}
                    </p>
                    <p className="font-mono text-slate-500">
                      Descendants only · {cp.snapshot_summary.descendants_count} descendants ·{' '}
                      {new Date(cp.created_at).toLocaleString()}
                    </p>
                    <p className="mt-1 text-[10px] text-amber-300">
                      {cp.verification_status === 'integrity_verified_at_restore'
                        ? 'Snapshot integrity verified during restore'
                        : cp.verification_status === 'hash_recorded_unverified'
                          ? 'Hash recorded · restore not yet verified'
                          : 'Legacy snapshot · integrity not verified'}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-500">
                      SHA-256: {cp.snapshot_hash ? cp.snapshot_hash.slice(0, 16) : 'missing'}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-500">
                      Excluded: {(cp.excluded_components || ['not recorded']).join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRestoreCheckpoint(cp.id)}
                    className="px-3 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-amber-300 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Restore Descendant Snapshot</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};