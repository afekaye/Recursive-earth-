import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, AppWindow, Bell, Check, ChevronRight, CircleHelp,
  Clock3, CloudOff, Database, FileCode2, FileText, Folder, HardDrive,
  Heart, LockKeyhole, Network, Pin, RefreshCw, Search, Settings2, ShieldCheck,
  SlidersHorizontal, Wifi, WifiOff, X
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  AuditLogEntry, ConnectionGovernanceChannel, DescendantApp, DesktopUserPreferences,
  EcosystemSector, EcosystemUser, OfflineMutation, PlatformPolicies,
  QuantumExperimentRecord, ReverseEngineeringCase
} from '../../types/recursiveEarth';
import type { DesktopAppDefinition } from '../../lib/desktopRegistry';
import type { DesktopWindowState } from './WindowManager';
import { useDurableDraft } from '../../lib/useDurableDraft';

const panel = 'rounded-xl border border-slate-800 bg-[#0D111A] p-4 sm:p-5';
const field = 'w-full min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-500/70';
const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40';
const activeButton = 'inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200';
const statusTone = (value: string) => ['approved','authorized','active','online','allowed','last_successful_sync'].includes(value) ? 'text-emerald-300' : ['blocked','revoked','denied','critical','suspended','conflict_review'].includes(value) ? 'text-rose-300' : 'text-amber-300';

function Empty({ title, detail }: { title: string; detail: string }) {
  return <div className="rounded-lg border border-dashed border-slate-800 px-4 py-8 text-center"><CircleHelp className="mx-auto mb-2 h-5 w-5 text-slate-600"/><p className="font-medium text-slate-300">{title}</p><p className="mt-1 text-[11px] text-slate-500">{detail}</p></div>;
}
function Heading({ icon: Icon, title, description, right }: { icon: React.ElementType; title: string; description: string; right?: React.ReactNode }) {
  return <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex items-start gap-3"><div className="rounded-xl border border-cyan-500/25 bg-cyan-500/10 p-2.5 text-cyan-300"><Icon className="h-5 w-5"/></div><div><h2 className="text-lg font-semibold text-slate-100">{title}</h2><p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-400">{description}</p></div></div>{right}</div>;
}
function Metric({ label, value, tone='text-cyan-300' }: { label:string; value:React.ReactNode; tone?:string }) {
  return <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3"><p className="text-[10px] uppercase tracking-wider text-slate-500">{label}</p><p className={`mt-1 text-xl font-semibold tabular-nums ${tone}`}>{value}</p></div>;
}

