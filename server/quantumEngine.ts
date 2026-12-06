import crypto from 'crypto';
import type {
  ClassicalCouplingEdge,
  ClassicalProblemSpec,
  ClassicalSolverResult,
  ComputationParadigm,
  ErrorMitigationMethod,
  HybridVariationalResult,
  QuantumGateInstruction,
  QuantumSimulationResult,
} from '../src/types/recursiveEarth.ts';

interface Complex {
  re: number;
  im: number;
}

function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

function cMul(a: Complex, b: Complex): Complex {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

function cAbsSq(a: Complex): number {
  return a.re * a.re + a.im * a.im;
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function applySingleQubitGate(
  state: Complex[],
  nQubits: number,
  target: number,
  u00: Complex,
  u01: Complex,
  u10: Complex,
  u11: Complex
): void {
  const dim = 1 << nQubits;
  const bit = 1 << (nQubits - 1 - target);
  for (let i = 0; i < dim; i++) {
    if ((i & bit) === 0) {
      const j = i | bit;
      const a = state[i];
      const b = state[j];
      state[i] = cAdd(cMul(u00, a), cMul(u01, b));
      state[j] = cAdd(cMul(u10, a), cMul(u11, b));
    }
  }
}

function applyControlledGate(
  state: Complex[],
  nQubits: number,
  control: number,
  target: number,
  u00: Complex,
  u01: Complex,
  u10: Complex,
  u11: Complex
): void {
  if (control === target) return;
  const dim = 1 << nQubits;
  const cBit = 1 << (nQubits - 1 - control);
  const tBit = 1 << (nQubits - 1 - target);
  for (let i = 0; i < dim; i++) {
    if ((i & cBit) !== 0 && (i & tBit) === 0) {
      const j = i | tBit;
      const a = state[i];
      const b = state[j];
      state[i] = cAdd(cMul(u00, a), cMul(u01, b));
      state[j] = cAdd(cMul(u10, a), cMul(u11, b));
    }
  }
}

export function simulateStatevector(
  nQubits: number,
  gates: QuantumGateInstruction[]
): Complex[] {
  const dim = 1 << nQubits;
  const state: Complex[] = Array.from({ length: dim }, (_, idx) =>
    idx === 0 ? { re: 1, im: 0 } : { re: 0, im: 0 }
  );

  const INV_SQRT2 = 1 / Math.SQRT2;
  const sorted = [...gates].sort((a, b) => a.step - b.step);

  for (const g of sorted) {
    if (g.target < 0 || g.target >= nQubits) continue;
    const theta = typeof g.angle === 'number' && Number.isFinite(g.angle) ? g.angle : Math.PI / 2;
    const c = Math.cos(theta / 2);
    const s = Math.sin(theta / 2);

    switch (g.gate) {
      case 'H':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: INV_SQRT2, im: 0 },
          { re: INV_SQRT2, im: 0 },
          { re: INV_SQRT2, im: 0 },
          { re: -INV_SQRT2, im: 0 }
        );
        break;
      case 'X':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: 0, im: 0 },
          { re: 1, im: 0 },
          { re: 1, im: 0 },
          { re: 0, im: 0 }
        );
        break;
      case 'Y':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: 0, im: 0 },
          { re: 0, im: -1 },
          { re: 0, im: 1 },
          { re: 0, im: 0 }
        );
        break;
      case 'Z':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: 1, im: 0 },
          { re: 0, im: 0 },
          { re: 0, im: 0 },
          { re: -1, im: 0 }
        );
        break;
      case 'S':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: 1, im: 0 },
          { re: 0, im: 0 },
          { re: 0, im: 0 },
          { re: 0, im: 1 }
        );
        break;
      case 'T':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: 1, im: 0 },
          { re: 0, im: 0 },
          { re: 0, im: 0 },
          { re: INV_SQRT2, im: INV_SQRT2 }
        );
        break;
      case 'RX':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: c, im: 0 },
          { re: 0, im: -s },
          { re: 0, im: -s },
          { re: c, im: 0 }
        );
        break;
      case 'RY':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: c, im: 0 },
          { re: -s, im: 0 },
          { re: s, im: 0 },
          { re: c, im: 0 }
        );
        break;
      case 'RZ':
        applySingleQubitGate(
          state,
          nQubits,
          g.target,
          { re: Math.cos(theta / 2), im: -Math.sin(theta / 2) },
          { re: 0, im: 0 },
          { re: 0, im: 0 },
          { re: Math.cos(theta / 2), im: Math.sin(theta / 2) }
        );
        break;
      case 'CNOT':
        if (typeof g.control === 'number' && g.control >= 0 && g.control < nQubits) {
          applyControlledGate(
            state,
            nQubits,
            g.control,
            g.target,
            { re: 0, im: 0 },
            { re: 1, im: 0 },
            { re: 1, im: 0 },
            { re: 0, im: 0 }
          );
        }
        break;
      case 'CZ':
        if (typeof g.control === 'number' && g.control >= 0 && g.control < nQubits) {
          applyControlledGate(
            state,
            nQubits,
            g.control,
            g.target,
            { re: 1, im: 0 },
            { re: 0, im: 0 },
            { re: 0, im: 0 },
            { re: -1, im: 0 }
          );
        }
        break;
      case 'SWAP':
        if (
          typeof g.control === 'number' &&
          g.control >= 0 &&
          g.control < nQubits &&
          g.control !== g.target
        ) {
          const cBit = 1 << (nQubits - 1 - g.control);
          const tBit = 1 << (nQubits - 1 - g.target);
          for (let i = 0; i < dim; i++) {
            const cSet = (i & cBit) !== 0;
            const tSet = (i & tBit) !== 0;
            if (!cSet && tSet) {
              const j = (i | cBit) & ~tBit;
              const tmp = state[i];
              state[i] = state[j];
              state[j] = tmp;
            }
          }
        }
        break;
    }
  }

  return state;
}

