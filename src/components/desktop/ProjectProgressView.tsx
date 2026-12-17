import React from 'react';

const MAIN_SHA = '334de7caccfa906218dd23c9cd58f4ea2849d126';
const PR230_HEAD = '26428b287f120d2907afbd98c1091a69d01d5a0c';

export const ProjectProgressView: React.FC = () => (
  <main className="space-y-5 p-4 text-slate-100 sm:p-6">
    <header className="rounded-xl border border-cyan-500/20 bg-slate-950/80 p-5">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Owner control centre · evidence snapshot · refreshed 17 Dec 2026 · PR230 head rechecked</p>
      <h1 className="mt-2 text-2xl font-semibold">Recursive Earth — Project Progress &amp; Completion</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
        Read-only snapshot. It distinguishes accepted evidence from provisional estimates, drafts and outstanding qualification. It does not poll GitHub, Supabase or external workspaces. Repository references are a timestamped snapshot and must be rechecked before decisions.
      </p>
    </header>

    <section className="grid gap-3 sm:grid-cols-2">
      <article className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <p className="text-xs text-slate-400">Canonically accepted cycles</p>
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
        <p className="mt-2 text-xs text-slate-400">32.4% accepted · last accepted numbered cycle: 219. This is cycle acceptance, not total project completion.</p>
      </article>
      <article className="rounded-xl border border-amber-500/20 bg-slate-900/70 p-4">
        <p className="text-xs text-slate-400">Overall development estimate</p>
        <p className="mt-1 text-3xl font-semibold tabular-nums">45%</p>
        <p className="mt-2 text-xs leading-5 text-amber-200">Provisional, last reported estimate; not freshly audited and not a verified completion percentage.</p>
      </article>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Repository evidence</h2>
      <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2">
        <div><dt className="text-slate-400">Main baseline</dt><dd className="mt-1 break-all font-mono text-slate-200">{MAIN_SHA}</dd></div>
        <div><dt className="text-slate-400">Agent 1 PR #230 snapshot head · refreshed 17 Dec 2026</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR230_HEAD}</dd></div>
        <div><dt className="text-slate-400">PR #230</dt><dd className="mt-1 text-amber-200">Open · Draft · Unmerged</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/230" target="_blank" rel="noreferrer">Review current PR evidence</a></dd></div>
        <div><dt className="text-slate-400">PR #127</dt><dd className="mt-1 text-amber-200">Open · Draft · Unmerged · stale branch under reconciliation</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/127" target="_blank" rel="noreferrer">Review dashboard source PR</a></dd></div>
      </dl>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Outstanding qualification gates</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-5 text-slate-300">
        <li>Independent security review of completion-agent lifecycle, Owner approval and worker identity/revocation.</li>
        <li>Production-grade durable transaction adapter, audit outbox and anti-rollback qualification.</li>
        <li>Worker authentication, credential lifecycle, revocation fencing and side-effect isolation.</li>
        <li>Linux, macOS and Windows locking, crash recovery and durability qualification.</li>
        <li>Fresh exact-head CI for each proposed PR revision; CI does not replace independent review.</li>
        <li>Dashboard data refresh and evidence provenance before any snapshot is treated as current.</li>
      </ul>
    </section>

    <footer className="border-t border-slate-800 pt-3 text-[11px] leading-5 text-slate-400">
      Snapshot owner: Recursive Earth Agent 1 continuation. Values above are explicitly timestamped and partially based on the latest supplied project checkpoint. Re-check linked repository records before making release, merge or production decisions.
    </footer>
  </main>
);

export default ProjectProgressView;
