import type {
  DescendantApp,
  DesktopThemeId,
  EcosystemFace,
  EcosystemUser,
} from '../types/recursiveEarth';

export type DesktopIconKey =
  | 'globe'
  | 'git_branch'
  | 'atom'
  | 'microscope'
  | 'shield'
  | 'brain'
  | 'folder'
  | 'settings'
  | 'grid'
  | 'bell'
  | 'search'
  | 'lock'
  | 'network'
  | 'activity'
  | 'cpu'
  | 'radar'
  | 'workflow'
  | 'terminal'
  | 'gamepad'
  | 'messages'
  | 'sparkles'
  | 'database'
  | 'coins'
  | 'dna'
  | 'factory';

export interface DesktopAppDefinition {
  id: string;
  title: string;
  shortTitle: string;
  subtitle: string;
  category: 'sector' | 'cloned' | 'system' | 'owner';
  icon: DesktopIconKey;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  keywords: string[];
  ownerOnly?: boolean;
  multiInstance?: boolean;
  defaultSize: { width: number; height: number };
  descendantId?: string;
  descendant?: DescendantApp;
  containedOnly: boolean;
  notificationCount?: number;
}

export interface DesktopThemeConfig {
  id: DesktopThemeId;
  name: string;
  description: string;
  surfaceStyle: string;
  gridOpacityClass: string;
  accentRing: string;
  wallpaperUrl: string;
}

export const DESKTOP_THEMES: Record<DesktopThemeId, DesktopThemeConfig> = {
  'sovereign-obsidian': {
    id: 'sovereign-obsidian',
    name: 'Sovereign Obsidian',
    description: 'Deep nocturnal telemetry canvas with Recursive Earth core backdrop',
    surfaceStyle:
      'radial-gradient(circle at 20% 20%, rgba(14, 116, 144, 0.22), transparent 46%), radial-gradient(circle at 82% 78%, rgba(30, 58, 138, 0.22), transparent 48%), linear-gradient(160deg, #05080F 0%, #090F1D 52%, #060912 100%)',
    gridOpacityClass: 'opacity-[0.07]',
    accentRing: 'ring-cyan-500/40',
    wallpaperUrl: '/src/assets/images/recursive_earth_core_1795870514535.jpg',
  },
  'quantum-cryostat': {
    id: 'quantum-cryostat',
    name: 'Quantum Cryostat',
    description: 'Cryogenic dilution-fridge slate with emerald and cyan optical depth',
    surfaceStyle:
      'radial-gradient(circle at 76% 24%, rgba(6, 182, 212, 0.20), transparent 44%), radial-gradient(circle at 18% 82%, rgba(16, 185, 129, 0.14), transparent 46%), linear-gradient(155deg, #040B10 0%, #07131D 55%, #050A12 100%)',
    gridOpacityClass: 'opacity-[0.09]',
    accentRing: 'ring-emerald-400/40',
    wallpaperUrl: '/src/assets/images/quantum_cryostat_lattice_1795870514322.jpg',
  },
  'afekaye-amber': {
    id: 'afekaye-amber',
    name: 'AFEKAYE Monolith',
    description: 'Owner-exclusive obsidian and warm gold instrument workspace',
    surfaceStyle:
      'radial-gradient(circle at 24% 26%, rgba(245, 158, 11, 0.16), transparent 44%), radial-gradient(circle at 78% 72%, rgba(14, 116, 144, 0.16), transparent 46%), linear-gradient(160deg, #090807 0%, #12100E 55%, #07080D 100%)',
    gridOpacityClass: 'opacity-[0.06]',
    accentRing: 'ring-amber-400/40',
    wallpaperUrl: '/src/assets/images/afekaye_monolith_emblem_1795870515323.jpg',
  },
  'earth-heritage': {
    id: 'earth-heritage',
    name: 'EARTH Heritage',
    description: 'Original forest-green, ivory and gold EARTH identity with a native gradient backdrop',
    surfaceStyle:
      'radial-gradient(circle at 18% 18%, rgba(212, 175, 55, 0.18), transparent 42%), radial-gradient(circle at 82% 78%, rgba(245, 240, 220, 0.10), transparent 44%), linear-gradient(155deg, #071B13 0%, #103A29 52%, #14291E 100%)',
    gridOpacityClass: 'opacity-[0.06]',
    accentRing: 'ring-amber-300/45',
    wallpaperUrl: '',
  },
  'lunar-slate': {
    id: 'lunar-slate',
    name: 'Lunar Horizon',
    description: 'High-contrast slate workstation surface for long research sessions',
    surfaceStyle:
      'radial-gradient(circle at 50% 15%, rgba(56, 189, 248, 0.18), transparent 52%), linear-gradient(170deg, #0F172A 0%, #162033 55%, #0B1120 100%)',
    gridOpacityClass: 'opacity-[0.08]',
    accentRing: 'ring-sky-400/40',
    wallpaperUrl: '/src/assets/images/recursive_earth_core_1795870514535.jpg',
  },
};