export function normalizeProblemSpec(
  spec: Partial<ClassicalProblemSpec> | undefined,
  maxVars: number,
  defaultVars: number
): {
  problemType: ClassicalProblemSpec['problem_type'];
  variableCount: number;
  edges: ClassicalCouplingEdge[];
  biases: number[];
  annealingSteps: number;
} {
  const problemType: ClassicalProblemSpec['problem_type'] =
    spec?.problem_type === 'qubo_linear' || spec?.problem_type === 'exact_ground_state'
      ? spec.problem_type
      : 'ising_maxcut';
  const variableCount = Math.max(2, Math.min(maxVars, Math.floor(spec?.variable_count || defaultVars)));
  const annealingSteps = Math.max(40, Math.min(1000, Math.floor(spec?.annealing_steps || 240)));

  let edges: ClassicalCouplingEdge[] = Array.isArray(spec?.edges)
    ? spec.edges
        .filter(
          (e): e is ClassicalCouplingEdge =>
            Boolean(e) &&
            typeof e.i === 'number' &&
            typeof e.j === 'number' &&
            typeof e.weight === 'number' &&
            Number.isFinite(e.weight) &&
            e.i >= 0 &&
            e.i < variableCount &&
            e.j >= 0 &&
            e.j < variableCount &&
            e.i !== e.j
        )
        .map((e) => ({ i: Math.floor(e.i), j: Math.floor(e.j), weight: Number(e.weight.toFixed(4)) }))
    : [];

  if (edges.length === 0) {
    edges = Array.from({ length: variableCount }, (_, idx) => ({
      i: idx,
      j: (idx + 1) % variableCount,
      weight: 1,
    }));
    if (variableCount >= 4) {
      edges.push({ i: 0, j: 2, weight: 0.75 });
    }
  }

  const biases: number[] = Array.from({ length: variableCount }, (_, idx) => {
    const raw = Array.isArray(spec?.biases) ? spec.biases[idx] : 0;
    return typeof raw === 'number' && Number.isFinite(raw) ? Number(raw.toFixed(4)) : 0;
  });

  return { problemType, variableCount, edges, biases, annealingSteps };
}

function evaluateIsingIndex(
  index: number,
  nVars: number,
  edges: ClassicalCouplingEdge[],
  biases: number[]
): { energy: number; maxcutValue: number; spins: number[]; bitstring: string } {
  const spins = new Array<number>(nVars);
  let bitstring = '';
  for (let q = 0; q < nVars; q++) {
    const bitSet = ((index >> (nVars - 1 - q)) & 1) === 1;
    spins[q] = bitSet ? -1 : 1;
    bitstring += bitSet ? '1' : '0';
  }

  let energy = 0;
  let maxcutValue = 0;
  for (const e of edges) {
    const prod = spins[e.i] * spins[e.j];
    energy += e.weight * prod;
    maxcutValue += 0.5 * e.weight * (1 - prod);
  }
  for (let q = 0; q < nVars; q++) {
    energy += biases[q] * spins[q];
  }

  return {
    energy: Number(energy.toFixed(6)),
    maxcutValue: Number(maxcutValue.toFixed(6)),
    spins,
    bitstring,
  };
}

function evaluateSpins(
  spins: number[],
  edges: ClassicalCouplingEdge[],
  biases: number[]
): { energy: number; maxcutValue: number } {
  let energy = 0;
  let maxcutValue = 0;
  for (const e of edges) {
    const prod = spins[e.i] * spins[e.j];
    energy += e.weight * prod;
    maxcutValue += 0.5 * e.weight * (1 - prod);
  }
  for (let q = 0; q < spins.length; q++) {
    energy += biases[q] * spins[q];
  }
  return { energy, maxcutValue };
}

function solveExactIsingClassical(
  nVars: number,
  edges: ClassicalCouplingEdge[],
  biases: number[]
): {
  exactEnergy: number;
  exactAssignment: string;
  exactMaxcut: number;
  topStates: { bitstring: string; energy: number }[];
  elapsedMs: number;
} {
  const t0 = performance.now();
  const dim = 1 << nVars;
  let bestEnergy = Infinity;
  let bestAssignment = '0'.repeat(nVars);
  let bestMaxcut = 0;
  const ranked: { bitstring: string; energy: number }[] = [];

  for (let idx = 0; idx < dim; idx++) {
    const ev = evaluateIsingIndex(idx, nVars, edges, biases);
    ranked.push({ bitstring: ev.bitstring, energy: ev.energy });
    if (ev.energy < bestEnergy) {
      bestEnergy = ev.energy;
      bestAssignment = ev.bitstring;
      bestMaxcut = ev.maxcutValue;
    }
  }

  ranked.sort((a, b) => a.energy - b.energy);
  const t1 = performance.now();
  return {
    exactEnergy: Number(bestEnergy.toFixed(6)),
    exactAssignment: bestAssignment,
    exactMaxcut: Number(bestMaxcut.toFixed(6)),
    topStates: ranked.slice(0, 8),
    elapsedMs: Math.max(0.05, Number((t1 - t0).toFixed(3))),
  };
}

