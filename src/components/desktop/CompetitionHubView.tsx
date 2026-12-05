import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { useDirtySignal } from '../../lib/useDirtySignal';
import type { CompetitionKind, CompetitionProgram, EcosystemUser } from '../../types/recursiveEarth';

interface Props { user: EcosystemUser; onRefresh: () => Promise<void>; onDirtyChange?: (dirty: boolean) => void; }
const KINDS: { value: CompetitionKind; label: string }[] = [
  { value: 'currency_artwork', label: 'Currency Artwork' },
  { value: 'monthly_advertiser', label: 'Monthly Advertiser' },
  { value: 'video_ambassador', label: 'Video Ambassador' },
  { value: 'farmer_of_the_year', label: 'Farmer of the Year' },
];
const METRICS: Record<CompetitionKind, { key: string; label: string }[]> = {
  currency_artwork: [{key:'views',label:'Artwork views'},{key:'votes',label:'Community votes'},{key:'downloads',label:'Downloads'}],
  monthly_advertiser: [{key:'impressions',label:'Ad impressions'},{key:'clicks',label:'Clicks'},{key:'conversions',label:'Conversions'}],
  video_ambassador: [{key:'views',label:'Video views'},{key:'likes',label:'Likes'},{key:'comments',label:'Comments'},{key:'shares',label:'Shares'},{key:'watch_minutes',label:'Watch minutes'}],
  farmer_of_the_year: [{key:'production_kg',label:'Production (kg)'},{key:'quality_score',label:'Quality score'},{key:'sustainability_score',label:'Sustainability score'},{key:'on_time_deliveries',label:'On-time deliveries'}],
};
type EntryDraft = { title:string; description:string; url:string; metrics:Record<string,number>; allow_public_promotion:boolean };
const calculateIndicators = (kind:CompetitionKind, metrics:Record<string,number> = {}) => {
  const ratio = (numerator:number, denominator:number) => denominator > 0 ? `${((numerator/denominator)*100).toFixed(2)}%` : '—';
  if (kind === 'monthly_advertiser') return [
    `Click-through rate: ${ratio(metrics.clicks||0,metrics.impressions||0)}`,
    `Conversion rate: ${ratio(metrics.conversions||0,metrics.clicks||0)}`,
  ];
  if (kind === 'video_ambassador') return [
    `Engagement rate: ${ratio((metrics.likes||0)+(metrics.comments||0)+(metrics.shares||0),metrics.views||0)}`,
    `Average watch minutes/view: ${metrics.views>0 ? ((metrics.watch_minutes||0)/metrics.views).toFixed(2) : '—'}`,
  ];
  if (kind === 'currency_artwork') return [
    `Vote rate: ${ratio(metrics.votes||0,metrics.views||0)}`,
    `Download rate: ${ratio(metrics.downloads||0,metrics.views||0)}`,
  ];
  return [
    `Quality score: ${metrics.quality_score ?? '—'}`,
    `Sustainability score: ${metrics.sustainability_score ?? '—'}`,
  ];
};
const localDateTime = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const CompetitionHubView: React.FC<Props> = ({ user, onRefresh, onDirtyChange }) => {
  const isOwner = user.role === 'owner';
  const [programs, setPrograms] = useState<CompetitionProgram[]>([]);
  const [kind, setKind] = useState<CompetitionKind>('currency_artwork');
  const [title, setTitle] = useState('');
  const [period, setPeriod] = useState('');
  const [description, setDescription] = useState('');
  const [startAt, setStartAt] = useState(() => localDateTime(new Date()));
  const [endAt, setEndAt] = useState(() => localDateTime(new Date(Date.now()+30*86400000)));
  const [pool, setPool] = useState(1000);
  const [calendarYear, setCalendarYear] = useState(String(new Date().getFullYear()));
  const [entryDrafts, setEntryDrafts] = useState<Record<string,EntryDraft>>({});
  const [judgments, setJudgments] = useState<Record<string,{score:number;rank:number;prize:number;metrics_verified:boolean}>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const dirty = Boolean(kind !== 'currency_artwork' || title.trim() || period.trim() || description.trim() || pool !== 1000 ||
    Object.values(entryDrafts).some(x => x.title.trim() || x.description.trim() || x.url.trim() || Object.keys(x.metrics).length > 0 || x.allow_public_promotion));
  useDirtySignal(dirty, onDirtyChange);
  const patchEntry = (id:string, patch:Partial<EntryDraft>) => setEntryDrafts(prev=>({
    ...prev,[id]:{title:prev[id]?.title||'',description:prev[id]?.description||'',url:prev[id]?.url||'',metrics:prev[id]?.metrics||{},allow_public_promotion:prev[id]?.allow_public_promotion||false,...patch}
  }));

  const load = async () => {
    const result = await apiRequest<{competitions:CompetitionProgram[]}>('/api/competitions');
    setPrograms(result.competitions || []);
  };
  useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : 'Unable to load competitions.')); }, []);

  const run = async (action: () => Promise<void>, success: string) => {
    setBusy(true); setError(''); setMessage('');
    try { await action(); setMessage(success); await load(); await onRefresh(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Competition action failed.'); }
    finally { setBusy(false); }
  };

  const create = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiRequest('/api/owner/competitions', { method:'POST', body:{ mutation_id: crypto.randomUUID(),
        kind,title,period_key:period,description,start_at:new Date(startAt).toISOString(),
        end_at:new Date(endAt).toISOString(),prize_pool:pool,
      }});
      setTitle(''); setPeriod(''); setDescription('');
    }, 'Competition programme created as a draft. Activate it when ready to receive entries.');
  };

  const generateCalendar = () => {
    const year = Number(calendarYear);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) {
      setError('Enter a whole calendar year between 2000 and 2200.');
      return;
    }
    void run(async () => {
      const result = await apiRequest<{ created: number }>(`/api/owner/competitions/calendar/${year}/generate`, { method: 'POST', body:{ mutation_id: crypto.randomUUID() } });
      setMessage(`Generated ${result.created} draft programmes. All prize pools remain zero; no RECOIN was issued.`);
    }, 'Annual competition calendar generated.');
  };

  const setStatus = (p:CompetitionProgram,status:CompetitionProgram['status']) =>
    void run(async()=>{ await apiRequest(`/api/owner/competitions/${encodeURIComponent(p.id)}/status`,{method:'PATCH',body:{status, mutation_id: crypto.randomUUID()}}); },`Programme status changed to ${status}.`);

  const submit = (p:CompetitionProgram,event:React.FormEvent) => {
    event.preventDefault(); const draft=entryDrafts[p.id] || {title:'',description:'',url:'',metrics:{},allow_public_promotion:false};
    void run(async()=>{
      await apiRequest(`/api/competitions/${encodeURIComponent(p.id)}/entries`,{method:'POST',body:{ mutation_id: crypto.randomUUID(),
        title:draft.title,description:draft.description,submission_url:draft.url,
        performance_metrics:draft.metrics,allow_public_promotion:draft.allow_public_promotion,
      }});
      setEntryDrafts(prev=>({...prev,[p.id]:{title:'',description:'',url:'',metrics:{},allow_public_promotion:false}}));
    },'Entry submitted for Owner review.');
  };

  const judge = (p:CompetitionProgram,eid:string) => {
    const j=judgments[eid] || {score:0,rank:1,prize:0,metrics_verified:false};
    void run(async()=>{ await apiRequest(`/api/owner/competitions/${encodeURIComponent(p.id)}/entries/${encodeURIComponent(eid)}/judge`,{
      method:'PATCH',body:{mutation_id: crypto.randomUUID(),score:j.score,rank:j.rank,prize:j.prize,approved:true,metrics_verified:j.metrics_verified},
    }); },'Judgment saved. A separate Owner payout action is still required.');
  };
  const payout = (p:CompetitionProgram,eid:string) =>
    void run(async()=>{ await apiRequest(`/api/owner/competitions/${encodeURIComponent(p.id)}/entries/${encodeURIComponent(eid)}/payout`,{method:'POST',body:{mutation_id:crypto.randomUUID()}}); },'Owner-approved RECOIN prize issued and recorded.');
  const publishResults = (p:CompetitionProgram,published:boolean) =>
    void run(async()=>{ await apiRequest(`/api/owner/competitions/${encodeURIComponent(p.id)}/results`,{method:'PATCH',body:{published, mutation_id: crypto.randomUUID()}}); },
      published ? 'Consent-based leaderboard published.' : 'Public leaderboard withdrawn.');

  const totals = useMemo(()=>{
    const entries=programs.flatMap(p=>p.entries);
    const scored=entries.filter(e=>typeof e.score==='number');
    return {
      count:programs.length, paid:programs.reduce((n,p)=>n+p.paid_total,0),
      entries:entries.length, paidEntries:entries.filter(e=>e.status==='paid').length,
      averageScore:scored.length ? Math.round(scored.reduce((n,e)=>n+(e.score||0),0)/scored.length) : 0,
    };
  },[programs]);
  return <section className="space-y-4 text-xs">
    <div className="rounded-xl border border-amber-500/30 bg-[#0D111A] p-5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-amber-300">Creator, Advertiser &amp; Farmer Competitions</h3>
        <span className="font-mono text-slate-400">{totals.count} programmes · {totals.paid.toLocaleString()} RECOIN paid</span>
      </div>
      <p className="text-slate-400">Discover and enter curated competitions for currency artwork, advertising, video ambassadorship and farming. Entries are reviewed and ranked by the Owner. Prize-pool values are programme limits, not escrowed funds or guaranteed cash value. RECOIN is issued only after separate Owner approval and policy checks.</p>
    </div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
      <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3"><p className="text-slate-500">Entries received</p><p className="mt-1 text-lg font-bold text-slate-100">{totals.entries}</p></div>
      <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3"><p className="text-slate-500">Prizes paid</p><p className="mt-1 text-lg font-bold text-emerald-300">{totals.paidEntries}</p></div>
      <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3"><p className="text-slate-500">Average judged score</p><p className="mt-1 text-lg font-bold text-cyan-300">{totals.averageScore}/100</p></div>
      <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3"><p className="text-slate-500">Total RECOIN paid</p><p className="mt-1 text-lg font-bold text-amber-300">{totals.paid.toLocaleString()} RC</p></div>
    </div>
    {error && <div className="rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-rose-200">{error}</div>}
    {message && <div className="rounded-lg border border-emerald-800 bg-emerald-950/30 p-3 text-emerald-200">{message}</div>}
    {isOwner && <form onSubmit={create} className="rounded-xl border border-slate-800 bg-[#0D111A] p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
      <h4 className="md:col-span-2 text-slate-100 font-semibold">Owner: Create a Competition Programme</h4>
      <label className="space-y-1 text-slate-400">Category<select value={kind} onChange={e=>setKind(e.target.value as CompetitionKind)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100">{KINDS.map(k=><option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
      <label className="space-y-1 text-slate-400">Programme title<input required value={title} onChange={e=>setTitle(e.target.value)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <label className="space-y-1 text-slate-400">Period key<input required placeholder="2026-12 or 2026" value={period} onChange={e=>setPeriod(e.target.value)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <label className="space-y-1 text-slate-400">Prize pool (internal RECOIN units)<input type="number" min="0" step="1" required value={pool} onChange={e=>setPool(Number(e.target.value))} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <label className="space-y-1 text-slate-400">Starts<input type="datetime-local" required value={startAt} onChange={e=>setStartAt(e.target.value)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <label className="space-y-1 text-slate-400">Ends<input type="datetime-local" required value={endAt} onChange={e=>setEndAt(e.target.value)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <label className="md:col-span-2 space-y-1 text-slate-400">Rules and description<textarea rows={3} value={description} onChange={e=>setDescription(e.target.value)} className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/></label>
      <button disabled={busy} className="md:col-span-2 rounded-lg bg-amber-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Create Draft Programme</button>
    </form>}
    {isOwner && <section className="rounded-xl border border-amber-500/30 bg-[#0D111A] p-4 flex flex-wrap items-end gap-3">
      <div className="flex-1 min-w-48">
        <h4 className="font-semibold text-amber-300">Owner · Annual competition calendar</h4>
        <p className="mt-1 text-slate-400">Prepare 10 sequential artwork editions, 12 advertiser cycles, 12 video ambassador cycles and one annual farmer award. All programmes start as drafts with zero prize funding.</p>
      </div>
      <label className="text-slate-400">Calendar year
        <input type="number" min="2000" max="2200" value={calendarYear} onChange={e=>setCalendarYear(e.target.value)} className="mt-1 block w-28 rounded-lg bg-slate-900 border border-slate-700 p-2 text-slate-100"/>
      </label>
      <button type="button" disabled={busy} onClick={generateCalendar} className="rounded-lg border border-amber-500 px-4 py-2 text-amber-200 disabled:opacity-50">Generate 35 draft programmes</button>
    </section>}
    {programs.map(p=><article key={p.id} className="rounded-xl border border-slate-800 bg-[#0D111A] p-5 space-y-3">
      <div className="flex flex-wrap justify-between gap-3">
        <div><h4 className="text-sm font-semibold text-slate-100">{p.title}</h4><p className="text-slate-400">{KINDS.find(k=>k.value===p.kind)?.label} · {p.period_key} · {p.status.toUpperCase()}</p></div>
        <div className="text-right font-mono text-amber-300">{p.paid_total.toLocaleString()} / {p.prize_pool.toLocaleString()} RC paid</div>
      </div>
      <p className="text-slate-400">{p.description}</p>
      <p className="text-[11px] text-slate-500">{new Date(p.start_at).toLocaleString()} — {new Date(p.end_at).toLocaleString()}</p>
      {p.results_published && <p className="text-emerald-300">Public leaderboard published · only participants who opted in are shown</p>}
      {isOwner && <div className="flex flex-wrap gap-2">{p.status==='draft' && <button disabled={busy} onClick={()=>setStatus(p,'active')} className="rounded-lg border border-emerald-700 px-3 py-2 text-emerald-300">Activate</button>}{p.status==='active' && <button disabled={busy} onClick={()=>setStatus(p,'closed')} className="rounded-lg border border-slate-700 px-3 py-2 text-slate-300">Close submissions</button>}{(p.status==='closed'||p.status==='archived') && <button disabled={busy} onClick={()=>publishResults(p,!p.results_published)} className="rounded-lg border border-fuchsia-700 px-3 py-2 text-fuchsia-300">{p.results_published?'Withdraw public leaderboard':'Publish consented winners'}</button>}</div>}
      {p.status==='active' && <form onSubmit={e=>submit(p,e)} className="grid grid-cols-1 md:grid-cols-2 gap-2 rounded-lg bg-slate-900/60 p-3">
        <h5 className="md:col-span-2 text-slate-200 font-semibold">Submit your entry</h5>
        <input required placeholder="Entry title" value={entryDrafts[p.id]?.title||''} onChange={e=>patchEntry(p.id,{title:e.target.value})} className="rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100"/>
        <input required type="url" pattern="https://.*" placeholder="HTTPS link to artwork, advert, video or farm evidence" value={entryDrafts[p.id]?.url||''} onChange={e=>patchEntry(p.id,{url:e.target.value})} className="rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100"/>
        <textarea required minLength={20} rows={2} placeholder="Describe the work and supporting evidence" value={entryDrafts[p.id]?.description||''} onChange={e=>patchEntry(p.id,{description:e.target.value})} className="md:col-span-2 rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100"/>
        <div className="md:col-span-2 grid grid-cols-2 md:grid-cols-3 gap-2 rounded-lg border border-slate-800 p-3">
          <p className="col-span-full text-slate-300 font-semibold">Category performance metrics (participant-submitted; Owner verifies against evidence)</p>
          {METRICS[p.kind].map(metric=><label key={metric.key} className="space-y-1 text-slate-400">{metric.label}<input type="number" min="0" step={['production_kg','watch_minutes','quality_score','sustainability_score'].includes(metric.key) ? 'any' : '1'} value={entryDrafts[p.id]?.metrics?.[metric.key] ?? ''} onChange={e=>{const metrics={...(entryDrafts[p.id]?.metrics||{})}; if(e.target.value==='') delete metrics[metric.key]; else metrics[metric.key]=Number(e.target.value); patchEntry(p.id,{metrics});}} className="w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-slate-100"/></label>)}
        </div>
        <label className="md:col-span-2 flex items-start gap-2 text-slate-400"><input type="checkbox" checked={entryDrafts[p.id]?.allow_public_promotion||false} onChange={e=>patchEntry(p.id,{allow_public_promotion:e.target.checked})} className="mt-0.5"/> I consent to my display name, entry, evidence link and verified result being shown in the public winners leaderboard if the Owner publishes results. This is optional.</label>
        <button disabled={busy} className="md:col-span-2 rounded-lg bg-cyan-600 px-3 py-2 font-semibold text-white disabled:opacity-50">Submit for Review</button>
      </form>}
      <div className="space-y-2"><h5 className="font-semibold text-slate-200">Entries ({p.entries.length})</h5>
        {[...p.entries].sort((a,b)=>(a.rank??Number.MAX_SAFE_INTEGER)-(b.rank??Number.MAX_SAFE_INTEGER)||(b.score??-1)-(a.score??-1)).map(e=><div key={e.id} className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 space-y-2">
          <div className="flex flex-wrap justify-between gap-2"><div><p className="font-semibold text-slate-100">{e.title}</p><p className="text-slate-400">{e.participant_name} · {e.status}</p><p className="text-slate-500">{e.description}</p><p className="text-[11px] text-slate-400">Submitted metrics: {Object.entries(e.performance_metrics||{}).map(([k,v])=>`${k.replaceAll('_',' ')} ${v}`).join(' · ') || 'None'} · Owner verified: {e.metrics_verified ? 'Yes' : 'No'}</p><p className="text-[11px] text-cyan-300">Calculated indicators: {calculateIndicators(p.kind,e.performance_metrics||{}).join(' · ')}</p><a href={e.submission_url} target="_blank" rel="noreferrer" className="text-cyan-300 underline">Open evidence</a></div><div className="text-right font-mono text-amber-300">{e.score===null?'Not judged':`Score ${e.score} · Rank ${e.rank}`}</div></div>
          {isOwner && e.status!=='paid' && e.status!=='rejected' && <div className="flex flex-wrap items-end gap-2 border-t border-slate-800 pt-2">
            <label className="text-slate-400">Score<input type="number" min="0" max="100" value={judgments[e.id]?.score??e.score??0} onChange={x=>setJudgments(v=>({...v,[e.id]:{score:Number(x.target.value),rank:v[e.id]?.rank??e.rank??1,prize:v[e.id]?.prize??e.proposed_prize??0,metrics_verified:v[e.id]?.metrics_verified??e.metrics_verified??false}}))} className="block w-20 rounded bg-slate-950 border border-slate-700 p-2 text-slate-100"/></label>
            <label className="text-slate-400">Rank<input type="number" min="1" step="1" value={judgments[e.id]?.rank??e.rank??1} onChange={x=>setJudgments(v=>({...v,[e.id]:{score:v[e.id]?.score??e.score??0,rank:Number(x.target.value),prize:v[e.id]?.prize??e.proposed_prize??0,metrics_verified:v[e.id]?.metrics_verified??e.metrics_verified??false}}))} className="block w-20 rounded bg-slate-950 border border-slate-700 p-2 text-slate-100"/></label>
            <label className="text-slate-400">Prize<input type="number" min="0" step="1" value={judgments[e.id]?.prize??e.proposed_prize??0} onChange={x=>setJudgments(v=>({...v,[e.id]:{score:v[e.id]?.score??e.score??0,rank:v[e.id]?.rank??e.rank??1,prize:Number(x.target.value),metrics_verified:v[e.id]?.metrics_verified??e.metrics_verified??false}}))} className="block w-24 rounded bg-slate-950 border border-slate-700 p-2 text-slate-100"/></label>
            <label className="flex items-center gap-2 text-slate-300"><input type="checkbox" checked={judgments[e.id]?.metrics_verified??e.metrics_verified??false} onChange={x=>setJudgments(v=>({...v,[e.id]:{score:v[e.id]?.score??e.score??0,rank:v[e.id]?.rank??e.rank??1,prize:v[e.id]?.prize??e.proposed_prize??0,metrics_verified:x.target.checked}}))}/> I verified the submitted metrics against the evidence</label>
            <button disabled={busy} onClick={()=>judge(p,e.id)} className="rounded-lg bg-amber-500 px-3 py-2 font-semibold text-slate-950">Save Score &amp; Approve Award</button>
          </div>}
          {isOwner && e.status==='approved_for_payout' && (e.metrics_verified ? <button disabled={busy} onClick={()=>payout(p,e.id)} className="rounded-lg bg-emerald-600 px-3 py-2 font-semibold text-white">Issue Owner-Approved RECOIN Prize</button> : <p className="text-amber-300">Verify category metrics before payout.</p>)}
          {e.status==='paid' && <p className="text-emerald-300">Paid · Ledger reference {e.payout_ledger_id}</p>}
        </div>)}
        {p.entries.length===0 && <p className="text-slate-500">No entries submitted yet.</p>}
      </div>
    </article>)}
    {programs.length===0 && <p className="rounded-xl border border-slate-800 bg-[#0D111A] p-6 text-center text-slate-400">No competition programmes are published yet.</p>}
  </section>;
};
