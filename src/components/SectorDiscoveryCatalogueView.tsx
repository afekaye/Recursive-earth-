import React, { useMemo, useState } from 'react';
import { BookOpen, CheckCircle2, Compass, Search, Sparkles, Layers } from 'lucide-react';
import { SECTOR_CATALOGUE, type SectorCatalogueLifecycle } from '../data/sectorCatalogue';
import { SectorCatalogueVisual } from './SectorCatalogueVisual';

type CatalogueFilter = 'all' | SectorCatalogueLifecycle;

const STATUS_LABEL: Record<SectorCatalogueLifecycle, string> = {
  persisted_sector: 'Persisted sector',
  runtime_capability: 'Runtime capability',
  approved_planned: 'Approved / planned',
  discovery_domain: 'Discovery domain',
};

const STATUS_STYLE: Record<SectorCatalogueLifecycle, string> = {
  persisted_sector: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  runtime_capability: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  approved_planned: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  discovery_domain: 'border-slate-600 bg-slate-800/70 text-slate-300',
};

const FILTERS: Array<{ id: CatalogueFilter; label: string }> = [
  { id: 'all', label: 'All entries' },
  { id: 'persisted_sector', label: 'Persisted sectors' },
  { id: 'runtime_capability', label: 'Runtime capabilities' },
  { id: 'approved_planned', label: 'Approved / planned' },
  { id: 'discovery_domain', label: 'Discovery domains' },
];

export const SectorDiscoveryCatalogueView: React.FC = () => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CatalogueFilter>('all');

  const counts = useMemo(() => ({
    all: SECTOR_CATALOGUE.length,
    persisted_sector: SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'persisted_sector').length,
    runtime_capability: SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'runtime_capability').length,
    approved_planned: SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'approved_planned').length,
    discovery_domain: SECTOR_CATALOGUE.filter((entry) => entry.lifecycle === 'discovery_domain').length,
  }), []);

  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return SECTOR_CATALOGUE.filter((entry) => {
      const matchesFilter = filter === 'all' || entry.lifecycle === filter;
      const searchable = `${entry.name} ${entry.description} ${entry.group}`.toLocaleLowerCase();
      return matchesFilter && (!normalizedQuery || searchable.includes(normalizedQuery));
    });
  }, [filter, query]);

  const groups = useMemo(() => {
    const groupOrder = [
      'Core ecosystem',
      'Medical & life sciences',
      'Global domains',
      'Business & economy',
    ] as const;
    return groupOrder
      .map((group) => ({
        group,
        entries: visibleEntries.filter((entry) => entry.group === group),
      }))
      .filter((section) => section.entries.length > 0);
  }, [visibleEntries]);

  return (
    <div className="space-y-6 text-slate-100">
      <header className="rounded-2xl border border-cyan-500/20 bg-gradient-to-br from-cyan-950/40 via-slate-950 to-slate-950 p-5 sm:p-7">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">
          <Compass className="h-4 w-4" />
          Recursive Earth · Discovery Intelligence
        </div>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Universal Sector Discovery Catalogue</h1>
            <p className="mt-2 text-sm leading-6 text-slate-300">
              A consolidated directory of persisted sectors, runtime capabilities, approved plans and emerging domains.
              Each sector retains its own identity and responsibility while cooperating through governed interfaces.
            </p>
          </div>
          <div className="rounded-xl border border-cyan-500/25 bg-slate-950/70 px-4 py-3">
            <div className="text-2xl font-bold tabular-nums text-cyan-200">{counts.all}</div>
            <div className="text-[11px] uppercase tracking-wide text-slate-400">Catalogue entries</div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap gap-2 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5">
            <Layers className="h-3.5 w-3.5 text-emerald-300" /> {counts.persisted_sector} persisted sectors
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/25 bg-violet-500/10 px-3 py-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-violet-300" /> {counts.runtime_capability} runtime capabilities
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/25 bg-cyan-500/10 px-3 py-1.5">
            <Sparkles className="h-3.5 w-3.5 text-cyan-300" /> {counts.approved_planned} approved / planned
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5">
            <BookOpen className="h-3.5 w-3.5 text-slate-300" /> {counts.discovery_domain} discovery domains
          </span>
        </div>
      </header>

      <section className="space-y-3">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sectors, capabilities or domains..."
            aria-label="Search sector catalogue"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 py-3 pl-10 pr-4 text-sm text-slate-100 outline-none transition focus:border-cyan-500"
          />
        </label>
        <div className="flex flex-wrap gap-2" aria-label="Filter catalogue by lifecycle">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                filter === item.id
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500 hover:text-slate-200'
              }`}
            >
              {item.label}
              <span className="ml-2 font-mono tabular-nums opacity-75">{counts[item.id]}</span>
            </button>
          ))}
        </div>
      </section>

      {groups.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-8 text-center text-sm text-slate-400">
          No catalogue entries match this search.
        </div>
      ) : (
        groups.map((section) => (
          <section key={section.group} className="space-y-3">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-2">
              <h2 className="text-base font-semibold text-slate-100">{section.group}</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">{section.entries.length} entries</span>
            </div>
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {section.entries.map((entry) => (
                <article key={entry.id} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/65 transition-colors hover:border-slate-600">
                  <SectorCatalogueVisual entry={entry} />
                  <div className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold leading-5 text-slate-100">{entry.name}</h3>
                      <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-medium ${STATUS_STYLE[entry.lifecycle]}`}>
                        {STATUS_LABEL[entry.lifecycle]}
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-slate-400">{entry.description}</p>
                    {(entry.persistedCode || entry.desktopAppId) && (
                      <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-slate-500">
                        {entry.persistedCode && <span>Sector: {entry.persistedCode}</span>}
                        {entry.desktopAppId && <span>App: {entry.desktopAppId}</span>}
                      </p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))
      )}

      <footer className="rounded-xl border border-amber-500/20 bg-amber-950/15 p-4 text-xs leading-5 text-amber-100/80">
        <strong className="font-semibold text-amber-200">Lifecycle and capability boundary:</strong>{' '}
        “Persisted sector” means an existing core sector record in the current application store.
        “Runtime capability” identifies an existing application capability that is not represented as a separate core sector record.
        “Approved / planned” and “Discovery domain” entries are catalogue records only; they do not create operational modules,
        database sector rows, permissions, integrations or launch routes. Each capability must be reconciled and verified before activation.
      </footer>
    </div>
  );
};
