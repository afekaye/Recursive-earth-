import React from 'react';

const SNAPSHOT_AT = '19 Dec 2026 08:58 WAT';
const MAIN_SHA = '334de7caccfa906218dd23c9cd58f4ea2849d126';
const PR272_HEAD = 'edd0519a2510fe8f24874eb58a0d41d85110f190';
const PR274_HEAD = '197e9bd5905ff8cab0a709c94a9f2aaffccf4f32';
const PR275_HEAD = '68706b84056d9acda5e20498b8e1b62cfc11da47';
const PR285_HEAD = 'c36f997ebebc02d705308535f9448461b69b8ddf';
const PR286_HEAD = 'e0ad73ff4b45dbeb1b154e4bfe39613bfb009daa';
const PR287_HEAD = 'e826486beea3320d67aa4a174deafc028ad8c622';
const PR288_HEAD = '810f4a702b1bfe227ce6f3c707aabb9ce33c28e5';
const PR289_HEAD = 'f100ae7255375bad9162e2d15610ca987227ac26';
const BRIDGE_SHA = '401e1f1ec8c339f92ce56c637a4bb5da2ddb4eb604c1d428c339c8d8ec5ba574';

export const ProjectProgressView: React.FC = () => (
  <main className="space-y-5 p-4 text-slate-100 sm:p-6">
    <header className="rounded-xl border border-cyan-500/20 bg-slate-950/80 p-5">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Owner control centre · historical evidence snapshot · {SNAPSHOT_AT} · read-only</p>
      <h1 className="mt-2 text-2xl font-semibold">Recursive Earth — Project Progress &amp; Completion</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
        Static, timestamped evidence snapshot—not live polling. Repository and provider records must be rechecked before merge, release, permission or production decisions. Audit activity and draft PRs are not counted as completed development.
      </p>
    </header>

    <section className="grid gap-3 sm:grid-cols-2">
      <article className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <p className="text-xs text-slate-400">Canonically accepted verification cycles</p>
        <p className="mt-1 text-3xl font-semibold tabular-nums">162 <span className="text-lg text-slate-400">/ 500</span></p>
        <div
          className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800"
          role="progressbar"
          aria-label="Accepted verification cycles"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={32.4}
        >
          <div className="h-full rounded-full bg-cyan-400" style={{ width: '32.4%' }} />
        </div>
        <p className="mt-2 text-xs text-slate-400">32.4% of the 500-cycle acceptance target. 162 is the accepted count; 219 is the highest accepted numbered cycle. These are different measures. No new cycles have been accepted at this checkpoint. This is not overall app completion.</p>
      </article>
      <article className="rounded-xl border border-amber-500/20 bg-slate-900/70 p-4">
        <p className="text-xs text-slate-400">Whole-platform development</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums text-amber-200">NOT MEASURED</p>
        <p className="mt-2 text-xs leading-5 text-slate-300">No defensible end-to-end completion percentage is available. A prior 45% estimate is withdrawn from this snapshot because it was provisional and not freshly audited.</p>
      </article>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Repository checkpoint</h2>
      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
        <div><dt className="text-slate-400">Default branch baseline</dt><dd className="mt-1 break-all font-mono text-slate-200">{MAIN_SHA}</dd></div>
        <div><dt className="text-slate-400">Accepted-cycle ledger</dt><dd className="mt-1 text-slate-200">162 / 500 · 32.4%</dd><dd className="text-slate-400">Last accepted numbered cycle: 219 · new accepted cycles: 0</dd></div>
        <div><dt className="text-slate-400">Open findings</dt><dd className="mt-1 text-amber-200">F-001–F-014 and RE-015–RE-027 remain OPEN</dd></div>
        <div><dt className="text-slate-400">Independent Agent 2 verification</dt><dd className="mt-1 text-amber-200">OUTSTANDING</dd></div>
      </dl>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Active Agent 1 and Agent 2 workstreams</h2>
      <p className="mt-2 text-xs leading-5 text-slate-400">All listed PRs were rechecked as OPEN / DRAFT / UNMERGED at this snapshot. The native transaction PRs are stacked dependencies; do not merge a child independently of its reviewed base.</p>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-5 text-slate-300">
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/272" target="_blank" rel="noreferrer">PR #272 — live RECOIN bridge source capture</a> · head <code>{PR272_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/274" target="_blank" rel="noreferrer">PR #274 — Agent 1 Owner approval journal transition</a> · head <code>{PR274_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/275" target="_blank" rel="noreferrer">PR #275 — Agent 1 native descriptor journal integration</a> · head <code>{PR275_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/285" target="_blank" rel="noreferrer">PR #285 — cross-device transaction preflight</a> · head <code>{PR285_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/286" target="_blank" rel="noreferrer">PR #286 — mount-bound transaction identity</a> · head <code>{PR286_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/287" target="_blank" rel="noreferrer">PR #287 — unique mount and boot identity</a> · head <code>{PR287_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/288" target="_blank" rel="noreferrer">PR #288 — staged import preservation</a> · head <code>{PR288_HEAD}</code>.</li>
        <li><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/289" target="_blank" rel="noreferrer">PR #289 — exact nanosecond native identity</a> · head <code>{PR289_HEAD}</code>. Exact-head application CI passed 4/4 jobs and native/systemd CI passed 2/2 jobs (runs 50250579723 and 50250579810); independent review is still outstanding.</li>
      </ul>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Supabase integration snapshot</h2>
      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
        <div><dt className="text-slate-400">Project</dt><dd className="mt-1 text-slate-200">Recursive app · ACTIVE_HEALTHY · PostgreSQL 17.12</dd></div>
        <div><dt className="text-slate-400">Public table RLS</dt><dd className="mt-1 text-slate-200">40 / 40 tables enabled</dd></div>
        <div><dt className="text-slate-400">Private RECOIN tables</dt><dd className="mt-1 text-slate-200">2 / 2 RLS enabled; no policies; preserve private schema boundary</dd></div>
        <div><dt className="text-slate-400">Health checks</dt><dd className="mt-1 text-emerald-300">No current health issues reported</dd></div>
        <div><dt className="text-slate-400">Security review queue</dt><dd className="mt-1 text-amber-200">Leaked-password protection disabled; four authenticated-callable SECURITY DEFINER functions require intent/grant review</dd></div>
        <div><dt className="text-slate-400">Performance review queue</dt><dd className="mt-1 text-amber-200">51 unindexed foreign keys; 13 unused indexes (advisory only)</dd></div>
      </dl>
      <p className="mt-3 text-xs leading-5 text-slate-400">Live Edge Function <code>recoin-private-bridge</code> is ACTIVE v2 with JWT verification. Source digest: <code>{BRIDGE_SHA}</code>. Request-body buffering before size rejection and wildcard CORS remain review findings. No migration, RLS, Auth, Edge Function, data or RECOIN changes were made.</p>
    </section>

    <section className="rounded-xl border border-amber-500/20 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Outstanding completion and safety gates</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-5 text-slate-300">
        <li>RE-NAT-PUB-001: the native publication check-to-rename interval remains unclosed; current tests do not deterministically replace the source name inside that interval.</li>
        <li>RE-LOCK-002: prove one shared transaction authority and global lock order across every writer and restore path.</li>
        <li>RE-AUTH-003: prove durable, one-use Owner proof reservation and consumption; pending or unknown proof is never approval.</li>
        <li>LOCK-06: connect the writer gate to the real service supervisor and signal-driven shutdown/drain; production lifecycle qualification is outstanding.</li>
        <li>Restore and backup: finish descriptor-relative enumeration, displaced-archive retrieval/verification and non-destructive recovery reconciliation.</li>
        <li>RECOIN/Supabase: resolve the missing identity resolver contract, bridge body-size/CORS findings and caller-to-function integration before any production migration or redeployment.</li>
        <li>Obtain independent security review and exact-head CI for every integration candidate. CI success alone does not authorize merge or deployment.</li>
      </ul>
    </section>

    <footer className="border-t border-slate-800 pt-3 text-[11px] leading-5 text-slate-400">
      Snapshot refreshed {SNAPSHOT_AT}. Static evidence only; not a live provider dashboard. Preserve PR heads and histories. No merge, rebase, force-push, production deployment, database mutation, permission change, protected-data mutation or RECOIN transaction is implied by this snapshot.
    </footer>
  </main>
);

export default ProjectProgressView;
