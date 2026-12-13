import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Database,
  GitPullRequest,
  LockKeyhole,
  ShieldCheck,
  Workflow,
} from 'lucide-react';

type EvidenceState = 'verified' | 'in_progress' | 'blocked' | 'not_started';

interface PrEvidence {
  number: number;
  title: string;
  sha: string;
  runs: string;
  reviewNote?: string;
  reviewTone?: 'warning' | 'success';
}

interface Workstream {
  title: string;
  state: EvidenceState;
  detail: string;
  next: string;
  href?: string;
}

const VERIFIED_PRS: PrEvidence[] = [
  { number: 116, title: 'Offline queue and snapshot failure handling', sha: 'd99e7006986d6808a9dfe8bd5475cc16087dfec3', runs: '2/2 successful' },
  { number: 117, title: 'Owner-granted descendant management capability', sha: '6edc918073942a02e66c5b76d4488a35629db7a3', runs: '2/2 successful' },
  { number: 118, title: 'Supabase session revocation and identity binding', sha: '50781b09d891d316c8a518cc1076810729ab7a41', runs: '4/4 CI jobs successful', reviewNote: 'Integration blocker: required resolve_recursive_earth_sync_identity RPC is absent from the connected database.', reviewTone: 'warning' },
  { number: 119, title: 'Backup manifest path traversal protection', sha: 'a589363d10ff1e854ccdc1183248192ad74217fb', runs: '2/2 successful' },
  { number: 120, title: 'Bounded backup decompression', sha: '63b62ad7d3e38bca7d2fcd032d53d9fe5d8d2d20', runs: '2/2 successful', reviewNote: 'Review gap: compressed archive bytes are still read into memory without an input-size ceiling.', reviewTone: 'warning' },
  { number: 121, title: 'Preserve damaged recovery evidence', sha: 'ba5cff0506a10d6042ff67827a0e72a88e54e0c5', runs: '2/2 successful' },
  { number: 122, title: 'Fail closed when corrupt-primary quarantine fails', sha: 'b17fe422cfedca5a8b43c2847627323f63c192f6', runs: '2/2 successful' },
  { number: 123, title: 'Require backup before startup migration persistence', sha: 'b9dd2d361c24c970891b2f34850e521e4499bab0', runs: '2/2 successful' },
  { number: 124, title: 'Require verified backups before critical Owner changes', sha: 'e8809a30dca2cffd4d4e2eee88bb8663aa069fac', runs: '2/2 successful', reviewNote: 'Review gap: pre-operation backup creation is not followed by independent read-back restorability verification.', reviewTone: 'warning' },
  { number: 125, title: 'Verify payload equivalence for duplicate sync records', sha: '9dd510b457037f86ad0e9b738b56c3f58def4371', runs: '2/2 successful · 92 passed, 2 skipped', reviewNote: 'Prototype-key collision corrected; top-level and nested __proto__ regression tests passed on this exact head.', reviewTone: 'success' },
];

const WORKSTREAMS: Workstream[] = [
  {
    title: 'Canonical 500-cycle reconciliation',
    state: 'in_progress',
    detail: '162/500 cycles are canonically accepted; the last accepted numbered cycle is 219. Supplemental work from Cycle 220 onward is not yet canonically accepted.',
    next: 'Review existing supplemental cycles in order, reconcile evidence and duplicates, then request Owner acceptance.',
    href: 'https://github.com/afekaye/Recursive-earth-/blob/docs/recursive-earth-500-cycle-ledger-2026-12-06/docs/PROGRESS_LEDGER_500_CYCLES.md',
  },
  {
    title: 'Draft security and recovery PR review',
    state: 'in_progress',
    detail: 'PRs #116–#125 have successful exact-head CI evidence. Independent review identified open integration/verification gaps in #118, #120 and #124; the __proto__ comparison defect in #125 was corrected and retested. All remain Draft and unmerged.',
    next: 'Complete independent code, threat-model, dependency and test-scope review before any merge decision.',
    href: 'https://github.com/afekaye/Recursive-earth-/pulls',
  },
  {
    title: 'Production persistence and recovery',
    state: 'blocked',
    detail: 'Findings RE-092, RE-255, RE-256, RE-257, RE-258 and RE-354 require a complete caller/failure matrix. Production behavior remains unchanged.',
    next: 'Present the verified fail-closed implementation and test plan for explicit Owner approval; continue isolated tests meanwhile.',
    href: 'https://github.com/afekaye/Recursive-earth-/pull/102',
  },
  {
    title: 'Supabase least-privilege review',
    state: 'in_progress',
    detail: 'Four SECURITY DEFINER functions are executable by authenticated users; leaked-password protection is disabled. No database or Auth settings were changed.',
    next: 'Verify intended callers and every authorization path, then prepare a least-privilege ACL proposal for Owner review.',
  },
  {
    title: 'Google AI Studio / Gemini reconciliation',
    state: 'blocked',
    detail: 'No direct Google AI Studio connector or authorized project execution session is available in this environment.',
    next: 'Connect the project or provide an export of its prompts, code, files and run/build artifacts for evidence-based reconciliation.',
  },
  {
    title: 'Live evidence ingestion for this dashboard',
    state: 'not_started',
    detail: 'This first dashboard view is a timestamped evidence snapshot, not a live GitHub/Supabase polling service.',
    next: 'Design a read-only, Owner-authorized evidence API and durable snapshot contract with source timestamps, provenance and stale-data warnings.',
  },
];

const STATE_LABELS: Record<EvidenceState, string> = {
  verified: 'Verified',
  in_progress: 'In progress',
  blocked: 'Blocked',
  not_started: 'Not started',
};