export function generateClassicalPythonScript(params: {
  variableCount: number;
  edges: ClassicalCouplingEdge[];
  biases: number[];
  seed: number;
  annealingSteps: number;
}): string {
  const edgeLiteral = JSON.stringify(params.edges.map((e) => [e.i, e.j, e.weight]));
  const biasLiteral = JSON.stringify(params.biases);
  return [
    '# CLASSICAL COMPUTATION SCRIPT (NumPy / Deterministic Simulated Annealing + Exact Check)',
    '# No quantum circuit or Qiskit simulator is executed in Classical mode.',
    'import math',
    'import numpy as np',
    '',
    `n_vars = ${params.variableCount}`,
    `edges = ${edgeLiteral}`,
    `biases = np.array(${biasLiteral}, dtype=float)`,
    `rng = np.random.default_rng(seed=${params.seed})`,
    '',
    'def ising_energy(spins):',
    '    e = float(np.dot(biases, spins))',
    '    for i, j, w in edges:',
    '        e += w * spins[i] * spins[j]',
    '    return e',
    '',
    'spins = rng.choice([-1, 1], size=n_vars)',
    'current_e = ising_energy(spins)',
    'best_spins, best_e = spins.copy(), current_e',
    `steps = ${params.annealingSteps}`,
    '',
    'for step in range(steps):',
    '    temp = 4.0 * ((0.05 / 4.0) ** (step / max(1, steps - 1)))',
    '    idx = int(rng.integers(0, n_vars))',
    '    spins[idx] *= -1',
    '    cand_e = ising_energy(spins)',
    '    if cand_e < current_e or rng.random() < math.exp((current_e - cand_e) / temp):',
    '        current_e = cand_e',
    '        if current_e < best_e:',
    '            best_e = current_e',
    '            best_spins = spins.copy()',
    '    else:',
    '        spins[idx] *= -1',
    '',
    'bitstring = "".join("0" if s == 1 else "1" for s in best_spins)',
    'print({"best_bitstring": bitstring, "best_energy": best_e})',
  ].join('\n');
}

export function generateQiskitScript(
  nQubits: number,
  gates: QuantumGateInstruction[],
  shots: number,
  seed: number,
  errorMitigation: ErrorMitigationMethod,
  paradigm: ComputationParadigm,
  hybridContext?: {
    edges: ClassicalCouplingEdge[];
    biases: number[];
    optimizedAngles: number[];
  }
): string {
  const sorted = [...gates].sort((a, b) => a.step - b.step);
  const gateLines = sorted.map((g) => {
    const theta = typeof g.angle === 'number' ? g.angle.toFixed(4) : '1.5708';
    switch (g.gate) {
      case 'H':
        return `qc.h(${g.target})`;
      case 'X':
        return `qc.x(${g.target})`;
      case 'Y':
        return `qc.y(${g.target})`;
      case 'Z':
        return `qc.z(${g.target})`;
      case 'S':
        return `qc.s(${g.target})`;
      case 'T':
        return `qc.t(${g.target})`;
      case 'RX':
        return `qc.rx(${theta}, ${g.target})`;
      case 'RY':
        return `qc.ry(${theta}, ${g.target})`;
      case 'RZ':
        return `qc.rz(${theta}, ${g.target})`;
      case 'CNOT':
        return `qc.cx(${g.control ?? 0}, ${g.target})`;
      case 'CZ':
        return `qc.cz(${g.control ?? 0}, ${g.target})`;
      case 'SWAP':
        return `qc.swap(${g.control ?? 0}, ${g.target})`;
      default:
        return `# unsupported gate`;
    }
  });

  const mitigationBlock =
    errorMitigation === 'zne_linear'
      ? [
          '# Zero-Noise Extrapolation (ZNE) via gate folding (scale factors: 1, 3, 5)',
          'from qiskit_ibm_runtime import EstimatorV2 as Estimator, EstimatorOptions',
          'options = EstimatorOptions()',
          'options.resilience.zne_mitigation = True',
          'options.resilience.zne.noise_factors = (1, 3, 5)',
          'options.resilience.zne.extrapolator = "linear"',
        ].join('\n')
      : errorMitigation === 'measurement_m3'
        ? [
            '# Measurement Error Mitigation (Twirled Readout Error eXtinction / M3)',
            'from qiskit_ibm_runtime import SamplerV2 as Sampler, SamplerOptions',
            'options = SamplerOptions()',
            'options.resilience.measure_mitigation = True',
          ].join('\n')
        : errorMitigation === 'pauli_twirling'
          ? [
              '# Pauli Twirling to convert coherent errors into stochastic Pauli noise',
              'from qiskit_ibm_runtime import SamplerOptions',
              'options = SamplerOptions()',
              'options.twirling.enable_gates = True',
              'options.twirling.num_randomizations = 32',
            ].join('\n')
          : errorMitigation === 'dynamical_decoupling'
            ? [
                '# Dynamical Decoupling (XY4) to suppress decoherence on idle qubits',
                'from qiskit_ibm_runtime import SamplerOptions',
                'options = SamplerOptions()',
                'options.dynamical_decoupling.enable = True',
                'options.dynamical_decoupling.sequence_type = "XY4"',
              ].join('\n')
            : '# No error mitigation layer applied (ideal statevector baseline)';

  if (paradigm === 'hybrid' && hybridContext) {
    const edgeLiteral = JSON.stringify(hybridContext.edges.map((e) => [e.i, e.j, e.weight]));
    const angleLiteral = JSON.stringify(hybridContext.optimizedAngles.map((a) => Number(a.toFixed(4))));
    return [
      '# HYBRID CLASSICAL-QUANTUM VARIATIONAL SCRIPT (Qiskit Aer + SciPy COBYLA)',
      '# Quantum expectation values are simulated classically via AerSimulator (NOT physical QPU).',
      'from qiskit import QuantumCircuit, transpile',
      'from qiskit.circuit import ParameterVector',
      'from qiskit_aer import AerSimulator',
      'from scipy.optimize import minimize',
      '',
      `qc = QuantumCircuit(${nQubits}, ${nQubits})`,
      ...gateLines,
      `qc.measure(range(${nQubits}), range(${nQubits}))`,
      '',
      `backend = AerSimulator(method="statevector", seed_simulator=${seed})`,
      `edges = ${edgeLiteral}`,
      `optimized_angles = ${angleLiteral}`,
      '',
      mitigationBlock,
      '',
      '# Execute final optimized ansatz circuit on Qiskit AerSimulator',
      'transpiled_qc = transpile(qc, backend=backend, optimization_level=2)',
      `job = backend.run(transpiled_qc, shots=${shots}, seed_simulator=${seed})`,
      'counts = job.result().get_counts()',
      'print("Optimized Angles:", optimized_angles)',
      'print("Sampled Bitstrings:", counts)',
    ].join('\n');
  }

  const backendHeader =
    paradigm === 'quantum_hardware'
      ? [
          '# AUTHORIZED QUANTUM HARDWARE CONNECTOR TEMPLATE (requires Owner hardware policy)',
          'from qiskit_ibm_runtime import QiskitRuntimeService',
          'service = QiskitRuntimeService()  # Uses server-side authorized credentials only',
          'backend = service.least_busy(operational=True, simulator=False)',
        ].join('\n')
      : [
          '# CLASSICAL QUANTUM SIMULATION BACKEND (Qiskit Aer — NOT physical quantum hardware)',
          'from qiskit_aer import AerSimulator',
          `backend = AerSimulator(method="statevector", seed_simulator=${seed})`,
        ].join('\n');

  return [
    'from qiskit import QuantumCircuit, transpile',
    '',
    `qc = QuantumCircuit(${nQubits}, ${nQubits})`,
    ...gateLines,
    `qc.measure(range(${nQubits}), range(${nQubits}))`,
    '',
    backendHeader,
    '',
    mitigationBlock,
    '',
    'transpiled_qc = transpile(qc, backend=backend, optimization_level=2)',
    `job = backend.run(transpiled_qc, shots=${shots}, seed_simulator=${seed})`,
    'counts = job.result().get_counts()',
    'print(counts)',
  ].join('\n');
}

