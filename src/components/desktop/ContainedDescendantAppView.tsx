import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUpCircle,
  Atom,
  CheckCircle2,
  Cpu,
  Download,
  GitBranch,
  Lock,
  Network,
  Play,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useDurableDraft } from '../../lib/useDurableDraft';
import type {
  ComputationParadigm,
  ConnectionEvaluationResult,
  DescendantAccessPolicy,
  DescendantApp,
  DescendantIntegrityCheck,
  DescendantRuntimeLaunch,
  EcosystemUser,
  QuantumExperimentRecord,
} from '../../types/recursiveEarth';

interface ContainedDescendantAppViewProps {
  descendantId: string;
  user: EcosystemUser;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenWindow?: (appId: string) => void;
}

type DescendantTab = 'runtime' | 'lineage' | 'resources' | 'policy';

export const ContainedDescendantAppView: React.FC<ContainedDescendantAppViewProps> = ({
  descendantId,
  user,
  onRefresh,
  onDirtyChange,
  onOpenWindow,
}) => {
  const [tab, setTab] = useState<DescendantTab>('runtime');
  const [launchData, setLaunchData] = useState<DescendantRuntimeLaunch | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Gateway and evolution inputs are restored per descendant. Policy values
  // continue to be initialized from the current server-authoritative record.
  const durable = useDurableDraft(`re:draft:${user.id}:descendant-runtime:${descendantId}`, {
    computeParadigm: 'classical' as ComputationParadigm,
    newVersion: '',
    changelog: '',
    lockExportOnEvolve: false,
  });
  const { computeParadigm, newVersion, changelog, lockExportOnEvolve } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setComputeParadigm = (computeParadigm: ComputationParadigm) => patchDraft({ computeParadigm });
  const setNewVersion = (newVersion: string) => patchDraft({ newVersion });
  const setChangelog = (changelog: string) => patchDraft({ changelog });
  const setLockExportOnEvolve = (lockExportOnEvolve: boolean) => patchDraft({ lockExportOnEvolve });
  const [computing, setComputing] = useState(false);
  const [lastComputeExp, setLastComputeExp] = useState<QuantumExperimentRecord | null>(null);
  const [lastGatewayEval, setLastGatewayEval] = useState<ConnectionEvaluationResult | null>(null);
  const [evolving, setEvolving] = useState(false);

  // Export & Integrity State
  const [exportedPayload, setExportedPayload] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [sealCheck, setSealCheck] = useState<DescendantIntegrityCheck | null>(null);

  // Policy Editor State
  const [accessPolicy, setAccessPolicy] = useState<DescendantAccessPolicy>('authorized_loves');
  const [allowFork, setAllowFork] = useState(true);
  const [allowExport, setAllowExport] = useState(false);
  const [allowRe, setAllowRe] = useState(false);
  const [allowCommercialization, setAllowCommercialization] = useState(false);
  const [allowExternalShare, setAllowExternalShare] = useState(false);
  const [exportLocked, setExportLocked] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  const syncPolicyForm = (d: DescendantApp) => {
    setAccessPolicy(d.access_policy);
    setAllowFork(d.permissions.allow_fork);
    setAllowExport(d.permissions.allow_export);
    setAllowRe(d.permissions.allow_reverse_engineering);
    setAllowCommercialization(d.permissions.allow_commercialization);
    setAllowExternalShare(d.permissions.allow_external_share);
    setExportLocked(d.export_locked);
  };

  const loadContainedLaunch = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await apiRequest<DescendantRuntimeLaunch>(
        `/api/descendants/${descendantId}/launch`,
        { method: 'POST' }
      );
      setLaunchData(data);
      syncPolicyForm(data.descendant);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to launch contained descendant.');
    } finally {
      setLoading(false);
    }
  }, [descendantId]);

  useEffect(() => {
    void loadContainedLaunch();
  }, [loadContainedLaunch]);

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    if (!onDirtyChangeRef.current || !launchData) return;
    const d = launchData.descendant;
    const policyModified =
      accessPolicy !== d.access_policy ||
      allowFork !== d.permissions.allow_fork ||
      allowExport !== d.permissions.allow_export ||
      allowRe !== d.permissions.allow_reverse_engineering ||
      allowCommercialization !== d.permissions.allow_commercialization ||
      allowExternalShare !== d.permissions.allow_external_share ||
      exportLocked !== d.export_locked;
    const dirty = durable.status === 'saving' || durable.status === 'error' || Boolean(newVersion.trim() || changelog.trim() || policyModified);
    onDirtyChangeRef.current(dirty);
  }, [
    launchData,
    newVersion,
    changelog,
    accessPolicy,
    allowFork,
    allowExport,
    allowRe,
    allowCommercialization,
    allowExternalShare,
    exportLocked,
    durable.status,
  ]);

  const handleRunGatewayCompute = async () => {
    if (!launchData) return;
    setComputing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        experiment: QuantumExperimentRecord;
        gateway_evaluation: ConnectionEvaluationResult;
      }>(`/api/descendants/${descendantId}/compute`, {
        method: 'POST',
        body: {
          paradigm: computeParadigm,
          qubit_count: computeParadigm === 'classical' ? 4 : 2,
          gates:
            computeParadigm === 'hybrid'
              ? [
                  { id: 'dh1', gate: 'H', target: 0, step: 0 },
                  { id: 'dh2', gate: 'CNOT', control: 0, target: 1, step: 1 },
                  { id: 'dh3', gate: 'RY', target: 0, angle: 0.7854, step: 2 },
                ]
              : [
                  { id: 'd1', gate: 'H', target: 0, step: 0 },
                  { id: 'd2', gate: 'CNOT', control: 0, target: 1, step: 1 },
                ],
          problem_spec:
            computeParadigm === 'classical' || computeParadigm === 'hybrid'
              ? {
                  problem_type: 'ising_maxcut',
                  variable_count: computeParadigm === 'classical' ? 4 : 2,
                  edges:
                    computeParadigm === 'classical'
                      ? [
                          { i: 0, j: 1, weight: 1 },
                          { i: 1, j: 2, weight: 1 },
                          { i: 2, j: 3, weight: 1 },
                          { i: 3, j: 0, weight: 1 },
                        ]
                      : [{ i: 0, j: 1, weight: 1 }],
                  annealing_steps: 200,
                }
              : undefined,
        },
      });
      setLastComputeExp(res.experiment);
      setLastGatewayEval(res.gateway_evaluation);
      setStatusMsg(
        `Gateway authorized ${computeParadigm} job (${res.experiment.reproducibility_hash}).`
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Compute bridge request denied.');
    } finally {
      setComputing(false);
    }
  };

  const handleEvolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!launchData) return;
    setEvolving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiRequest(`/api/descendants/${descendantId}/evolve`, {
        method: 'POST',
        body: {
          new_version: newVersion,
          changelog,
          lock_export: lockExportOnEvolve,
        },
      });
      setNewVersion('');
      setChangelog('');
      setStatusMsg('Descendant evolved cleanly and recorded in immutable lineage.');
      await loadContainedLaunch();
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Evolution failed.');
    } finally {
      setEvolving(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setErrorMsg(null);
    setExportedPayload(null);
    try {
      const payload = await apiRequest<Record<string, unknown>>(
        `/api/descendants/${descendantId}/export`
      );
      setExportedPayload(JSON.stringify(payload, null, 2));
      setStatusMsg('Export manifest verified and generated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export blocked by policy.');
    } finally {
      setExporting(false);
    }
  };

  const handleVerifyIntegrity = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ integrity: DescendantIntegrityCheck }>(
        `/api/descendants/${descendantId}/verify-integrity`
      );
      setSealCheck(res.integrity);
      if (res.integrity.tampered) {
        setErrorMsg(res.integrity.message);
      } else {
        setStatusMsg(res.integrity.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Integrity verification failed.');
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiRequest(`/api/descendants/${descendantId}/policy`, {
        method: 'PATCH',
        body: {
          access_policy: accessPolicy,
          export_locked: exportLocked,
          permissions: {
            allow_fork: allowFork,
            allow_export: allowExport,
            allow_reverse_engineering: allowRe,
            allow_commercialization: allowCommercialization,
            allow_external_share: allowExternalShare,
          },
        },
      });
      setStatusMsg('Descendant isolation & permission policy updated server-side.');
      await loadContainedLaunch();
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-xs font-mono text-slate-400">
        Verifying contained execution perimeter for descendant application…
      </div>
    );
  }

  if (!launchData) {
    return (
      <div className="p-6 rounded-xl bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200 flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold">Contained Launch Blocked</p>
          <p className="text-rose-300/90 mt-1">{errorMsg || 'Access denied by server policy.'}</p>
        </div>
      </div>
    );
  }

  const { descendant, sector, allowed_actions, connected_channels } = launchData;

  return (
    <div className="space-y-5">
      {/* Contained Identity Header */}
      <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Contained Inside Recursive Earth</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">Gen {descendant.generation_number}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">v{descendant.version}</span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-mono font-semibold ${
                descendant.ecosystem_face === 'negative' ? 'text-rose-400' : 'text-cyan-400'
              }`}
            >
              {(descendant.ecosystem_face || 'positive').toUpperCase()}
            </span>
            <span aria-hidden="true">·</span>
            <span>No Public Hosting</span>
          </div>
          <h1 className="font-display text-xl font-bold text-slate-50 truncate">
            {descendant.name}
          </h1>
          <p className="text-xs text-slate-400 leading-relaxed max-w-2xl">{descendant.purpose}</p>
        </div>

        <div className="text-right text-xs font-mono space-y-1 text-slate-400 shrink-0">
          <div className="text-cyan-300">Steward: {descendant.owner_name}</div>
          <div>Sector: {sector ? `${sector.code} · ${sector.name}` : 'Core Descendant'}</div>
          <div>Policy: {descendant.access_policy}</div>
          <button
            type="button"
            onClick={() => void handleVerifyIntegrity()}
            className="mt-1 px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 text-[11px]"
          >
            {sealCheck?.signature_valid
              ? `Seal Verified (${sealCheck.content_sha256.slice(0, 8)}…)`
              : 'Verify HMAC Manifest Seal'}
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          {(
            [
              { id: 'runtime', label: 'Runtime & Compute' },
              { id: 'lineage', label: 'Lineage & Evolution' },
              { id: 'resources', label: 'Resources & Export' },
              { id: 'policy', label: 'Isolation & Policy' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === item.id
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {onOpenWindow && (
          <button
            type="button"
            onClick={() => onOpenWindow('app:connections')}
            className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
          >
            <Network className="w-3.5 h-3.5 text-cyan-400" />
            <span>Open Connection Gateway</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* TAB 1: RUNTIME & GATEWAY COMPUTE */}
      {tab === 'runtime' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Cpu className="w-4 h-4 text-cyan-400" />
              <span>Contained Internal Workspace</span>
            </div>
            <div className="space-y-2 text-xs text-slate-300">
              <div className="flex justify-between py-1.5 border-b border-slate-800/80">
                <span className="text-slate-500">Runtime Profile</span>
                <span className="font-mono">{descendant.blueprint_spec.runtime}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800/80">
                <span className="text-slate-500">Active Modules</span>
                <span className="font-mono">{descendant.blueprint_spec.modules.join(', ')}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-800/80">
                <span className="text-slate-500">External Hosting</span>
                <span className="font-mono text-emerald-400">Disabled (Internal Only)</span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-500">Approved Channels</span>
                <span className="font-mono tabular-nums">{connected_channels.length} channels</span>
              </div>
            </div>

            {connected_channels.length > 0 && (
              <div className="pt-2 space-y-2">
                <p className="text-xs font-medium text-slate-400">Mediated Connection Channels</p>
                {connected_channels.map((ch) => (
                  <div
                    key={ch.id}
                    className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-200 truncate">{ch.name}</p>
                      <p className="text-slate-500 font-mono truncate">
                        {ch.direction} · {ch.data_scope}
                      </p>
                    </div>
                    <span
                      className={`font-mono shrink-0 ${
                        ch.status === 'approved'
                          ? 'text-emerald-400'
                          : ch.status === 'blocked'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {ch.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-6 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Atom className="w-4 h-4 text-cyan-400" />
                <span>Gateway-Mediated Compute Bridge</span>
              </div>
              <span className="text-[11px] font-mono text-slate-500">No Auto-Bypass</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              This descendant cannot execute quantum or solver workloads directly; requests pass
              through server-side Connection Governance &amp; user clearance checks.
            </p>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'classical', label: 'Classical SA' },
                  { id: 'quantum_simulation', label: 'Quantum Sim' },
                  { id: 'hybrid', label: 'Hybrid VQE' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setComputeParadigm(p.id)}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors ${
                    computeParadigm === p.id
                      ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleRunGatewayCompute}
              disabled={computing}
              className="w-full py-2.5 px-4 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-lg flex items-center justify-center gap-2"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{computing ? 'Evaluating Gateway & Running…' : 'Execute via Governance Gateway'}</span>
            </button>

            {lastComputeExp && lastGatewayEval && (
              <div className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between font-mono text-emerald-300">
                  <span>{lastComputeExp.title}</span>
                  <span>Hash {lastComputeExp.reproducibility_hash}</span>
                </div>
                <p className="text-slate-300">
                  {lastComputeExp.result_summary.methodology_disclosure}
                </p>
                <div className="text-slate-400 font-mono">
                  Gateway Controls: {lastGatewayEval.enforced_controls.join(' · ')}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: LINEAGE & EVOLUTION */}
      {tab === 'lineage' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <GitBranch className="w-4 h-4 text-emerald-400" />
              <span>Immutable Evolution History</span>
            </div>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {descendant.version_history.map((entry, idx) => (
                <div
                  key={`${entry.version}-${idx}`}
                  className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 text-xs"
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-cyan-300">v{entry.version}</span>
                    <span className="text-slate-500">
                      {new Date(entry.released_at).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-slate-300 mt-1">{entry.changelog}</p>
                  <p className="text-slate-500 mt-0.5">Authorized by {entry.released_by}</p>
                </div>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleEvolve}
            className="lg:col-span-6 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <ArrowUpCircle className="w-4 h-4 text-cyan-400" />
              <span>Publish New Contained Version</span>
            </div>
            {!allowed_actions.can_evolve ? (
              <p className="text-xs text-slate-400">
                Only the Original Owner or this descendant&apos;s designated steward may publish
                version evolutions.
              </p>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    New Semantic Version
                  </label>
                  <input
                    type="text"
                    required
                    value={newVersion}
                    onChange={(e) => setNewVersion(e.target.value)}
                    placeholder="e.g., 1.2.0"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Evolution Summary
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={changelog}
                    onChange={(e) => setChangelog(e.target.value)}
                    placeholder="Describe module upgrades or solver improvements"
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={lockExportOnEvolve}
                    onChange={(e) => setLockExportOnEvolve(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900"
                  />
                  <span>Lock protected resource export after this version</span>
                </label>
                <button
                  type="submit"
                  disabled={evolving}
                  className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg"
                >
                  {evolving ? 'Publishing Version…' : 'Publish Contained Evolution'}
                </button>
              </>
            )}
          </form>
        </div>
      )}

      {/* TAB 3: PROTECTED RESOURCES & EXPORT */}
      {tab === 'resources' && (
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Lock className="w-4 h-4 text-amber-400" />
              <span>Protected Resources &amp; Controlled Manifest Export</span>
            </div>
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting}
              className="px-3.5 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400" />
              <span>{exporting ? 'Checking Clearance…' : 'Request Controlled Export'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <p className="text-slate-500 mb-1.5">Sealed Artifacts</p>
              <ul className="font-mono text-slate-200 space-y-1">
                {descendant.protected_resources.length > 0 ? (
                  descendant.protected_resources.map((resName) => (
                    <li key={resName}>· {resName}</li>
                  ))
                ) : (
                  <li className="text-slate-500">No sealed resources registered.</li>
                )}
              </ul>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1.5">
              <p className="text-slate-500">Server Export Gate</p>
              <p className="font-mono text-slate-200">
                Export Locked: {descendant.export_locked ? 'Yes (Blocked)' : 'Unlocked'}
              </p>
              <p className="font-mono text-slate-200">
                Descendant Export Flag: {descendant.permissions.allow_export ? 'Enabled' : 'Disabled'}
              </p>
              <p className="font-mono text-slate-400">
                Account Export Clearance:{' '}
                {user.role === 'owner' || user.permissions.can_export_protected
                  ? 'Granted'
                  : 'Denied'}
              </p>
            </div>
          </div>

          {exportedPayload && (
            <pre className="p-4 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto max-h-64">
              {exportedPayload}
            </pre>
          )}
        </div>
      )}

      {/* TAB 4: POLICY & ISOLATION CONTROLS */}
      {tab === 'policy' && (
        <form
          onSubmit={handleSavePolicy}
          className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Sliders className="w-4 h-4 text-cyan-400" />
              <span>Server-Enforced Descendant Isolation &amp; Permissions</span>
            </div>
            {!allowed_actions.can_edit_policy && (
              <span className="text-xs font-mono text-amber-400">Read-only for your role</span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-medium text-slate-300 mb-1.5">Access Scope</label>
              <select
                disabled={!allowed_actions.can_edit_policy}
                value={accessPolicy}
                onChange={(e) => setAccessPolicy(e.target.value as DescendantAccessPolicy)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 disabled:opacity-60"
              >
                <option value="owner_only">Owner Only</option>
                <option value="authorized_loves">Authorized Loves</option>
                <option value="sector_scoped">Sector Scoped</option>
              </select>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-slate-200">
                <input
                  type="checkbox"
                  disabled={!allowed_actions.can_edit_policy}
                  checked={exportLocked}
                  onChange={(e) => setExportLocked(e.target.checked)}
                />
                <span>Hard-Lock Protected Exports</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-800">
            {[
              { label: 'Allow Lineage Forking', val: allowFork, set: setAllowFork, ownerOnly: false },
              { label: 'Allow Manifest Export', val: allowExport, set: setAllowExport, ownerOnly: false },
              { label: 'Allow Reverse Engineering', val: allowRe, set: setAllowRe, ownerOnly: false },
              {
                label: 'Allow Commercialization',
                val: allowCommercialization,
                set: setAllowCommercialization,
                ownerOnly: true,
              },
              {
                label: 'Allow External Share',
                val: allowExternalShare,
                set: setAllowExternalShare,
                ownerOnly: true,
              },
            ].map((item) => (
              <label
                key={item.label}
                className="flex items-center justify-between p-3 rounded-lg bg-slate-900/70 border border-slate-800 text-slate-300"
              >
                <span>
                  {item.label}
                  {item.ownerOnly && user.role !== 'owner' ? ' (Owner)' : ''}
                </span>
                <input
                  type="checkbox"
                  disabled={!allowed_actions.can_edit_policy || (item.ownerOnly && user.role !== 'owner')}
                  checked={item.val}
                  onChange={(e) => item.set(e.target.checked)}
                />
              </label>
            ))}
          </div>

          {allowed_actions.can_edit_policy && (
            <div className="flex items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={savingPolicy}
                className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg flex items-center gap-1.5"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{savingPolicy ? 'Saving Policy…' : 'Save Policy Server-Side'}</span>
              </button>
            </div>
          )}
        </form>
      )}
    </div>
  );
};
