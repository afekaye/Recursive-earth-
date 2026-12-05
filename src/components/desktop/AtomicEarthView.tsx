import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Factory,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useDurableDraft } from '../../lib/useDurableDraft';
import type {
  AtomicCreationProject,
  CreationLifecycleStage,
  DigitalTwinRecord,
  EarthScaleLevel,
  EcosystemUser,
  ReinvestmentRecord,
} from '../../types/recursiveEarth';

interface AtomicEarthViewProps {
  user: EcosystemUser;
  projects: AtomicCreationProject[];
  digitalTwins: DigitalTwinRecord[];
  reinvestments: ReinvestmentRecord[];
  capabilityNotice: string;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

const LIFECYCLE_ORDER: CreationLifecycleStage[] = [
  'concept',
  'designed',
  'simulated',
  'tested',
  'validated',
  'production',
];

export const AtomicEarthView: React.FC<AtomicEarthViewProps> = ({
  user,
  projects,
  digitalTwins,
  reinvestments,
  capabilityNotice,
  onRefresh,
  onDirtyChange,
}) => {
  const durable = useDurableDraft(`re:draft:${user.id}:atomic-earth`, {
    title: '', scaleLevel: 'atomic' as EarthScaleLevel,
    epistemicStatus: 'simulation' as AtomicCreationProject['epistemic_status'],
    modelSummary: '', machineName: '',
    materialsText: 'Silicon Carbide Lattice (Simulated), Carbon Nanotube',
    bomText: 'Precision Cryo Chamber (Sim), Stepper Controller',
    cncProgram: 'G21 G90 ; Simulated machine toolpath\nG00 X0 Y0 Z5',
    reinvSource: '', reinvUnits: 1000, reinvTarget: 'Simulation Lab & Safety Validation', reinvPct: 60,
  });
  const { title, scaleLevel, epistemicStatus, modelSummary, machineName, materialsText, bomText, cncProgram, reinvSource, reinvUnits, reinvTarget, reinvPct } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setTitle = (title: string) => patchDraft({ title });
  const setScaleLevel = (scaleLevel: EarthScaleLevel) => patchDraft({ scaleLevel });
  const setEpistemicStatus = (epistemicStatus: AtomicCreationProject['epistemic_status']) => patchDraft({ epistemicStatus });
  const setModelSummary = (modelSummary: string) => patchDraft({ modelSummary });
  const setMachineName = (machineName: string) => patchDraft({ machineName });
  const setMaterialsText = (materialsText: string) => patchDraft({ materialsText });
  const setBomText = (bomText: string) => patchDraft({ bomText });
  const setCncProgram = (cncProgram: string) => patchDraft({ cncProgram });
  const setReinvSource = (reinvSource: string) => patchDraft({ reinvSource });
  const setReinvUnits = (reinvUnits: number) => patchDraft({ reinvUnits });
  const setReinvTarget = (reinvTarget: string) => patchDraft({ reinvTarget });
  const setReinvPct = (reinvPct: number) => patchDraft({ reinvPct });
  useEffect(() => { onDirtyChange?.(durable.status === 'saving' || durable.status === 'error'); }, [durable.status, onDirtyChange]);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const hasAccess = user.role === 'owner' || user.permissions.can_access_atomic_earth !== false;

  if (!hasAccess) {
    return (
      <div className="bg-[#0D111A] border border-amber-500/35 rounded-xl p-6 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
          <Lock className="w-4 h-4" />
          <span>ATOMIC-EARTH Access Restricted</span>
        </div>
        <p className="text-slate-300 leading-relaxed">
          Your account currently lacks Owner authorization (<code>can_access_atomic_earth</code>) to
          access Virtual Atomic Earth, Machine Generation, or Digital Twin workspaces.
        </p>
      </div>
    );
  }

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ project: AtomicCreationProject }>('/api/atomic-earth/projects', {
        method: 'POST',
        body: {
          title,
          scale_level: scaleLevel,
          epistemic_status: epistemicStatus,
          atomic_model_summary: modelSummary,
          machine_name: machineName,
          materials_spec: materialsText.split(',').map((s) => s.trim()).filter(Boolean),
          bom_items: bomText.split(',').map((s) => s.trim()).filter(Boolean),
          cnc_or_instruction_program: cncProgram,
        },
      });
      setTitle('');
      setModelSummary('');
      setMachineName('');
      setMsg(
        `Created Atomic Earth project "${res.project.title}" at lifecycle stage "designed" with linked Digital Twin & UCRE DNA (simulation only).`
      );
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to create project.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceLifecycle = async (project: AtomicCreationProject) => {
    const idx = LIFECYCLE_ORDER.indexOf(project.lifecycle_stage);
    const nextStage = LIFECYCLE_ORDER[idx + 1];
    if (!nextStage) return;
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await apiRequest(`/api/atomic-earth/projects/${project.id}/lifecycle`, {
        method: 'PATCH',
        body: { next_stage: nextStage },
      });
      setMsg(`Advanced "${project.title}" to lifecycle stage "${nextStage}".`);
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Lifecycle advancement rejected.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordReinvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ record: ReinvestmentRecord }>('/api/atomic-earth/reinvestments', {
        method: 'POST',
        body: {
          source_creation: reinvSource,
          income_units: reinvUnits,
          reinvestment_target: reinvTarget,
          allocation_pct: reinvPct,
          notes: 'Audited creation reinvestment loop',
        },
      });
      setReinvSource('');
      setMsg(
        `Recorded reinvestment allocation (${res.record.allocation_pct}% -> ${res.record.reinvestment_target}; Owner Approved: ${res.record.owner_approved}).`
      );
      await onRefresh();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to record reinvestment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* Banner */}
      <div className="bg-[#0D111A] border border-cyan-500/35 rounded-xl p-5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="font-mono text-cyan-300 font-semibold flex items-center gap-2">
            <Factory className="w-4 h-4" />
            <span>ATOMIC-EARTH · Virtual Atomic World, Universal Scale Layer &amp; Digital Twins</span>
          </span>
          <span className="font-mono text-amber-300">
            Physical Hardware: SIMULATION_ONLY_NO_PHYSICAL_HARDWARE
          </span>
        </div>
        <p className="text-slate-400 leading-relaxed">{capabilityNotice}</p>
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

      {/* Creation Form */}
      <form
        onSubmit={handleCreateProject}
        className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
      >
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Plus className="w-4 h-4 text-cyan-400" />
          <span>Design Atomic / Machine Project (Creates UCRE DNA + Digital Twin)</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Project Title (e.g. Micro-Fluidic Thermal Regulator)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <select
            value={scaleLevel}
            onChange={(e) => setScaleLevel(e.target.value as EarthScaleLevel)}
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          >
            <option value="atomic">Atomic Earth (Atomic / Quantum Scale)</option>
            <option value="human">Human Earth (Engineering / Machine Scale)</option>
            <option value="planetary">Planetary Earth (Climate / Global Scale)</option>
          </select>
          <select
            value={epistemicStatus}
            onChange={(e) =>
              setEpistemicStatus(e.target.value as AtomicCreationProject['epistemic_status'])
            }
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          >
            <option value="established_science">Established Science</option>
            <option value="validated_data">Validated Data</option>
            <option value="simulation">Simulation</option>
            <option value="hypothesis">Hypothesis</option>
            <option value="proposed_design">Proposed Design</option>
          </select>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="text"
            required
            value={modelSummary}
            onChange={(e) => setModelSummary(e.target.value)}
            placeholder="Scientific model & atomic/engineering constraints summary"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            value={machineName}
            onChange={(e) => setMachineName(e.target.value)}
            placeholder="Machine / Fabrication Rig Name"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="text"
            value={materialsText}
            onChange={(e) => setMaterialsText(e.target.value)}
            placeholder="Materials spec (comma-separated)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            value={bomText}
            onChange={(e) => setBomText(e.target.value)}
            placeholder="BOM items (comma-separated)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <input
            type="text"
            value={cncProgram}
            onChange={(e) => setCncProgram(e.target.value)}
            placeholder="CNC / instruction program (simulated)"
            className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
          />
        </div>

        <button
          type="submit"
          disabled={busy}
          className="px-4 py-2 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
        >
          Initialize Project at Stage: Designed
        </button>
      </form>

      {/* Projects & Strict Creation-to-Production Lifecycle */}
      <div className="space-y-3">
        <span className="font-semibold text-slate-200 flex items-center gap-2">
          <Cpu className="w-4 h-4 text-cyan-400" />
          <span>Atomic Earth &amp; Machine Generation Projects ({projects.length})</span>
        </span>
        {projects.map((p) => {
          const idx = LIFECYCLE_ORDER.indexOf(p.lifecycle_stage);
          const nextStage = LIFECYCLE_ORDER[idx + 1];
          const twin = digitalTwins.find((t) => t.id === p.digital_twin_id) || null;
          const needsOwnerNext = nextStage === 'validated' || nextStage === 'production';

          return (
            <div
              key={p.id}
              className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] mb-1">
                    <span className="text-cyan-300 font-semibold">SCALE: {p.scale_level.toUpperCase()}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-amber-300">EPISTEMIC: {p.epistemic_status}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-400">UCRE: {p.ucre_id}</span>
                  </div>
                  <h3 className="font-display text-base font-bold text-slate-100">{p.title}</h3>
                  <p className="text-slate-400 mt-0.5">{p.atomic_model_summary}</p>
                </div>
                <div className="text-right font-mono space-y-1">
                  <div className="text-emerald-400 font-bold">
                    STAGE: {p.lifecycle_stage.toUpperCase()}
                  </div>
                  <div className="text-[11px] text-amber-300">{p.physical_capability_status}</div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 rounded-lg bg-slate-900/60 border border-slate-800/80">
                <div>
                  <p className="font-semibold text-cyan-300 mb-1">
                    Machine &amp; CAD ({p.machine_design.machine_name})
                  </p>
                  <p className="font-mono text-[11px] text-slate-400">{p.machine_design.cad_spec_ref}</p>
                  <p className="text-slate-300 mt-1">BOM: {p.machine_design.bom_items.join(', ')}</p>
                  <pre className="mt-1 p-1.5 rounded bg-slate-950 text-[10px] font-mono text-slate-400 overflow-x-auto">
                    {p.machine_design.cnc_or_instruction_program}
                  </pre>
                </div>
                <div>
                  <p className="font-semibold text-rose-300 mb-1 flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>NEGATIVE Hazards &amp; Safety</span>
                  </p>
                  <ul className="space-y-1 text-slate-300">
                    {p.negative_hazards.map((h) => (
                      <li key={h}>· {h}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-violet-300 mt-2">BALANCE: {p.balance_verdict}</p>
                </div>
                <div>
                  <p className="font-semibold text-emerald-300 mb-1 flex items-center gap-1">
                    <Activity className="w-3.5 h-3.5" />
                    <span>Linked Digital Twin (Simulated)</span>
                  </p>
                  {twin ? (
                    <div className="space-y-1 font-mono text-[11px] text-slate-300">
                      <p>{twin.twin_name}</p>
                      <p className="text-amber-300">
                        Source: {twin.data_source} · Hardware:{' '}
                        {twin.physical_hardware_connected ? 'CONNECTED' : 'FALSE'}
                      </p>
                      <p>
                        Temp: {twin.telemetry_metrics.temperature_k}K · Stability:{' '}
                        {twin.telemetry_metrics.stability_pct}% · Wear:{' '}
                        {twin.telemetry_metrics.wear_index}
                      </p>
                      <p className="text-slate-400">Latest: {twin.test_results[0]}</p>
                    </div>
                  ) : (
                    <p className="text-slate-500">No twin attached</p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
                <span className="font-mono text-[11px] text-slate-500">
                  Owner Validated: {p.owner_validated ? 'YES' : 'NO (Required before Validated/Production)'}
                </span>
                {nextStage && (
                  <button
                    type="button"
                    disabled={busy || (needsOwnerNext && user.role !== 'owner')}
                    onClick={() => void handleAdvanceLifecycle(p)}
                    className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>
                      Advance: {p.lifecycle_stage} <ArrowRight className="inline w-3 h-3" /> {nextStage}
                      {needsOwnerNext && user.role !== 'owner' ? ' (Owner Required)' : ''}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Income & Owner-Approved Reinvestment Loop */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <form
          onSubmit={handleRecordReinvestment}
          className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3"
        >
          <p className="font-semibold text-slate-100">
            Creation Income &amp; Reinvestment Allocation
          </p>
          <input
            type="text"
            required
            value={reinvSource}
            onChange={(e) => setReinvSource(e.target.value)}
            placeholder="Source Creation Title / ID"
            className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <div className="grid grid-cols-2 gap-3">
            <input
              type="number"
              min={0}
              value={reinvUnits}
              onChange={(e) => setReinvUnits(Number(e.target.value))}
              placeholder="Income Units"
              className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
            />
            <input
              type="number"
              min={1}
              max={100}
              value={reinvPct}
              onChange={(e) => setReinvPct(Number(e.target.value))}
              placeholder="Allocation %"
              className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
            />
          </div>
          <input
            type="text"
            required
            value={reinvTarget}
            onChange={(e) => setReinvTarget(e.target.value)}
            placeholder="Reinvestment Upgrade Target"
            className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold rounded-lg"
          >
            Log Audited Reinvestment
          </button>
        </form>

        <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-2.5">
          <p className="font-semibold text-slate-100">
            Reinvestment Ledger ({reinvestments.length})
          </p>
          {reinvestments.map((r) => (
            <div key={r.id} className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 font-mono">
              <div className="flex items-center justify-between">
                <span className="text-emerald-300 font-semibold">
                  {r.source_creation} → {r.reinvestment_target}
                </span>
                <span className={r.owner_approved ? 'text-emerald-400' : 'text-amber-300'}>
                  {r.owner_approved ? 'OWNER APPROVED' : 'PENDING OWNER'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                {r.income_units} Units · {r.allocation_pct}% allocated · {r.notes}
              </p>
            </div>
          ))}
          {reinvestments.length === 0 && (
            <p className="text-slate-500 py-6 text-center">No reinvestments logged yet.</p>
          )}
        </div>
      </div>
    </div>
  );
};