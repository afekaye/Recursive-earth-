import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Gamepad2,
  Lock,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trophy,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useDurableDraft } from '../../lib/useDurableDraft';
import type {
  EcosystemUser,
  GameSectorModule,
  GameSessionRecord,
  PrimaryEcosystemId,
} from '../../types/recursiveEarth';

interface GameSectorViewProps {
  user: EcosystemUser;
  modules: GameSectorModule[];
  sessions: GameSessionRecord[];
  ecosystemFace?: PrimaryEcosystemId;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

const INITIAL_GRID = [1, 0, 1, 0, 1, 1, 0, 0, 1]; // 3x3 Lattice Equilibrium Board (all 1s = stabilized)

export const GameSectorView: React.FC<GameSectorViewProps> = ({
  user,
  modules,
  sessions,
  ecosystemFace = 'positive',
  onRefresh,
  onDirtyChange,
}) => {
  const durable = useDurableDraft(`re:draft:${user.id}:game-sector:${ecosystemFace}`, {
    selectedId: modules[0]?.id || '', showCreator: false, name: '',
    genre: 'quantum_puzzle' as GameSectorModule['genre'], description: '',
    playingModuleId: modules[0]?.id || null, grid: INITIAL_GRID, turns: 0, score: 120,
  });
  const { selectedId, showCreator, name, genre, description, playingModuleId, grid, turns, score } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setSelectedId = (selectedId: string) => patchDraft({ selectedId });
  const setShowCreator = (next: boolean | ((current: boolean) => boolean)) => patchDraft({ showCreator: typeof next === 'function' ? next(showCreator) : next });
  const setName = (name: string) => patchDraft({ name });
  const setGenre = (genre: GameSectorModule['genre']) => patchDraft({ genre });
  const setDescription = (description: string) => patchDraft({ description });
  const setPlayingModuleId = (playingModuleId: string | null) => patchDraft({ playingModuleId });
  const setGrid = (next: number[] | ((current: number[]) => number[])) => durable.setValue((prev) => ({ ...prev, grid: typeof next === 'function' ? next(prev.grid) : next }));
  const setTurns = (next: number | ((current: number) => number)) => durable.setValue((prev) => ({ ...prev, turns: typeof next === 'function' ? next(prev.turns) : next }));
  const setScore = (next: number | ((current: number) => number)) => durable.setValue((prev) => ({ ...prev, score: typeof next === 'function' ? next(prev.score) : next }));
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useEffect(() => { onDirtyChange?.(durable.status === 'saving' || durable.status === 'error'); }, [durable.status, onDirtyChange]);

  const selected =
    modules.find((m) => m.id === selectedId) ||
    modules.find((m) => m.id === playingModuleId) ||
    modules[0] ||
    null;

  const isStabilized = grid.every((cell) => cell === 1);
  const activeCount = grid.filter((c) => c === 1).length;

  const handleToggleCell = (index: number) => {
    const targetMod = modules.find((m) => m.id === playingModuleId) || selected;
    if (!targetMod || targetMod.status !== 'active') return;

    setGrid((prev) => {
      const next = [...prev];
      const flip = (idx: number) => {
        if (idx >= 0 && idx < 9) next[idx] = next[idx] === 1 ? 0 : 1;
      };
      flip(index);
      if (index % 3 !== 0) flip(index - 1);
      if (index % 3 !== 2) flip(index + 1);
      if (index >= 3) flip(index - 3);
      if (index < 6) flip(index + 3);
      return next;
    });
    setTurns((t) => t + 1);
    setScore((s) => Math.max(20, s + 15 - turns * 2));
  };

  const handleResetBoard = () => {
    setGrid(INITIAL_GRID);
    setTurns(0);
    setScore(120);
    setStatusMsg(null);
  };

  const handleRecordRun = async (outcome: GameSessionRecord['outcome']) => {
    const targetMod = modules.find((m) => m.id === playingModuleId) || selected;
    if (!targetMod) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const bonus = outcome === 'verified_win' || isStabilized ? 250 : 0;
      const finalScore = Math.max(10, score + bonus + activeCount * 20);
      const res = await apiRequest<{ session: GameSessionRecord; module: GameSectorModule }>(
        `/api/game/modules/${targetMod.id}/play`,
        {
          method: 'POST',
          body: {
            score: finalScore,
            turns_completed: Math.max(1, turns),
            outcome: isStabilized ? 'verified_win' : outcome,
          },
        }
      );
      setStatusMsg(
        `Recorded ${res.session.outcome} for "${res.module.name}" (Score ${res.session.score} pts, ${res.session.turns_completed} turns).`
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to record game session.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateModule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ module: GameSectorModule }>('/api/game/modules', {
        method: 'POST',
        body: {
          name,
          genre,
          description,
          ecosystem_face: ecosystemFace,
        },
      });
      setName('');
      setDescription('');
      setShowCreator(false);
      setSelectedId(res.module.id);
      setPlayingModuleId(res.module.id);
      setStatusMsg(`Registered contained GAME-SECTOR module "${res.module.name}".`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to register game module.');
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerGovernance = async (
    mod: GameSectorModule,
    patch: { status?: GameSectorModule['status']; access_policy?: GameSectorModule['access_policy'] }
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/game/modules/${mod.id}`, {
        method: 'PATCH',
        body: patch,
      });
      setStatusMsg(`Updated GAME-SECTOR governance for "${mod.name}".`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Governance update failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-[#0D111A] border border-emerald-500/30 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-emerald-400">
            <Gamepad2 className="w-4 h-4" />
            <span>GAME-SECTOR · Contained Ecosystem Arena &amp; Simulation Runtime</span>
          </div>
          <h1 className="font-display text-xl font-bold text-slate-50">
            Interactive Game &amp; Strategy Modules ({modules.length})
          </h1>
          <p className="text-xs text-slate-400 max-w-2xl">
            Every game and interactive simulation executes strictly inside Recursive Earth containment—no external
            trackers, no unauthorized outbound sockets, and complete Owner lifecycle visibility.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreator((v) => !v)}
          className="px-3.5 py-2 text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-lg flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{showCreator ? 'Close Builder' : 'New Contained Game'}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {showCreator && (
        <form
          onSubmit={handleCreateModule}
          className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-4 text-xs"
        >
          <p className="font-semibold text-slate-200">Register Contained GAME-SECTOR Module</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Module Title</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Lattice Equilibrium Challenge"
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Genre</label>
              <select
                value={genre}
                onChange={(e) => setGenre(e.target.value as GameSectorModule['genre'])}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                <option value="quantum_puzzle">Quantum Puzzle</option>
                <option value="ecosystem_sim">Ecosystem Simulation</option>
                <option value="strategy_governance">Strategy &amp; Governance</option>
                <option value="sandbox_challenge">Sandbox Challenge</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Objective / Description</label>
              <input
                type="text"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Gameplay rules and balance mechanics"
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold rounded-lg disabled:opacity-50"
            >
              Register Module
            </button>
          </div>
        </form>
      )}

      {/* Split Directory + Live Playable Arena */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start text-xs">
        {/* Left: Module List & Scores */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-[#0D111A] border border-slate-800 rounded-xl divide-y divide-slate-800/80">
            <div className="px-4 py-3 font-semibold text-slate-200 flex items-center justify-between">
              <span>Registered Game Modules</span>
              <span className="font-mono text-emerald-400">Contained</span>
            </div>
            {modules.map((mod) => {
              const active = selected?.id === mod.id;
              return (
                <div
                  key={mod.id}
                  onClick={() => {
                    setSelectedId(mod.id);
                    setPlayingModuleId(mod.id);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setSelectedId(mod.id);
                      setPlayingModuleId(mod.id);
                    }
                  }}
                  className={`p-4 cursor-pointer transition-colors space-y-2 ${
                    active ? 'bg-slate-900/90' : 'hover:bg-slate-900/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100">{mod.name}</span>
                    <span
                      className={`font-mono ${
                        mod.status === 'active'
                          ? 'text-emerald-400'
                          : mod.status === 'paused'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      {mod.status}
                    </span>
                  </div>
                  <p className="text-slate-400 line-clamp-2">{mod.description}</p>
                  <div className="flex items-center justify-between font-mono text-[11px] text-slate-500">
                    <span>
                      {mod.genre} · v{mod.version}
                    </span>
                    <span className="text-amber-300 flex items-center gap-1">
                      <Trophy className="w-3 h-3" />
                      High {mod.high_score} ({mod.plays_count} plays)
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-4 space-y-2.5">
            <p className="font-semibold text-slate-200">
              Recent Play Sessions ({sessions.length})
            </p>
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2"
                >
                  <div>
                    <p className="font-medium text-slate-100">{s.module_name}</p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {s.player_email} · {s.turns_completed} turns
                    </p>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-emerald-300 font-bold">{s.score} pts</div>
                    <div className="text-[10px] text-slate-400">{s.outcome}</div>
                  </div>
                </div>
              ))}
              {sessions.length === 0 && (
                <p className="text-slate-500">Play the interactive simulation on the right to record a run.</p>
              )}
            </div>
          </div>
        </div>

        {/* Right: Playable Contained Simulation */}
        <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-5">
          {selected ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                <div>
                  <div className="flex items-center gap-2 font-mono text-emerald-400 mb-1">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Contained Sandbox Execution · External Network Blocked</span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-slate-50">{selected.name}</h2>
                  <p className="text-slate-400 mt-1">{selected.description}</p>
                </div>

                {user.role === 'owner' && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleOwnerGovernance(selected, {
                          status: selected.status === 'paused' ? 'active' : 'paused',
                        })
                      }
                      className="px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-amber-300 flex items-center gap-1"
                    >
                      <PauseCircle className="w-3 h-3" />
                      <span>{selected.status === 'paused' ? 'Resume' : 'Pause'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleOwnerGovernance(selected, {
                          access_policy:
                            selected.access_policy === 'owner_only'
                              ? 'authorized_loves'
                              : 'owner_only',
                        })
                      }
                      className="px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-300 flex items-center gap-1"
                    >
                      <Lock className="w-3 h-3" />
                      <span>
                        {selected.access_policy === 'owner_only' ? 'Unlock Loves' : 'Owner Only'}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Playable Lattice Equilibrium Grid */}
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-200 flex items-center gap-1.5">
                      <Zap className="w-4 h-4 text-cyan-400" />
                      <span>EchoQuest Quantum Lattice Stabilizer</span>
                    </p>
                    <p className="text-slate-400">
                      Click any node to toggle it and orthogonal neighbors. Stabilize all 9 nodes to achieve Resonance Victory.
                    </p>
                  </div>
                  <div className="font-mono text-right">
                    <div className="text-cyan-300 font-bold">Score: {score}</div>
                    <div className="text-slate-400">
                      Turns: {turns} · Active: {activeCount}/9
                    </div>
                  </div>
                </div>

                {selected.status !== 'active' ? (
                  <div className="p-6 text-center rounded-lg bg-amber-950/30 border border-amber-700/40 text-amber-200">
                    This GAME-SECTOR module is currently <strong>{selected.status}</strong> by Owner governance.
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-3 max-w-xs mx-auto py-2">
                    {grid.map((cell, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleToggleCell(idx)}
                        className={`h-20 rounded-xl border font-mono font-bold text-sm transition-all flex flex-col items-center justify-center ${
                          cell === 1
                            ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                            : 'bg-slate-900 border-slate-700 text-slate-400 hover:border-cyan-500/60'
                        }`}
                      >
                        <span>Q{idx + 1}</span>
                        <span className="text-[11px] font-normal mt-0.5">
                          {cell === 1 ? 'LOCKED |1⟩' : 'DRIFT |0⟩'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {isStabilized && (
                  <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-center font-semibold">
                    Lattice Equilibrium Achieved! Submit your verified win to record your score.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={handleResetBoard}
                    className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Grid</span>
                  </button>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy || selected.status !== 'active'}
                      onClick={() => void handleRecordRun(isStabilized ? 'verified_win' : 'completed')}
                      className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold flex items-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{isStabilized ? 'Record Verified Win' : 'Save Play Session'}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono text-slate-500 flex flex-wrap justify-between gap-2">
                <span>Lineage: {selected.lineage_path.join(' → ')}</span>
                <span>Creator: {selected.creator_name}</span>
              </div>
            </>
          ) : (
            <div className="p-8 text-center text-slate-500">
              No active GAME-SECTOR modules available for your current clearance.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