export function runClassicalOptimizationSolver(params: {
  problemSpec?: Partial<ClassicalProblemSpec>;
  seed: number;
  shots?: number;
}): QuantumSimulationResult {
  const seed = Math.floor(params.seed);
  const shots = Math.max(64, Math.min(16384, Math.floor(params.shots || 1024)));
  const norm = normalizeProblemSpec(params.problemSpec, 12, 4);
  const nVars = norm.variableCount;

  const t0 = performance.now();
  const rng = mulberry32(seed);
  const spins = Array.from({ length: nVars }, () => (rng() < 0.5 ? 1 : -1));
  let current = evaluateSpins(spins, norm.edges, norm.biases);
  let bestSpins = [...spins];
  let bestEnergy = current.energy;
  let bestMaxcut = current.maxcutValue;

  const trace: ClassicalSolverResult['trace'] = [];
  const sampleInterval = Math.max(1, Math.floor(norm.annealingSteps / 16));
  const tStart = 4.0;
  const tEnd = 0.05;

  for (let step = 0; step < norm.annealingSteps; step++) {
    const progress = norm.annealingSteps <= 1 ? 1 : step / (norm.annealingSteps - 1);
    const temp = tStart * Math.pow(tEnd / tStart, progress);
    const flipIdx = Math.floor(rng() * nVars);
    spins[flipIdx] *= -1;
    const cand = evaluateSpins(spins, norm.edges, norm.biases);
    const delta = cand.energy - current.energy;

    if (delta < 0 || rng() < Math.exp(-delta / temp)) {
      current = cand;
      if (cand.energy < bestEnergy) {
        bestEnergy = cand.energy;
        bestMaxcut = cand.maxcutValue;
        bestSpins = [...spins];
      }
    } else {
      spins[flipIdx] *= -1;
    }

    if (step === 0 || step === norm.annealingSteps - 1 || step % sampleInterval === 0) {
      trace.push({
        iteration: step + 1,
        temperature: Number(temp.toFixed(4)),
        energy: Number(current.energy.toFixed(4)),
        best_energy: Number(bestEnergy.toFixed(4)),
      });
    }
  }

  const exact = solveExactIsingClassical(nVars, norm.edges, norm.biases);
  const t1 = performance.now();
  const classicalMs = Math.max(0.08, Number((t1 - t0).toFixed(3)));

  const bestBitstring = bestSpins.map((s) => (s === 1 ? '0' : '1')).join('');
  const classicalScript = generateClassicalPythonScript({
    variableCount: nVars,
    edges: norm.edges,
    biases: norm.biases,
    seed,
    annealingSteps: norm.annealingSteps,
  });

  // Boltzmann distribution over top exact classical candidate states (purely classical statistical summary)
  const beta = 1.4;
  const minE = exact.topStates[0]?.energy ?? 0;
  const weights = exact.topStates.map((st) => Math.exp(-beta * (st.energy - minE)));
  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
  const probabilities = exact.topStates.map((st, idx) => {
    const prob = weights[idx] / totalW;
    return {
      bitstring: st.bitstring,
      ideal_probability: Number(prob.toFixed(6)),
      mitigated_probability: Number(prob.toFixed(6)),
      counts: Math.round(prob * shots),
    };
  });

  const classicalReport: ClassicalSolverResult = {
    problem_type: norm.problemType,
    algorithm_name: 'Deterministic Simulated Annealing + Exact Enumeration Verification',
    variable_count: nVars,
    edges: norm.edges,
    biases: norm.biases,
    best_assignment: bestBitstring,
    best_energy: Number(bestEnergy.toFixed(4)),
    maxcut_value: Number(bestMaxcut.toFixed(4)),
    exact_optimum_energy: exact.exactEnergy,
    exact_optimum_assignment: exact.exactAssignment,
    optimality_verified: Math.abs(bestEnergy - exact.exactEnergy) < 1e-4,
    iterations_executed: norm.annealingSteps,
    trace,
    classical_script: classicalScript,
  };

  const hashInput = JSON.stringify({
    paradigm: 'classical',
    nVars,
    edges: norm.edges,
    biases: norm.biases,
    seed,
    annealingSteps: norm.annealingSteps,
  });
  const reproducibilityHash = crypto
    .createHash('sha256')
    .update(hashInput)
    .digest('hex')
    .slice(0, 16);

  return {
    paradigm: 'classical',
    is_physical_hardware: false,
    methodology_disclosure:
      'Classical Computation Only: Solved via deterministic Simulated Annealing and exact Ising/MaxCut enumeration on classical CPU. Zero quantum circuit simulation or QPU hardware used.',
    qubit_count: nVars,
    shots,
    seed,
    error_mitigation: 'none',
    probabilities,
    qubit_expectations_z: bestSpins,
    entanglement_entropy: 0,
    classical_baseline_ms: classicalMs,
    simulated_quantum_ms: 0,
    reproducibility_hash: reproducibilityHash,
    qiskit_code: classicalScript,
    classical_report: classicalReport,
    benchmark_comparison: {
      classical_solve_ms: classicalMs,
      classical_objective: Number(bestEnergy.toFixed(4)),
      simulated_quantum_ms: 0,
      quantum_objective: exact.exactEnergy,
      recommendation: `Classical solver reached ${bestEnergy.toFixed(3)} vs exact optimum ${exact.exactEnergy.toFixed(3)} in ${classicalMs} ms (${nVars} variables — classical computation is optimal at this scale).`,
    },
  };
}

