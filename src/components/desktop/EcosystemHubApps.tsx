import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, Archive, ArrowRight, BadgeCheck, Bot, BrainCircuit,
  CheckCircle2, ChevronDown, CircleDot, Cpu, Database, ExternalLink, Globe2,
  Lock, MessageCircle, Network, Plus, RefreshCw, Send, ShieldCheck, Sparkles,
  Workflow, XCircle
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useDurableDraft } from '../../lib/useDurableDraft';
import type {
  CreationRegistryEntry, EcosystemUser, LaunchGovernanceState, OsInteroperabilityProfile,
  PlatformPolicies, SocialCommunity, SocialMessage, SponsorshipRecord, WillSession
} from '../../types/recursiveEarth';

type RefreshHandler = () => Promise<void>;

const panel = 'rounded-xl border border-slate-800 bg-[#0D111A] p-4 sm:p-5';
const field = 'w-full min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-500/70';
const primaryButton = 'inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50';
const subtleButton = 'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 transition hover:bg-slate-800 disabled:opacity-50';
const ownerButton = 'inline-flex items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40';

function Notice({ error, success }: { error?: string | null; success?: string | null }) {
  if (!error && !success) return null;
  return (
    <div className={error ? 'flex items-start gap-2 rounded-lg border border-rose-700/60 bg-rose-950/40 p-3 text-xs text-rose-200' : 'flex items-start gap-2 rounded-lg border border-emerald-700/50 bg-emerald-950/30 p-3 text-xs text-emerald-200'}>
      {error ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
      <span>{error || success}</span>
    </div>
  );
}

function SectionHeading({ icon: Icon, eyebrow, title, description, trailing }: {
  icon: React.ElementType; eyebrow: string; title: string; description: string; trailing?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/10 p-2.5 text-cyan-300"><Icon className="h-5 w-5" /></div>
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-cyan-400">{eyebrow}</p>
          <h2 className="mt-1 text-lg font-semibold text-slate-100">{title}</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-400">{description}</p>
        </div>
      </div>
      {trailing}
    </div>
  );
}

function Metric({ label, value, tone = 'cyan' }: { label: string; value: React.ReactNode; tone?: 'cyan' | 'amber' | 'emerald' | 'rose' | 'violet' }) {
  const tones = {
    cyan: 'border-cyan-500/20 text-cyan-300',
    amber: 'border-amber-500/20 text-amber-300',
    emerald: 'border-emerald-500/20 text-emerald-300',
    rose: 'border-rose-500/20 text-rose-300',
    violet: 'border-violet-500/20 text-violet-300'
  };
  return <div className={`rounded-lg border bg-slate-950/70 p-3 ${tones[tone]}`}><p className="text-[10px] uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{value}</p></div>;
}

function StatusPill({ value }: { value: string }) {
  const good = ['active', 'approved', 'authorized', 'full_launch_operational', 'verified_signed'];
  const bad = ['revoked', 'rejected', 'quarantined', 'retired'];
  const tone = good.includes(value) ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : bad.includes(value) ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-200';
  return <span className={`inline-flex rounded-full border px-2 py-1 font-mono text-[10px] uppercase tracking-wide ${tone}`}>{value.replaceAll('_', ' ')}</span>;
}

export const CreationRegistryView: React.FC<{ onRefresh: RefreshHandler }> = ({ onRefresh }) => {
  const [entries, setEntries] = useState<CreationRegistryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const result = await apiRequest<{ entries: CreationRegistryEntry[] }>('/api/owner/creation-registry');
      setEntries(Array.isArray(result.entries) ? result.entries : []);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load the Owner Creation Registry.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const visible = useMemo(() => entries.filter((entry) => {
    const matchesStatus = filter === 'all' || entry.status === filter;
    const text = [entry.title, entry.purpose, entry.creator_name, entry.creation_type, entry.sector_code, entry.source_id].join(' ').toLowerCase();
    return matchesStatus && text.includes(query.toLowerCase());
  }), [entries, filter, query]);

  const applyAction = async (entry: CreationRegistryEntry, action: 'pause' | 'retire' | 'restore' | 'quarantine') => {
    const confirmation = action === 'retire' || action === 'quarantine';
    if (confirmation && !window.confirm(`Confirm Owner action: ${action.toUpperCase()} “${entry.title}”? This changes its lifecycle state.`)) return;
    setBusyId(entry.source_id); setError(null); setSuccess(null);
    try {
      await apiRequest(`/api/owner/creation-registry/${encodeURIComponent(entry.source_id)}`, { method: 'PATCH', body: { action } });
      setSuccess(`Owner lifecycle action recorded: ${action} · ${entry.title}`);
      await load(); await onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Registry action was rejected.'); }
    finally { setBusyId(null); }
  };

  return <div className="space-y-5 text-xs">
    <SectionHeading icon={Database} eyebrow="OWNER AUTHORITY · UCRE" title="Creation Registry & Provenance" description="A unified, auditable inventory of creations, lineage, dependencies, lifecycle state and access history. Lifecycle actions are enforced by the authenticated Owner API." trailing={<button className={subtleButton} onClick={() => void load()} disabled={loading}><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</button>} />
    <Notice error={error} success={success} />
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      <Metric label="Registered creations" value={entries.length} />
      <Metric label="Operational" value={entries.filter(e => e.status === 'active').length} tone="emerald" />
      <Metric label="Under containment" value={entries.filter(e => e.status === 'quarantined').length} tone="rose" />
      <Metric label="Paused / retired" value={entries.filter(e => e.status === 'paused' || e.status === 'retired').length} tone="amber" />
    </div>
    <div className={panel + ' space-y-3'}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_190px]">
        <input className={field} value={query} onChange={e => setQuery(e.target.value)} placeholder="Search title, creator, source, sector or provenance…" />
        <select className={field} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All lifecycle states</option><option value="active">Active</option><option value="paused">Paused</option><option value="retired">Retired</option><option value="quarantined">Quarantined</option>
        </select>
      </div>
      {loading ? <p className="py-8 text-center text-slate-500">Loading verified registry entries…</p> : visible.length === 0 ? <p className="py-8 text-center text-slate-500">No entries match this view. The registry is not modified by searching.</p> : visible.map(entry => <article key={entry.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-slate-100">{entry.title}</h3><StatusPill value={entry.status} /><StatusPill value={entry.security_state} /></div><p className="mt-1 text-slate-400">{entry.purpose}</p><p className="mt-2 font-mono text-[10px] text-slate-500">{entry.creation_type} · {entry.ecosystem_face.toUpperCase()} · {entry.sector_code} · v{entry.version}</p></div>
          <div className="text-right"><p className="text-slate-300">{entry.creator_name}</p><p className="mt-1 font-mono text-[10px] text-slate-500">{entry.creator_type.replaceAll('_', ' ')}</p></div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Descendants" value={entry.descendant_count} />
          <Metric label="Modifications" value={entry.modifications_count} />
          <Metric label="Dependencies" value={entry.dependencies.length} />
          <Metric label="Lineage depth" value={entry.lineage_path.length} />
        </div>
        <details className="mt-3 rounded-lg border border-slate-800 bg-[#090D15] p-3">
          <summary className="cursor-pointer text-slate-300">Inspect provenance, dependencies & access history</summary>
          <div className="mt-3 space-y-2 break-words text-[11px] text-slate-400">
            <p><span className="text-slate-200">Source ID:</span> {entry.source_id}</p><p><span className="text-slate-200">Provenance:</span> <code>{entry.provenance_hash}</code></p><p><span className="text-slate-200">Parent:</span> {entry.parent_creation_id || 'Root creation'}</p>
            <p><span className="text-slate-200">Lineage:</span> {entry.lineage_path.join(' → ') || 'No parent lineage recorded'}</p>
            <p><span className="text-slate-200">Dependencies:</span> {entry.dependencies.join(', ') || 'None recorded'}</p>
            <p><span className="text-slate-200">Permissions:</span> {entry.permissions_summary}</p>
            <p><span className="text-slate-200">Governance:</span> {entry.governance_decisions.join(' · ') || 'No additional decisions recorded'}</p>
            <div className="border-t border-slate-800 pt-2"><p className="mb-1 text-slate-200">Recent access history</p>{entry.access_history.slice(-8).reverse().map((event, i) => <p key={i}>{new Date(event.at).toLocaleString()} · {event.actor} · {event.action}</p>)}</div>
          </div>
        </details>
        <div className="mt-3 flex flex-wrap gap-2">
          {entry.status === 'active' && <><button className={subtleButton} disabled={busyId === entry.source_id} onClick={() => void applyAction(entry, 'pause')}>Pause</button><button className={subtleButton} disabled={busyId === entry.source_id} onClick={() => void applyAction(entry, 'quarantine')}>Quarantine</button></>}
          {entry.status === 'paused' && <button className={subtleButton} disabled={busyId === entry.source_id} onClick={() => void applyAction(entry, 'restore')}>Restore</button>}
          {entry.status !== 'retired' && <button className="inline-flex items-center gap-2 rounded-lg border border-rose-700/40 px-3 py-2 text-xs text-rose-300 hover:bg-rose-950/30 disabled:opacity-40" disabled={busyId === entry.source_id} onClick={() => void applyAction(entry, 'retire')}>Retire creation</button>}
          {busyId === entry.source_id && <span className="self-center text-amber-300">Applying Owner action…</span>}
        </div>
      </article>)}
    </div>
    <p className="text-[10px] leading-relaxed text-slate-500">Registry actions do not delete creation records. The server remains authoritative for Owner identity, authorization, lineage and lifecycle transitions.</p>
  </div>;
};

export const WillIntelligenceView: React.FC<{ user: EcosystemUser; sessions: WillSession[]; onRefresh: RefreshHandler; onDirtyChange?: (dirty: boolean) => void }> = ({ user, sessions, onRefresh, onDirtyChange }) => {
  const durable = useDurableDraft(`re:draft:${user.id}:will`, {
    query: '',
    scope: 'Personal learning and ecosystem guidance',
    mode: 'professional' as 'novice' | 'amateur' | 'professional',
  });
  const { query, scope, mode } = durable.value;
  const canUseWill = user.role === 'owner' || user.permissions.can_use_will;
  const setQuery = (query: string) => durable.setValue((prev) => ({ ...prev, query }));
  const setScope = (scope: string) => durable.setValue((prev) => ({ ...prev, scope }));
  const setMode = (mode: 'novice' | 'amateur' | 'professional') => durable.setValue((prev) => ({ ...prev, mode }));
  useEffect(() => {
    onDirtyChange?.(durable.hasUnsavedChanges);
  }, [durable.hasUnsavedChanges, onDirtyChange]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<WillSession | null>(null);
  const [showHistory, setShowHistory] = useState(true);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 4 || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await apiRequest<{ session: WillSession }>('/api/will/ask', { method: 'POST', body: { query: query.trim(), context_scope: `${scope} · ${mode.toUpperCase()} mode` } });
      setLatest(result.session); setQuery(''); await onRefresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'WILL could not complete this request.'); }
    finally { setBusy(false); }
  };
  const history = [...sessions].sort((a,b) => b.created_at.localeCompare(a.created_at));
  return <div className="space-y-5 text-xs">
    <SectionHeading icon={BrainCircuit} eyebrow="BOUNDED INTELLIGENCE · EXPLICIT CLEARANCE" title="WILL Intelligence" description="A distinct guidance assistant with Novice, Amateur and Professional modes. WILL can explain and recommend, but cannot grant permissions, execute Owner decisions or override platform policy." trailing={<span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 font-mono text-[10px] text-emerald-300">Authorized session · {user.role}</span>} />
    <Notice error={error} />
    {!canUseWill && <p className={panel+' text-amber-200'}>WILL access requires explicit Owner clearance. This session is read-only until authorized.</p>}
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3"><Metric label="Saved sessions" value={sessions.length} /><Metric label="Guidance mode" value={mode.toUpperCase()} tone="violet" /><Metric label="Authority boundary" value="Advisory only" tone="amber" /></div>
    <form hidden={!canUseWill} className={panel + ' space-y-3'} onSubmit={submit}>
      <div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-slate-100">Ask WILL</h3><span className="font-mono text-[10px] text-slate-500">Authenticated · Owner-granted capability</span></div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {(['novice','amateur','professional'] as const).map(value => <button key={value} type="button" onClick={() => setMode(value)} className={mode === value ? 'rounded-lg border border-cyan-400/50 bg-cyan-500/10 px-3 py-2 text-left text-cyan-200' : 'rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-left text-slate-400'}><span className="block font-semibold capitalize">{value}</span><span className="mt-1 block text-[10px]">{value === 'novice' ? 'Plain language, guided steps' : value === 'amateur' ? 'Practical detail and examples' : 'Deep technical reasoning and trade-offs'}</span></button>)}
      </div>
      <input className={field} value={scope} onChange={e => setScope(e.target.value)} aria-label="Guidance context" placeholder="Guidance context" />
      <textarea className={field + ' min-h-32 resize-y'} value={query} onChange={e => setQuery(e.target.value)} minLength={4} maxLength={12000} required placeholder="Describe the question, problem or decision you want help understanding…" />
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] text-slate-500">WILL responses are advisory and subject to server-side authorization and safety boundaries.</p><button className={primaryButton} type="submit" disabled={busy || query.trim().length < 4}>{busy ? <><RefreshCw className="h-3.5 w-3.5 animate-spin" />Thinking…</> : <><Send className="h-3.5 w-3.5" />Ask WILL</>}</button></div>
    </form>
    {latest && <article className={panel + ' space-y-3 border-cyan-500/30'}><div className="flex items-center gap-2 text-cyan-300"><Sparkles className="h-4 w-4" /><h3 className="font-semibold">Latest guidance</h3></div><p className="whitespace-pre-wrap leading-relaxed text-slate-200">{latest.response_summary}</p><div className="space-y-2"><p className="font-semibold text-slate-300">Suggested steps</p>{latest.guidance_steps.map((step,i) => <div key={i} className="flex gap-2 rounded-lg bg-slate-950 p-2.5"><span className="font-mono text-cyan-400">{String(i+1).padStart(2,'0')}</span><span className="text-slate-300">{step}</span></div>)}</div><details className="rounded-lg border border-slate-800 p-3"><summary className="cursor-pointer text-amber-200">Safety boundaries applied</summary><ul className="mt-2 list-disc space-y-1 pl-5 text-slate-400">{latest.safety_boundaries_applied.map((v,i)=><li key={i}>{v}</li>)}</ul></details></article>}
    <div className={panel + ' space-y-3'}><button className="flex w-full items-center justify-between text-left" onClick={() => setShowHistory(v => !v)}><span className="font-semibold text-slate-100">Previous WILL sessions ({history.length})</span><ChevronDown className={`h-4 w-4 text-slate-500 transition ${showHistory ? 'rotate-180' : ''}`} /></button>{showHistory && (history.length ? history.slice(0,20).map(session => <article key={session.id} className="border-t border-slate-800 pt-3"><p className="font-medium text-slate-200">{session.query}</p><p className="mt-1 text-[10px] text-slate-500">{session.context_scope} · {new Date(session.created_at).toLocaleString()}</p><p className="mt-2 line-clamp-3 leading-relaxed text-slate-400">{session.response_summary}</p></article>) : <p className="py-4 text-center text-slate-500">No WILL sessions recorded yet.</p>)}</div>
  </div>;
};