export const AppManagerApp: React.FC<{
  registry: DesktopAppDefinition[];
  windows: DesktopWindowState[];
  preferences: DesktopUserPreferences;
  onOpenApp: (targetId:string)=>void;
  onFocusWindow: (instanceId:string)=>void;
  onCloseWindow: (instanceId:string)=>void;
  onToggleFavorite: (appId:string)=>Promise<void>;
  onTogglePin: (appId:string)=>Promise<void>;
}> = ({registry,windows,preferences,onOpenApp,onFocusWindow,onCloseWindow,onToggleFavorite,onTogglePin}) => {
  const [query,setQuery]=useState('');
  const [tab,setTab]=useState<'all'|'running'|'favorites'|'pinned'>('all');
  const visible=useMemo(()=>registry.filter(app=>{
    const matches=[app.title,app.subtitle,app.id,...app.keywords].join(' ').toLowerCase().includes(query.toLowerCase());
    const running=windows.some(w=>w.appId===app.id);
    return matches&&(tab==='all'||tab==='running'&&running||tab==='favorites'&&preferences.favorite_app_ids.includes(app.id)||tab==='pinned'&&preferences.pinned_app_ids.includes(app.id));
  }),[registry,windows,preferences,query,tab]);
  return <div className="space-y-5 text-xs"><Heading icon={AppWindow} title="Application Manager" description="Discover installed sector, system and descendant applications; manage favourites, pinned shortcuts and active windows without bypassing application authorization." right={<span className="font-mono text-[10px] text-slate-500">{registry.length} available · {windows.length} windows</span>}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Available apps" value={registry.length}/><Metric label="Running windows" value={windows.length}/><Metric label="Favourites" value={preferences.favorite_app_ids.length} tone="text-amber-300"/><Metric label="Pinned" value={preferences.pinned_app_ids.length} tone="text-emerald-300"/></div>
    <div className={panel+' space-y-3'}><input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search app name, sector, purpose or keyword…"/><div className="flex flex-wrap gap-2">{(['all','running','favorites','pinned'] as const).map(v=><button key={v} className={tab===v?activeButton:button} onClick={()=>setTab(v)}>{v==='all'?'All apps':v==='running'?'Running':v==='favorites'?'Favourites':'Pinned'}</button>)}</div>
      {visible.length? <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{visible.map(app=>{const running=windows.filter(w=>w.appId===app.id);const fav=preferences.favorite_app_ids.includes(app.id);const pinned=preferences.pinned_app_ids.includes(app.id);return <article key={app.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="font-semibold text-slate-100">{app.title}</h3><p className="mt-1 text-slate-500">{app.subtitle}</p><p className="mt-2 font-mono text-[9px] uppercase text-slate-600">{app.category} · {app.id}</p></div><span className={`rounded-md px-2 py-1 text-[9px] uppercase ${app.ownerOnly?'bg-amber-500/10 text-amber-300':'bg-slate-800 text-slate-400'}`}>{app.ownerOnly?'Owner':'Contained'}</span></div><div className="mt-3 flex flex-wrap items-center gap-2"><button className={activeButton} onClick={()=>onOpenApp(app.id)}>{running.length?'Focus / Open':'Open app'}<ChevronRight className="h-3 w-3"/></button><button className={button} onClick={()=>void onToggleFavorite(app.id)} title="Toggle favourite"><Heart className={`h-3.5 w-3.5 ${fav?'fill-rose-400 text-rose-400':''}`}/>{fav?'Favourited':'Favourite'}</button><button className={button} onClick={()=>void onTogglePin(app.id)} title="Toggle pinned shortcut"><Pin className={`h-3.5 w-3.5 ${pinned?'text-cyan-300':''}`}/>{pinned?'Pinned':'Pin'}</button></div>{running.length>0&&<div className="mt-3 space-y-1 border-t border-slate-800 pt-2">{running.map(w=><div key={w.instanceId} className="flex items-center justify-between gap-2 text-[10px]"><button className="truncate text-cyan-300 hover:text-cyan-200" onClick={()=>onFocusWindow(w.instanceId)}>{w.title} · {w.isMinimized?'minimized':'open'}{w.isDirty?' · unsaved':''}</button>{!w.isDirty&&<button className="text-slate-500 hover:text-rose-300" onClick={()=>onCloseWindow(w.instanceId)}>Close</button>}{w.isDirty&&<span className="text-amber-300">Unsaved work protected</span>}</div>)}</div>}</article>})}</div>:<Empty title="No matching applications" detail="Change the search or select another application group."/>}
    </div><p className="text-[10px] text-slate-500">Owner-only applications are included only when the server-derived desktop registry grants access. Dirty windows cannot be closed from this manager.</p>
  </div>;
};

export const ConnectionGovernanceApp: React.FC<{
  user:EcosystemUser; channels:ConnectionGovernanceChannel[]; sectors:EcosystemSector[]; descendants:DescendantApp[]; onRefresh:()=>Promise<void>;
}> = ({user,channels,sectors,descendants,onRefresh}) => {
  const [query,setQuery]=useState(''); const [status,setStatus]=useState('all');
  const visible=channels.filter(c=>(status==='all'||c.status===status)&&[c.name,c.source_label,c.target_label,c.direction,c.data_scope,c.connector_key||''].join(' ').toLowerCase().includes(query.toLowerCase()));
  return <div className="space-y-5 text-xs"><Heading icon={Network} title="Connection Governance Gateway" description="Inspect internal and external integration channels, authorization state, data scope, quotas and isolation. This view is deliberately read-only; channel creation and privileged changes require the dedicated Owner governance workflow." right={<button className={button} onClick={()=>void onRefresh()}><RefreshCw className="h-3.5 w-3.5"/>Refresh</button>}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Channels" value={channels.length}/><Metric label="Approved" value={channels.filter(c=>c.status==='approved').length} tone="text-emerald-300"/><Metric label="Review required" value={channels.filter(c=>c.status==='owner_review_required').length} tone="text-amber-300"/><Metric label="Blocked / revoked" value={channels.filter(c=>['blocked','revoked','suspended'].includes(c.status)).length} tone="text-rose-300"/></div>
    <div className={panel+' space-y-3'}><div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_200px]"><input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search channels, endpoints, connector or data scope…"/><select className={field} value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All channel states</option>{(['approved','owner_review_required','suspended','blocked','revoked'] as const).map(v=><option key={v} value={v}>{v.replaceAll('_',' ')}</option>)}</select></div>
    {visible.length?visible.map(c=><article key={c.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-100">{c.name}</h3><span className={statusTone(c.status)}>{c.status.replaceAll('_',' ')}</span></div><div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2"><p className="text-slate-400">Source: <span className="text-slate-200">{c.source_label}</span></p><p className="text-slate-400">Target: <span className="text-slate-200">{c.target_label}</span></p><p className="text-slate-400">Direction: {c.direction.replaceAll('_',' ')}</p><p className="text-slate-400">Boundary: {c.boundary_type||'legacy / unspecified'}</p><p className="text-slate-400">Connector: {c.connector_key||'Internal'}</p><p className="text-slate-400">Auth: {c.auth_mechanism||'Internal bus'}</p></div><div className="mt-3 rounded-md bg-slate-900 p-2"><p className="text-slate-500">Declared data scope</p><p className="mt-1 text-slate-200">{c.data_scope}</p><p className="mt-2 text-[10px] text-slate-500">{c.data_sharing_restriction||c.notes}</p></div><div className="mt-3 flex flex-wrap gap-3 text-[10px] text-slate-400"><span>Read: {c.can_read?'yes':'no'}</span><span>Write: {c.can_write?'yes':'no'}</span><span>Owner approved: {c.owner_approved?'yes':'no'}</span><span>Isolation: {c.isolation_enforced?'enforced':'not confirmed'}</span><span>Usage: {c.usage_count??0}/{c.daily_usage_quota??'—'}</span></div>{c.last_error&&<p className="mt-2 text-rose-300">Last error: {c.last_error}</p>}</article>):<p className="py-8 text-center text-slate-500">No channels match this filter.</p>}</div>
    <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[10px] text-amber-100/80"><ShieldCheck className="mr-1 inline h-3.5 w-3.5"/> {user.role==='owner'?'Owner authority remains the sole primary decision authority.':'Your view is limited to channels visible under your current authorization.'} Sector catalogue: {sectors.length} · Descendant catalogue: {descendants.length}. No channel settings were changed.</div>
  </div>;
};

export const FilesManagerApp: React.FC<{
  user:EcosystemUser; descendants:DescendantApp[]; quantumExperiments:QuantumExperimentRecord[]; reCases:ReverseEngineeringCase[];
  onDirtyChange:(dirty:boolean)=>void; onOpenApp:(targetId:string)=>void;
}> = ({user,descendants,quantumExperiments,reCases,onDirtyChange,onOpenApp}) => {
  const storageKey=`recursive-earth:scratchpad:${user.id}`;
  const durable = useDurableDraft(storageKey, '');
  const draft = durable.value;
  const setDraft = durable.setValue;
  const [saved,setSaved]=useState('');
  const [query,setQuery]=useState('');
  const [error,setError]=useState<string|null>(null);
  const legacyScratchpad = useRef<string | null>(null);
  const legacyMigrationStarted = useRef(false);
  useEffect(()=>{
    if(durable.status!=='saved'||durable.lastSavedAt!==null||legacyMigrationStarted.current)return;
    legacyMigrationStarted.current=true;
    try {
      const legacy=window.localStorage.getItem(storageKey);
      if(legacy!==null&&legacy.length>0){legacyScratchpad.current=legacy;setDraft(legacy);}
    } catch {
      setError('Legacy browser scratchpad could not be read. The previous local storage may be unavailable.');
    }
  },[durable.status,durable.lastSavedAt,storageKey]);
  useEffect(()=>{
    if(durable.status==='saved')setSaved(draft);
    if(durable.status==='saved'&&durable.lastSavedAt&&legacyScratchpad.current===draft){
      try{window.localStorage.removeItem(storageKey);legacyScratchpad.current=null;}catch{/* Keep the legacy copy if cleanup is blocked. */}
    }
  },[durable.status,durable.lastSavedAt,draft,storageKey]);
  useEffect(()=>{onDirtyChange(durable.status==='saving'||durable.status==='error');},[durable.status,onDirtyChange]);
  const artifacts=useMemo(()=>[
    ...descendants.map(d=>({id:d.id,title:d.name,kind:'Descendant application',detail:`v${d.version} · Gen ${d.generation_number}`,search:[d.name,d.slug,d.purpose,d.owner_name].join(' '),target:'app:descendants'})),
    ...quantumExperiments.map(q=>({id:q.id,title:q.title,kind:'Quantum experiment',detail:`${q.paradigm} · ${q.qubit_count} qubits`,search:[q.title,q.paradigm,q.created_by].join(' '),target:'app:quantum'})),
    ...reCases.map(r=>({id:r.id,title:r.title,kind:'Reverse engineering case',detail:`${r.analysis_type} · ${r.status}`,search:[r.title,r.analysis_type,r.input_summary].join(' '),target:'app:reverse_engineering'}))
  ],[descendants,quantumExperiments,reCases]);
  const visible=artifacts.filter(a=>[a.title,a.kind,a.detail,a.search].join(' ').toLowerCase().includes(query.toLowerCase()));
  const save=()=>{setError(null);void durable.saveNow().then((ok)=>{if(!ok)setError('Could not persist this draft locally. Keep this window open and copy the text before leaving.');});};
  const discard=()=>{if(!window.confirm('Restore the last automatically saved scratchpad draft?'))return;setDraft(saved);};
  return <div className="space-y-5 text-xs"><Heading icon={Folder} title="File & Artifact Manager" description="A governed index of Recursive Earth artifacts plus a private local scratchpad. Source files and protected manifests are not exposed by this catalogue; exports remain governed by server policy."/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3"><Metric label="Descendant apps" value={descendants.length}/><Metric label="Quantum records" value={quantumExperiments.length}/><Metric label="RE cases" value={reCases.length}/></div>
    {error&&<p className="rounded-lg border border-rose-700/50 bg-rose-950/30 p-3 text-rose-200">{error}</p>}
    <div className={panel+' space-y-3'}><div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-slate-100">Artifact catalogue</h3><span className="text-[10px] text-slate-500">Metadata only · {visible.length} results</span></div><input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search available artifact metadata…"/>{visible.length?visible.slice(0,100).map(a=><button key={a.kind+a.id} className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-left hover:bg-slate-900" onClick={()=>onOpenApp(a.target)}><span className="min-w-0"><span className="block truncate font-medium text-slate-200">{a.title}</span><span className="mt-1 block text-[10px] text-slate-500">{a.kind} · {a.detail}</span></span><ChevronRight className="h-4 w-4 shrink-0 text-slate-500"/></button>):<p className="py-5 text-center text-slate-500">No artifact metadata matches.</p>}</div>
    <section className={panel+' space-y-3'}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-100">Private scratchpad</h3><span className={draft!==saved?'text-amber-300':'text-emerald-300'}>{durable.status==='saving'?'Saving…':durable.status==='error'?'Save failed':durable.status==='restoring'?'Restoring…':'Saved locally'}</span></div><textarea className={field+' min-h-48 resize-y font-mono text-xs'} value={draft} onChange={e=>setDraft(e.target.value)} placeholder="Write working notes, plans or non-sensitive drafts. This scratchpad is stored in this browser only; it is not a server backup."/><div className="flex flex-wrap gap-2"><button className={activeButton} onClick={save}><Check className="h-3.5 w-3.5"/>Save locally</button><button className={button} disabled={draft===saved} onClick={discard}>Discard changes</button><button className={button} onClick={()=>onOpenApp('app:reverse_engineering')}>Open analysis workspace</button></div><p className="text-[10px] leading-relaxed text-slate-500">Drafts are autosaved to this browser's IndexedDB and restored when this workspace reopens. They are not a secure vault or cross-device sync. Do not put credentials, secrets or protected source material here.</p></section>
  </div>;
};

export const NotificationsCenterApp: React.FC<{
  auditLogs:AuditLogEntry[]; offlineQueue:OfflineMutation[]; isOnline:boolean; onMarkAllRead:()=>void;
}> = ({auditLogs,offlineQueue,isOnline,onMarkAllRead}) => {
  const [filter,setFilter]=useState('all');
  const alerts=auditLogs.filter(l=>l.outcome==='denied'||l.severity!=='info').map(l=>({id:l.id,title:l.event_type,detail:l.details,when:l.created_at,severity:l.severity,source:l.resource_type,outcome:l.outcome}));
  const visible=alerts.filter(a=>filter==='all'||a.severity===filter);
  return <div className="space-y-5 text-xs"><Heading icon={Bell} title="Notifications & Audit Alerts" description="Security decisions, governance events and offline mutation status. This interface does not hide denied events or alter the audit record." right={<button className={button} onClick={onMarkAllRead}><Check className="h-3.5 w-3.5"/>Mark reviewed</button>}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Security / audit alerts" value={alerts.length} tone={alerts.length?'text-amber-300':'text-emerald-300'}/><Metric label="Critical" value={alerts.filter(a=>a.severity==='critical').length} tone="text-rose-300"/><Metric label="Queued mutations" value={offlineQueue.length} tone="text-cyan-300"/><Metric label="Connectivity" value={isOnline?'Online':'Offline'} tone={isOnline?'text-emerald-300':'text-amber-300'}/></div>
    <div className={panel+' space-y-3'}><div className="flex flex-wrap gap-2">{(['all','warning','critical'] as const).map(v=><button key={v} className={filter===v?activeButton:button} onClick={()=>setFilter(v)}>{v==='all'?'All alerts':v}</button>)}</div>{visible.length?visible.slice(0,100).map(a=><article key={a.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-slate-200">{a.title}</p><span className={statusTone(a.severity)}>{a.severity} · {a.outcome}</span></div><p className="mt-2 leading-relaxed text-slate-400">{a.detail}</p><p className="mt-2 font-mono text-[9px] text-slate-600">{a.source} · {new Date(a.when).toLocaleString()}</p></article>):<p className="py-6 text-center text-slate-500">No alerts in this view.</p>}</div>
    <div className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Offline mutation queue</h3>{offlineQueue.length?offlineQueue.map(m=><article key={m.id} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap justify-between gap-2"><p className="font-semibold text-slate-200">{m.label}</p><span className={statusTone(m.status||'pending')}>{m.status||'pending'}</span></div><p className="mt-1 font-mono text-[10px] text-slate-500">{m.method} {m.endpoint}</p><p className="mt-1 text-[10px] text-slate-500">Attempts: {m.retry_count??0} · Created: {new Date(m.created_at).toLocaleString()}</p>{m.last_error&&<p className="mt-2 text-rose-300">{m.last_error}</p>}</article>):<p className="py-5 text-center text-slate-500">No pending offline mutations.</p>}</div>
  </div>;
};

export const SecurityPermissionsApp: React.FC<{user:EcosystemUser;policies:PlatformPolicies;onOpenOwnerConsole:()=>void}> = ({user,policies,onOpenOwnerConsole}) => {
  const permissions=Object.entries(user.permissions).sort(([a],[b])=>a.localeCompare(b));
  const policyItems:[string,boolean][]=[
    ['New descendants',policies.allow_new_descendants],['External integrations',policies.allow_external_integrations],['Commercialization',policies.allow_commercialization],['Protected exports',policies.allow_protected_exports],['Cross-user sharing',policies.allow_cross_user_sharing],['Quantum hardware connectors',policies.allow_quantum_hardware_connectors],['Owner approval for reverse engineering',policies.require_owner_approval_for_re],['WILL assistant',Boolean(policies.allow_will_assistant)],['External social bridges',Boolean(policies.allow_social_external_bridges)],['Sponsorship intelligence',Boolean(policies.allow_sponsorship_intelligence)],['OS interoperability',Boolean(policies.allow_os_interoperability)]
  ];
  return <div className="space-y-5 text-xs"><Heading icon={LockKeyhole} title="Security & Permissions" description="A transparent view of effective account capabilities and global platform policies. This screen is read-only: it cannot elevate privileges, edit policies or override server-side access checks." right={user.role==='owner'?<button className={activeButton} onClick={onOpenOwnerConsole}><ShieldCheck className="h-3.5 w-3.5"/>Owner console</button>:<span className="rounded-full border border-amber-500/30 px-3 py-1.5 text-[10px] text-amber-200">Read-only</span>}/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3"><Metric label="Account role" value={user.role.toUpperCase()} tone={user.role==='owner'?'text-amber-300':'text-cyan-300'}/><Metric label="Clearance tier" value={user.clearance_tier}/><Metric label="Capabilities" value={permissions.length}/></div>
    <section className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Account capability matrix</h3>{permissions.map(([key,value])=><div key={key} className="flex items-center justify-between gap-3 border-b border-slate-800/70 py-2 last:border-0"><span className="font-mono text-[10px] text-slate-400">{key}</span><span className={value?'text-emerald-300':'text-slate-500'}>{value?'Granted':'Not granted'}</span></div>)}</section>
    <section className={panel+' space-y-3'}><div className="flex items-center justify-between"><h3 className="font-semibold text-slate-100">Global platform policy</h3><span className="text-[10px] text-slate-500">Server authoritative</span></div>{policyItems.map(([label,value])=><div key={label} className="flex items-center justify-between gap-3 border-b border-slate-800/70 py-2 last:border-0"><span className="text-slate-300">{label}</span><span className={value?'text-emerald-300':'text-amber-300'}>{value?'Enabled':'Disabled'}</span></div>)}<p className="text-[10px] text-slate-500">Release channel: {policies.architecture_release_channel} · Last policy update: {new Date(policies.updated_at).toLocaleString()}</p></section>
    <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-3 leading-relaxed text-rose-100/80"><AlertTriangle className="mr-1 inline h-3.5 w-3.5"/> A visible capability is not a promise that every action is available. Each API rechecks identity, permission, resource scope and Owner policy at execution time.</div>
  </div>;
};

export const UniversalSearchApp: React.FC<{
  registry:DesktopAppDefinition[];sectors:EcosystemSector[];descendants:DescendantApp[];quantumExperiments:QuantumExperimentRecord[];reCases:ReverseEngineeringCase[];onOpenApp:(targetId:string)=>void;
}> = ({registry,sectors,descendants,quantumExperiments,reCases,onOpenApp}) => {
  const [query,setQuery]=useState('');const [kind,setKind]=useState('all');
  const results=useMemo(()=>{
    const entries=[
      ...registry.map(a=>({id:a.id,title:a.title,kind:'Application',detail:a.subtitle,target:a.id,hay:[a.title,a.subtitle,a.id,...a.keywords].join(' ')})),
      ...sectors.map(s=>({id:s.id,title:s.name,kind:'Sector',detail:`${s.code} · ${s.status} · ${s.access_policy}`,target:'app:overview',hay:[s.name,s.code,s.description,s.status].join(' ')})),
      ...descendants.map(d=>({id:d.id,title:d.name,kind:'Descendant',detail:`v${d.version} · generation ${d.generation_number} · ${d.ecosystem_face||'positive'}`,target:`descendant:${d.id}`,hay:[d.name,d.slug,d.purpose,d.owner_name].join(' ')})),
      ...quantumExperiments.map(q=>({id:q.id,title:q.title,kind:'Quantum experiment',detail:`${q.paradigm} · ${q.qubit_count} qubits`,target:'app:quantum',hay:[q.title,q.paradigm,q.created_by].join(' ')})),
      ...reCases.map(r=>({id:r.id,title:r.title,kind:'RE case',detail:`${r.analysis_type} · ${r.status}`,target:'app:reverse_engineering',hay:[r.title,r.input_summary,r.analysis_type].join(' ')}))
    ];
    return entries.filter(e=>(kind==='all'||e.kind===kind)&&(!query.trim()||e.hay.toLowerCase().includes(query.toLowerCase()))).slice(0,100);
  },[registry,sectors,descendants,quantumExperiments,reCases,query,kind]);
  return <div className="space-y-5 text-xs"><Heading icon={Search} title="Universal Search" description="Search the authorized application registry, sectors, descendants, quantum experiments and reverse-engineering cases. Results open within the contained desktop environment."/>
    <div className={panel+' space-y-3'}><input autoFocus className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search Recursive Earth…"/><div className="flex flex-wrap gap-2">{['all','Application','Sector','Descendant','Quantum experiment','RE case'].map(v=><button key={v} className={kind===v?activeButton:button} onClick={()=>setKind(v)}>{v==='all'?'All categories':v}</button>)}</div><p className="text-[10px] text-slate-500">{results.length} matching records · maximum 100 displayed</p>{results.length?results.map(r=><button key={r.kind+r.id} className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-left hover:bg-slate-900" onClick={()=>onOpenApp(r.target)}><span className="min-w-0"><span className="block truncate font-semibold text-slate-200">{r.title}</span><span className="mt-1 block text-[10px] text-slate-500">{r.kind} · {r.detail}</span></span><ChevronRight className="h-4 w-4 shrink-0 text-cyan-400"/></button>):<p className="py-8 text-center text-slate-500">No results. Try a broader term or another category.</p>}</div>
  </div>;
};

export const SystemMonitorApp: React.FC<{
  windows:DesktopWindowState[];isOnline:boolean;onFocusWindow:(instanceId:string)=>void;onCloseWindow:(instanceId:string)=>void;
}> = ({windows,isOnline,onFocusWindow,onCloseWindow}) => {
  const visible=[...windows].sort((a,b)=>b.zIndex-a.zIndex);
  const dirty=windows.filter(w=>w.isDirty);
  return <div className="space-y-5 text-xs"><Heading icon={Activity} title="System Monitor" description="Live client-side desktop window and connectivity telemetry. Server, database and memory metrics are intentionally not fabricated when they are not supplied to this component."/>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4"><Metric label="Open windows" value={windows.length}/><Metric label="Unsaved workspaces" value={dirty.length} tone={dirty.length?'text-amber-300':'text-emerald-300'}/><Metric label="Connectivity" value={isOnline?'Online':'Offline'} tone={isOnline?'text-emerald-300':'text-rose-300'}/><Metric label="Minimized" value={windows.filter(w=>w.isMinimized).length}/></div>
    <div className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Window process table</h3>{visible.length?visible.map(w=><article key={w.instanceId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="min-w-0"><p className="truncate font-semibold text-slate-200">{w.title}</p><p className="mt-1 font-mono text-[9px] text-slate-500">{w.appId} · z-index {w.zIndex} · {w.isMaximized?'maximized':w.isMinimized?'minimized':'windowed'}</p><p className={w.isDirty?'mt-1 text-amber-300':'mt-1 text-emerald-300'}>{w.isDirty?'Unsaved work — protected':'No unsaved changes reported'}</p></div><div className="flex gap-2"><button className={button} onClick={()=>onFocusWindow(w.instanceId)}>Focus</button>{!w.isDirty&&<button className={button} onClick={()=>onCloseWindow(w.instanceId)}>Close</button>}</div></article>):<Empty title="No active windows" detail="Open an application from the desktop launcher to begin."/>}</div>
    <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3"><p className="font-semibold text-slate-200">Telemetry boundary</p><p className="mt-1 leading-relaxed text-slate-500">This monitor reports only data available to the desktop: window state, dirty-state indicators and browser connectivity. It does not claim access to host CPU, memory, Supabase health or server process internals.</p></div>
  </div>;
};

export const SettingsPersonalizationApp: React.FC<{
  preferences:DesktopUserPreferences;registry:DesktopAppDefinition[];offlineQueue:OfflineMutation[];lastSyncedAt:string|null;
  onUpdatePreferences:(patch:Partial<DesktopUserPreferences>)=>Promise<void>;onResetWindowLayout:()=>void;
}> = ({preferences,registry,offlineQueue,lastSyncedAt,onUpdatePreferences,onResetWindowLayout}) => {
  const [busy,setBusy]=useState(false);const [error,setError]=useState<string|null>(null);const [success,setSuccess]=useState<string|null>(null);
  const update=async(patch:Partial<DesktopUserPreferences>)=>{setBusy(true);setError(null);setSuccess(null);try{await onUpdatePreferences(patch);setSuccess('Desktop preference saved.');}catch(e){setError(e instanceof Error?e.message:'Preference update failed.');}finally{setBusy(false);}};
  const themes:[DesktopUserPreferences['theme'],string,string][]=[['sovereign-obsidian','Sovereign Obsidian','Deep obsidian · cyan'],['quantum-cryostat','Quantum Cryostat','Cryogenic · emerald'],['afekaye-amber','AFEKAYE Monolith','Owner gold · obsidian'],['lunar-slate','Lunar Horizon','High-contrast slate']];
  const toggle=(key:'compact_dock'|'show_desktop_clock_widget')=>void update({[key]:!preferences[key]});
  return <div className="space-y-5 text-xs"><Heading icon={Settings2} title="Settings & Personalisation" description="Personal desktop appearance, launcher shortcuts and local workspace preferences. These controls do not modify global policy, account permissions or application data."/>
    {error&&<p className="rounded-lg border border-rose-700/50 bg-rose-950/30 p-3 text-rose-200">{error}</p>}{success&&<p className="rounded-lg border border-emerald-700/50 bg-emerald-950/30 p-3 text-emerald-200">{success}</p>}
    <section className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Desktop theme</h3><div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{themes.map(([id,name,detail])=><button key={id} disabled={busy} onClick={()=>void update({theme:id})} className={`rounded-lg border p-3 text-left ${preferences.theme===id?'border-cyan-500/50 bg-cyan-500/10':'border-slate-800 bg-slate-950'}`}><p className="font-semibold text-slate-200">{name}</p><p className="mt-1 text-[10px] text-slate-500">{detail}</p>{preferences.theme===id&&<p className="mt-2 text-[10px] text-cyan-300">Currently active</p>}</button>)}</div></section>
    <section className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Workspace behaviour</h3>{([{key:'compact_dock',label:'Compact application dock',detail:'Reduce dock footprint on smaller screens.'},{key:'show_desktop_clock_widget',label:'Desktop clock widget',detail:'Show the clock widget on the desktop.'}] as const).map(item=><div key={item.key} className="flex items-center justify-between gap-3 border-b border-slate-800 py-2 last:border-0"><div><p className="font-medium text-slate-200">{item.label}</p><p className="mt-1 text-[10px] text-slate-500">{item.detail}</p></div><button disabled={busy} onClick={()=>toggle(item.key)} className={preferences[item.key]?activeButton:button}>{preferences[item.key]?'Enabled':'Disabled'}</button></div>)}</section>
    <section className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Launcher organisation</h3><p className="text-slate-500">Pinned apps: {preferences.pinned_app_ids.length} · Favourites: {preferences.favorite_app_ids.length} · Recent apps: {preferences.recent_app_ids.length} · Registry: {registry.length}</p><div className="flex flex-wrap gap-2">{preferences.pinned_app_ids.map(id=><span key={id} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] text-slate-300">{registry.find(a=>a.id===id)?.shortTitle||id}</span>)}</div></section>
    <section className={panel+' space-y-3'}><h3 className="font-semibold text-slate-100">Offline and recovery status</h3><div className="grid grid-cols-1 gap-2 sm:grid-cols-2"><Metric label="Queued mutations" value={offlineQueue.length} tone={offlineQueue.length?'text-amber-300':'text-emerald-300'}/><Metric label="Last successful sync" value={lastSyncedAt?new Date(lastSyncedAt).toLocaleString():'Not recorded'}/></div><button className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-200" onClick={()=>{if(window.confirm('Reset desktop window layout? Clean windows will close. Any window marked Unsaved will remain open.'))onResetWindowLayout();}}>Reset window layout</button></section>
    <p className="text-[10px] text-slate-500">Preference updates are sent through the existing authenticated desktop preference handler. The app registry and server-side authorization remain unchanged.</p>
  </div>;
};
