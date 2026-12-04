import React from 'react';
import { Layers, Shield, RefreshCw, ArrowUpRight, Database, Coins } from 'lucide-react';
import type {
  AuditLogEntry,
  DescendantApp,
  EcosystemSector,
  EcosystemUser,
  OfflineMutation,
  PlatformPolicies,
  QuantumExperimentRecord,
  ReverseEngineeringCase,
} from '../types/recursiveEarth';

interface OverviewSectorsViewProps {
  user: EcosystemUser;
  policies: PlatformPolicies;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  quantumExperiments: QuantumExperimentRecord[];
  reCases: ReverseEngineeringCase[];
  auditLogs: AuditLogEntry[];
  offlineQueue: OfflineMutation[];
  isOnline: boolean;
  lastSyncedAt: string | null;
  syncing: boolean;
  personalRecoinBalance?: number;
  personalEarnedBalance?: number;
  onSyncNow: () => void;
  onNavigate: (tab: string) => void;
}

export const OverviewSectorsView: React.FC<OverviewSectorsViewProps> = ({
  user,
  policies,
  sectors,
  descendants,
  quantumExperiments,
  reCases,
  auditLogs,
  offlineQueue,
  isOnline,
  lastSyncedAt,
  syncing,
  personalRecoinBalance = 0,
  personalEarnedBalance = 0,
  onSyncNow,
  onNavigate,
}) => {
  return (
    <div className="space-y-8">
      {/* Top-Left Individual RECOIN Balance */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate('app:recoin_economy')}
          aria-label={`Your RECOIN balance: ${personalRecoinBalance.toLocaleString()} RC. Open wallet and transaction history.`}
          className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/40 text-left transition-colors"
        >
          <Coins className="w-4 h-4 text-amber-400 shrink-0" />
          <div className="font-mono leading-tight">
            <div className="text-[10px] text-amber-200/80 uppercase tracking-wide">
              Your RECOIN Balance
            </div>
            <div className="text-sm font-bold tabular-nums text-amber-300">
              {personalRecoinBalance.toLocaleString()} RC{' '}
              <span className="text-[11px] font-normal text-slate-300">
                · Earned {personalEarnedBalance.toLocaleString()} RC · Tap for Wallet &amp; History
              </span>
            </div>
          </div>
        </button>
      </div>

      {/* Architectural Overview Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-7 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mb-3">
              <span className="text-cyan-400 font-medium">Recursive Earth Ecosystem</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Release {policies.architecture_release_channel}</span>
              <span aria-hidden="true">·</span>
              <span>Role: {user.role === 'owner' ? 'Verified Original Owner' : user.role}</span>
            </div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-50 [text-wrap:balance] mb-3">
              Unified Governance, Quantum Modeling, and Descendant Lineages
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed max-w-2xl">
              Every sector, descendant application, and computational run operates inside server-enforced
              Row Level Security boundaries. Offline mutations remain isolated proposals until verified
              against live Owner policies on reconnect.
            </p>
          </div>

          <div className="mt-7 pt-5 border-t border-slate-800/80 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('descendants')}
              className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <span>Open Descendant Forge</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('quantum')}
              className="px-4 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Quantum &amp; Classical Solver
            </button>
            {user.role === 'owner' && (
              <button
                type="button"
                onClick={() => onNavigate('afekaye')}
                className="px-4 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Consult AFEKAYE
              </button>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="relative flex-1 min-h-[220px] bg-slate-950">
            <img
              src="/src/assets/images/recursive_earth_core_1795870514535.jpg"
              alt="Recursive Earth architectural core"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0D111A] via-[#0D111A]/20 to-transparent" />
          </div>
          <div className="p-5 flex items-center justify-between gap-4 border-t border-slate-800">
            <div>
              <p className="text-xs font-medium text-slate-200">Offline Sync &amp; Local Snapshot</p>
              <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                {isOnline ? 'Link Online' : 'Offline Mode'} · {offlineQueue.length} queued ·{' '}
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : 'Not yet synced'}
              </p>
            </div>
            <button
              type="button"
              onClick={onSyncNow}
              disabled={!isOnline || syncing}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-200 border border-slate-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Reconciling' : 'Reconcile Sync'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Full-Width 4-Column Structural Metrics Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-400">Authorized Sectors</p>
          <p className="text-2xl font-mono font-bold tabular-nums text-slate-100 mt-1">
            {sectors.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Server-filtered by access policy</p>
        </div>
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-400">Descendant Applications</p>
          <p className="text-2xl font-mono font-bold tabular-nums text-slate-100 mt-1">
            {descendants.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Lineage &amp; generation tracked</p>
        </div>
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-400">Quantum &amp; Hybrid Runs</p>
          <p className="text-2xl font-mono font-bold tabular-nums text-slate-100 mt-1">
            {quantumExperiments.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Reproducible Qiskit manifests</p>
        </div>
        <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-400">Reverse Engineering Cases</p>
          <p className="text-2xl font-mono font-bold tabular-nums text-slate-100 mt-1">
            {reCases.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {user.permissions.can_use_reverse_engineering === true || user.role === 'owner'
              ? 'Authorized clearance active'
              : 'Requires Owner clearance'}
          </p>
        </div>
      </section>

      {/* Active Ecosystem Sectors Directory */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-xl font-semibold text-slate-100">
              Active Ecosystem Sectors
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Protected Exports: {policies.allow_protected_exports ? 'Permitted' : 'Locked by Owner'} ·
            Hardware QPU: {policies.allow_quantum_hardware_connectors ? 'Enabled' : 'Blocked'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {sectors.map((sector) => {
            const sectorAppMap: Record<string, string> = {
              'GAME-SECTOR': 'app:game_sector',
              'RECOIN-SECTOR': 'app:recoin_economy',
              'ATOMIC-EARTH': 'app:atomic_earth',
              'QUANTUM-SOLVER': 'app:quantum',
              'DESCENDANT-FORGE': 'app:descendants',
              'REVERSE-ENG-DEPT': 'app:reverse_engineering',
              'NEG-CORE': 'app:neg_overview',
              'CORE-GOVERNANCE': user.role === 'owner' ? 'app:owner_authority' : 'app:security',
            };
            const targetApp = sectorAppMap[sector.code] || 'app:overview';
            return (
              <article
                key={sector.id}
                className="bg-[#0D111A] border border-slate-800 hover:border-cyan-500/40 transition-colors rounded-xl p-6 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-3 text-xs text-slate-400 mb-2">
                    <span className="font-mono text-cyan-400">{sector.code}</span>
                    <span className="font-mono tabular-nums">
                      v{sector.architecture_version} ·{' '}
                      <span
                        className={
                          sector.status === 'locked_owner_only'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                        }
                      >
                        {sector.status === 'locked_owner_only' ? 'Owner-Only' : 'Operational'}
                      </span>
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-semibold text-slate-100">
                    {sector.name}
                  </h3>
                  <p className="text-sm text-slate-400 mt-1.5 leading-relaxed">
                    {sector.description}
                  </p>
                </div>
                <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between gap-4 text-xs text-slate-500">
                  <span className="truncate">Policy: {sector.access_policy}</span>
                  <button
                    type="button"
                    onClick={() => onNavigate(targetApp)}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 font-medium rounded-lg flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <span>Open Sector</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Recent Security & Governance Events */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Recent Governance &amp; Security Audit Trail
            </h2>
          </div>
          <span className="text-xs text-slate-400 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5" />
            <span>Supabase RLS Schema Ready</span>
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-xs text-slate-400">
                <th className="py-3 px-6 font-medium">Timestamp</th>
                <th className="py-3 px-4 font-medium">Event</th>
                <th className="py-3 px-4 font-medium">Actor</th>
                <th className="py-3 px-4 font-medium">Outcome</th>
                <th className="py-3 px-6 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-xs">
              {auditLogs.slice(0, 8).map((log) => (
                <tr key={log.id} className="hover:bg-slate-900/40">
                  <td className="py-3 px-6 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-200 whitespace-nowrap">
                    {log.event_type}
                  </td>
                  <td className="py-3 px-4 text-slate-300 whitespace-nowrap">{log.actor_email}</td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span
                      className={
                        log.outcome === 'denied'
                          ? 'text-rose-400 font-medium'
                          : log.outcome === 'allowed'
                            ? 'text-emerald-400 font-medium'
                            : 'text-slate-300'
                      }
                    >
                      {log.outcome === 'denied' ? '✖ Denied' : log.outcome === 'allowed' ? '● Allowed' : 'Recorded'}
                    </span>
                  </td>
                  <td className="py-3 px-6 text-slate-400 max-w-md truncate">{log.details}</td>
                </tr>
              ))}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 px-6 text-center text-slate-500">
                    No audit records visible for your clearance level yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