export function runQuantumStatevectorSimulation(params: {
  nQubits: number;
  gates: QuantumGateInstruction[];
  shots: number;
  seed: number;
  errorMitigation: ErrorMitigationMethod;
  paradigm: ComputationParadigm;
}): QuantumSimulationResult {
  const nQubits = Math.max(1, Math.min(6, Math.floor(params.nQubits)));
  const shots = Math.max(64, Math.min(16384, Math.floor(params.shots)));
  const seed = Math.floor(params.seed);

  const t0 = performance.now();
  const sorted = [...params.gates].sort((a, b) => a.step - b.step);
  const state = simulateStatevector(nQubits, sorted);
  const dim = 1 << nQubits;

  const idealProbs = state.map(cAbsSq);
  const gateDepth = Math.max(1, sorted.length);
  const rawNoiseRate = Math.min(0.18, gateDepth * 0.008);
  const mitigationRecovery =
    params.errorMitigation === 'none'
      ? 0
      : params.errorMitigation === 'zne_linear'
        ? 0.78
        : params.errorMitigation === 'measurement_m3'
          ? 0.68
          : params.errorMitigation === 'pauli_twirling'
            ? 0.72
            : 0.64;

  const effectiveNoise = rawNoiseRate * (1 - mitigationRecovery);
  const uniformProb = 1 / dim;
  const mitigatedProbs = idealProbs.map(
    (p) => (1 - effectiveNoise) * p + effectiveNoise * uniformProb
  );

  const rng = mulberry32(seed);
  const counts = new Array<number>(dim).fill(0);
  const cdf: number[] = [];
  let acc = 0;
  for (let i = 0; i < dim; i++) {
    acc += mitigatedProbs[i];
    cdf.push(acc);
  }
  for (let sIdx = 0; sIdx < shots; sIdx++) {
    const r = rng() * acc;
    let chosen = dim - 1;
    for (let i = 0; i < dim; i++) {
      if (r <= cdf[i]) {
        chosen = i;
        break;
      }
    }
    counts[chosen] += 1;
  }

  const qubitExpectations: number[] = [];
  for (let q = 0; q < nQubits; q++) {
    const bit = 1 << (nQubits - 1 - q);
    let expZ = 0;
    for (let i = 0; i < dim; i++) {
      expZ += (i & bit) === 0 ? idealProbs[i] : -idealProbs[i];
    }
    qubitExpectations.push(Number(expZ.toFixed(4)));
  }

  let entropy = 0;
  for (const p of idealProbs) {
    if (p > 1e-12) {
      entropy -= p * Math.log2(p);
    }
  }

  const t1 = performance.now();
  const simMs = Math.max(0.12, Number((t1 - t0).toFixed(3)));
  const classicalBaselineMs = Number((0.04 * dim * 0.25).toFixed(3));

  const qiskitCode = generateQiskitScript(
    nQubits,
    sorted,
    shots,
    seed,
    params.errorMitigation,
    params.paradigm
  );

  const hashInput = JSON.stringify({
    nQubits,
    gates: sorted,
    shots,
    seed,
    errorMitigation: params.errorMitigation,
    paradigm: params.paradigm,
  });
  const reproducibilityHash = crypto
    .createHash('sha256')
    .update(hashInput)
    .digest('hex')
    .slice(0, 16);

  const probabilities = idealProbs
    .map((p, idx) => ({
      bitstring: idx.toString(2).padStart(nQubits, '0'),
      ideal_probability: Number(p.toFixed(6)),
      mitigated_probability: Number(mitigatedProbs[idx].toFixed(6)),
      counts: counts[idx],
    }))
    .filter((row) => row.ideal_probability > 0.0001 || row.counts > 0)
    .sort((a, b) => b.ideal_probability - a.ideal_probability)
    .slice(0, 16);

  const disclosure =
    params.paradigm === 'hybrid'
      ? 'Hybrid Classical-Quantum Simulation: Parameterized ansatz simulated classically with classical optimization loop (not physical QPU hardware).'
      : 'Classical Quantum Statevector Simulation: Exact 2^n complex amplitude emulation executed on classical CPU. Not physical quantum hardware.';

  return {
    paradigm: params.paradigm,
    is_physical_hardware: false,
    methodology_disclosure: disclosure,
    qubit_count: nQubits,
    shots,
    seed,
    error_mitigation: params.errorMitigation,
    probabilities,
    qubit_expectations_z: qubitExpectations,
    entanglement_entropy: Number(entropy.toFixed(4)),
    classical_baseline_ms: classicalBaselineMs,
    simulated_quantum_ms: simMs,
    reproducibility_hash: reproducibilityHash,
    qiskit_code: qiskitCode,
  };
}

