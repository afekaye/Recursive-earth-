import React from 'react';

const MAIN_SHA = '334de7caccfa906218dd23c9cd58f4ea2849d126';
const PR230_HEAD = '417bba02e5bcd54410b6a37daa8994d335582ed7';
const PR233_HEAD = '7b6d2f3c20081c4929ec8761d450c2950949cd20';
const PR240_HEAD = '0131704216ecdd14e4a7c6607f17d443cd18319f';
const PR241_HEAD = 'b662bcc86f744354a8684fce74cc57857b77c6c8';
const PR242_HEAD = '48391a5e52183398a32fa53bb0a6534e05487494';

export const ProjectProgressView: React.FC = () => (
  <main className="space-y-5 p-4 text-slate-100 sm:p-6">
    <header className="rounded-xl border border-cyan-500/20 bg-slate-950/80 p-5">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Owner control centre · historical evidence snapshot · refreshed 17 Dec 2026 11:46 WAT · read-only</p>
      <h1 className="mt-2 text-2xl font-semibold">Recursive Earth — Project Progress &amp; Completion</h1>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">
        Static historical snapshot, not a live dashboard. It distinguishes accepted evidence from provisional estimates, drafts and outstanding qualification. It does not poll GitHub, Supabase or external workspaces. Every repository SHA below is a point-in-time reference as of 17 Dec 2026 11:46 WAT and must be rechecked before decisions.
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
        <p className="mt-2 text-xs text-slate-400">32.4% of the 500-cycle acceptance target. 162 is the count of accepted cycles; 219 is the highest accepted cycle number. These are different measures; gaps are not counted as accepted work. This is not overall project completion.</p>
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
        <div><dt className="text-slate-400">Agent 1 PR #230 head · historical snapshot SHA as of 17 Dec 2026 11:46 WAT</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR230_HEAD}</dd></div>
        <div><dt className="text-slate-400">PR #230</dt><dd className="mt-1 text-amber-200">Open · Draft · Unmerged</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/230" target="_blank" rel="noreferrer">Review current PR evidence</a></dd></div>
        <div><dt className="text-slate-400">Agent 2 PR #233 head · historical snapshot SHA as of 17 Dec 2026 11:46 WAT</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR233_HEAD}</dd><dd className="text-emerald-300">Open · Draft · Unmerged · exact-head app 4/4 + native/systemd 2/2 passed</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/233" target="_blank" rel="noreferrer">Review PR #233</a></dd></div>
        <div><dt className="text-slate-400">PR #240 · store rollback fault injection · historical snapshot SHA as of 17 Dec 2026 11:46 WAT</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR240_HEAD}</dd><dd className="text-emerald-300">Open · Draft · Unmerged · app 4/4 + native/systemd 2/2 passed · 382 tests passed in prior exact-head run</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/240" target="_blank" rel="noreferrer">Review PR #240</a></dd></div>
        <div><dt className="text-slate-400">PR #241 · project ZIP descriptor pin · historical snapshot SHA as of 17 Dec 2026 11:46 WAT</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR241_HEAD}</dd><dd className="text-emerald-300">Open · Draft · Unmerged · app 4/4 + native/systemd 2/2 passed in prior exact-head run</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/241" target="_blank" rel="noreferrer">Review PR #241</a></dd></div>
        <div><dt className="text-slate-400">PR #242 · adapter contract transplant · historical snapshot SHA as of 17 Dec 2026 11:46 WAT</dt><dd className="mt-1 break-all font-mono text-slate-200">{PR242_HEAD}</dd><dd className="text-amber-200">Open · Draft · Unmerged · app CI 4/4 passed in prior exact-head run · prototype only</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/242" target="_blank" rel="noreferrer">Review PR #242</a></dd></div>
        <div><dt className="text-slate-400">PR #127</dt><dd className="mt-1 text-amber-200">Open · Draft · Unmerged · stale branch under reconciliation</dd><dd><a className="text-cyan-300 hover:underline" href="https://github.com/afekaye/Recursive-earth-/pull/127" target="_blank" rel="noreferrer">Review dashboard source PR</a></dd></div>
      </dl>
    </section>

    <section className="rounded-xl border border-amber-500/20 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Base reconciliation status</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-5 text-slate-300">
        <li>PR #240 and #241 still derive from the older #233 base SHA 7834d34; current #233 head is 7b6d2f3. GitHub compare confirms both branches diverged from the old common base and require controlled replay, not a metadata-only refresh.</li>
        <li>PR #242 still derives from the older #230 base SHA 76f66bc; current #230 head is 417bba0. Its eight-file patch needs overlap review and controlled replay.</li>
        <li>All three remain open/draft/unmerged. Existing branch histories must not be force-reset or overwritten during reconciliation.</li>
      </ul>
    </section>

    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h2 className="text-sm font-semibold">Outstanding qualification gates</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-xs leading-5 text-slate-300">
        <li>Independent security review of completion-agent lifecycle, Owner approval and worker identity/revocation.</li>
        <li>Production-grade durable transaction adapter, audit outbox and anti-rollback qualification; PR #242 is contract-only and remains a prototype.</li>
        <li>Worker authentication, credential lifecycle, revocation fencing and side-effect isolation.</li>
        <li>Journal lock pathname races; native lock helper is test-only and Linux-qualified, not connected to the completion journal. macOS and Windows remain unqualified.</li>
        <li>Project ZIP parent-directory traversal race; PR #241 protects the final path component only and fails closed without O_NOFOLLOW.</li>
        <li>Owner-authenticated approval persistence and step-up authorization remain design-only.</li>
        <li>Store-wide supervisor/writer-gate integration remains design/test-only; PR #240 qualifies selected rollback fault scenarios, not every writer.</li>
        <li>Fresh exact-head CI for each proposed PR revision; CI does not replace independent review.</li>
        <li>Dashboard data refresh and evidence provenance before any snapshot is treated as current.</li>
      </ul>
    </section>

    <footer className="border-t border-slate-800 pt-3 text-[11px] leading-5 text-slate-400">
      Snapshot owner: Recursive Earth Agent 1 continuation. Historical snapshot refreshed 17 Dec 2026 11:46 WAT. Values are static, are not live provider data, and must be rechecked before decisions. PR #234 and PR #239 were closed as superseded by PR #242 and PR #241 respectively; neither was merged. Re-check linked repository records before making release, merge or production decisions.
    </footer>
  </main>
);

export default ProjectProgressView;
