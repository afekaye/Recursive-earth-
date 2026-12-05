import React, { useEffect, useMemo, useState } from 'react';
import { Atom, Play, Cpu, Sparkles, Copy, Check, AlertCircle, Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useDurableDraft } from '../lib/useDurableDraft';
import type {
  ClassicalCouplingEdge,
  ClassicalProblemSpec,
  ComputationParadigm,
  ErrorMitigationMethod,
  PlatformPolicies,
  PrimaryEcosystemId,
  QuantumExperimentRecord,
  QuantumGateInstruction,
  QuantumGateType,
  QuantumHardwareProfile,
} from '../types/recursiveEarth';

interface QuantumSectorViewProps {
  policies: PlatformPolicies;
  experiments: QuantumExperimentRecord[];
  hardwareProfiles: QuantumHardwareProfile[];
  ecosystemFace?: PrimaryEcosystemId;
  onRefresh: () => Promise<void>;
  draftScope?: string;
  onDirtyChange?: (dirty: boolean) => void;
}

const PRESET_BELL: QuantumGateInstruction[] = [
  { id: 'b1', gate: 'H', target: 0, step: 0 },
  { id: 'b2', gate: 'CNOT', control: 0, target: 1, step: 1 },
];

const PRESET_GHZ3: QuantumGateInstruction[] = [
  { id: 'g1', gate: 'H', target: 0, step: 0 },
  { id: 'g2', gate: 'CNOT', control: 0, target: 1, step: 1 },
  { id: 'g3', gate: 'CNOT', control: 1, target: 2, step: 2 },
];

const PRESET_QAOA_STEP: QuantumGateInstruction[] = [
  { id: 'q1', gate: 'H', target: 0, step: 0 },
  { id: 'q2', gate: 'H', target: 1, step: 0 },
  { id: 'q3', gate: 'CNOT', control: 0, target: 1, step: 1 },
  { id: 'q4', gate: 'RZ', target: 1, angle: 1.2566, step: 2 },
  { id: 'q5', gate: 'CNOT', control: 0, target: 1, step: 3 },
  { id: 'q6', gate: 'RX', target: 0, angle: 0.7854, step: 4 },
  { id: 'q7', gate: 'RX', target: 1, angle: 0.7854, step: 4 },
];

const DEFAULT_EDGES_4: ClassicalCouplingEdge[] = [
  { i: 0, j: 1, weight: 1 },
  { i: 1, j: 2, weight: 1 },
  { i: 2, j: 3, weight: 1 },
  { i: 3, j: 0, weight: 1 },
  { i: 0, j: 2, weight: 0.75 },
];

const FRUSTRATED_EDGES_5: ClassicalCouplingEdge[] = [
  { i: 0, j: 1, weight: 1.2 },
  { i: 1, j: 2, weight: 1.0 },
  { i: 2, j: 3, weight: -0.8 },
  { i: 3, j: 4, weight: 1.1 },
  { i: 4, j: 0, weight: 0.9 },
  { i: 1, j: 4, weight: 0.6 },
];

const BIPARTITE_EDGES_6: ClassicalCouplingEdge[] = [
  { i: 0, j: 3, weight: 1 },
  { i: 0, j: 4, weight: 1.2 },
  { i: 1, j: 4, weight: 1 },
  { i: 1, j: 5, weight: 0.9 },
  { i: 2, j: 3, weight: 1.1 },
  { i: 2, j: 5, weight: 1 },
];