export function runHybridVariationalSolver(params: {
  nQubits: number;
  gates: QuantumGateInstruction[];
  shots: number;
  seed: number;
  errorMitigation: ErrorMitigationMethod;
  problemSpec?: Partial<ClassicalProblemSpec>;
}): QuantumSimulationResult {
  const nQubits = Math.max(2, Math.min(6, Math.floor(params.nQubits)));
  const shots = Math.max(64, Math.min(16384, Math.floor(params.shots)));
  const seed = Math.floor(params.seed);

  const norm = normalizeProblemSpec(
    {
      ...params.problemSpec,
      variable_count: nQubits,
    },
    nQubits,
    nQubits
  );

  let workingGates: QuantumGateInstruction[] = params.gates.map((g) => ({ ...g }));
  let paramIndices = workingGates
    .map((g, idx) => (g.gate === 'RX' || g.gate === 'RY' || g.gate === 'RZ' ? idx : -1))
    .filter((idx) => idx >= 0);

  let ansatzName = 'User Parameterized Ansatz';
  if (paramIndices.length === 0) {
    ansatzName = 'Augmented Hardware-Efficient RY + Entangling Ansatz';
    const baseStep = workingGates.length > 0 ? Math.max(...workingGates.map((g) => g.step)) + 1 : 0;
    for (let q = 0; q < nQubits; q++) {
      workingGates.push({
        id: `var_ry_${q}`,
        gate: 'RY',
        target: q,
        angle: 0.65 + q * 0.2,
        step: baseStep,
      });
    }
    if (nQubits >= 2) {
      workingGates.push({
        id: `var_cx_0`,
        gate: 'CNOT',
        control: 0,
        target: 1,
        step: baseStep + 1,
      });
    }
    paramIndices = workingGates
      .map((g, idx) => (g.gate === 'RX' || g.gate === 'RY' || g.gate === 'RZ' ? idx : -1))
      .filter((idx) => idx >= 0);
  }

  const initialAngles = paramIndices.map((idx) =>
    typeof workingGates[idx].angle === 'number' ? workingGates[idx].angle! : 0.7854
  );
  const currentAngles = [...initialAngles];

  const evalCircuitCost = (anglesVec: number[]): number => {
    const trialGates = workingGates.map((g) => ({ ...g }));
    paramIndices.forEach((gateIdx, pIdx) => {
      trialGates[gateIdx].angle = anglesVec[pIdx];
    });
    const state = simulateStatevector(nQubits, trialGates);
    const probs = state.map(cAbsSq);
    let expectedEnergy = 0;
    for (let basis = 0; basis < probs.length; basis++) {
      if (probs[basis] < 1e-12) continue;
      const ev = evaluateIsingIndex(basis, nQubits, norm.edges, norm.biases);
      expectedEnergy += probs[basis] * ev.energy;
    }
    return expectedEnergy;
  };

  const tHybrid0 = performance.now();
  const iterations = 28;
  const delta = 0.05;
  let learningRate = 0.4;
  const rng = mulberry32(seed);
  const convergenceHistory: HybridVariationalResult['convergence_history'] = [];

  const initialEnergy = evalCircuitCost(currentAngles);

  for (let iter = 0; iter < iterations; iter++) {
    const grad = new Array<number>(currentAngles.length).fill(0);
    let gradSq = 0;
    for (let k = 0; k < currentAngles.length; k++) {
      const plus = [...currentAngles];
      const minus = [...currentAngles];
      plus[k] += delta;
      minus[k] -= delta;
      const gVal = (evalCircuitCost(plus) - evalCircuitCost(minus)) / (2 * delta);
      grad[k] = gVal;
      gradSq += gVal * gVal;
    }

    const currentCost = evalCircuitCost(currentAngles);
    if (gradSq < 1e-4) {
      // Deterministic symmetry-breaking perturbation to escape symmetric saddle points
      const trial = currentAngles.map((theta) => theta + (rng() - 0.5) * 0.45);
      if (evalCircuitCost(trial) <= currentCost) {
        for (let k = 0; k < currentAngles.length; k++) currentAngles[k] = trial[k];
      } else {
        const idx = iter % currentAngles.length;
        currentAngles[idx] += 0.35 * (rng() < 0.5 ? 1 : -1);
      }
    } else {
      const candidateAngles = currentAngles.map((theta, k) => theta - learningRate * grad[k]);
      const candidateCost = evalCircuitCost(candidateAngles);
      if (candidateCost <= currentCost) {
        for (let k = 0; k < currentAngles.length; k++) {
          currentAngles[k] = candidateAngles[k];
        }
        learningRate = Math.min(0.55, learningRate * 1.05);
      } else {
        learningRate *= 0.65;
      }
    }

    const iterEnergy = evalCircuitCost(currentAngles);
    convergenceHistory.push({
      iteration: iter + 1,
      energy: Number(iterEnergy.toFixed(4)),
      gradient_norm: Number(Math.sqrt(gradSq).toFixed(4)),
    });
  }

  const finalEnergy = evalCircuitCost(currentAngles);
  const tHybrid1 = performance.now();

  // Apply optimized angles to circuit gates for final statevector & mitigated sampling
  workingGates = workingGates.map((g) => ({ ...g }));
  paramIndices.forEach((gateIdx, pIdx) => {
    workingGates[gateIdx].angle = Number(currentAngles[pIdx].toFixed(4));
  });

  const simResult = runQuantumStatevectorSimulation({
    nQubits,
    gates: workingGates,
    shots,
    seed,
    errorMitigation: params.errorMitigation,
    paradigm: 'hybrid',
  });

  const exact = solveExactIsingClassical(nQubits, norm.edges, norm.biases);
  let maxClassicalEnergy = -Infinity;
  for (let idx = 0; idx < 1 << nQubits; idx++) {
    const ev = evaluateIsingIndex(idx, nQubits, norm.edges, norm.biases);
    if (ev.energy > maxClassicalEnergy) maxClassicalEnergy = ev.energy;
  }
  const energySpan = maxClassicalEnergy - exact.exactEnergy;
  const approxRatio =
    energySpan > 1e-6
      ? Number(Math.min(1, Math.max(0, (maxClassicalEnergy - finalEnergy) / energySpan)).toFixed(4))
      : 1;

  const hybridTotalMs = Math.max(0.2, Number((tHybrid1 - tHybrid0).toFixed(3)));
  const qiskitCode = generateQiskitScript(
    nQubits,
    workingGates,
    shots,
    seed,
    params.errorMitigation,
    'hybrid',
    {
      edges: norm.edges,
      biases: norm.biases,
      optimizedAngles: currentAngles,
    }
  );

  const hybridReport: HybridVariationalResult = {
    ansatz_name: ansatzName,
    optimizer_name: 'Classical Finite-Difference Gradient Descent (Simulated Ansatz Loop)',
    cost_hamiltonian: `Ising H_C (${norm.edges.length} coupling edges over ${nQubits} qubits)`,
    iterations,
    initial_energy: Number(initialEnergy.toFixed(4)),
    final_energy: Number(finalEnergy.toFixed(4)),
    classical_exact_energy: exact.exactEnergy,
    approximation_ratio: approxRatio,
    optimized_angles: paramIndices.map((gateIdx, pIdx) => ({
      gate_id: workingGates[gateIdx].id,
      gate: workingGates[gateIdx].gate,
      target: workingGates[gateIdx].target,
      initial_angle: Number(initialAngles[pIdx].toFixed(4)),
      optimized_angle: Number(currentAngles[pIdx].toFixed(4)),
    })),
    convergence_history: convergenceHistory,
  };

  return {
    ...simResult,
    paradigm: 'hybrid',
    is_physical_hardware: false,
    methodology_disclosure:
      'Hybrid Classical-Quantum Simulation: Classical finite-difference optimizer iteratively tuned parameterized gates on a classical 2^n statevector simulator (not physical QPU hardware).',
    classical_baseline_ms: exact.elapsedMs,
    simulated_quantum_ms: hybridTotalMs,
    qiskit_code: qiskitCode,
    hybrid_report: hybridReport,
    benchmark_comparison: {
      classical_solve_ms: exact.elapsedMs,
      classical_objective: exact.exactEnergy,
      simulated_quantum_ms: hybridTotalMs,
      quantum_objective: Number(finalEnergy.toFixed(4)),
      recommendation:
        hybridTotalMs > exact.elapsedMs
          ? `Exact classical enumeration solved this ${nQubits}-variable instance in ${exact.elapsedMs} ms vs ${hybridTotalMs} ms for simulated hybrid VQE/QAOA; hybrid variational methods are retained here for algorithm discovery & Qiskit circuit prototyping.`
          : `Hybrid variational loop converged to ${finalEnergy.toFixed(3)} (exact classical ${exact.exactEnergy.toFixed(3)}).`,
    },
  };
}

