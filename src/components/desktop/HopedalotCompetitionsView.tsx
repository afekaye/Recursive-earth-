import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import type {
  EcosystemUser,
  HopedalotCompetitionSnapshot,
  HopedalotCompetitionStream,
} from '../../types/recursiveEarth';

const STREAMS: { value: HopedalotCompetitionStream; label: string }[] = [
  { value: 'currency_artwork', label: 'Currency Artwork — sequential gallery' },
  { value: 'monthly_advertiser', label: 'Advertiser & Brand Ambassador — monthly' },
  { value: 'monthly_video_ambassador', label: 'Video Ambassador — monthly' },
  { value: 'farmers_of_the_year', label: 'Farmers of the Year — annual' },
];

const emptySnapshot: HopedalotCompetitionSnapshot = { competitions: [], entries: [], earnings: [] };

export const HopedalotCompetitionsView: React.FC<{
  user: EcosystemUser;
  onDirtyChange?: (dirty: boolean) => void;
}> = ({ user, onDirtyChange }) => {
  const owner = user.role === 'owner';
  const [snapshot, setSnapshot] = useState<HopedalotCompetitionSnapshot>(emptySnapshot);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stream, setStream] = useState<HopedalotCompetitionStream>('currency_artwork');
  const [calendarYear, setCalendarYear] = useState(String(new Date().getFullYear()));
  const [title, setTitle] = useState('');
  const [cycle, setCycle] = useState('');
  const [sequence, setSequence] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [rules, setRules] = useState('');
  const [selectedCompetition, setSelectedCompetition] = useState('');
  const [entryTitle, setEntryTitle] = useState('');
  const [entryDescription, setEntryDescription] = useState('');
  const [mediaRefs, setMediaRefs] = useState('');
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [sponsored, setSponsored] = useState(false);
  const [reviewScores, setReviewScores] = useState<Record<string, string>>({});
  const [earningEntry, setEarningEntry] = useState('');
  const [earningAmount, setEarningAmount] = useState('');
  const [earningUnit, setEarningUnit] = useState<'RECOIN' | 'NGN' | 'USD'>('RECOIN');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<HopedalotCompetitionSnapshot>('/api/competitions');
      setSnapshot(data);
      setSelectedCompetition((current) => current || data.competitions.find((item) => item.status === 'open')?.id || data.competitions[0]?.id || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load competitions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  const approvedEntries = useMemo(() => snapshot.entries.filter((entry) => entry.status === 'approved'), [snapshot.entries]);
  const dirty = Boolean(title || cycle || startsAt || endsAt || rules || entryTitle || entryDescription || mediaRefs);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(success);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The operation could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const createCompetition = () => run(async () => {
    await apiRequest('/api/owner/competitions', {
      method: 'POST',
      body: {
        stream, title, cycle_label: cycle, sequence_number: sequence ? Number(sequence) : null,
        starts_at: new Date(startsAt).toISOString(), ends_at: new Date(endsAt).toISOString(),
        rules_summary: rules, prize_pool_amount: 0, prize_unit: 'unfunded',
      },
    });
    setTitle(''); setCycle(''); setSequence(''); setStartsAt(''); setEndsAt(''); setRules('');
  }, 'Competition created. Entry fees remain disabled and no prize funds were issued.');

  const generateCalendar = () => run(async () => {
    const year = Number(calendarYear);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Enter a calendar year between 2000 and 2200.');
    const result = await apiRequest<{ created: number }>(`/api/owner/competitions/calendar/${year}/generate`, { method: 'POST' });
    setNotice(`Generated ${result.created} competition cycles for ${year}. All entries remain free and prizes remain unfunded.`);
  }, 'Annual competition calendar generated.');

  const submitEntry = () => run(async () => {
    await apiRequest(`/api/competitions/${selectedCompetition}/entries`, {
      method: 'POST',
      body: {
        submission_title: entryTitle,
        description: entryDescription,
        media_references: mediaRefs.split('\n').map((value) => value.trim()).filter(Boolean),
        rights_confirmed: rightsConfirmed,
        sponsorship_disclosed: sponsored,
      },
    });
    setEntryTitle(''); setEntryDescription(''); setMediaRefs(''); setRightsConfirmed(false); setSponsored(false);
  }, 'Your entry has been submitted for review.');

  const reviewEntry = (entryId: string, status: 'under_review' | 'approved' | 'disqualified') => run(async () => {
    await apiRequest(`/api/owner/competitions/entries/${entryId}/review`, {
      method: 'PATCH',
      body: { status, score: reviewScores[entryId] === undefined || reviewScores[entryId] === '' ? null : Number(reviewScores[entryId]), judge_notes: status === 'approved' ? 'Scored and approved by Owner review.' : '' },
    });
  }, `Entry marked ${status.replace('_', ' ')}.`);

  const createEarning = () => run(async () => {
    const entry = approvedEntries.find((item) => item.id === earningEntry);
    if (!entry) throw new Error('Select an approved entry first.');
    await apiRequest('/api/owner/competitions/earnings', {
      method: 'POST',
      body: {
        competition_id: entry.competition_id, entry_id: entry.id,
        participant_id: entry.participant_id, participant_name: entry.participant_name,
        source_type: 'prize', amount: Number(earningAmount), unit: earningUnit,
        idempotency_key: `hopedalot-${entry.id}-${earningAmount}-${earningUnit}`,
        evidence_reference: `owner-reviewed-entry:${entry.id}`,
      },
    });
    setEarningAmount('');
  }, 'Earning recorded as pending Owner release. No payment or RECOIN issuance occurred.');

  const releaseEarning = (earningId: string) => run(async () => {
    await apiRequest(`/api/owner/competitions/earnings/${earningId}/release`, { method: 'POST' });
  }, 'Earning marked released in the internal ledger. No external payment was initiated.');

  return (
    <div className="h-full overflow-auto bg-slate-950 text-slate-100 p-4 md:p-6 space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-amber-300">Creative Industries · RECOIN · Agriculture</p>
          <h2 className="text-2xl font-semibold mt-1">HOPEDALOT Creative, Ambassadorship & Awards</h2>
          <p className="text-sm text-slate-400 mt-1">One competition calendar, verified submissions, judging and separate earnings records.</p>
        </div>
        <button onClick={() => void refresh()} className="rounded-lg border border-slate-700 px-3 py-2 text-sm hover:bg-slate-800" disabled={busy}>Refresh</button>
      </header>

      {error && <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-sm text-rose-200">{error}</div>}
      {notice && <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-3 text-sm text-emerald-200">{notice}</div>}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {STREAMS.map((item) => (
          <div key={item.value} className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
            <p className="text-xs text-slate-400">{item.label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{snapshot.competitions.filter((c) => c.stream === item.value).length}</p>
            <p className="text-[11px] text-slate-500">registered cycles</p>
          </div>
        ))}
      </section>

      {owner && <section className="rounded-xl border border-amber-500/30 bg-slate-900/80 p-4 space-y-3">
        <div><h3 className="font-semibold text-amber-200">Owner · Create a competition</h3><p className="text-xs text-slate-400">Entry fees are disabled. Prize funding is not committed by creating a competition.</p></div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs text-slate-400">Competition stream<select value={stream} onChange={(e) => setStream(e.target.value as HopedalotCompetitionStream)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-slate-100">{STREAMS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
          <label className="text-xs text-slate-400">Competition title<input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
          <label className="text-xs text-slate-400">Cycle label<input value={cycle} onChange={(e) => setCycle(e.target.value)} placeholder="e.g. 2027-01 / Artwork 01" className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
          <label className="text-xs text-slate-400">Sequence number (artwork only)<input type="number" min="1" value={sequence} onChange={(e) => setSequence(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
          <label className="text-xs text-slate-400">Starts at<input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
          <label className="text-xs text-slate-400">Ends at<input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
        </div>
        <label className="block text-xs text-slate-400">Published rules summary<textarea value={rules} onChange={(e) => setRules(e.target.value)} rows={3} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
          <label className="text-xs text-slate-400">Generate full annual calendar
            <input type="number" min="2000" max="2200" value={calendarYear} onChange={(e) => setCalendarYear(e.target.value)} className="ml-2 w-24 rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-slate-100" />
          </label>
          <button disabled={busy || !calendarYear} onClick={() => void generateCalendar()} className="rounded-lg border border-amber-500 px-3 py-2 text-sm text-amber-200 disabled:opacity-40">Generate 35-cycle calendar</button>
        </div>
        <button disabled={busy || !title.trim() || !cycle.trim() || !startsAt || !endsAt || !rules.trim()} onClick={() => void createCompetition()} className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-40">Create competition</button>
      </section>}

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <h3 className="font-semibold">Competition calendar</h3>
        {loading ? <p className="text-sm text-slate-400">Loading competitions…</p> : snapshot.competitions.length === 0 ? <p className="text-sm text-slate-400">No cycles have been created yet. Owner can configure the first artwork, monthly or annual cycle.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-slate-500"><tr><th className="p-2">Stream</th><th className="p-2">Cycle</th><th className="p-2">Schedule</th><th className="p-2">Status</th><th className="p-2">Entry</th></tr></thead><tbody>{snapshot.competitions.map((item) => <tr key={item.id} className="border-t border-slate-800"><td className="p-2">{STREAMS.find((s) => s.value === item.stream)?.label}</td><td className="p-2">{item.title}<span className="block text-xs text-slate-500">{item.cycle_label}</span></td><td className="p-2 text-xs text-slate-400">{new Date(item.starts_at).toLocaleString()} – {new Date(item.ends_at).toLocaleString()}</td><td className="p-2"><span className="rounded-full bg-slate-800 px-2 py-1 text-xs">{item.status}</span></td><td className="p-2">{item.entry_fee_enabled ? 'Fee applies' : 'Free'}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <h3 className="font-semibold">Submit an entry</h3>
        <label className="block text-xs text-slate-400">Open competition<select value={selectedCompetition} onChange={(e) => setSelectedCompetition(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm">{snapshot.competitions.filter((item) => item.status === 'open').map((item) => <option key={item.id} value={item.id}>{item.title} · {item.cycle_label}</option>)}</select></label>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs text-slate-400">Entry title<input value={entryTitle} onChange={(e) => setEntryTitle(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
          <label className="text-xs text-slate-400">Media references (one URL/reference per line)<textarea value={mediaRefs} onChange={(e) => setMediaRefs(e.target.value)} rows={2} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
        </div>
        <label className="block text-xs text-slate-400">Description<textarea value={entryDescription} onChange={(e) => setEntryDescription(e.target.value)} rows={3} className="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={rightsConfirmed} onChange={(e) => setRightsConfirmed(e.target.checked)} /> I own or have permission to submit and use this content.</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sponsored} onChange={(e) => setSponsored(e.target.checked)} /> This submission contains sponsorship or paid promotion.</label>
        <button disabled={busy || !selectedCompetition || !entryTitle.trim() || !rightsConfirmed} onClick={() => void submitEntry()} className="rounded-lg bg-cyan-400 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-40">Submit free entry</button>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <h3 className="font-semibold">Submissions & judging</h3>
        {snapshot.entries.length === 0 ? <p className="text-sm text-slate-400">No entries submitted yet.</p> : snapshot.entries.map((entry) => (
          <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
            <div><p className="text-sm font-medium">{entry.submission_title}</p><p className="text-xs text-slate-500">{entry.participant_name} · {entry.status} · {entry.score == null ? 'Not scored' : `Score ${entry.score}/100`}</p><p className="text-xs text-slate-400">{entry.description}</p></div>
            {owner && <div className="flex flex-wrap items-center gap-2"><input aria-label="Judging score from 0 to 100" type="number" min="0" max="100" value={reviewScores[entry.id] ?? ''} onChange={(e) => setReviewScores((current) => ({ ...current, [entry.id]: e.target.value }))} placeholder="Score /100" className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs" /><button disabled={busy} onClick={() => void reviewEntry(entry.id, 'under_review')} className="rounded border border-slate-600 px-2 py-1 text-xs">Review</button><button disabled={busy || reviewScores[entry.id] === undefined || reviewScores[entry.id] === '' || Number(reviewScores[entry.id]) < 0 || Number(reviewScores[entry.id]) > 100} onClick={() => void reviewEntry(entry.id, 'approved')} className="rounded border border-emerald-700 px-2 py-1 text-xs text-emerald-300">Score & approve</button><button disabled={busy} onClick={() => void reviewEntry(entry.id, 'disqualified')} className="rounded border border-rose-800 px-2 py-1 text-xs text-rose-300">Disqualify</button></div>}
          </div>
        ))}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <h3 className="font-semibold">Competition-specific earnings</h3>
        <p className="text-xs text-slate-400">Earnings are separate from spendable RECOIN. Approved entries may receive a pending ledger record; release here does not initiate a bank payment or mint RECOIN.</p>
        {owner && <div className="grid gap-2 md:grid-cols-4">
          <select value={earningEntry} onChange={(e) => setEarningEntry(e.target.value)} className="rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm"><option value="">Select approved entry</option>{approvedEntries.map((entry) => <option key={entry.id} value={entry.id}>{entry.submission_title} · {entry.participant_name}</option>)}</select>
          <input type="number" min="0.01" step="0.01" value={earningAmount} onChange={(e) => setEarningAmount(e.target.value)} placeholder="Amount" className="rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm" />
          <select value={earningUnit} onChange={(e) => setEarningUnit(e.target.value as typeof earningUnit)} className="rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm"><option>RECOIN</option><option>NGN</option><option>USD</option></select>
          <button disabled={busy || !earningEntry || Number(earningAmount) <= 0} onClick={() => void createEarning()} className="rounded-lg bg-amber-400 px-3 py-2 text-sm font-semibold text-slate-950 disabled:opacity-40">Record pending earning</button>
        </div>}
        {snapshot.earnings.length === 0 ? <p className="text-sm text-slate-400">No competition earnings recorded.</p> : snapshot.earnings.map((earning) => <div key={earning.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-sm"><div><p>{earning.participant_name} · {earning.amount} {earning.unit}</p><p className="text-xs text-slate-500">{earning.source_type} · {earning.status}</p></div>{owner && earning.status === 'pending_owner_release' && <button disabled={busy} onClick={() => void releaseEarning(earning.id)} className="rounded border border-amber-600 px-2 py-1 text-xs text-amber-200">Release in ledger</button>}</div>)}
      </section>
      <p className="text-[11px] leading-relaxed text-slate-500">Owner authorization governs publication, judging and earnings release. Media references are stored as references only; upload storage, automated fraud scoring, artwork licensing workflows and external payment settlement are not enabled in this initial runtime slice.</p>
    </div>
  );
};