const STATE_STYLES: Record<EvidenceState, string> = {
  verified: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  in_progress: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  blocked: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  not_started: 'border-slate-600 bg-slate-800/60 text-slate-300',
};

function StatePill({ state }: { state: EvidenceState }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${STATE_STYLES[state]}`}>
      {STATE_LABELS[state]}
    </span>
  );
}

export const ProjectProgressView: React.FC = () => {
  const accepted = 162;
  const target = 500;
  const acceptedPercent = (accepted / target) * 100;

  return (
    <div className="space-y-5 text-slate-100">
      <header className="rounded-2xl border border-cyan-500/20 bg-gradient-to-br from-slate-900 via-slate-950 to-cyan-950/40 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-cyan-300">
              <Activity className="h-4 w-4" /> Owner control centre
            </div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Project Progress &amp; Completion</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
              Evidence-led view of Recursive Earth, its innovation programme and RECOIN. Verified work is separated from proposals, drafts, blockers and production release status.
            </p>
          </div>
          <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200">
            Evidence snapshot · 10 Dec 2026
          </span>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="text-xs text-slate-400">Canonical cycle acceptance</div>
            <div className="mt-1 text-3xl font-semibold tabular-nums">{accepted}<span className="text-lg text-slate-400"> / {target}</span></div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
              <div className="h-full rounded-full bg-cyan-400" style={{ width: `${acceptedPercent}%` }} />
            </div>
            <div className="mt-2 text-[11px] text-slate-400">{acceptedPercent.toFixed(1)}% of the 500-cycle ledger formally accepted; not an overall project-completion percentage.</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400"><GitPullRequest className="h-4 w-4" /> Draft PRs with exact-head CI verified</div>
            <div className="mt-1 text-3xl font-semibold tabular-nums">10</div>
            <div className="mt-2 text-[11px] leading-5 text-slate-400">PRs #116–#125. All remain open, Draft and unmerged.</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400"><Database className="h-4 w-4" /> Supabase baseline</div>
            <div className="mt-1 text-3xl font-semibold tabular-nums">42<span className="text-lg text-slate-400"> tables</span></div>
            <div className="mt-2 text-[11px] leading-5 text-slate-400">40 public + 2 private; RLS enabled on all 42. Seven migrations recorded.</div>
          </div>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><ShieldCheck className="h-4 w-4 text-emerald-300" /> Repository baseline</div>
          <div className="mt-2 text-sm font-semibold">Main unchanged</div>
          <div className="mt-1 break-all font-mono text-[10px] text-slate-400">b26e12c1ec15…</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Database className="h-4 w-4 text-cyan-300" /> Supabase health</div>
          <div className="mt-2 text-sm font-semibold">ACTIVE_HEALTHY</div>
          <div className="mt-1 text-[11px] text-slate-400">PostgreSQL 17.12 · eu-west-2</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><LockKeyhole className="h-4 w-4 text-amber-300" /> External AI workspace</div>
          <div className="mt-2 text-sm font-semibold">Access blocked</div>
          <div className="mt-1 text-[11px] text-slate-400">Google AI Studio is not connected.</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Workflow className="h-4 w-4 text-cyan-300" /> Persistent execution</div>
          <div className="mt-2 text-sm font-semibold">Daily continuation</div>
          <div className="mt-1 text-[11px] text-slate-400">Scheduled automation; not continuous runtime.</div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Remaining work and blockers</h2>
            <p className="mt-1 text-xs text-slate-400">Each item has a concrete next action. Status is not inferred from plans or passing CI alone.</p>
          </div>
          <AlertTriangle className="h-5 w-5 text-amber-300" />
        </div>
        <div className="space-y-3">
          {WORKSTREAMS.map((item) => (
            <article key={item.title} className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{item.title}</h3>
                <StatePill state={item.state} />
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-300">{item.detail}</p>
              <p className="mt-2 text-xs leading-5 text-slate-400"><span className="font-semibold text-slate-200">Next action:</span> {item.next}</p>
              {item.href && (
                <a href={item.href} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-cyan-300 hover:text-cyan-200">
                  Open evidence <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              )}
            </article>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-300" />
          <h2 className="text-base font-semibold">Exact-head CI evidence — PRs #116–#125</h2>
        </div>
        <p className="mb-4 text-xs leading-5 text-slate-400">These are successful GitHub Actions runs on the listed PR heads. They do not mean the changes are merged, deployed or approved for production.</p>
        <div className="space-y-2">
          {VERIFIED_PRS.map((pr) => (
            <a
              key={pr.number}
              href={`https://github.com/afekaye/Recursive-earth-/pull/${pr.number}`}
              target="_blank"
              rel="noreferrer"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 transition-colors hover:border-cyan-500/40"
            >
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-100">PR #{pr.number} · {pr.title}</div>
                <div className="mt-1 break-all font-mono text-[10px] text-slate-500">{pr.sha}</div>
                {pr.reviewNote && (
                  <div className={`mt-1 text-[10px] leading-4 ${pr.reviewTone === 'success' ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {pr.reviewNote}
                  </div>
                )}
              </div>
              <span className="shrink-0 text-[10px] font-semibold text-emerald-300">{pr.runs}</span>
            </a>
          ))}
        </div>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1"><Clock3 className="h-3.5 w-3.5" /> Last reconciled: 10 December 2026 · current verification session</span>
        <a href="https://github.com/afekaye/Recursive-earth-/issues/126" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200">
          Coordinated completion mandate <ArrowUpRight className="h-3.5 w-3.5" />
        </a>
      </footer>
    </div>
  );
};

export default ProjectProgressView;