export const SocialConnectivityHubView: React.FC<{ user: EcosystemUser; policies: PlatformPolicies; communities: SocialCommunity[]; messages: SocialMessage[]; onRefresh: RefreshHandler; onDirtyChange?: (dirty: boolean) => void }> = ({ user, policies, communities, messages, onRefresh, onDirtyChange }) => {
  const durable = useDurableDraft(`re:draft:${user.id}:social-hub`, {
    selected: '',
    draft: '',
    communityName: '',
    communityDescription: '',
    visibility: 'internal_loves' as SocialCommunity['visibility'],
    showCreate: false,
  });
  const { selected, draft, communityName, communityDescription, visibility, showCreate } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setSelected = (selected: string) => patchDraft({ selected });
  const setDraft = (draft: string) => patchDraft({ draft });
  const setCommunityName = (communityName: string) => patchDraft({ communityName });
  const setCommunityDescription = (communityDescription: string) => patchDraft({ communityDescription });
  const setVisibility = (visibility: SocialCommunity['visibility']) => patchDraft({ visibility });
  const setShowCreate = (value: boolean | ((current: boolean) => boolean)) => patchDraft({ showCreate: typeof value === 'function' ? value(showCreate) : value });
  useEffect(() => {
    onDirtyChange?.(durable.hasUnsavedChanges);
  }, [durable.hasUnsavedChanges, onDirtyChange]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const activeCommunities = communities.filter(c => c.status === 'active');
  const current = activeCommunities.find(c => c.id === selected) || activeCommunities[0] || null;
  const visibleMessages = messages.filter(m => !current || m.community_id === current.id).sort((a,b) => a.created_at.localeCompare(b.created_at));
  const mayExternal = user.role === 'owner' && policies.allow_social_external_bridges && policies.allow_external_integrations;
  const load = async () => { await onRefresh(); };
  const createCommunity = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null); setSuccess(null);
    try {
      const result = await apiRequest<{community: SocialCommunity}>('/api/social/communities',{method:'POST',body:{name:communityName,description:communityDescription,visibility}});
      setCommunityName(''); setCommunityDescription(''); setShowCreate(false); setSelected(result.community.id); setSuccess('Community created inside the governed internal network.'); await load();
    } catch(e) { setError(e instanceof Error ? e.message : 'Community creation was rejected.'); } finally { setBusy(false); }
  };
  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault(); if (!current || !draft.trim()) return; setBusy(true); setError(null); setSuccess(null);
    try { await apiRequest('/api/social/messages',{method:'POST',body:{community_id:current.id,content:draft.trim(),scope:'internal_network'}}); setDraft(''); await load(); }
    catch(e) { setError(e instanceof Error ? e.message : 'Message could not be posted.'); } finally { setBusy(false); }
  };
  const moderate = async (message: SocialMessage, moderated: boolean) => {
    setBusy(true); setError(null);
    try { await apiRequest(`/api/social/messages/${encodeURIComponent(message.id)}/moderate`,{method:'PATCH',body:{moderated}}); await load(); }
    catch(e) { setError(e instanceof Error ? e.message : 'Moderation action rejected.'); } finally { setBusy(false); }
  };
  return <div className="space-y-5 text-xs">
    <SectionHeading icon={Network} eyebrow="INTERNAL SOCIAL INTELLIGENCE" title="Social Intelligence & Connectivity Hub" description="Private communities, governed messaging, membership-aware discovery and separately controlled external bridges. Internal communications remain the default." trailing={<button className={subtleButton} onClick={() => void load()}><RefreshCw className="h-3.5 w-3.5" />Refresh</button>} />
    <Notice error={error} success={success} />
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Communities" value={communities.length} /><Metric label="Active" value={activeCommunities.length} tone="emerald" /><Metric label="Visible messages" value={messages.length} tone="violet" /><Metric label="External bridges" value={mayExternal ? 'Owner enabled' : 'Disabled'} tone="amber" /></div>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className={panel + ' space-y-3'}><div className="flex items-center justify-between"><h3 className="font-semibold text-slate-100">Communities</h3><button className={subtleButton} onClick={() => setShowCreate(v => !v)}><Plus className="h-3 w-3" />New</button></div>{activeCommunities.map(c=><button key={c.id} onClick={()=>setSelected(c.id)} className={`w-full rounded-lg border p-3 text-left transition ${current?.id===c.id?'border-cyan-500/40 bg-cyan-500/10':'border-slate-800 bg-slate-950 hover:bg-slate-900'}`}><p className="font-semibold text-slate-200">{c.name}</p><p className="mt-1 line-clamp-2 text-[10px] text-slate-500">{c.description}</p><p className="mt-2 font-mono text-[9px] uppercase text-slate-500">{c.visibility.replaceAll('_',' ')} · {c.member_ids.length} members</p></button>)}{activeCommunities.length===0&&<p className="py-4 text-center text-slate-500">No active communities available.</p>}</aside>
      <section className={panel + ' min-w-0 space-y-3'}>
        {showCreate && <form onSubmit={createCommunity} className="space-y-2 rounded-lg border border-cyan-500/25 bg-slate-950 p-3"><div className="flex justify-between"><h3 className="font-semibold text-cyan-200">Create an internal community</h3><button type="button" onClick={()=>setShowCreate(false)}><XCircle className="h-4 w-4 text-slate-500"/></button></div><input className={field} required value={communityName} onChange={e=>setCommunityName(e.target.value)} placeholder="Community name"/><textarea className={field} value={communityDescription} onChange={e=>setCommunityDescription(e.target.value)} placeholder="Purpose and participation scope"/><select className={field} value={visibility} onChange={e=>setVisibility(e.target.value as SocialCommunity['visibility'])}><option value="internal_loves">Internal Loves</option><option value="stewards_and_owner">Stewards and Owner</option><option value="owner_only">Owner only</option></select><button className={primaryButton} disabled={busy}>Create community</button></form>}
        {current ? <><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold text-slate-100">{current.name}</h3><p className="mt-1 text-slate-500">{current.description}</p></div><StatusPill value={current.status}/></div><div className="max-h-[420px] min-h-48 space-y-2 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/70 p-3">{visibleMessages.length ? visibleMessages.map(m=><article key={m.id} className="rounded-lg border border-slate-800 bg-[#0D111A] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-slate-200">{m.sender_name} <span className="ml-1 font-normal text-slate-500">· {m.sender_role}</span></p><p className="font-mono text-[9px] text-slate-500">{new Date(m.created_at).toLocaleString()}</p></div><p className="mt-2 whitespace-pre-wrap leading-relaxed text-slate-300">{m.content}</p><div className="mt-2 flex items-center justify-between"><span className="text-[9px] text-slate-500">{m.scope.replaceAll('_',' ')} {m.moderated?'· moderated':''}</span>{user.role==='owner'&&<button className="text-[10px] text-amber-300 hover:text-amber-200" disabled={busy} onClick={()=>void moderate(m,!m.moderated)}>{m.moderated?'Restore visibility':'Moderate message'}</button>}</div></article>) : <p className="py-10 text-center text-slate-500">No messages in this community yet.</p>}</div><form onSubmit={sendMessage} className="flex flex-col gap-2 sm:flex-row"><input className={field} value={draft} onChange={e=>setDraft(e.target.value)} maxLength={4000} placeholder="Write an internal community message…"/><button className={primaryButton} disabled={busy||!draft.trim()}><Send className="h-3.5 w-3.5"/>Post</button></form><p className="text-[10px] text-slate-500">Posting is internal-only. External notices require a separate Owner-governed bridge and are not sent from this composer.</p></> : <div className="py-16 text-center text-slate-500"><MessageCircle className="mx-auto mb-3 h-8 w-8 opacity-40"/>Select an active community to view its messages.</div>}
      </section>
    </div>
    <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[10px] leading-relaxed text-amber-100/80"><ShieldCheck className="mr-1 inline h-3.5 w-3.5"/> External bridges: {mayExternal ? 'Owner policy permits consideration; a separately approved connector/channel is still required.' : 'Disabled by default. No external sharing or bridge is enabled by this interface.'}</div>
  </div>;
};

export const UniversalOsView: React.FC<{ user: EcosystemUser; profiles: OsInteroperabilityProfile[]; onRefresh: RefreshHandler; onDirtyChange?: (dirty: boolean) => void }> = ({ user, profiles, onRefresh, onDirtyChange }) => {
  const durable = useDurableDraft(`re:draft:${user.id}:os-intelligence`, {
    name: '', kind: 'desktop' as OsInteroperabilityProfile['architecture_kind'],
    family: 'Linux / Web Runtime', mode: 'strict_container' as OsInteroperabilityProfile['sandbox_mode'],
    capabilities: 'Contained window host, read-only telemetry', notes: '',
  });
  const { name, kind, family, mode, capabilities, notes } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setName = (name: string) => patchDraft({ name });
  const setKind = (kind: OsInteroperabilityProfile['architecture_kind']) => patchDraft({ kind });
  const setFamily = (family: string) => patchDraft({ family });
  const setMode = (mode: OsInteroperabilityProfile['sandbox_mode']) => patchDraft({ mode });
  const setCapabilities = (capabilities: string) => patchDraft({ capabilities });
  const setNotes = (notes: string) => patchDraft({ notes });
  useEffect(() => { onDirtyChange?.(durable.hasUnsavedChanges); }, [durable.hasUnsavedChanges, onDirtyChange]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [success,setSuccess]=useState<string|null>(null);
  const [filter,setFilter]=useState('all');
  const visible=profiles.filter(p=>filter==='all'||p.status===filter);
  const create=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setError(null);setSuccess(null);try{const r=await apiRequest<{profile:OsInteroperabilityProfile}>('/api/os-intelligence/profiles',{method:'POST',body:{name,architecture_kind:kind,os_family:family,sandbox_mode:mode,capabilities:capabilities.split(',').map(s=>s.trim()).filter(Boolean),notes}});setName('');setNotes('');setSuccess(`Profile registered: ${r.profile.name}. Owner review is required before privileged interoperability.`);await onRefresh();}catch(e){setError(e instanceof Error?e.message:'OS profile registration rejected.');}finally{setBusy(false);}};
  const update=async(profile:OsInteroperabilityProfile,status:OsInteroperabilityProfile['status'])=>{if(user.role!=='owner')return;setBusy(true);setError(null);try{await apiRequest(`/api/os-intelligence/profiles/${encodeURIComponent(profile.id)}`,{method:'PATCH',body:{status}});setSuccess(`${profile.name}: ${status.replaceAll('_',' ')}`);await onRefresh();}catch(e){setError(e instanceof Error?e.message:'Owner status update rejected.');}finally{setBusy(false);}};
  return <div className="space-y-5 text-xs">
    <SectionHeading icon={Cpu} eyebrow="UNIVERSAL OS INTELLIGENCE" title="Cross-Platform Interoperability Layer" description="A capability registry for desktop, mobile, server, cloud, embedded, virtualized and hardware environments. Every profile declares its isolation mode; Owner approval remains the authority for privileged bridges." trailing={<button className={subtleButton} onClick={()=>void onRefresh()}><RefreshCw className="h-3.5 w-3.5"/>Refresh</button>}/>
    <Notice error={error} success={success}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Profiles" value={profiles.length}/><Metric label="Authorized" value={profiles.filter(p=>p.status==='authorized').length} tone="emerald"/><Metric label="Owner review" value={profiles.filter(p=>p.status==='owner_review_required').length} tone="amber"/><Metric label="Revoked" value={profiles.filter(p=>p.status==='revoked').length} tone="rose"/></div>
    <form onSubmit={create} className={panel+' space-y-3'}><div className="flex items-center gap-2"><Plus className="h-4 w-4 text-cyan-300"/><h3 className="font-semibold text-slate-100">Register an interoperability profile</h3></div><div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><input className={field} required value={name} onChange={e=>setName(e.target.value)} placeholder="Profile name"/><input className={field} value={family} onChange={e=>setFamily(e.target.value)} placeholder="OS family / runtime"/><select className={field} value={kind} onChange={e=>setKind(e.target.value as typeof kind)}>{(['desktop','mobile','server','cloud','embedded','virtualized','hardware'] as const).map(v=><option key={v} value={v}>{v}</option>)}</select><select className={field} value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="strict_container">Strict container</option><option value="least_privilege_bridge">Least-privilege bridge</option><option value="read_only_telemetry">Read-only telemetry</option></select></div><input className={field} value={capabilities} onChange={e=>setCapabilities(e.target.value)} placeholder="Declared capabilities, comma separated"/><textarea className={field} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Purpose, trust assumptions, validation evidence and constraints"/><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] text-slate-500">Registration does not connect a host, execute code or grant hardware access.</p><button className={primaryButton} disabled={busy||!name.trim()}>{busy?'Registering…':'Register profile'}</button></div></form>
    <div className={panel+' space-y-3'}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-100">Registered platform profiles</h3><select className={field+' max-w-48'} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All statuses</option><option value="authorized">Authorized</option><option value="owner_review_required">Owner review</option><option value="revoked">Revoked</option></select></div>{visible.length?visible.map(p=><article key={p.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><h4 className="font-semibold text-slate-100">{p.name}</h4><p className="mt-1 text-slate-500">{p.os_family} · {p.architecture_kind}</p></div><StatusPill value={p.status}/></div><div className="mt-3 flex flex-wrap gap-1.5">{p.capabilities.map(c=><span key={c} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300">{c}</span>)}</div><div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2"><p className="text-slate-400">Isolation: <span className="text-cyan-200">{p.sandbox_mode.replaceAll('_',' ')}</span></p><p className="text-slate-400">Created by: <span className="text-slate-200">{p.created_by}</span></p><p className="text-slate-400">Last verified: {p.last_verified_at?new Date(p.last_verified_at).toLocaleString():'Not yet verified'}</p><p className="text-slate-400">Owner approval: <span className={p.owner_approved?'text-emerald-300':'text-amber-300'}>{p.owner_approved?'Recorded':'Not recorded'}</span></p></div>{p.notes&&<p className="mt-2 leading-relaxed text-slate-500">{p.notes}</p>}{user.role==='owner'&&<div className="mt-3 flex flex-wrap gap-2">{p.status!=='authorized'&&<button className={ownerButton} disabled={busy} onClick={()=>void update(p,'authorized')}>Authorize profile</button>}{p.status!=='owner_review_required'&&<button className={subtleButton} disabled={busy} onClick={()=>void update(p,'owner_review_required')}>Require review</button>}{p.status!=='revoked'&&<button className="rounded-lg border border-rose-700/40 px-3 py-2 text-rose-300" disabled={busy} onClick={()=>void update(p,'revoked')}>Revoke</button>}</div>}</article>):<p className="py-8 text-center text-slate-500">No profiles in this filter.</p>}</div>
    <p className="text-[10px] leading-relaxed text-slate-500">The interoperability registry is not a universal permission bypass. Actual connectors, host execution, secrets and network routes remain subject to their own server-side policies and Owner authorization.</p>
  </div>;
};