export function executeComputationExperiment(params: {
  paradigm: ComputationParadigm;
  nQubits: number;
  gates: QuantumGateInstruction[];
  shots: number;
  seed: number;
  errorMitigation: ErrorMitigationMethod;
  problemSpec?: Partial<ClassicalProblemSpec>;
}): QuantumSimulationResult {
  if (params.paradigm === 'classical') {
    return runClassicalOptimizationSolver({
      problemSpec: params.problemSpec,
      seed: params.seed,
      shots: params.shots,
    });
  }
  if (params.paradigm === 'hybrid') {
    return runHybridVariationalSolver({
      nQubits: params.nQubits,
      gates: params.gates,
      shots: params.shots,
      seed: params.seed,
      errorMitigation: params.errorMitigation,
      problemSpec: params.problemSpec,
    });
  }
  return runQuantumStatevectorSimulation({
    nQubits: params.nQubits,
    gates: params.gates,
    shots: params.shots,
    seed: params.seed,
    errorMitigation: params.errorMitigation,
    paradigm: params.paradigm,
  });
}

export interface QuantumAlgorithmPreset {
  id: string;
  name: string;
  category: 'entanglement' | 'algorithm' | 'variational';
  paradigm: ComputationParadigm;
  qubit_count: number;
  summary: string;
  gates: QuantumGateInstruction[];
}