const CLONED_ICON_ROTATION: {
  icon: DesktopIconKey;
  accentBg: string;
  accentText: string;
  accentBorder: string;
}[] = [
  {
    icon: 'cpu',
    accentBg: 'bg-cyan-500/15',
    accentText: 'text-cyan-300',
    accentBorder: 'border-cyan-500/35',
  },
  {
    icon: 'radar',
    accentBg: 'bg-emerald-500/15',
    accentText: 'text-emerald-300',
    accentBorder: 'border-emerald-500/35',
  },
  {
    icon: 'workflow',
    accentBg: 'bg-indigo-500/15',
    accentText: 'text-indigo-300',
    accentBorder: 'border-indigo-500/35',
  },
  {
    icon: 'terminal',
    accentBg: 'bg-amber-500/15',
    accentText: 'text-amber-300',
    accentBorder: 'border-amber-500/35',
  },
];

export function buildDesktopAppRegistry(
  user: EcosystemUser,
  descendants: DescendantApp[],
  unreadAlertsCount: number,
  activeFace: EcosystemFace = 'positive'
): DesktopAppDefinition[] {
  const coreApps: DesktopAppDefinition[] = [
    {
      id: 'app:overview',
      title: 'Ecosystem Overview & Sectors',
      shortTitle: 'Ecosystem',
      subtitle: 'Sectors, governance metrics & audit activity',
      category: 'sector',
      icon: 'globe',
      accentBg: 'bg-cyan-500/15',
      accentText: 'text-cyan-300',
      accentBorder: 'border-cyan-500/35',
      keywords: ['overview', 'sectors', 'governance', 'home', 'telemetry'],
      defaultSize: { width: 980, height: 640 },
      containedOnly: true,
    },
    {
      id: 'app:neg_overview',
      title: 'NEGATIVE Adversarial Lab',
      shortTitle: 'NEGATIVE Lab',
      subtitle: 'Counter-research, fault testing & NEGATIVE apps',
      category: 'sector',
      icon: 'radar',
      accentBg: 'bg-rose-500/15',
      accentText: 'text-rose-300',
      accentBorder: 'border-rose-500/35',
      keywords: ['negative', 'adversarial', 'fault', 'deconstruction', 'counter'],
      defaultSize: { width: 980, height: 640 },
      containedOnly: true,
    },
    {
      id: 'app:neg_sandbox',
      title: 'NEGATIVE Failure Sandbox',
      shortTitle: 'Sandbox Stress',
      subtitle: 'Isolated cascade failure & recovery probes',
      category: 'sector',
      icon: 'terminal',
      accentBg: 'bg-rose-500/15',
      accentText: 'text-rose-300',
      accentBorder: 'border-rose-500/35',
      keywords: ['sandbox', 'destructive', 'stress', 'rollback', 'negative', 'recovery'],
      defaultSize: { width: 940, height: 620 },
      containedOnly: true,
    },
    {
      id: 'app:balance',
      title: 'BALANCE Neutral Evaluator',
      shortTitle: 'BALANCE',
      subtitle: 'Cross-ecosystem comparison, quotas & checkpoints',
      category: 'system',
      icon: 'activity',
      accentBg: 'bg-violet-500/15',
      accentText: 'text-violet-300',
      accentBorder: 'border-violet-500/35',
      keywords: ['balance', 'compare', 'evaluation', 'checkpoints', 'quotas', 'neutral'],
      defaultSize: { width: 980, height: 640 },
      containedOnly: true,
    },
    {
      id: 'app:descendants',
      title: 'Descendant Forge',
      shortTitle: 'Forge',
      subtitle: 'Generate, fork, evolve & contain cloned apps',
      category: 'sector',
      icon: 'git_branch',
      accentBg: 'bg-emerald-500/15',
      accentText: 'text-emerald-300',
      accentBorder: 'border-emerald-500/35',
      keywords: ['descendant', 'clone', 'fork', 'lineage', 'forge', 'version'],
      defaultSize: { width: 960, height: 640 },
      containedOnly: true,
    },
    {
      id: 'app:quantum',
      title: 'Quantum & Classical Solver',
      shortTitle: 'Quantum Lab',
      subtitle: 'Classical Ising/SA, statevector & hybrid loops',
      category: 'sector',
      icon: 'atom',
      accentBg: 'bg-sky-500/15',
      accentText: 'text-sky-300',
      accentBorder: 'border-sky-500/35',
      keywords: ['quantum', 'qiskit', 'classical', 'solver', 'ising', 'hybrid', 'qpu'],
      multiInstance: true,
      defaultSize: { width: 1020, height: 660 },
      containedOnly: true,
    },
    {
      id: 'app:reverse_engineering',
      title: 'Reverse Engineering Dept',
      shortTitle: 'Reverse Eng.',
      subtitle: 'Authorized architecture & clean-room analysis',
      category: 'sector',
      icon: 'microscope',
      accentBg: 'bg-violet-500/15',
      accentText: 'text-violet-300',
      accentBorder: 'border-violet-500/35',
      keywords: ['reverse engineering', 'architecture', 'code', 'screenshot', 'prototype'],
      defaultSize: { width: 960, height: 640 },
      containedOnly: true,
    },
    {
      id: 'app:files',
      title: 'File & Artifact Manager',
      shortTitle: 'Files',
      subtitle: 'Authorized manifests, scripts, reports & drafts',
      category: 'system',
      icon: 'folder',
      accentBg: 'bg-amber-500/15',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/35',
      keywords: ['files', 'artifacts', 'scripts', 'manifests', 'scratchpad', 'storage'],
      multiInstance: true,
      defaultSize: { width: 920, height: 600 },
      containedOnly: true,
    },
    {
      id: 'app:connections',
      title: 'Connection Governance Gateway',
      shortTitle: 'Connections',
      subtitle: 'Submit connection requests for Owner review',
      category: 'system',
      icon: 'network',
      accentBg: 'bg-cyan-500/15',
      accentText: 'text-cyan-300',
      accentBorder: 'border-cyan-500/35',
      keywords: ['connections', 'integrations', 'gateway', 'external', 'internal', 'firewall'],
      defaultSize: { width: 940, height: 620 },
      containedOnly: true,
    },
    {
      id: 'app:security',
      title: 'Security & Permissions',
      shortTitle: 'Security',
      subtitle: 'Clearance matrix, RLS isolation & containment',
      category: 'system',
      ownerOnly: true,
      icon: 'lock',
      accentBg: 'bg-rose-500/15',
      accentText: 'text-rose-300',
      accentBorder: 'border-rose-500/35',
      keywords: ['security', 'permissions', 'rls', 'containment', 'clearance', 'policies'],
      defaultSize: { width: 880, height: 590 },
      containedOnly: true,
    },
    {
      id: 'app:notifications',
      title: 'Notifications & Audit Alerts',
      shortTitle: 'Notifications',
      subtitle: 'Real-time security, sync & governance alerts',
      category: 'system',
      icon: 'bell',
      accentBg: 'bg-amber-500/15',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/35',
      keywords: ['notifications', 'alerts', 'audit', 'events', 'logs'],
      defaultSize: { width: 820, height: 560 },
      containedOnly: true,
      notificationCount: unreadAlertsCount,
    },
    {
      id: 'app:search',
      title: 'Universal Search',
      shortTitle: 'Search',
      subtitle: 'Find apps, cloned descendants, cases & files',
      category: 'system',
      icon: 'search',
      accentBg: 'bg-slate-500/20',
      accentText: 'text-slate-200',
      accentBorder: 'border-slate-500/40',
      keywords: ['search', 'find', 'spotlight', 'lookup'],
      multiInstance: true,
      defaultSize: { width: 780, height: 540 },
      containedOnly: true,
    },
    {
      id: 'app:apps_manager',
      title: 'Application Manager',
      shortTitle: 'App Manager',
      subtitle: 'Manage running windows, favourites & cloned apps',
      category: 'system',
      icon: 'grid',
      accentBg: 'bg-teal-500/15',
      accentText: 'text-teal-300',
      accentBorder: 'border-teal-500/35',
      keywords: ['apps', 'manager', 'launcher', 'cloned', 'running', 'windows'],
      defaultSize: { width: 900, height: 600 },
      containedOnly: true,
    },
    {
      id: 'app:system_monitor',
      title: 'System Monitor',
      shortTitle: 'Monitor',
      subtitle: 'Server runtime, memory, DB health & window tasks',
      category: 'system',
      ownerOnly: true,
      icon: 'activity',
      accentBg: 'bg-emerald-500/15',
      accentText: 'text-emerald-300',
      accentBorder: 'border-emerald-500/35',
      keywords: ['monitor', 'telemetry', 'cpu', 'memory', 'supabase', 'health', 'processes'],
      defaultSize: { width: 880, height: 590 },
      containedOnly: true,
    },
    {
      id: 'app:settings',
      title: 'Settings & Personalisation',
      shortTitle: 'Settings',
      subtitle: 'Desktop themes, shortcuts, dock & sync storage',
      category: 'system',
      icon: 'settings',
      accentBg: 'bg-slate-500/20',
      accentText: 'text-slate-200',
      accentBorder: 'border-slate-500/40',
      keywords: ['settings', 'theme', 'wallpaper', 'personalisation', 'shortcuts', 'dock'],
      defaultSize: { width: 840, height: 580 },
      containedOnly: true,
    },
    {
      id: 'app:game_sector',
      title: 'GAME-SECTOR Interactive Arena',
      shortTitle: 'GAME-SECTOR',
      subtitle: 'Contained ecosystem simulations, quests & scores',
      category: 'sector',
      icon: 'gamepad',
      accentBg: 'bg-emerald-500/15',
      accentText: 'text-emerald-300',
      accentBorder: 'border-emerald-500/35',
      keywords: ['game', 'game-sector', 'simulation', 'quest', 'echoquest', 'play'],
      defaultSize: { width: 980, height: 650 },
      containedOnly: true,
    },
    {
      id: 'app:social_hub',
      title: 'Social Intelligence & Connectivity',
      shortTitle: 'Social Hub',
      subtitle: 'Internal communities, discovery & governed bridges',
      category: 'system',
      icon: 'messages',
      accentBg: 'bg-sky-500/15',
      accentText: 'text-sky-300',
      accentBorder: 'border-sky-500/35',
      keywords: ['social', 'community', 'messages', 'chat', 'guild', 'bridges'],
      defaultSize: { width: 920, height: 620 },
      containedOnly: true,
    },
    {
      id: 'app:os_intelligence',
      title: 'Universal OS Intelligence Layer',
      shortTitle: 'OS Layer',
      subtitle: 'Cross-OS sandbox profiles & least-privilege hosts',
      category: 'system',
      icon: 'cpu',
      accentBg: 'bg-indigo-500/15',
      accentText: 'text-indigo-300',
      accentBorder: 'border-indigo-500/35',
      keywords: ['os', 'operating system', 'desktop', 'mobile', 'server', 'cloud', 'embedded', 'sandbox'],
      defaultSize: { width: 940, height: 620 },
      containedOnly: true,
    },
    {
      id: 'app:will',
      title: 'WILL Intelligence Assistant',
      shortTitle: 'WILL',
      subtitle: 'Bounded guidance engine (non-Owner, explicit clearance)',
      category: 'system',
      icon: 'sparkles',
      accentBg: 'bg-teal-500/15',
      accentText: 'text-teal-300',
      accentBorder: 'border-teal-500/35',
      keywords: ['will', 'assistant', 'guidance', 'bounded', 'help'],
      defaultSize: { width: 880, height: 610 },
      containedOnly: true,
    },
    {
      id: 'app:sponsorship',
      title: 'Sponsorship & Launch Governance',
      shortTitle: 'Sponsorship',
      subtitle: 'Pre-launch support tracking & Full-Launch Sunset Rule',
      category: 'system',
      icon: 'workflow',
      accentBg: 'bg-amber-500/15',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/35',
      keywords: ['sponsorship', 'sunset', 'launch', 'grants', 'support'],
      defaultSize: { width: 920, height: 620 },
      containedOnly: true,
    },
    {
      id: 'app:recoin_economy',
      title: 'RECOIN & ULVEES Economy',
      shortTitle: 'RECOIN Sector',
      subtitle: 'Universal coin, wallets, LOVE/ULVEES & 15-yr generosity',
      category: 'sector',
      icon: 'coins',
      accentBg: 'bg-amber-500/15',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/35',
      keywords: ['recoin', 'ulvees', 'economy', 'wallet', 'login coin', 'love', 'value', 'generosity'],
      defaultSize: { width: 1020, height: 660 },
      containedOnly: true,
    },
    {
      id: 'app:atomic_earth',
      title: 'Atomic Earth & Machine Lab',
      shortTitle: 'Atomic Earth',
      subtitle: 'Virtual Atomic Earth, scales, CAD/BOM machines & twins',
      category: 'sector',
      icon: 'factory',
      accentBg: 'bg-cyan-500/15',
      accentText: 'text-cyan-300',
      accentBorder: 'border-cyan-500/35',
      keywords: ['atomic earth', 'scale', 'machine', 'manufacturing', 'digital twin', 'ucre', 'bom', 'cad'],
      defaultSize: { width: 1020, height: 660 },
      containedOnly: true,
    },
    {
      id: 'app:sector_catalogue',
      title: 'Universal Sector Discovery Catalogue',
      shortTitle: 'Sector Catalogue',
      subtitle: 'Persisted sectors, runtime capabilities, approved plans & discovery domains',
      category: 'system',
      icon: 'grid',
      accentBg: 'bg-cyan-500/15',
      accentText: 'text-cyan-300',
      accentBorder: 'border-cyan-500/35',
      keywords: ['sector catalogue', 'sector discovery', 'medical', 'hospital', 'pharmaceutical', 'organic medicine', 'business intelligence'],
      defaultSize: { width: 1020, height: 680 },
      containedOnly: true,
    },
    {
      id: 'app:creation_registry',
      title: 'Owner Creation Registry & UCRE',
      shortTitle: 'Creation Registry',
      subtitle: 'UCRE Creation DNA, provenance & lifecycle control',
      category: 'owner',
      icon: 'dna',
      accentBg: 'bg-amber-500/20',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/40',
      keywords: ['registry', 'creations', 'ucre', 'dna', 'provenance', 'lineage', 'pause', 'retire'],
      ownerOnly: true,
      defaultSize: { width: 1020, height: 660 },
      containedOnly: true,
    },
    {
      id: 'app:project_progress',
      title: 'Project Progress & Completion',
      shortTitle: 'Project Progress',
      subtitle: 'Verified milestones, evidence, remaining work & blockers',
      category: 'owner',
      icon: 'activity',
      accentBg: 'bg-cyan-500/15',
      accentText: 'text-cyan-300',
      accentBorder: 'border-cyan-500/35',
      keywords: ['project progress', 'completion', 'roadmap', 'evidence', 'milestones', 'remaining work', 'blockers', 'cycles'],
      ownerOnly: true,
      defaultSize: { width: 1120, height: 760 },
      containedOnly: true,
    },
    {
      id: 'app:owner_authority',
      title: 'Owner Authority Console',
      shortTitle: 'Owner Authority',
      subtitle: 'Sovereign users, policies, sectors & Supabase sync',
      category: 'owner',
      icon: 'shield',
      accentBg: 'bg-amber-500/20',
      accentText: 'text-amber-300',
      accentBorder: 'border-amber-500/40',
      keywords: ['owner', 'authority', 'users', 'policies', 'supabase', 'admin'],
      ownerOnly: true,
      defaultSize: { width: 980, height: 660 },
      containedOnly: true,
    },
    {
      id: 'app:afekaye',
      title: 'AFEKAYE Instrument',
      shortTitle: 'AFEKAYE',
      subtitle: 'Permanent Owner-exclusive cross-sector reasoning',
      category: 'owner',
      icon: 'brain',
      accentBg: 'bg-amber-500/20',
      accentText: 'text-amber-200',
      accentBorder: 'border-amber-400/45',
      keywords: ['afekaye', 'ai', 'reasoning', 'architecture', 'owner'],
      ownerOnly: true,
      defaultSize: { width: 960, height: 650 },
      containedOnly: true,
    },
  ];

  const filteredDescendants =
    activeFace === 'balance'
      ? descendants
      : descendants.filter((d) => (d.ecosystem_face || 'positive') === activeFace);

  const clonedApps: DesktopAppDefinition[] = filteredDescendants.map((desc, idx) => {
    const palette = CLONED_ICON_ROTATION[idx % CLONED_ICON_ROTATION.length];
    const isNeg = desc.ecosystem_face === 'negative';
    return {
      id: `descendant:${desc.id}`,
      title: desc.name,
      shortTitle: desc.name.length > 16 ? `${desc.name.slice(0, 15)}…` : desc.name,
      subtitle: `${isNeg ? 'NEGATIVE' : 'POSITIVE'} · Gen ${desc.generation_number} · v${desc.version}`,
      category: 'cloned',
      icon: palette.icon,
      accentBg: isNeg ? 'bg-rose-500/15' : palette.accentBg,
      accentText: isNeg ? 'text-rose-300' : palette.accentText,
      accentBorder: isNeg ? 'border-rose-500/35' : palette.accentBorder,
      keywords: [
        desc.name,
        desc.slug,
        desc.purpose,
        desc.owner_name,
        desc.access_policy,
        isNeg ? 'negative' : 'positive',
        ...desc.blueprint_spec.modules,
      ],
      multiInstance: true,
      defaultSize: { width: 880, height: 600 },
      descendantId: desc.id,
      descendant: desc,
      containedOnly: true,
      notificationCount: desc.export_locked ? 1 : 0,
    };
  });

  return [...coreApps, ...clonedApps].filter((app) => {
    if (app.ownerOnly && user.role !== 'owner') return false;
    if (
      (user.role === 'restricted' || user.role === 'suspended') &&
      new Set([
        'app:neg_sandbox',
        'app:balance',
        'app:quantum',
        'app:reverse_engineering',
        'app:social_hub',
        'app:sponsorship',
        'app:creation_registry',
        'app:connections',
      ]).has(app.id)
    ) {
      return false;
    }
    if (app.id === 'app:os_intelligence' && user.role !== 'owner' && (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_use_os_intelligence !== true)) return false;
    if (app.id === 'app:will' && user.role !== 'owner' && (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_use_will !== true)) return false;
    if (
      app.id === 'app:quantum' &&
      user.role !== 'owner' &&
      (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_run_quantum_sim !== true)
    ) return false;
    if (
      app.id === 'app:reverse_engineering' &&
      user.role !== 'owner' &&
      (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_use_reverse_engineering !== true)
    ) return false;
    if (app.id === 'app:sponsorship' && user.role !== 'owner' && user.permissions.can_manage_sponsorship !== true) return false;
    if (
      app.id === 'app:game_sector' &&
      user.role !== 'owner' &&
      (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_access_game_sector !== true)
    ) {
      return false;
    }
    if (
      app.id === 'app:recoin_economy' &&
      user.role !== 'owner' &&
      (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_access_recoin !== true)
    ) {
      return false;
    }
    if (
      app.id === 'app:atomic_earth' &&
      user.role !== 'owner' &&
      (user.role === 'restricted' || user.role === 'suspended' || user.permissions.can_access_atomic_earth !== true)
    ) {
      return false;
    }
    return true;
  });
}