export const SponsorshipGovernanceView: React.FC<{ user: EcosystemUser; launchGovernance: LaunchGovernanceState; records: SponsorshipRecord[]; onRefresh: RefreshHandler; onDirtyChange?: (dirty: boolean) => void }> = ({ user, launchGovernance, records, onRefresh, onDirtyChange }) => {
  const durable = useDurableDraft(`re:draft:${user.id}:sponsorship`, {
    sponsor: '', category: 'research_grant' as SponsorshipRecord['category'],
    scope: 'Pre-launch research and development', support: 'Research grant / compute credits',
    notes: '', launchNotes: launchGovernance.notes,
  });
  const { sponsor, category, scope, support, notes, launchNotes } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setSponsor = (sponsor: string) => patchDraft({ sponsor });
  const setCategory = (category: SponsorshipRecord['category']) => patchDraft({ category });
  const setScope = (scope: string) => patchDraft({ scope });
  const setSupport = (support: string) => patchDraft({ support });
  const setNotes = (notes: string) => patchDraft({ notes });
  const setLaunchNotes = (launchNotes: string) => patchDraft({ launchNotes });
  useEffect(() => { onDirtyChange?.(durable.hasUnsavedChanges); }, [durable.hasUnsavedChanges, onDirtyChange]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [success,setSuccess]=useState<string|null>(null);
  const [status,setStatus]=useState<LaunchGovernanceState['status']>(launchGovernance.status);
  const owner=user.role==='owner';
  const canManageSponsorship = owner || user.permissions.can_manage_sponsorship;
  useEffect(()=>{setStatus(launchGovernance.status);},[launchGovernance.status]);
  const create=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setError(null);setSuccess(null);try{await apiRequest('/api/sponsorship/requests',{method:'POST',body:{sponsor_name:sponsor,category,target_scope:scope,requested_support:support,notes}});setSponsor('');setNotes('');setSuccess('Sponsorship request recorded for governed review. No external contact was initiated.');await onRefresh();}catch(e){setError(e instanceof Error?e.message:'Sponsorship request rejected.');}finally{setBusy(false);}};
  const updateRecord=async(record:SponsorshipRecord,next:SponsorshipRecord['status'])=>{setBusy(true);setError(null);try{await apiRequest(`/api/sponsorship/requests/${encodeURIComponent(record.id)}`,{method:'PATCH',body:{status:next}});setSuccess(`${record.sponsor_name}: ${next.replaceAll('_',' ')}`);await onRefresh();}catch(e){setError(e instanceof Error?e.message:'Owner governance update rejected.');}finally{setBusy(false);}};
  const updateLaunch=async(e:React.FormEvent)=>{e.preventDefault();if(!owner)return;setBusy(true);setError(null);try{await apiRequest('/api/owner/launch-governance',{method:'POST',body:{status,notes:launchNotes}});setSuccess(`Launch governance declared: ${status.replaceAll('_',' ')}.`);await onRefresh();}catch(e){setError(e instanceof Error?e.message:'Launch governance declaration rejected.');}finally{setBusy(false);}};
  const sunset=launchGovernance.sunset_triggered;
  return <div className="space-y-5 text-xs">
    <SectionHeading icon={Workflow} eyebrow="SUSTAINABILITY · PRE-LAUNCH GOVERNANCE" title="Sponsorship & Launch Governance" description="Track research grants, compute credits, infrastructure and ecosystem partners. Sponsorship intelligence is governed by an explicit launch lifecycle and automatic sunset safeguards." trailing={<button className={subtleButton} onClick={()=>void onRefresh()}><RefreshCw className="h-3.5 w-3.5"/>Refresh</button>}/>
    <Notice error={error} success={success}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Requests" value={records.length}/><Metric label="Approved" value={records.filter(r=>r.status==='approved').length} tone="emerald"/><Metric label="Pending" value={records.filter(r=>r.status==='pending_outbound'||r.status==='draft').length} tone="amber"/><Metric label="Sunset paused" value={records.filter(r=>r.status==='paused_by_sunset').length} tone="rose"/></div>
    <section className={panel+' space-y-3'}><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-mono text-[10px] uppercase tracking-widest text-amber-300">Launch state</p><h3 className="mt-1 text-base font-semibold text-slate-100">{launchGovernance.status.replaceAll('_',' ')}</h3></div><StatusPill value={sunset?'sunset_triggered':launchGovernance.status}/></div><p className="leading-relaxed text-slate-400">{launchGovernance.notes||'No launch governance note recorded.'}</p><p className="text-[10px] text-slate-500">Declared by {launchGovernance.declared_by||'Not declared'} · {launchGovernance.declared_at?new Date(launchGovernance.declared_at).toLocaleString():'No declaration timestamp'} · Sunset: {sunset?'Triggered':'Not triggered'}</p>{owner&&<form onSubmit={updateLaunch} className="space-y-2 border-t border-slate-800 pt-3"><label className="block text-slate-300">Owner launch declaration</label><select className={field} value={status} onChange={e=>setStatus(e.target.value as typeof status)}>{(['pre_launch','prototype','beta','partial_rollout','full_launch_operational'] as const).map(v=><option key={v} value={v}>{v.replaceAll('_',' ')}</option>)}</select><textarea className={field} value={launchNotes} onChange={e=>setLaunchNotes(e.target.value)} placeholder="Owner rationale and evidence"/><button className={ownerButton} disabled={busy}>Record Owner launch status</button></form>}</section>
    {!canManageSponsorship && <p className={panel+' text-slate-400'}>Sponsorship management requires explicit Owner clearance. This view is read-only until authorized.</p>}<form hidden={!canManageSponsorship} onSubmit={create} className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Register a support opportunity</h3><div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><input className={field} required value={sponsor} onChange={e=>setSponsor(e.target.value)} placeholder="Sponsor / organisation"/><select className={field} value={category} onChange={e=>setCategory(e.target.value as typeof category)}><option value="research_grant">Research grant</option><option value="compute_credits">Compute credits</option><option value="ecosystem_partner">Ecosystem partner</option><option value="infrastructure">Infrastructure</option></select><input className={field} value={scope} onChange={e=>setScope(e.target.value)} placeholder="Target scope"/><input className={field} value={support} onChange={e=>setSupport(e.target.value)} placeholder="Requested support"/></div><textarea className={field} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Fit, expected benefit, restrictions and due diligence notes"/><div className="flex flex-wrap items-center justify-between gap-2"><p className="max-w-2xl text-[10px] text-slate-500">This records an internal request only. It does not contact a sponsor, share project information or authorize commercialization.</p><button className={primaryButton} disabled={busy||!sponsor.trim()}>Record request</button></div></form>
    <div className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Sponsorship ledger</h3>{records.length?records.map(r=><article key={r.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><h4 className="font-semibold text-slate-100">{r.sponsor_name}</h4><p className="mt-1 text-slate-500">{r.category.replaceAll('_',' ')} · {r.target_scope}</p></div><StatusPill value={r.status}/></div><div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2"><p className="text-slate-400">Requested: <span className="text-slate-200">{r.requested_support}</span></p><p className="text-slate-400">Internal fit score: <span className="text-cyan-200">{r.fit_score}/100</span></p></div>{r.notes&&<p className="mt-2 text-slate-500">{r.notes}</p>}{owner&&<div className="mt-3 flex flex-wrap gap-2">{(['approved','pending_outbound','paused_by_sunset','closed','rejected'] as const).filter(v=>v!==r.status).map(v=><button key={v} className={v==='approved'?ownerButton:subtleButton} disabled={busy||sunset&&v==='approved'} onClick={()=>void updateRecord(r,v)}>{v.replaceAll('_',' ')}</button>)}</div>}</article>):<p className="py-8 text-center text-slate-500">No sponsorship records are available.</p>}</div>
    <p className="text-[10px] leading-relaxed text-slate-500">The full-launch sunset is enforced by the server. External sharing, commercialization and sponsor contact remain separate Owner-controlled decisions.</p>
  </div>;
};