function ConvergenceSvgChart({
  points,
  exactOptimum,
  seriesLabel,
}: {
  points: { x: number; y: number; secondary?: number }[];
  exactOptimum: number | null;
  seriesLabel: string;
}) {
  if (points.length < 2) return null;
  const width = 460;
  const height = 148;
  const padX = 36;
  const padY = 16;

  const yVals = points.flatMap((p) =>
    typeof p.secondary === 'number' ? [p.y, p.secondary] : [p.y]
  );
  if (typeof exactOptimum === 'number') yVals.push(exactOptimum);
  const minY = Math.min(...yVals);
  const maxY = Math.max(...yVals);
  const spanY = Math.max(0.05, maxY - minY);

  const mapX = (idx: number) =>
    padX + (idx / Math.max(1, points.length - 1)) * (width - padX * 2);
  const mapY = (val: number) =>
    height - padY - ((val - minY) / spanY) * (height - padY * 2);

  const primaryPath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${mapX(idx).toFixed(1)} ${mapY(p.y).toFixed(1)}`)
    .join(' ');
  const hasSecondary = points.some((p) => typeof p.secondary === 'number');
  const secondaryPath = hasSecondary
    ? points
        .map(
          (p, idx) =>
            `${idx === 0 ? 'M' : 'L'} ${mapX(idx).toFixed(1)} ${mapY(p.secondary ?? p.y).toFixed(1)}`
        )
        .join(' ')
    : '';

  const exactY = typeof exactOptimum === 'number' ? mapY(exactOptimum) : null;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-36 bg-slate-950 border border-slate-800 rounded-lg"
      role="img"
      aria-label={seriesLabel}
    >
      <line x1={padX} y1={padY} x2={padX} y2={height - padY} stroke="#1e293b" strokeWidth="1" />
      <line
        x1={padX}
        y1={height - padY}
        x2={width - padX}
        y2={height - padY}
        stroke="#1e293b"
        strokeWidth="1"
      />
      {exactY !== null && (
        <>
          <line
            x1={padX}
            y1={exactY}
            x2={width - padX}
            y2={exactY}
            stroke="#10b981"
            strokeWidth="1"
            strokeDasharray="4 4"
          />
          <text
            x={width - padX}
            y={Math.max(12, exactY - 4)}
            textAnchor="end"
            fill="#34d399"
            fontSize="9"
            fontFamily="monospace"
          >
            Exact {exactOptimum?.toFixed(2)}
          </text>
        </>
      )}
      {secondaryPath && (
        <path d={secondaryPath} fill="none" stroke="#64748b" strokeWidth="1.25" opacity="0.7" />
      )}
      <path d={primaryPath} fill="none" stroke="#22d3ee" strokeWidth="2" />
      <text x={padX + 4} y={padY + 9} fill="#94a3b8" fontSize="9" fontFamily="monospace">
        {maxY.toFixed(2)}
      </text>
      <text x={padX + 4} y={height - padY - 4} fill="#94a3b8" fontSize="9" fontFamily="monospace">
        {minY.toFixed(2)}
      </text>
    </svg>
  );
}

function SpinPartitionSvg({
  variableCount,
  edges,
  bitstring,
}: {
  variableCount: number;
  edges: ClassicalCouplingEdge[];
  bitstring: string;
}) {
  const width = 460;
  const height = 164;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 148;
  const ry = 56;

  const coords = Array.from({ length: variableCount }, (_, idx) => {
    const theta = (2 * Math.PI * idx) / variableCount - Math.PI / 2;
    return {
      x: cx + rx * Math.cos(theta),
      y: cy + ry * Math.sin(theta),
    };
  });

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-40 bg-slate-950 border border-slate-800 rounded-lg"
      role="img"
      aria-label="Classical Ising spin partition graph"
    >
      {edges.map((e, idx) => {
        const a = coords[e.i];
        const b = coords[e.j];
        if (!a || !b) return null;
        const cut = bitstring[e.i] !== bitstring[e.j];
        return (
          <line
            key={`${e.i}-${e.j}-${idx}`}
            x1={a.x}
            y1={a.y}
            x2={b.x}
            y2={b.y}
            stroke={cut ? '#22d3ee' : '#334155'}
            strokeWidth={cut ? '1.8' : '1.1'}
            strokeDasharray={cut ? undefined : '3 3'}
          />
        );
      })}
      {coords.map((pt, idx) => {
        const isOne = bitstring[idx] === '1';
        return (
          <g key={idx}>
            <circle
              cx={pt.x}
              cy={pt.y}
              r="14"
              fill={isOne ? '#451a03' : '#083344'}
              stroke={isOne ? '#f59e0b' : '#22d3ee'}
              strokeWidth="1.5"
            />
            <text
              x={pt.x}
              y={pt.y + 3.5}
              textAnchor="middle"
              fill={isOne ? '#fcd34d' : '#67e8f9'}
              fontSize="10"
              fontFamily="monospace"
            >
              x{idx}:{isOne ? '-1' : '+1'}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function QuantumCircuitSvg({
  qubitCount,
  gates,
}: {
  qubitCount: number;
  gates: QuantumGateInstruction[];
}) {
  const safeQubits = Math.max(1, Math.min(6, qubitCount));
  const steps = Math.max(4, ...gates.map((g) => g.step + 1), gates.length);
  const colWidth = 48;
  const leftPad = 48;
  const topPad = 22;
  const rowGap = 34;
  const width = Math.max(420, leftPad + steps * colWidth + 28);
  const height = topPad * 2 + (safeQubits - 1) * rowGap + 18;

  // Assign deterministic non-overlapping column positions if two gates share step & qubit
  const colPositions = gates.map((g, idx) => Math.max(g.step, Math.min(steps - 1, idx)));

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full bg-slate-950 border border-slate-800 rounded-lg"
      style={{ maxHeight: '210px' }}
      role="img"
      aria-label="Quantum circuit gate timeline diagram"
    >
      {/* Qubit Horizontal Wires */}
      {Array.from({ length: safeQubits }, (_, q) => {
        const y = topPad + q * rowGap;
        return (
          <g key={`wire-${q}`}>
            <text
              x={14}
              y={y + 3.5}
              fill="#94a3b8"
              fontSize="10"
              fontFamily="monospace"
            >
              q[{q}]
            </text>
            <line
              x1={leftPad}
              y1={y}
              x2={width - 18}
              y2={y}
              stroke="#334155"
              strokeWidth="1.2"
            />
          </g>
        );
      })}

      {/* Gates */}
      {gates.map((g, idx) => {
        const x = leftPad + 22 + colPositions[idx] * colWidth;
        const targetQ = Math.max(0, Math.min(safeQubits - 1, g.target));
        const ty = topPad + targetQ * rowGap;
        const isTwo = typeof g.control === 'number';
        if (isTwo) {
          const ctrlQ = Math.max(0, Math.min(safeQubits - 1, g.control!));
          const cy = topPad + ctrlQ * rowGap;
          return (
            <g key={g.id}>
              <line x1={x} y1={cy} x2={x} y2={ty} stroke="#22d3ee" strokeWidth="1.6" />
              {g.gate === 'SWAP' ? (
                <>
                  <circle cx={x} cy={cy} r="5" fill="#083344" stroke="#22d3ee" strokeWidth="1.4" />
                  <circle cx={x} cy={ty} r="5" fill="#083344" stroke="#22d3ee" strokeWidth="1.4" />
                </>
              ) : (
                <>
                  <circle cx={x} cy={cy} r="4.5" fill="#22d3ee" />
                  <rect
                    x={x - 13}
                    y={ty - 11}
                    width="26"
                    height="22"
                    rx="4"
                    fill="#083344"
                    stroke="#22d3ee"
                    strokeWidth="1.4"
                  />
                  <text
                    x={x}
                    y={ty + 3.5}
                    textAnchor="middle"
                    fill="#e0f2fe"
                    fontSize="9"
                    fontFamily="monospace"
                    fontWeight="600"
                  >
                    {g.gate === 'CNOT' ? 'X' : g.gate}
                  </text>
                </>
              )}
            </g>
          );
        }

        return (
          <g key={g.id}>
            <rect
              x={x - 14}
              y={ty - 12}
              width="28"
              height="24"
              rx="4"
              fill={g.gate.startsWith('R') ? '#451a03' : '#0f172a'}
              stroke={g.gate.startsWith('R') ? '#f59e0b' : '#38bdf8'}
              strokeWidth="1.4"
            />
            <text
              x={x}
              y={ty + 3.5}
              textAnchor="middle"
              fill={g.gate.startsWith('R') ? '#fcd34d' : '#7dd3fc'}
              fontSize="9.5"
              fontFamily="monospace"
              fontWeight="600"
            >
              {g.gate}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

interface QuantumAlgorithmLibraryItem {
  id: string;
  name: string;
  category: string;
  paradigm: ComputationParadigm;
  qubit_count: number;
  summary: string;
  gates: QuantumGateInstruction[];
}

interface HardwareAdapterTelemetry {
  id: string;
  provider: string;
  backend_target: string;
  env_secret_name: string;
  credential_configured: boolean;
  owner_policy_enabled: boolean;
  execution_state: 'disabled_policy' | 'disabled_missing_credentials' | 'authorized_adapter_ready';
  max_qubits: number;
  max_shots_ceiling: number;
  qiskit_target: string;
  notes: string;
}

export const QuantumSectorView: React.FC<QuantumSectorViewProps> = ({
  policies,
  experiments,
  hardwareProfiles,
  ecosystemFace = 'positive',
  onRefresh,
  draftScope = 'user',
  onDirtyChange,
}) => {
  const durable = useDurableDraft(`re:draft:${draftScope}:quantum:${ecosystemFace}`, {
    title: 'Bell State Verification Circuit',
    paradigm: 'quantum_simulation' as ComputationParadigm,
    qubitCount: 2, shots: 1024, seed: 42,
    errorMitigation: 'zne_linear' as ErrorMitigationMethod,
    gates: PRESET_BELL,
    variableCount: 4, annealingSteps: 240, edges: DEFAULT_EDGES_4,
    edgeI: 0, edgeJ: 1, edgeW: 1,
    newGateType: 'H' as QuantumGateType, newTarget: 0, newControl: 0, newAngle: 1.5708,
    problemInput: '',
  });
  const { title, paradigm, qubitCount, shots, seed, errorMitigation, gates, variableCount, annealingSteps, edges, edgeI, edgeJ, edgeW, newGateType, newTarget, newControl, newAngle, problemInput } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setTitle = (title: string) => patchDraft({ title });
  const setParadigm = (paradigm: ComputationParadigm) => patchDraft({ paradigm });
  const setQubitCount = (qubitCount: number) => patchDraft({ qubitCount });
  const setShots = (shots: number) => patchDraft({ shots });
  const setSeed = (seed: number) => patchDraft({ seed });
  const setErrorMitigation = (errorMitigation: ErrorMitigationMethod) => patchDraft({ errorMitigation });
  const setGates = (next: QuantumGateInstruction[] | ((current: QuantumGateInstruction[]) => QuantumGateInstruction[])) => durable.setValue((prev) => ({ ...prev, gates: typeof next === 'function' ? next(prev.gates) : next }));
  const setVariableCount = (variableCount: number) => patchDraft({ variableCount });
  const setAnnealingSteps = (annealingSteps: number) => patchDraft({ annealingSteps });
  const setEdges = (next: ClassicalCouplingEdge[] | ((current: ClassicalCouplingEdge[]) => ClassicalCouplingEdge[])) => durable.setValue((prev) => ({ ...prev, edges: typeof next === 'function' ? next(prev.edges) : next }));
  const setEdgeI = (edgeI: number) => patchDraft({ edgeI });
  const setEdgeJ = (edgeJ: number) => patchDraft({ edgeJ });
  const setEdgeW = (edgeW: number) => patchDraft({ edgeW });
  const setNewGateType = (newGateType: QuantumGateType) => patchDraft({ newGateType });
  const setNewTarget = (newTarget: number) => patchDraft({ newTarget });
  const setNewControl = (newControl: number) => patchDraft({ newControl });
  const setNewAngle = (newAngle: number) => patchDraft({ newAngle });
  const setProblemInput = (problemInput: string) => patchDraft({ problemInput });
  useEffect(() => { onDirtyChange?.(durable.status === 'saving' || durable.status === 'error'); }, [durable.status, onDirtyChange]);

  const [selectedExpId, setSelectedExpId] = useState<string | null>(experiments[0]?.id || null);
  const activeExp = useMemo(
    () => experiments.find((e) => e.id === selectedExpId) || experiments[0] || null,
    [experiments, selectedExpId]
  );

  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  const [algorithms, setAlgorithms] = useState<QuantumAlgorithmLibraryItem[]>([]);
  const [adapters, setAdapters] = useState<HardwareAdapterTelemetry[]>([]);
  const [compatibilityNote, setCompatibilityNote] = useState<string>(
    'Exact 2^n Statevector · Qiskit >= 1.2 + qiskit-aer >= 0.15'
  );

  // Problem Advisor State

  const [advising, setAdvising] = useState(false);
  const [advice, setAdvice] = useState<{
    recommended_paradigm: string;
    why_not_other_paradigms: string;
    mathematical_formulation: string;
    qiskit_or_classical_strategy: string;
    error_mitigation_notes: string;
    reproducibility_checklist: string[];
  } | null>(null);

  useEffect(() => {
    let mounted = true;
    void apiRequest<{
      algorithms: QuantumAlgorithmLibraryItem[];
      adapters: HardwareAdapterTelemetry[];
      compatibility?: {
        simulator_engine: string;
        qiskit_export_target: string;
      };
    }>('/api/quantum/adapters')
      .then((res) => {
        if (!mounted) return;
        setAlgorithms(res.algorithms || []);
        setAdapters(res.adapters || []);
        if (res.compatibility) {
          setCompatibilityNote(
            `${res.compatibility.simulator_engine} · ${res.compatibility.qiskit_export_target}`
          );
        }
      })
      .catch(() => {
        // Offline mode retains presets
      });
    return () => {
      mounted = false;
    };
  }, [policies.allow_quantum_hardware_connectors]);

  const handleSelectParadigm = (next: ComputationParadigm) => {
    setParadigm(next);
    setErrorMsg(null);
    if (next === 'classical') {
      setTitle(`Classical Ising/MaxCut (${variableCount} Vars)`);
    } else if (next === 'hybrid') {
      if (gates.length === PRESET_BELL.length && gates[0]?.id === 'b1') {
        setQubitCount(2);
        setGates(PRESET_QAOA_STEP);
      }
      setTitle('Hybrid Variational QAOA / VQE Loop');
    } else if (next === 'quantum_simulation') {
      setTitle(`Quantum Statevector Simulation (${qubitCount}Q)`);
    }
  };

  const handleAddGate = () => {
    const nextStep = gates.length > 0 ? Math.max(...gates.map((g) => g.step)) + 1 : 0;
    const isTwoQubit = newGateType === 'CNOT' || newGateType === 'CZ' || newGateType === 'SWAP';
    const isRotation = newGateType === 'RX' || newGateType === 'RY' || newGateType === 'RZ';
    if (isTwoQubit && newControl === newTarget) {
      setErrorMsg('Control and target qubits must differ for two-qubit gates.');
      return;
    }
    setErrorMsg(null);
    setGates((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        gate: newGateType,
        target: Math.min(qubitCount - 1, newTarget),
        control: isTwoQubit ? Math.min(qubitCount - 1, newControl) : undefined,
        angle: isRotation ? newAngle : undefined,
        step: nextStep,
      },
    ]);
  };

  const handleAddEdge = () => {
    const maxNode = paradigm === 'hybrid' ? qubitCount - 1 : variableCount - 1;
    const clampedI = Math.max(0, Math.min(maxNode, edgeI));
    const clampedJ = Math.max(0, Math.min(maxNode, edgeJ));
    if (clampedI === clampedJ) {
      setErrorMsg('Coupling edge endpoints i and j must refer to different variables.');
      return;
    }
    setErrorMsg(null);
    setEdges((prev) => [...prev, { i: clampedI, j: clampedJ, weight: edgeW }]);
  };

  const handleRunSimulation = async () => {
    setErrorMsg(null);
    setRunning(true);
    try {
      const problemSpec: ClassicalProblemSpec | undefined =
        paradigm === 'classical' || paradigm === 'hybrid'
          ? {
              problem_type: 'ising_maxcut',
              variable_count: paradigm === 'hybrid' ? qubitCount : variableCount,
              edges,
              annealing_steps: annealingSteps,
            }
          : undefined;

      const res = await apiRequest<{ experiment: QuantumExperimentRecord }>('/api/quantum/simulate', {
        method: 'POST',
        body: {
          ecosystem_face: ecosystemFace,
          title,
          paradigm,
          qubit_count: qubitCount,
          shots,
          seed,
          error_mitigation: paradigm === 'classical' ? 'none' : errorMitigation,
          gates: paradigm === 'classical' ? [] : gates,
          problem_spec: problemSpec,
        },
      });
      setSelectedExpId(res.experiment.id);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleRunAdvisor = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setAdvising(true);
    try {
      const res = await apiRequest<{ advice: typeof advice }>('/api/quantum/advise', {
        method: 'POST',
        body: { problem_statement: problemInput },
      });
      setAdvice(res.advice);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Problem advisor failed.');
    } finally {
      setAdvising(false);
    }
  };

  const handleCopyScript = async () => {
    if (!activeExp) return;
    const scriptText =
      activeExp.result_summary.classical_report?.classical_script ||
      activeExp.result_summary.qiskit_code;
    await navigator.clipboard.writeText(scriptText);
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 1800);
  };

  const classicalReport = activeExp?.result_summary.classical_report;
  const hybridReport = activeExp?.result_summary.hybrid_report;
  const benchmark = activeExp?.result_summary.benchmark_comparison;

  return (
    <div className="space-y-6">
      {/* Header & Paradigm Selector */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-50">
            Quantum Computation &amp; Advanced Problem-Solving
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Strictly separates classical solvers, classical quantum statevector simulation (Qiskit
            Aer), hybrid variational loops, and policy-gated physical QPU hardware.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          {(
            [
              { id: 'classical', label: 'Classical' },
              { id: 'quantum_simulation', label: 'Quantum Sim' },
              { id: 'hybrid', label: 'Hybrid Loop' },
              { id: 'quantum_hardware', label: 'QPU Hardware' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => handleSelectParadigm(p.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                paradigm === p.id
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Truthfulness Banner */}
      <div className="bg-[#0D111A] border border-slate-800 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 text-slate-300">
          <Atom className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>
            {paradigm === 'classical' &&
              'Mode: Classical Computation — Deterministic Simulated Annealing + Exact Ising Enumeration on classical CPU. Zero quantum simulation.'}
            {paradigm === 'quantum_simulation' &&
              'Mode: Quantum Simulation — Exact 2^n statevector classical emulation + Qiskit Aer export. NOT physical quantum hardware.'}
            {paradigm === 'hybrid' &&
              'Mode: Hybrid Classical/Quantum — Classical finite-difference optimizer coupled to simulated variational quantum circuit.'}
            {paradigm === 'quantum_hardware' &&
              `Mode: Physical Quantum Hardware Connector — ${
                policies.allow_quantum_hardware_connectors
                  ? 'Authorized by Owner policy.'
                  : 'Blocked by Owner policy (enable in Owner Authority).'
              }`}
          </span>
        </div>
        <span className="font-mono text-slate-400">Seeded PRNG · Reproducible Runs</span>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Main Split: Left Parameter & Solver Builder / Right Results & Visualization */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Control Column */}
        <div className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              {paradigm === 'classical'
                ? 'Classical Problem & Solver Config'
                : 'Circuit & Solver Configuration'}
            </h2>
            {paradigm === 'classical' ? (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setVariableCount(4);
                    setEdges(DEFAULT_EDGES_4);
                    setTitle('4-Node MaxCut Ring');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  4-Ring
                </button>
                <span className="text-slate-700">/</span>
                <button
                  type="button"
                  onClick={() => {
                    setVariableCount(5);
                    setEdges(FRUSTRATED_EDGES_5);
                    setTitle('5-Node Frustrated Spin Glass');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  5-Spin
                </button>
                <span className="text-slate-700">/</span>
                <button
                  type="button"
                  onClick={() => {
                    setVariableCount(6);
                    setEdges(BIPARTITE_EDGES_6);
                    setTitle('6-Node Bipartite Cut');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  6-Cut
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setQubitCount(2);
                    setGates(PRESET_BELL);
                    setTitle('Bell State Pair');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  Bell
                </button>
                <span className="text-slate-700">/</span>
                <button
                  type="button"
                  onClick={() => {
                    setQubitCount(3);
                    setGates(PRESET_GHZ3);
                    setTitle('3-Qubit GHZ Entanglement');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  GHZ-3
                </button>
                <span className="text-slate-700">/</span>
                <button
                  type="button"
                  onClick={() => {
                    setQubitCount(2);
                    setGates(PRESET_QAOA_STEP);
                    setParadigm('hybrid');
                    setEdges([{ i: 0, j: 1, weight: 1 }]);
                    setTitle('QAOA MaxCut Step');
                  }}
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  QAOA
                </button>
              </div>
            )}
          </div>

          {/* Algorithm Library Presets (Quantum / Hybrid) */}
          {paradigm !== 'classical' && algorithms.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Quantum Algorithm Library</span>
                <span className="font-mono text-slate-500">{compatibilityNote}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {algorithms.map((alg) => (
                  <button
                    key={alg.id}
                    type="button"
                    title={alg.summary}
                    onClick={() => {
                      setParadigm(alg.paradigm);
                      setQubitCount(alg.qubit_count);
                      setGates(alg.gates);
                      setTitle(alg.name);
                      if (alg.paradigm === 'hybrid') {
                        setEdges([{ i: 0, j: 1, weight: 1 }]);
                      }
                    }}
                    className="px-2.5 py-1 text-[11px] font-mono bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded text-cyan-300 transition-colors"
                  >
                    {alg.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Quantum Circuit Wire Diagram */}
          {paradigm !== 'classical' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Circuit Topology ({qubitCount} qubits · {gates.length} gates)</span>
                <span className="font-mono text-[11px] text-slate-500">Live Wire Preview</span>
              </div>
              <QuantumCircuitSvg qubitCount={qubitCount} gates={gates} />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Experiment Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          {paradigm === 'classical' ? (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Variables (2–12)
                </label>
                <input
                  type="number"
                  min={2}
                  max={12}
                  value={variableCount}
                  onChange={(e) =>
                    setVariableCount(Math.max(2, Math.min(12, Number(e.target.value) || 2)))
                  }
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  SA Steps
                </label>
                <input
                  type="number"
                  min={40}
                  max={1000}
                  step={20}
                  value={annealingSteps}
                  onChange={(e) =>
                    setAnnealingSteps(Math.max(40, Math.min(1000, Number(e.target.value) || 240)))
                  }
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Seed</label>
                <input
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value) || 42)}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Qubits (1–6)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={qubitCount}
                    onChange={(e) =>
                      setQubitCount(Math.max(1, Math.min(6, Number(e.target.value) || 1)))
                    }
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Shots</label>
                  <input
                    type="number"
                    min={64}
                    max={16384}
                    step={64}
                    value={shots}
                    onChange={(e) => setShots(Number(e.target.value) || 1024)}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Seed</label>
                  <input
                    type="number"
                    value={seed}
                    onChange={(e) => setSeed(Number(e.target.value) || 42)}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Qiskit Error Mitigation Technique
                </label>
                <select
                  value={errorMitigation}
                  onChange={(e) => setErrorMitigation(e.target.value as ErrorMitigationMethod)}
                  className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                >
                  <option value="none">None (Ideal Statevector Baseline)</option>
                  <option value="zne_linear">Zero-Noise Extrapolation (ZNE Linear Folding)</option>
                  <option value="measurement_m3">Measurement Error Mitigation (M3 / TREX)</option>
                  <option value="pauli_twirling">Pauli Twirling (32 Randomizations)</option>
                  <option value="dynamical_decoupling">Dynamical Decoupling (XY4)</option>
                </select>
              </div>
            </>
          )}

          {/* Ising / MaxCut Hamiltonian Editor (for Classical & Hybrid) */}
          {(paradigm === 'classical' || paradigm === 'hybrid') && (
            <div className="pt-3 border-t border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-slate-300">
                  Ising / MaxCut Coupling Graph (w_ij Z_i Z_j)
                </p>
                <span className="text-xs font-mono text-slate-500">{edges.length} edges</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                <input
                  type="number"
                  min={0}
                  max={(paradigm === 'hybrid' ? qubitCount : variableCount) - 1}
                  value={edgeI}
                  onChange={(e) => setEdgeI(Number(e.target.value) || 0)}
                  placeholder="i"
                  title="Node i"
                  className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
                <input
                  type="number"
                  min={0}
                  max={(paradigm === 'hybrid' ? qubitCount : variableCount) - 1}
                  value={edgeJ}
                  onChange={(e) => setEdgeJ(Number(e.target.value) || 0)}
                  placeholder="j"
                  title="Node j"
                  className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
                <input
                  type="number"
                  step={0.1}
                  value={edgeW}
                  onChange={(e) => setEdgeW(Number(e.target.value) || 0)}
                  placeholder="w"
                  title="Coupling weight w_ij"
                  className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddEdge}
                  className="px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Edge</span>
                </button>
              </div>
              <div className="max-h-32 overflow-y-auto space-y-1.5">
                {edges.map((ed, idx) => (
                  <div
                    key={`${ed.i}-${ed.j}-${idx}`}
                    className="flex items-center justify-between px-3 py-1.5 bg-slate-900/70 border border-slate-800 rounded text-xs font-mono text-slate-300"
                  >
                    <span>
                      ({ed.i}, {ed.j}) · w = {ed.weight >= 0 ? `+${ed.weight}` : ed.weight}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEdges((prev) => prev.filter((_, eIdx) => eIdx !== idx))}
                      className="text-slate-500 hover:text-rose-400"
                      aria-label="Remove coupling edge"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Gate Insertion (Quantum Sim & Hybrid only) */}
          {paradigm !== 'classical' && (
            <div className="pt-3 border-t border-slate-800 space-y-3">
              <p className="text-xs font-medium text-slate-300">
                Append Quantum Gate {paradigm === 'hybrid' ? '(RX/RY/RZ tuned by optimizer)' : ''}
              </p>
              <div className="grid grid-cols-4 gap-2">
                <select
                  value={newGateType}
                  onChange={(e) => setNewGateType(e.target.value as QuantumGateType)}
                  className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                >
                  {['H', 'X', 'Y', 'Z', 'S', 'T', 'RX', 'RY', 'RZ', 'CNOT', 'CZ', 'SWAP'].map(
                    (g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    )
                  )}
                </select>
                <input
                  type="number"
                  min={0}
                  max={qubitCount - 1}
                  value={newTarget}
                  onChange={(e) => setNewTarget(Number(e.target.value) || 0)}
                  title="Target qubit"
                  placeholder="q_t"
                  className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                />
                {['CNOT', 'CZ', 'SWAP'].includes(newGateType) ? (
                  <input
                    type="number"
                    min={0}
                    max={qubitCount - 1}
                    value={newControl}
                    onChange={(e) => setNewControl(Number(e.target.value) || 0)}
                    title="Control qubit"
                    placeholder="q_c"
                    className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                ) : ['RX', 'RY', 'RZ'].includes(newGateType) ? (
                  <input
                    type="number"
                    step={0.1}
                    value={newAngle}
                    onChange={(e) => setNewAngle(Number(e.target.value) || 0)}
                    title="Rotation angle (rad)"
                    className="px-2.5 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                  />
                ) : (
                  <div className="px-2.5 py-2 text-xs text-slate-500 font-mono">1-qubit</div>
                )}
                <button
                  type="button"
                  onClick={handleAddGate}
                  className="px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg"
                >
                  Add
                </button>
              </div>

              <div className="max-h-36 overflow-y-auto space-y-1.5 pt-1">
                {gates.map((g, idx) => (
                  <div
                    key={g.id}
                    className="flex items-center justify-between px-3 py-1.5 bg-slate-900/70 border border-slate-800 rounded text-xs font-mono text-slate-300"
                  >
                    <span>
                      {idx + 1}. {g.gate}
                      {typeof g.control === 'number'
                        ? ` c=${g.control} → t=${g.target}`
                        : ` q[${g.target}]`}
                      {typeof g.angle === 'number' ? ` θ=${g.angle.toFixed(2)}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => setGates((prev) => prev.filter((item) => item.id !== g.id))}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleRunSimulation}
            disabled={running}
            className="w-full py-2.5 px-4 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-xs rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            <Play className="w-3.5 h-3.5" />
            <span>
              {running
                ? 'Running Execution...'
                : paradigm === 'classical'
                  ? 'Run Classical Solver & Benchmark'
                  : paradigm === 'hybrid'
                    ? 'Run Hybrid Variational Loop'
                    : 'Execute Quantum Simulation'}
            </span>
          </button>
        </div>

        {/* Right Visualization & Output Column */}
        <div className="lg:col-span-7 space-y-6">
          {/* Recent Runs Switcher */}
          {experiments.length > 0 && (
            <div className="bg-[#0D111A] border border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <span className="text-xs font-mono text-slate-400">Recent Runs</span>
              <div className="flex flex-wrap items-center gap-2">
                {experiments.slice(0, 5).map((exp) => (
                  <button
                    key={exp.id}
                    type="button"
                    onClick={() => setSelectedExpId(exp.id)}
                    className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors ${
                      activeExp?.id === exp.id
                        ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {exp.paradigm === 'classical'
                      ? 'CLS'
                      : exp.paradigm === 'hybrid'
                        ? 'HYB'
                        : 'SIM'}{' '}
                    · {exp.title.slice(0, 18)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeExp ? (
            <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <div className="text-xs font-mono text-cyan-400 mb-1">
                    {activeExp.paradigm} · Hash {activeExp.reproducibility_hash} ·{' '}
                    {activeExp.result_summary.is_physical_hardware
                      ? 'Physical QPU'
                      : activeExp.paradigm === 'classical'
                        ? 'Classical CPU Solver'
                        : 'Simulated Classical Emulation'}
                  </div>
                  <h2 className="font-display text-xl font-bold text-slate-50">
                    {activeExp.title}
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    {activeExp.result_summary.methodology_disclosure}
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums text-xs text-slate-300">
                  {activeExp.paradigm === 'classical' && classicalReport ? (
                    <>
                      <div>Best Energy: {classicalReport.best_energy}</div>
                      <div className="text-slate-500 mt-0.5">
                        Classical {activeExp.result_summary.classical_baseline_ms} ms · QSim 0 ms
                      </div>
                    </>
                  ) : (
                    <>
                      <div>Entropy: {activeExp.result_summary.entanglement_entropy} bits</div>
                      <div className="text-slate-500 mt-0.5">
                        Sim {activeExp.result_summary.simulated_quantum_ms} ms vs Classical{' '}
                        {activeExp.result_summary.classical_baseline_ms} ms
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Classical Solver Output Panel */}
              {classicalReport && (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">SA Best Energy</div>
                      <div className="text-sm font-semibold text-cyan-300 mt-0.5">
                        {classicalReport.best_energy}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Exact Optimum</div>
                      <div className="text-sm font-semibold text-emerald-400 mt-0.5">
                        {classicalReport.exact_optimum_energy}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">MaxCut Value</div>
                      <div className="text-sm font-semibold text-slate-100 mt-0.5">
                        {classicalReport.maxcut_value}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Optimal Match</div>
                      <div className="text-sm font-semibold text-slate-100 mt-0.5">
                        {classicalReport.optimality_verified ? 'Exact Match' : 'Near-Optimum'}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">
                        Simulated Annealing Energy Trace ({classicalReport.iterations_executed}{' '}
                        steps)
                      </h3>
                      <ConvergenceSvgChart
                        points={classicalReport.trace.map((t) => ({
                          x: t.iteration,
                          y: t.best_energy,
                          secondary: t.energy,
                        }))}
                        exactOptimum={classicalReport.exact_optimum_energy}
                        seriesLabel="Simulated annealing energy trajectory"
                      />
                    </div>
                    <div>
                      <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">
                        Optimal Spin Partition ({classicalReport.best_assignment})
                      </h3>
                      <SpinPartitionSvg
                        variableCount={classicalReport.variable_count}
                        edges={classicalReport.edges}
                        bitstring={classicalReport.best_assignment}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Hybrid Variational Output Panel */}
              {hybridReport && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Initial Energy</div>
                      <div className="text-sm font-semibold text-slate-200 mt-0.5">
                        {hybridReport.initial_energy}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Converged Energy</div>
                      <div className="text-sm font-semibold text-cyan-300 mt-0.5">
                        {hybridReport.final_energy}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Classical Exact</div>
                      <div className="text-sm font-semibold text-emerald-400 mt-0.5">
                        {hybridReport.classical_exact_energy}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Approx Ratio</div>
                      <div className="text-sm font-semibold text-slate-100 mt-0.5">
                        {(hybridReport.approximation_ratio * 100).toFixed(1)}%
                      </div>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">
                      Hybrid Variational Convergence ({hybridReport.iterations} iterations)
                    </h3>
                    <ConvergenceSvgChart
                      points={hybridReport.convergence_history.map((c) => ({
                        x: c.iteration,
                        y: c.energy,
                      }))}
                      exactOptimum={hybridReport.classical_exact_energy}
                      seriesLabel="Hybrid variational convergence"
                    />
                  </div>

                  {hybridReport.optimized_angles.length > 0 && (
                    <div>
                      <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">
                        Optimized Variational Gate Parameters
                      </h3>
                      <div className="flex flex-wrap gap-2 font-mono tabular-nums text-xs">
                        {hybridReport.optimized_angles.map((ang, i) => (
                          <span
                            key={`${ang.gate_id}-${i}`}
                            className="px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-300"
                          >
                            {ang.gate} q[{ang.target}]: {ang.initial_angle.toFixed(2)} →{' '}
                            <span className="text-cyan-300">{ang.optimized_angle.toFixed(3)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Benchmark Comparison Callout */}
              {benchmark && (
                <div className="p-3.5 rounded-lg bg-slate-900/60 border border-slate-800 text-xs text-slate-300">
                  <span className="font-mono text-cyan-400">Benchmark Assessment:</span>{' '}
                  {benchmark.recommendation}
                </div>
              )}

              {/* Measurement / Candidate State Distribution */}
              <div>
                <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                  {activeExp.paradigm === 'classical'
                    ? 'Lowest-Energy Classical Assignments (Boltzmann Weight)'
                    : `Statevector & Mitigated Shot Distribution (${activeExp.shots} shots)`}
                </h3>
                <div className="space-y-2.5">
                  {activeExp.result_summary.probabilities.map((row) => (
                    <div key={row.bitstring} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-slate-200">
                          {activeExp.paradigm === 'classical'
                            ? row.bitstring
                            : `|${row.bitstring}⟩`}
                        </span>
                        <span className="text-slate-400">
                          {activeExp.paradigm === 'classical'
                            ? `Weight ${(row.ideal_probability * 100).toFixed(1)}%`
                            : `Ideal ${(row.ideal_probability * 100).toFixed(2)}% · Mitigated ${(row.mitigated_probability * 100).toFixed(2)}% · ${row.counts} counts`}
                        </span>
                      </div>
                      <div className="h-2 bg-slate-900 rounded overflow-hidden">
                        <div
                          className="h-full bg-cyan-500 transition-all"
                          style={{ width: `${Math.max(2, row.mitigated_probability * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Qubit Z-Expectation Values (Quantum / Hybrid only) */}
              {activeExp.paradigm !== 'classical' && (
                <div>
                  <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2.5">
                    Pauli-Z Expectation Values ⟨Z_i⟩
                  </h3>
                  <div className="flex flex-wrap gap-4 font-mono tabular-nums text-xs text-slate-200">
                    {activeExp.result_summary.qubit_expectations_z.map((val, qIdx) => (
                      <span
                        key={qIdx}
                        className="px-3 py-1.5 bg-slate-900 border border-slate-800 rounded"
                      >
                        q[{qIdx}]: {val >= 0 ? `+${val.toFixed(4)}` : val.toFixed(4)}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Reproducible Python Script Output */}
              <div className="pt-2 border-t border-slate-800">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-medium text-slate-300">
                    {activeExp.paradigm === 'classical'
                      ? 'Reproducible Python NumPy Classical Solver Script'
                      : 'Reproducible Qiskit Circuit & Error Mitigation Script'}
                  </h3>
                  <button
                    type="button"
                    onClick={handleCopyScript}
                    className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1"
                  >
                    {copiedScript ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedScript ? 'Copied' : 'Copy Python'}</span>
                  </button>
                </div>
                <pre className="p-4 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto max-h-72">
                  {classicalReport?.classical_script || activeExp.result_summary.qiskit_code}
                </pre>
              </div>
            </div>
          ) : null}

          {/* Quantum Hardware Policy & Cryostat Reference */}
          <div className="bg-[#0D111A] border border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 md:grid-cols-12 items-stretch">
            <div className="md:col-span-5 bg-slate-950 min-h-[180px]">
              <img
                src="/src/assets/images/quantum_cryostat_lattice_1795870514322.jpg"
                alt="Superconducting quantum dilution cryostat cross-section"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="md:col-span-7 p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <Cpu className="w-4 h-4 text-cyan-400" />
                <span>Authorized Physical Quantum Hardware Connectors</span>
              </div>
              <div className="space-y-2.5">
                {(adapters.length > 0
                  ? adapters
                  : hardwareProfiles.map((hw) => ({
                      id: hw.id,
                      provider: hw.provider,
                      backend_target: hw.backend_name,
                      env_secret_name: 'SERVER_PROVIDER_SECRET',
                      credential_configured: false,
                      owner_policy_enabled: hw.status === 'authorized_ready',
                      execution_state:
                        hw.status === 'authorized_ready'
                          ? ('disabled_missing_credentials' as const)
                          : ('disabled_policy' as const),
                      max_qubits: hw.qubit_capacity,
                      max_shots_ceiling: 2048,
                      qiskit_target: hw.connectivity,
                      notes: hw.notes,
                    }))
                ).map((ad) => (
                  <div
                    key={ad.id}
                    className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-200">{ad.backend_target}</span>
                      <span
                        className={`font-mono ${
                          ad.execution_state === 'authorized_adapter_ready'
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {ad.execution_state === 'authorized_adapter_ready'
                          ? 'Adapter Ready'
                          : ad.execution_state === 'disabled_missing_credentials'
                            ? 'Awaiting Secret'
                            : 'Owner Locked'}
                      </span>
                    </div>
                    <p className="text-slate-400 mt-1">
                      {ad.provider} · {ad.max_qubits}Q · Ceiling {ad.max_shots_ceiling} shots ·{' '}
                      {ad.credential_configured ? 'Credential Configured' : 'No Server Secret'}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Classical vs Quantum Problem-Solving Advisor */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Classical vs. Quantum Paradigm Advisor
          </h2>
        </div>
        <p className="text-xs text-slate-400">
          Submit a mathematical, optimization, or scientific problem. The advisor evaluates whether
          classical solvers, Qiskit statevector/noisy simulation, hybrid VQE/QAOA, or real QPU
          hardware is genuinely appropriate.
        </p>

        <form onSubmit={handleRunAdvisor} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            required
            value={problemInput}
            onChange={(e) => setProblemInput(e.target.value)}
            placeholder="e.g., Optimize a 400-node power grid routing schedule with time-window constraints"
            className="flex-1 px-3.5 py-2.5 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={advising}
            className="px-5 py-2.5 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg whitespace-nowrap shrink-0"
          >
            {advising ? 'Analyzing...' : 'Evaluate Method'}
          </button>
        </form>

        {advice && (
          <div className="pt-4 border-t border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div className="space-y-2">
              <div className="font-mono text-cyan-400 uppercase">
                Recommended Paradigm: {advice.recommended_paradigm}
              </div>
              <p className="text-slate-300 leading-relaxed">{advice.why_not_other_paradigms}</p>
              <p className="text-slate-400 leading-relaxed">
                <strong className="text-slate-200">Formulation:</strong>{' '}
                {advice.mathematical_formulation}
              </p>
            </div>
            <div className="space-y-2">
              <p className="text-slate-300 leading-relaxed">
                <strong className="text-slate-200">Execution Strategy:</strong>{' '}
                {advice.qiskit_or_classical_strategy}
              </p>
              <p className="text-slate-400 leading-relaxed">
                <strong className="text-slate-200">Error Mitigation:</strong>{' '}
                {advice.error_mitigation_notes}
              </p>
              <ul className="list-disc pl-4 text-slate-400 space-y-1">
                {advice.reproducibility_checklist.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