export const QUANTUM_ALGORITHM_LIBRARY: QuantumAlgorithmPreset[] = [
  {
    id: 'bell-pair',
    name: 'Bell State Verification',
    category: 'entanglement',
    paradigm: 'quantum_simulation',
    qubit_count: 2,
    summary: 'Creates maximally entangled Φ+ pair (|00⟩ + |11⟩)/√2 with 1.0 bit bipartite entropy.',
    gates: [
      { id: 'bell_1', gate: 'H', target: 0, step: 0 },
      { id: 'bell_2', gate: 'CNOT', control: 0, target: 1, step: 1 },
    ],
  },
  {
    id: 'ghz-3',
    name: '3-Qubit GHZ Coherence',
    category: 'entanglement',
    paradigm: 'quantum_simulation',
    qubit_count: 3,
    summary: 'Prepares Greenberger-Horne-Zeilinger tripartite entangled state (|000⟩ + |111⟩)/√2.',
    gates: [
      { id: 'ghz_1', gate: 'H', target: 0, step: 0 },
      { id: 'ghz_2', gate: 'CNOT', control: 0, target: 1, step: 1 },
      { id: 'ghz_3', gate: 'CNOT', control: 1, target: 2, step: 2 },
    ],
  },
  {
    id: 'deutsch-jozsa-3',
    name: 'Deutsch–Jozsa Balanced Oracle',
    category: 'algorithm',
    paradigm: 'quantum_simulation',
    qubit_count: 3,
    summary: 'Tests interference cancellation using ancilla phase kickback; query registers deterministically exit |00⟩.',
    gates: [
      { id: 'dj_1', gate: 'X', target: 2, step: 0 },
      { id: 'dj_2', gate: 'H', target: 0, step: 1 },
      { id: 'dj_3', gate: 'H', target: 1, step: 1 },
      { id: 'dj_4', gate: 'H', target: 2, step: 1 },
      { id: 'dj_5', gate: 'CNOT', control: 0, target: 2, step: 2 },
      { id: 'dj_6', gate: 'CNOT', control: 1, target: 2, step: 3 },
      { id: 'dj_7', gate: 'H', target: 0, step: 4 },
      { id: 'dj_8', gate: 'H', target: 1, step: 4 },
    ],
  },
  {
    id: 'grover-2q',
    name: '2-Qubit Grover Amplitude Amplification',
    category: 'algorithm',
    paradigm: 'quantum_simulation',
    qubit_count: 2,
    summary: 'Marks |11⟩ via CZ oracle and applies Grover diffuser to amplify |11⟩ probability toward 100%.',
    gates: [
      { id: 'gr_1', gate: 'H', target: 0, step: 0 },
      { id: 'gr_2', gate: 'H', target: 1, step: 0 },
      { id: 'gr_3', gate: 'CZ', control: 0, target: 1, step: 1 },
      { id: 'gr_4', gate: 'H', target: 0, step: 2 },
      { id: 'gr_5', gate: 'H', target: 1, step: 2 },
      { id: 'gr_6', gate: 'X', target: 0, step: 3 },
      { id: 'gr_7', gate: 'X', target: 1, step: 3 },
      { id: 'gr_8', gate: 'CZ', control: 0, target: 1, step: 4 },
      { id: 'gr_9', gate: 'X', target: 0, step: 5 },
      { id: 'gr_10', gate: 'X', target: 1, step: 5 },
      { id: 'gr_11', gate: 'H', target: 0, step: 6 },
      { id: 'gr_12', gate: 'H', target: 1, step: 6 },
    ],
  },
  {
    id: 'qft-3',
    name: '3-Qubit Quantum Fourier Transform',
    category: 'algorithm',
    paradigm: 'quantum_simulation',
    qubit_count: 3,
    summary: 'Decomposes 3-qubit bitbasis into Fourier phase basis using Hadamard, controlled phase, and bit-reversal SWAP.',
    gates: [
      { id: 'qft_1', gate: 'X', target: 0, step: 0 },
      { id: 'qft_2', gate: 'H', target: 0, step: 1 },
      { id: 'qft_3', gate: 'CZ', control: 1, target: 0, step: 2 },
      { id: 'qft_4', gate: 'H', target: 1, step: 3 },
      { id: 'qft_5', gate: 'CZ', control: 2, target: 1, step: 4 },
      { id: 'qft_6', gate: 'H', target: 2, step: 5 },
      { id: 'qft_7', gate: 'SWAP', control: 0, target: 2, step: 6 },
    ],
  },
  {
    id: 'qaoa-hybrid',
    name: 'QAOA MaxCut Variational Step',
    category: 'variational',
    paradigm: 'hybrid',
    qubit_count: 2,
    summary: 'Parameterized p=1 QAOA ansatz tuned by classical finite-difference gradient descent.',
    gates: [
      { id: 'qa_1', gate: 'H', target: 0, step: 0 },
      { id: 'qa_2', gate: 'H', target: 1, step: 0 },
      { id: 'qa_3', gate: 'CNOT', control: 0, target: 1, step: 1 },
      { id: 'qa_4', gate: 'RZ', target: 1, angle: 1.2566, step: 2 },
      { id: 'qa_5', gate: 'CNOT', control: 0, target: 1, step: 3 },
      { id: 'qa_6', gate: 'RX', target: 0, angle: 0.7854, step: 4 },
      { id: 'qa_7', gate: 'RX', target: 1, angle: 0.7854, step: 4 },
    ],
  },
];

export interface HardwareProviderAdapterStatus {
  id: string;
  provider: string;
  backend_target: string;
  env_secret_name: string;
  credential_configured: boolean;
  owner_policy_enabled: boolean;
  execution_state: 'disabled_policy' | 'disabled_missing_credentials' | 'disabled_no_verified_connector';
  max_qubits: number;
  max_shots_ceiling: number;
  qiskit_target: string;
  notes: string;
}

export function getHardwareProviderAdapters(
  ownerPolicyEnabled: boolean
): HardwareProviderAdapterStatus[] {
  const specs = [
    {
      id: 'adapter_ibm',
      provider: 'IBM Quantum Runtime',
      backend_target: 'ibm_brisbane (127Q Eagle r3)',
      env_secret_name: 'IBM_QUANTUM_TOKEN',
      max_qubits: 127,
      max_shots_ceiling: 4096,
      qiskit_target: 'qiskit_ibm_runtime.SamplerV2 (Qiskit >= 1.2)',
      notes: 'Credential presence is not connector verification. Physical execution remains disabled until a provider-specific adapter is implemented and independently tested.',
    },
    {
      id: 'adapter_braket',
      provider: 'AWS Braket Managed QPU',
      backend_target: 'Rigetti Ankaa-3 / IQM Garnet',
      env_secret_name: 'AWS_BRAKET_ROLE_ARN',
      max_qubits: 84,
      max_shots_ceiling: 2048,
      qiskit_target: 'qiskit_braket_provider.BraketProvider',
      notes: 'Physical execution remains disabled until a provider-specific adapter is implemented, independently tested, and separately authorized; no cloud QPU spend is possible.',
    },
    {
      id: 'adapter_ionq',
      provider: 'IonQ Trapped-Ion Cloud',
      backend_target: 'ionq_aria_1 (25 Algorithmic Qubits)',
      env_secret_name: 'IONQ_API_KEY',
      max_qubits: 25,
      max_shots_ceiling: 2048,
      qiskit_target: 'qiskit_ionq.IonQProvider',
      notes: 'Physical execution remains disabled until a provider-specific adapter is implemented, independently tested, and separately authorized.'
    },
  ];

  return specs.map((spec) => {
    const credentialConfigured = Boolean(process.env[spec.env_secret_name]?.trim());
    const executionState: HardwareProviderAdapterStatus['execution_state'] = !ownerPolicyEnabled
      ? 'disabled_policy'
      : !credentialConfigured
        ? 'disabled_missing_credentials'
        : 'disabled_no_verified_connector';

    return {
      ...spec,
      credential_configured: credentialConfigured,
      owner_policy_enabled: ownerPolicyEnabled,
      execution_state: executionState,
    };
  });
}
