import React from 'react';
import {
  Activity,
  Atom,
  BookOpen,
  Bot,
  Boxes,
  Briefcase,
  Building2,
  Coins,
  Compass,
  Cpu,
  Fingerprint,
  FlaskConical,
  Gamepad2,
  GitBranch,
  Globe,
  GraduationCap,
  Handshake,
  HeartPulse,
  Hospital,
  Landmark,
  Languages,
  Leaf,
  Lock,
  Network,
  Palette,
  Pill,
  Radio,
  Scale,
  Search,
  ShieldCheck,
  ShoppingBag,
  Siren,
  Sprout,
  Stethoscope,
  Store,
  Truck,
  Vote,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';
import type { SectorCatalogueEntry } from '../data/sectorCatalogue';

type ArtDirection = {
  icon: LucideIcon;
  label: string;
  atmosphere: string;
  accent: string;
  image?: string;
};

const CORE: ArtDirection = {
  icon: Compass,
  label: 'Living ecosystem',
  atmosphere: 'from-emerald-950 via-slate-950 to-cyan-950',
  accent: 'text-emerald-200',
  image: '/src/assets/images/recursive_earth_core_1795870514535.jpg',
};

const GROUP_ART: Record<SectorCatalogueEntry['group'], ArtDirection> = {
  'Core ecosystem': { ...CORE, image: undefined },
  'Medical & life sciences': {
    icon: HeartPulse,
    label: 'Life sciences',
    atmosphere: 'from-rose-950 via-slate-950 to-emerald-950',
    accent: 'text-rose-200',
  },
  'Global domains': {
    icon: Globe,
    label: 'Global systems',
    atmosphere: 'from-sky-950 via-slate-950 to-indigo-950',
    accent: 'text-sky-200',
  },
  'Business & economy': {
    icon: Coins,
    label: 'Value & enterprise',
    atmosphere: 'from-amber-950 via-slate-950 to-emerald-950',
    accent: 'text-amber-200',
  },
};

const SECTOR_ART: Record<string, ArtDirection> = {
  'core-governance': { ...CORE, icon: ShieldCheck, label: 'Sovereign governance' },
  'descendant-forge': { ...CORE, icon: GitBranch, label: 'Generational lineage', image: undefined },
  'quantum-solver': {
    icon: Atom,
    label: 'Quantum lattice',
    atmosphere: 'from-cyan-950 via-slate-950 to-emerald-950',
    accent: 'text-cyan-200',
    image: '/src/assets/images/quantum_cryostat_lattice_1795870514322.jpg',
  },
  'reverse-eng-dept': { icon: Search, label: 'Authorized analysis', atmosphere: 'from-sky-950 via-slate-950 to-blue-950', accent: 'text-sky-200' },
  'game-sector': { icon: Gamepad2, label: 'Simulation worlds', atmosphere: 'from-violet-950 via-slate-950 to-cyan-950', accent: 'text-violet-200' },
  'recoin-sector': { icon: Wallet, label: 'LOVE · value · exchange', atmosphere: 'from-amber-950 via-slate-950 to-yellow-950', accent: 'text-amber-200' },
  'atomic-earth': { icon: Boxes, label: 'Atomic to planetary', atmosphere: 'from-teal-950 via-slate-950 to-cyan-950', accent: 'text-teal-200' },
  'neg-core': { icon: Activity, label: 'Resilience laboratory', atmosphere: 'from-orange-950 via-slate-950 to-red-950', accent: 'text-orange-200' },
  'social-hub': { icon: Network, label: 'Human connectivity', atmosphere: 'from-pink-950 via-slate-950 to-cyan-950', accent: 'text-pink-200' },
  'universal-os': { icon: Cpu, label: 'Universal computing', atmosphere: 'from-blue-950 via-slate-950 to-cyan-950', accent: 'text-cyan-200' },
  afekaye: { icon: Bot, label: 'Owner intelligence', atmosphere: 'from-amber-950 via-slate-950 to-stone-950', accent: 'text-amber-200', image: '/src/assets/images/afekaye_monolith_emblem_1795870515323.jpg' },
  will: { icon: BookOpen, label: 'Human-centred intelligence', atmosphere: 'from-emerald-950 via-slate-950 to-teal-950', accent: 'text-emerald-200' },
  sponsorship: { icon: Handshake, label: 'Governed partnerships', atmosphere: 'from-yellow-950 via-slate-950 to-amber-950', accent: 'text-yellow-200' },
  medical: { icon: HeartPulse, label: 'Medical ecosystem', atmosphere: 'from-rose-950 via-slate-950 to-red-950', accent: 'text-rose-200' },
  'medical-healthcare': { icon: Stethoscope, label: 'Patient care pathways', atmosphere: 'from-rose-950 via-slate-950 to-teal-950', accent: 'text-rose-200' },
  hospital: { icon: Hospital, label: 'Flagship hospital', atmosphere: 'from-red-950 via-slate-950 to-blue-950', accent: 'text-red-200' },
  'medical-workforce': { icon: Briefcase, label: 'Specialist workforce', atmosphere: 'from-blue-950 via-slate-950 to-rose-950', accent: 'text-blue-200' },
  pharmaceutical: { icon: Pill, label: 'Medicine research & safety', atmosphere: 'from-cyan-950 via-slate-950 to-blue-950', accent: 'text-cyan-200' },
  'organic-medicine': { icon: Leaf, label: 'Natural solutions · evidence-led', atmosphere: 'from-green-950 via-slate-950 to-emerald-950', accent: 'text-green-200' },
  'medical-translation': { icon: Languages, label: 'Clinical language bridge', atmosphere: 'from-indigo-950 via-slate-950 to-rose-950', accent: 'text-indigo-200' },
  education: { icon: GraduationCap, label: 'Learning & discovery', atmosphere: 'from-blue-950 via-slate-950 to-amber-950', accent: 'text-blue-200' },
  commerce: { icon: ShoppingBag, label: 'Trade & exchange', atmosphere: 'from-amber-950 via-slate-950 to-orange-950', accent: 'text-amber-200' },
  banking: { icon: Landmark, label: 'Banking systems', atmosphere: 'from-emerald-950 via-slate-950 to-yellow-950', accent: 'text-emerald-200' },
  agriculture: { icon: Sprout, label: 'Food & cultivation', atmosphere: 'from-green-950 via-slate-950 to-lime-950', accent: 'text-green-200' },
  'health-fitness': { icon: HeartPulse, label: 'Wellness & movement', atmosphere: 'from-rose-950 via-slate-950 to-orange-950', accent: 'text-rose-200' },
  productivity: { icon: Activity, label: 'Focused work systems', atmosphere: 'from-sky-950 via-slate-950 to-indigo-950', accent: 'text-sky-200' },
  'business-enterprise': { icon: Briefcase, label: 'Enterprise systems', atmosphere: 'from-amber-950 via-slate-950 to-stone-950', accent: 'text-amber-200' },
  creative: { icon: Palette, label: 'Creative expression', atmosphere: 'from-fuchsia-950 via-slate-950 to-violet-950', accent: 'text-fuchsia-200' },
  transport: { icon: Truck, label: 'Mobility networks', atmosphere: 'from-sky-950 via-slate-950 to-slate-900', accent: 'text-sky-200' },
  travel: { icon: Globe, label: 'Global journeys', atmosphere: 'from-cyan-950 via-slate-950 to-blue-950', accent: 'text-cyan-200' },
  security: { icon: Lock, label: 'Defensive security', atmosphere: 'from-slate-900 via-slate-950 to-emerald-950', accent: 'text-emerald-200' },
  'ai-intelligence': { icon: Bot, label: 'Responsible AI systems', atmosphere: 'from-cyan-950 via-slate-950 to-violet-950', accent: 'text-cyan-200' },
  identity: { icon: Fingerprint, label: 'Identity & trust', atmosphere: 'from-indigo-950 via-slate-950 to-cyan-950', accent: 'text-indigo-200' },
  communications: { icon: Radio, label: 'Connected communications', atmosphere: 'from-blue-950 via-slate-950 to-cyan-950', accent: 'text-blue-200' },
  'social-networking': { icon: Network, label: 'Social networks', atmosphere: 'from-pink-950 via-slate-950 to-violet-950', accent: 'text-pink-200' },
  hardware: { icon: Cpu, label: 'Devices & systems', atmosphere: 'from-slate-800 via-slate-950 to-cyan-950', accent: 'text-cyan-200' },
  'environmental-tech': { icon: Leaf, label: 'Environmental futures', atmosphere: 'from-emerald-950 via-slate-950 to-teal-950', accent: 'text-emerald-200' },
  manufacturing: { icon: Warehouse, label: 'Industrial production', atmosphere: 'from-orange-950 via-slate-950 to-slate-900', accent: 'text-orange-200' },
  'real-estate': { icon: Building2, label: 'Land & built environments', atmosphere: 'from-stone-800 via-slate-950 to-amber-950', accent: 'text-amber-200' },
  marketplace: { icon: Store, label: 'Ecosystem marketplace', atmosphere: 'from-amber-950 via-slate-950 to-cyan-950', accent: 'text-amber-200' },
  logistics: { icon: Truck, label: 'Supply & distribution', atmosphere: 'from-sky-950 via-slate-950 to-stone-950', accent: 'text-sky-200' },
  research: { icon: FlaskConical, label: 'Evidence & discovery', atmosphere: 'from-violet-950 via-slate-950 to-cyan-950', accent: 'text-violet-200' },
  analytics: { icon: Activity, label: 'Data & insight', atmosphere: 'from-cyan-950 via-slate-950 to-blue-950', accent: 'text-cyan-200' },
  employment: { icon: Briefcase, label: 'Skills & opportunity', atmosphere: 'from-teal-950 via-slate-950 to-emerald-950', accent: 'text-teal-200' },
  'emergency-coordination': { icon: Siren, label: 'Emergency readiness', atmosphere: 'from-red-950 via-slate-950 to-orange-950', accent: 'text-red-200' },
  translation: { icon: Languages, label: 'Language bridges', atmosphere: 'from-indigo-950 via-slate-950 to-cyan-950', accent: 'text-indigo-200' },
  finance: { icon: Coins, label: 'Financial intelligence', atmosphere: 'from-emerald-950 via-slate-950 to-amber-950', accent: 'text-emerald-200' },
  'global-business-intelligence': { icon: Globe, label: 'Global business intelligence', atmosphere: 'from-amber-950 via-slate-950 to-cyan-950', accent: 'text-amber-200' },
  'business-sustainability': { icon: Sprout, label: 'Sustainable business cycles', atmosphere: 'from-green-950 via-slate-950 to-amber-950', accent: 'text-green-200' },
  'architecture-coordination': { icon: Boxes, label: 'Architecture & coordination', atmosphere: 'from-cyan-950 via-slate-950 to-indigo-950', accent: 'text-cyan-200' },
  'data-governance-interoperability': { icon: Network, label: 'Trusted data fabric', atmosphere: 'from-blue-950 via-slate-950 to-emerald-950', accent: 'text-blue-200' },
  'owner-command-centre': { icon: ShieldCheck, label: 'Owner command & oversight', atmosphere: 'from-amber-950 via-slate-950 to-stone-950', accent: 'text-amber-200', image: '/src/assets/images/afekaye_monolith_emblem_1795870515323.jpg' },
  'dual-validation-framework': { icon: Scale, label: 'Internal + independent validation', atmosphere: 'from-indigo-950 via-slate-950 to-emerald-950', accent: 'text-indigo-200' },
  'positive-values-framework': { icon: HeartPulse, label: 'Dignity · fairness · accountability', atmosphere: 'from-emerald-950 via-slate-950 to-amber-950', accent: 'text-emerald-200' },
  'verified-loved-ones-network': { icon: Handshake, label: 'Consent & trusted relationships', atmosphere: 'from-rose-950 via-slate-950 to-amber-950', accent: 'text-rose-200' },
  'vote-application': { icon: Vote, label: 'Participation & transparent outcomes', atmosphere: 'from-indigo-950 via-slate-950 to-blue-950', accent: 'text-indigo-200' },
};

export const SectorCatalogueVisual = ({ entry }: { entry: SectorCatalogueEntry }): React.ReactElement => {
  const art = SECTOR_ART[entry.id] ?? GROUP_ART[entry.group];
  const Icon = art.icon;

  return (
    <div
      aria-hidden="true"
      className={`re-sector-art relative isolate flex h-28 items-end justify-between overflow-hidden bg-gradient-to-br ${art.atmosphere} px-4 py-3 sm:h-32`}
      data-sector-visual={entry.id}
    >
      {art.image && (
        <img
          src={art.image}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute inset-0 z-0 h-full w-full object-cover opacity-55"
        />
      )}
      <div className="absolute inset-0 z-10 bg-gradient-to-r from-slate-950/90 via-slate-950/40 to-slate-950/15" />
      <div className="absolute z-10 -right-5 -top-12 h-36 w-36 rounded-full border border-white/10" />
      <div className="absolute z-10 -right-1 -top-6 h-24 w-24 rounded-full border border-white/10" />
      <div className="absolute z-10 bottom-0 left-0 h-px w-full bg-gradient-to-r from-transparent via-white/30 to-transparent" />
      <div className="relative z-20 flex min-w-0 items-center gap-3">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-slate-950/55 shadow-lg backdrop-blur-sm ${art.accent}`}>
          <Icon className="h-6 w-6" strokeWidth={1.6} />
        </div>
        <div className="min-w-0">
          <div className="text-[9px] font-semibold uppercase tracking-[0.2em] text-white/55">Recursive Earth · Sector</div>
          <div className={`mt-1 truncate text-xs font-semibold tracking-wide ${art.accent}`}>{art.label}</div>
        </div>
      </div>
      <div className="relative z-20 hidden text-[9px] font-mono uppercase tracking-[0.18em] text-white/35 sm:block">RE / {entry.id}</div>
    </div>
  );
};
