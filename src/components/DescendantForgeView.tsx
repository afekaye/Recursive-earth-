import React, { useEffect, useRef, useState } from 'react';
import { GitBranch, Plus, Download, ArrowUpCircle, Lock, ShieldAlert, CheckCircle2, ExternalLink } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { enqueueOfflineMutation } from '../lib/offlineSync';
import { useDurableDraft } from '../lib/useDurableDraft';
import type {
  DescendantAccessPolicy,
  DescendantApp,
  EcosystemSector,
  EcosystemUser,
  PrimaryEcosystemId,
} from '../types/recursiveEarth';

interface DescendantForgeViewProps {
  user: EcosystemUser;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  ecosystemFace?: PrimaryEcosystemId;
  isOnline: boolean;
  syncRevision?: number;
  onRefresh: () => Promise<void>;
  onQueueUpdated: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenDescendantApp?: (descendantId: string) => void;
}

export const DescendantForgeView: React.FC<DescendantForgeViewProps> = ({
  user,
  sectors,
  descendants,
  ecosystemFace = 'positive',
  isOnline,
  syncRevision = 1,
  onRefresh,
  onQueueUpdated,
  onDirtyChange,
  onOpenDescendantApp,
}) => {
  const [selectedId, setSelectedId] = useState<string>(descendants[0]?.id || '');
  const durable = useDurableDraft(`re:draft:${user.id}:descendant-forge:${ecosystemFace}`, {
    showCreateForm: false, evolveVersion: '', evolveNotes: '', name: '', purpose: '',
    parentId: '', sectorId: sectors[0]?.id || '',
    accessPolicy: 'authorized_loves' as DescendantAccessPolicy,
    allowFork: true, allowExport: false, allowRe: false,
    protectedResources: 'core_weights.bin, lineage_manifest.json',
  });
  const { showCreateForm, evolveVersion, evolveNotes, name, purpose, parentId, sectorId, accessPolicy, allowFork, allowExport, allowRe, protectedResources } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setShowCreateForm = (value: boolean | ((current: boolean) => boolean)) => patchDraft({ showCreateForm: typeof value === 'function' ? value(showCreateForm) : value });
  const setEvolveVersion = (evolveVersion: string) => patchDraft({ evolveVersion });
  const setEvolveNotes = (evolveNotes: string) => patchDraft({ evolveNotes });
  const setName = (name: string) => patchDraft({ name });
  const setPurpose = (purpose: string) => patchDraft({ purpose });
  const setParentId = (parentId: string) => patchDraft({ parentId });
  const setSectorId = (sectorId: string) => patchDraft({ sectorId });
  const setAccessPolicy = (accessPolicy: DescendantAccessPolicy) => patchDraft({ accessPolicy });
  const setAllowFork = (allowFork: boolean) => patchDraft({ allowFork });
  const setAllowExport = (allowExport: boolean) => patchDraft({ allowExport });
  const setAllowRe = (allowRe: boolean) => patchDraft({ allowRe });
  const setProtectedResources = (protectedResources: string) => patchDraft({ protectedResources });
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [exportedJson, setExportedJson] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selected = descendants.find((d) => d.id === selectedId) || descendants[0] || null;

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    if (!onDirtyChangeRef.current) return;
    const dirty = durable.status === 'saving' || durable.status === 'error' || Boolean(
      (showCreateForm && (name.trim() || purpose.trim())) ||
        evolveVersion.trim() ||
        evolveNotes.trim()
    );
    onDirtyChangeRef.current(dirty);
  }, [showCreateForm, name, purpose, evolveVersion, evolveNotes, durable.status]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);

    const defaultSector =
      ecosystemFace === 'negative'
        ? sectors.find((s) => s.code.startsWith('NEG'))?.id || sectors[0]?.id
        : sectors[0]?.id;

    const payload = {
      name,
      purpose,
      sector_id: sectorId || defaultSector,
      ecosystem_face: ecosystemFace,
      parent_descendant_id: parentId || null,
      access_policy: accessPolicy,
      permissions: {
        allow_fork: allowFork,
        allow_export: allowExport,
        allow_reverse_engineering: allowRe,
        allow_commercialization: false,
        allow_external_share: false,
      },
      protected_resources: protectedResources
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      runtime:
        ecosystemFace === 'negative'
          ? 'Ephemeral NEGATIVE Sandbox Container + Node Sync'
          : 'Cross-Platform Web + Node Sync',
      modules: ['AutonomousKernel', 'LineageAttestor', 'PolicyGuard'],
    };

    try {
      if (!isOnline) {
        await enqueueOfflineMutation({
          id: crypto.randomUUID(),
          transaction_id: crypto.randomUUID(),
          base_revision: syncRevision,
          retry_count: 0,
          last_error: null,
          status: 'pending',
          endpoint: '/api/descendants',
          method: 'POST',
          payload,
          created_at: new Date().toISOString(),
          label: `Create descendant "${name}"`,
        });
        await onQueueUpdated();
        setFeedback({
          type: 'ok',
          text: `Offline mode: queued creation of "${name}" for server permission verification upon reconnect.`,
        });
        setShowCreateForm(false);
        setName('');
        setPurpose('');
        return;
      }

      const res = await apiRequest<{ descendant: DescendantApp }>('/api/descendants', {
        method: 'POST',
        body: payload,
      });
      await onRefresh();
      setSelectedId(res.descendant.id);
      setShowCreateForm(false);
      setName('');
      setPurpose('');
      setParentId('');
      setFeedback({
        type: 'ok',
        text: `Generated "${res.descendant.name}" (Generation ${res.descendant.generation_number}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to create descendant.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleEvolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ descendant: DescendantApp }>(
        `/api/descendants/${selected.id}/evolve`,
        {
          method: 'POST',
          body: { new_version: evolveVersion, changelog: evolveNotes },
        }
      );
      await onRefresh();
      setEvolveVersion('');
      setEvolveNotes('');
      setFeedback({
        type: 'ok',
        text: `Evolved "${res.descendant.name}" to v${res.descendant.version}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Evolution blocked by policy.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleAttemptExport = async (descendantId: string) => {
    setFeedback(null);
    setExportedJson(null);
    try {
      const data = await apiRequest<Record<string, unknown>>(
        `/api/descendants/${descendantId}/export`
      );
      setExportedJson(JSON.stringify(data, null, 2));
      setFeedback({
        type: 'ok',
        text: 'Authorized manifest export completed and logged.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Export blocked by server policy.',
      });
      await onRefresh(); // Refresh audit logs to show denied event
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-50">
            Descendant Applications Forge
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Generate autonomous descendant applications with immutable lineage, generation tracking,
            and server-enforced resource locks.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowCreateForm(!showCreateForm);
            setFeedback(null);
          }}
          className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{showCreateForm ? 'Close Generator' : 'New Descendant / Fork'}</span>
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${
            feedback.type === 'ok'
              ? 'bg-emerald-950/40 border-emerald-800/70 text-emerald-200'
              : 'bg-rose-950/50 border-rose-800/70 text-rose-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={handleCreate}
          className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <h2 className="font-display text-lg font-semibold text-slate-100">
              Spawn Independent Descendant Application
            </h2>
            <span className="text-xs text-slate-400">
              {isOnline ? 'Live Server Policy Check' : 'Offline Queue Mode'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Descendant Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., HydroFlux Optimizer"
                className="w-full px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Parent Lineage (Optional Fork)
              </label>
              <select
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="w-full px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="">Recursive Earth Core (Gen 0 → Gen 1)</option>
                {descendants.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} (Gen {d.generation_number} · {d.permissions.allow_fork ? 'Forkable' : 'Fork Locked'})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Purpose &amp; Operational Mandate
              </label>
              <input
                type="text"
                required
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="Describe autonomous capability and problem domain"
                className="w-full px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Hosting Sector
              </label>
              <select
                value={sectorId}
                onChange={(e) => setSectorId(e.target.value)}
                className="w-full px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                {sectors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Access Policy
              </label>
              <select
                value={accessPolicy}
                onChange={(e) => setAccessPolicy(e.target.value as DescendantAccessPolicy)}
                className="w-full px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="owner_only">Owner Only</option>
                <option value="authorized_loves">Authorized Loves</option>
                <option value="sector_scoped">Sector Scoped</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Protected Resources (comma-separated)
              </label>
              <input
                type="text"
                value={protectedResources}
                onChange={(e) => setProtectedResources(e.target.value)}
                className="w-full px-3.5 py-2 text-sm font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-2 text-xs text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowFork}
                onChange={(e) => setAllowFork(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-cyan-500"
              />
              <span>Permit Authorized Forking</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowExport}
                onChange={(e) => setAllowExport(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-cyan-500"
              />
              <span>Permit Manifest Export</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowRe}
                onChange={(e) => setAllowRe(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-cyan-500"
              />
              <span>Permit Authorized Reverse Engineering</span>
            </label>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-4 py-2 text-xs font-medium bg-slate-900 border border-slate-700 text-slate-300 rounded-lg hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg disabled:opacity-50"
            >
              {submitting ? 'Generating...' : 'Create Descendant'}
            </button>
          </div>
        </form>
      )}

      {/* Split Lineage Directory & Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Descendant List */}
        <div className="lg:col-span-5 bg-[#0D111A] border border-slate-800 rounded-xl divide-y divide-slate-800/80">
          <div className="px-5 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-cyan-400" />
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Registered Lineages ({descendants.length})
              </h2>
            </div>
          </div>

          {descendants.map((item) => {
            const active = selected?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedId(item.id);
                  setExportedJson(null);
                  setFeedback(null);
                }}
                className={`w-full text-left p-5 transition-colors block ${
                  active ? 'bg-slate-900/90' : 'hover:bg-slate-900/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400 mb-1">
                  <span className="font-mono text-cyan-400">
                    Gen {item.generation_number} · v{item.version}
                  </span>
                  <span className="font-mono">{item.access_policy}</span>
                </div>
                <p className="font-display text-base font-semibold text-slate-100">{item.name}</p>
                <p className="text-xs text-slate-400 mt-1 line-clamp-2">{item.purpose}</p>
                <div className="mt-2.5 text-xs text-slate-500">
                  Owner: {item.owner_name} · {item.export_locked ? 'Export Locked' : 'Exportable'}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Descendant Inspector */}
        {selected ? (
          <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-5">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mb-1.5">
                  <span className="font-mono text-cyan-400">{selected.slug}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Generation {selected.generation_number}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">v{selected.version}</span>
                </div>
                <h2 className="font-display text-2xl font-bold text-slate-50">{selected.name}</h2>
                <p className="text-sm text-slate-400 mt-1.5">{selected.purpose}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenDescendantApp && (
                  <button
                    type="button"
                    onClick={() => onOpenDescendantApp(selected.id)}
                    className="px-3.5 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open App Window</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleAttemptExport(selected.id)}
                  className="px-3.5 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {selected.export_locked && user.role !== 'owner' ? (
                    <Lock className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-cyan-400" />
                  )}
                  <span>Export Manifest</span>
                </button>
              </div>
            </div>

            {/* Lineage Chain */}
            <div>
              <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                Lineage Ancestry Chain
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-200">
                {selected.lineage_path.map((node, idx) => (
                  <React.Fragment key={`${node}-${idx}`}>
                    {idx > 0 && <span className="text-slate-600">→</span>}
                    <span className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded-md">
                      {node}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            </div>

            {/* Permissions & Protected Resources */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
              <div>
                <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2.5">
                  Server-Enforced Policy Matrix
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-300 font-mono">
                  <li>Access Policy: {selected.access_policy}</li>
                  <li>Forking: {selected.permissions.allow_fork ? 'Permitted' : 'Denied'}</li>
                  <li>Export: {selected.permissions.allow_export ? 'Permitted' : 'Locked'}</li>
                  <li>
                    Reverse Eng.:{' '}
                    {selected.permissions.allow_reverse_engineering ? 'Authorized' : 'Locked'}
                  </li>
                  <li>
                    Commercialization:{' '}
                    {selected.permissions.allow_commercialization ? 'Enabled' : 'Disabled'}
                  </li>
                </ul>
              </div>

              <div>
                <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2.5">
                  Protected Resources &amp; Runtime
                </h3>
                <p className="text-xs text-slate-300 mb-2">{selected.blueprint_spec.runtime}</p>
                {selected.protected_resources.length > 0 ? (
                  <ul className="space-y-1 text-xs font-mono text-amber-300">
                    {selected.protected_resources.map((res) => (
                      <li key={res}>Locked: {res}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">No locked protected artifacts listed.</p>
                )}
              </div>
            </div>

            {/* Version History */}
            <div className="pt-2 border-t border-slate-800">
              <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                Version History
              </h3>
              <div className="space-y-2.5">
                {selected.version_history.map((vh, i) => (
                  <div key={`${vh.version}-${i}`} className="flex items-baseline justify-between gap-4 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-cyan-400">v{vh.version}</span>
                      <span className="text-slate-300 ml-2.5">{vh.changelog}</span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {new Date(vh.released_at).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Evolve Version Form */}
            <form onSubmit={handleEvolve} className="pt-4 border-t border-slate-800 space-y-3">
              <h3 className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                <ArrowUpCircle className="w-3.5 h-3.5 text-cyan-400" />
                <span>Evolve Descendant Version</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  value={evolveVersion}
                  onChange={(e) => setEvolveVersion(e.target.value)}
                  placeholder="Next version (e.g. 1.3.0)"
                  className="px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <input
                  type="text"
                  required
                  value={evolveNotes}
                  onChange={(e) => setEvolveNotes(e.target.value)}
                  placeholder="Evolution changelog"
                  className="sm:col-span-2 px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-3.5 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
                >
                  Release Version
                </button>
              </div>
            </form>

            {exportedJson && (
              <div className="pt-4 border-t border-slate-800">
                <p className="text-xs font-medium text-emerald-400 mb-2">
                  Verified Export Manifest
                </p>
                <pre className="p-4 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto max-h-60">
                  {exportedJson}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <div className="lg:col-span-7 bg-[#0D111A] border border-slate-800 rounded-xl p-10 text-center text-sm text-slate-400">
            No descendant applications available for your current clearance.
          </div>
        )}
      </div>
    </div>
  );
};
