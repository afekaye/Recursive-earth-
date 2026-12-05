import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Atom,
  Bell,
  ChevronDown,
  Clock,
  Coins,
  Layers,
  LayoutGrid,
  LogOut,
  Monitor,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { installClientIntegritySensor } from '../../lib/clientIntegrityGuard';
import {
  buildDesktopAppRegistry,
  DESKTOP_THEMES,
  type DesktopAppDefinition,
} from '../../lib/desktopRegistry';
import { loadOfflineSnapshot, saveOfflineSnapshot } from '../../lib/offlineSync';
import { restoreDesktopWindowSnapshot } from '../../lib/desktopWindowState';
import {
  getUnsavedWindowIdsForAction,
  type PendingWindowAction,
} from '../../lib/desktopWindowActions';
import type {
  AtomicCreationProject,
  AuditLogEntry,
  BalanceComparisonReport,
  ConnectionGovernanceChannel,
  DescendantApp,
  DesktopUserPreferences,
  DigitalTwinRecord,
  EconomicIntelligenceSnapshot,
  EcosystemCheckpoint,
  EcosystemFace,
  EcosystemFaceConfig,
  EcosystemSector,
  EcosystemUser,
  GameSectorModule,
  GameSessionRecord,
  LaunchGovernanceState,
  LoveContributionRecord,
  NegativeChallengeRecord,
  OfflineMutation,
  OsInteroperabilityProfile,
  PlatformPolicies,
  PrimaryEcosystemId,
  QuantumExperimentRecord,
  QuantumHardwareProfile,
  RecoinLedgerEntry,
  RecoinPolicy,
  RecoinWallet,
  ReinvestmentRecord,
  ReverseEngineeringCase,
  SandboxSimulationRun,
  SocialCommunity,
  SocialMessage,
  SponsorshipRecord,
  SyncStatusState,
  SystemTelemetryReport,
  UlveesExchangeRecord,
  UniversalValueRegistryItem,
  WillSession,
} from '../../types/recursiveEarth';
import { AfekayeView } from '../AfekayeView';
import { DescendantForgeView } from '../DescendantForgeView';
import { OverviewSectorsView } from '../OverviewSectorsView';
import { SectorDiscoveryCatalogueView } from '../SectorDiscoveryCatalogueView';
import { OwnerAuthorityView } from '../OwnerAuthorityView';
import { QuantumSectorView } from '../QuantumSectorView';
import { ReverseEngineeringView } from '../ReverseEngineeringView';
import { AtomicEarthView } from './AtomicEarthView';
import { ContainedDescendantAppView } from './ContainedDescendantAppView';
import { DesktopAppIcon } from './DesktopAppIcon';
import {
  BalanceEvaluationApp,
  NegativeLabOverviewApp,
  NegativeSandboxApp,
} from './DualEcosystemApps';
import {
  CreationRegistryView,
  SocialConnectivityHubView,
  SponsorshipGovernanceView,
  UniversalOsView,
  WillIntelligenceView,
} from './EcosystemHubApps';
import { HopedalotCompetitionsView } from './HopedalotCompetitionsView';
import { GameSectorView } from './GameSectorView';
import { RecoinEconomyView } from './RecoinEconomyView';
import {
  AppManagerApp,
  ConnectionGovernanceApp,
  FilesManagerApp,
  NotificationsCenterApp,
  SecurityPermissionsApp,
  SettingsPersonalizationApp,
  SystemMonitorApp,
  UniversalSearchApp,
} from './SystemApps';
import {
  DesktopWindowFrame,
  type DesktopWindowState,
  type WindowBounds,
} from './WindowManager';

interface DesktopEnvironmentProps {
  user: EcosystemUser;
  policies: PlatformPolicies;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  quantumExperiments: QuantumExperimentRecord[];
  hardwareProfiles: QuantumHardwareProfile[];
  reCases: ReverseEngineeringCase[];
  auditLogs: AuditLogEntry[];
  connectionChannels: ConnectionGovernanceChannel[];
  preferences: DesktopUserPreferences;
  telemetry: SystemTelemetryReport | null;
  ecosystemConfigs: Record<PrimaryEcosystemId, EcosystemFaceConfig>;
  sandboxSimulations: SandboxSimulationRun[];
  balanceReports: BalanceComparisonReport[];
  ecosystemCheckpoints: EcosystemCheckpoint[];
  willSessions: WillSession[];
  gameModules: GameSectorModule[];
  gameSessions: GameSessionRecord[];
  osProfiles: OsInteroperabilityProfile[];
  socialCommunities: SocialCommunity[];
  socialMessages: SocialMessage[];
  launchGovernance: LaunchGovernanceState;
  sponsorshipRecords: SponsorshipRecord[];
  recoinState: {
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  } | null;
  recoinWallets: RecoinWallet[];
  loveContributions: LoveContributionRecord[];
  valueRegistry: UniversalValueRegistryItem[];
  ulveesExchanges: UlveesExchangeRecord[];
  economicIntelligence: EconomicIntelligenceSnapshot | null;
  negativeChallenges: NegativeChallengeRecord[];
  atomicProjects: AtomicCreationProject[];
  digitalTwins: DigitalTwinRecord[];
  reinvestments: ReinvestmentRecord[];
  atomicCapabilityNotice: string;
  offlineQueue: OfflineMutation[];
  isOnline: boolean;
  lastSyncedAt: string | null;
  syncing: boolean;
  syncStatus: SyncStatusState;
  syncRevision: number;
  syncBanner: string | null;
  onDismissSyncBanner: () => void;
  onSyncNow: () => void;
  onRefresh: () => Promise<void>;
  onQueueUpdated: () => Promise<void>;
  onUpdatePreferences: (patch: Partial<DesktopUserPreferences>) => Promise<void>;
  onSignOut: () => void;
}

type LauncherFilter = 'all' | 'cloned' | 'favorites' | 'recent' | 'sector' | 'system';

const LEGACY_TAB_MAP: Record<string, string> = {
  overview: 'app:overview',
  descendants: 'app:descendants',
  quantum: 'app:quantum',
  reverse_engineering: 'app:reverse_engineering',
  owner_authority: 'app:owner_authority',
  afekaye: 'app:afekaye',
  game_sector: 'app:game_sector',
  recoin_economy: 'app:recoin_economy',
  atomic_earth: 'app:atomic_earth',
  will: 'app:will',
  social_hub: 'app:social_hub',
  os_intelligence: 'app:os_intelligence',
  sponsorship: 'app:sponsorship',
  creation_registry: 'app:creation_registry',
};

const SYNC_STATUS_LABELS: Record<SyncStatusState, string> = {
  offline: 'Offline',
  saved_locally: 'Saved Locally',
  online: 'Online',
  pending: 'Pending Sync',
  synchronizing: 'Synchronizing',
  last_successful_sync: 'Synced',
  sign_in_required: 'Sign-In Required',
  retry_required: 'Retry Required',
  conflict_review: 'Conflict Review',
};

export const DesktopEnvironment: React.FC<DesktopEnvironmentProps> = ({
  user,
  policies,
  sectors,
  descendants,
  quantumExperiments,
  hardwareProfiles,
  reCases,
  auditLogs,
  connectionChannels,
  preferences,
  telemetry,
  ecosystemConfigs,
  sandboxSimulations,
  balanceReports,
  ecosystemCheckpoints,
  willSessions,
  gameModules,
  gameSessions,
  osProfiles,
  socialCommunities,
  socialMessages,
  launchGovernance,
  sponsorshipRecords,
  recoinState,
  recoinWallets,
  loveContributions,
  valueRegistry,
  ulveesExchanges,
  economicIntelligence,
  negativeChallenges,
  atomicProjects,
  digitalTwins,
  reinvestments,
  atomicCapabilityNotice,
  offlineQueue,
  isOnline,
  lastSyncedAt,
  syncing,
  syncStatus,
  syncRevision,
  syncBanner,
  onDismissSyncBanner,
  onSyncNow,
  onRefresh,
  onQueueUpdated,
  onUpdatePreferences,
  onSignOut,
}) => {
  const [clockNow, setClockNow] = useState(() => new Date());
  const [activeFace, setActiveFace] = useState<EcosystemFace>('positive');
  const [reviewedAuditCount, setReviewedAuditCount] = useState(0);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherFilter, setLauncherFilter] = useState<LauncherFilter>('all');
  const [launcherSearch, setLauncherSearch] = useState('');
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [wallpaperFailed, setWallpaperFailed] = useState(false);
  const [walletFocusKey, setWalletFocusKey] = useState(0);

  const [windows, setWindows] = useState<DesktopWindowState[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(null);
  const [windowsRestored, setWindowsRestored] = useState(false);
  const [windowRestoreWarning, setWindowRestoreWarning] = useState<string | null>(null);
  const [pendingWindowAction, setPendingWindowAction] = useState<PendingWindowAction | null>(null);

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const windowSnapshotRevisionRef = useRef(0);
  const windowSnapshotWriteQueueRef = useRef<Promise<void>>(Promise.resolve());

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const [workspaceRect, setWorkspaceRect] = useState({ width: 1280, height: 680 });

  const unreadAlertsCount = Math.max(
    0,
    auditLogs.filter((l) => l.outcome === 'denied' || l.severity !== 'info').length -
      reviewedAuditCount +
      offlineQueue.length
  );

  const registry = useMemo(
    () => buildDesktopAppRegistry(user, descendants, unreadAlertsCount, activeFace),
    [user, descendants, unreadAlertsCount, activeFace]
  );

  const primaryFace: PrimaryEcosystemId = activeFace === 'negative' ? 'negative' : 'positive';
  const negativeDescendants = useMemo(
    () => descendants.filter((d) => d.ecosystem_face === 'negative'),
    [descendants]
  );
  const negativeExperiments = useMemo(
    () => quantumExperiments.filter((q) => q.ecosystem_face === 'negative'),
    [quantumExperiments]
  );
  const negativeReCases = useMemo(
    () => reCases.filter((r) => r.ecosystem_face === 'negative'),
    [reCases]
  );

  const appById = useMemo(() => {
    const map = new Map<string, DesktopAppDefinition>();
    for (const app of registry) map.set(app.id, app);
    return map;
  }, [registry]);

  const personalWallet = useMemo(
    () => recoinWallets.find((w) => w.owner_type === 'user' && w.owner_id === user.id) || null,
    [recoinWallets, user.id]
  );
  const personalRecoinBalance = useMemo(() => {
    if (personalWallet) return personalWallet.balance;
    if (recoinState?.balances && typeof recoinState.balances[user.email] === 'number') {
      return recoinState.balances[user.email];
    }
    return 0;
  }, [personalWallet, recoinState?.balances, user.email]);

  // Live Clock Tick & Client Script Integrity Sensor
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(new Date()), 15000);
    const uninstallIntegrity = installClientIntegritySensor();
    return () => {
      window.clearInterval(timer);
      uninstallIntegrity();
    };
  }, []);

  // Responsive Workspace Rect Observer (Desktop / Tablet / Android)
  useEffect(() => {
    const measure = () => {
      if (!workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      const nextWidth = Math.max(320, Math.round(rect.width));
      const nextHeight = Math.max(320, Math.round(rect.height));
      setWorkspaceRect((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && workspaceRef.current) ro.observe(workspaceRef.current);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Restore saved window state without dropping descendants that register later.
  // An unavailable or invalid snapshot must never be replaced by an empty snapshot.
  useEffect(() => {
    let mounted = true;
    void loadOfflineSnapshot<{
      windows: DesktopWindowState[];
      activeInstanceId: string | null;
    }>(`window_state_${user.id}`)
      .then((result) => {
        if (!mounted) return;
        if (result.status === 'unavailable') {
          setWindowRestoreWarning(
            `Saved desktop state could not be read; the original snapshot was left untouched. ${result.message}`
          );
          return;
        }
        if (result.status === 'missing') {
          setWindows([]);
          setActiveInstanceId(null);
          setWindowsRestored(true);
          return;
        }

        const restored = restoreDesktopWindowSnapshot(result.data);
        if (restored.status === 'invalid') {
          setWindowRestoreWarning(restored.message);
          return;
        }

        setWindows(restored.windows.map((window) => ({ ...window, isDirty: false })));
        setActiveInstanceId(restored.activeInstanceId);
        setWindowsRestored(true);
      })
      .catch((error: unknown) => {
        if (!mounted) return;
        const message =
          error instanceof Error ? error.message : 'Unknown local storage error.';
        setWindowRestoreWarning(
          `Saved desktop state could not be read; the original snapshot was left untouched. ${message}`
        );
      });
    return () => {
      mounted = false;
    };
  }, [user.id]);

  // Persist snapshots in invocation order. A newer queued revision always follows
  // an older in-flight write, preventing an older snapshot from becoming final.
  useEffect(() => {
    if (!windowsRestored) return;
    const revision = ++windowSnapshotRevisionRef.current;
    const snapshot = {
      windows: windows.map((window) => ({ ...window, isDirty: false })),
      activeInstanceId,
    };
    windowSnapshotWriteQueueRef.current = windowSnapshotWriteQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (revision !== windowSnapshotRevisionRef.current) return;
        const saved = await saveOfflineSnapshot(`window_state_${user.id}`, snapshot);
        if (!saved) {
          setWindowRestoreWarning(
            'Window state could not be saved to browser storage. The current windows remain open, but recovery after a reload may be unavailable.'
          );
        } else {
          setWindowRestoreWarning((current) =>
            current?.startsWith('Window state could not be saved') ? null : current
          );
        }
      });
  }, [windows, activeInstanceId, windowsRestored, user.id]);

  useEffect(
    () => () => {
      windowSnapshotRevisionRef.current += 1;
    },
    []
  );

  const isCompactViewport = workspaceRect.width < 768;
  const theme = DESKTOP_THEMES[preferences.theme] || DESKTOP_THEMES['sovereign-obsidian'];

  useEffect(() => {
    setWallpaperFailed(false);
  }, [theme.wallpaperUrl]);

  const maxZIndex = useMemo(
    () => windows.reduce((acc, w) => Math.max(acc, w.zIndex), 10),
    [windows]
  );

  const openOrFocusApp = useCallback(
    (rawAppId: string, forceNewInstance = false) => {
      const targetId = LEGACY_TAB_MAP[rawAppId] || rawAppId;
      const app = appById.get(targetId);
      if (!app) return;

      setLauncherOpen(false);
      setSwitcherOpen(false);
      setAccountMenuOpen(false);

      const currentWindows = windowsRef.current;
      const nextZ = currentWindows.reduce((m, w) => Math.max(m, w.zIndex), 10) + 1;
      const existing = currentWindows.find((w) => w.appId === targetId);

      if (existing && (!forceNewInstance || !app.multiInstance)) {
        setActiveInstanceId(existing.instanceId);
        setWindows((prev) =>
          prev.map((w) =>
            w.instanceId === existing.instanceId
              ? { ...w, isMinimized: false, zIndex: nextZ }
              : w
          )
        );
      } else {
        const offset = (currentWindows.length % 6) * 28;
        const width = Math.min(app.defaultSize.width, Math.max(360, workspaceRect.width - 36));
        const height = Math.min(app.defaultSize.height, Math.max(340, workspaceRect.height - 28));
        const newWin: DesktopWindowState = {
          instanceId: crypto.randomUUID(),
          appId: app.id,
          title: app.title,
          bounds: {
            x: Math.max(12, Math.min(Math.max(12, workspaceRect.width - width - 12), 48 + offset)),
            y: Math.max(10, Math.min(Math.max(10, workspaceRect.height - height - 10), 22 + offset)),
            width,
            height,
          },
          prevBounds: null,
          isMinimized: false,
          isMaximized: false,
          zIndex: nextZ,
          isDirty: false,
          history: [app.id],
        };
        setActiveInstanceId(newWin.instanceId);
        setWindows((prev) => [...prev, newWin]);
      }

      if (preferences.recent_app_ids[0] !== targetId) {
        const nextRecent = [
          targetId,
          ...preferences.recent_app_ids.filter((id) => id !== targetId),
        ].slice(0, 8);
        void onUpdatePreferences({ recent_app_ids: nextRecent });
      }
    },
    [appById, workspaceRect.width, workspaceRect.height, preferences.recent_app_ids, onUpdatePreferences]
  );

  const handleFocusWindow = useCallback((instanceId: string) => {
    setSwitcherOpen(false);
    setActiveInstanceId((curr) => (curr === instanceId ? curr : instanceId));
    setWindows((prev) => {
      const target = prev.find((w) => w.instanceId === instanceId);
      const topZ = prev.reduce((m, w) => Math.max(m, w.zIndex), 10);
      if (target && !target.isMinimized && target.zIndex === topZ) {
        return prev;
      }
      const nextZ = topZ + 1;
      return prev.map((w) =>
        w.instanceId === instanceId ? { ...w, isMinimized: false, zIndex: nextZ } : w
      );
    });
  }, []);

  const handleMinimizeWindow = useCallback((instanceId: string) => {
    setWindows((prev) =>
      prev.map((w) => (w.instanceId === instanceId ? { ...w, isMinimized: true } : w))
    );
    setActiveInstanceId((curr) => (curr === instanceId ? null : curr));
  }, []);

  const handleToggleMaximize = useCallback((instanceId: string) => {
    setWindows((prev) => {
      const nextZ = prev.reduce((m, w) => Math.max(m, w.zIndex), 10) + 1;
      return prev.map((w) => {
        if (w.instanceId !== instanceId) return w;
        if (w.isMaximized) {
          return {
            ...w,
            isMaximized: false,
            bounds: w.prevBounds || w.bounds,
            prevBounds: null,
            zIndex: nextZ,
          };
        }
        return {
          ...w,
          isMaximized: true,
          prevBounds: w.bounds,
          zIndex: nextZ,
        };
      });
    });
    setActiveInstanceId(instanceId);
  }, []);

  const closeWindowImmediately = useCallback((instanceId: string) => {
    const remaining = windowsRef.current.filter((window) => window.instanceId !== instanceId);
    const top = remaining
      .filter((window) => !window.isMinimized)
      .sort((a, b) => b.zIndex - a.zIndex)[0];
    setWindows((prev) => prev.filter((window) => window.instanceId !== instanceId));
    setActiveInstanceId(top?.instanceId || null);
  }, []);

  const handleCloseWindow = useCallback(
    (instanceId: string, force = false) => {
      const action: PendingWindowAction = { type: 'close', instanceId };
      const dirtyWindows = getUnsavedWindowIdsForAction(windowsRef.current, action);
      if (!force && dirtyWindows.length > 0) {
        setPendingWindowAction(action);
        return;
      }
      closeWindowImmediately(instanceId);
    },
    [closeWindowImmediately]
  );

  const backWindowImmediately = useCallback(
    (instanceId: string) => {
      const win = windowsRef.current.find((window) => window.instanceId === instanceId);
      if (!win) return;
      if (win.history.length > 1) {
        const previousAppId = win.history[win.history.length - 2];
        const previousApp = appById.get(previousAppId);
        if (previousApp) {
          setWindows((prev) =>
            prev.map((window) =>
              window.instanceId === instanceId
                ? {
                    ...window,
                    appId: previousApp.id,
                    title: previousApp.title,
                    history: window.history.slice(0, -1),
                  }
                : window
            )
          );
          return;
        }
      }
      // Back with no prior route minimizes and preserves the current window.
      handleMinimizeWindow(instanceId);
    },
    [appById, handleMinimizeWindow]
  );

  const handleBackWindow = useCallback(
    (instanceId: string) => {
      const action: PendingWindowAction = { type: 'back', instanceId };
      if (getUnsavedWindowIdsForAction(windowsRef.current, action).length > 0) {
        setPendingWindowAction(action);
        return;
      }
      backWindowImmediately(instanceId);
    },
    [backWindowImmediately]
  );

  const resetWindowLayoutImmediately = useCallback(() => {
    setWindows([]);
    setActiveInstanceId(null);
  }, []);

  const handleResetWindowLayout = useCallback(() => {
    const action: PendingWindowAction = { type: 'reset' };
    if (getUnsavedWindowIdsForAction(windowsRef.current, action).length > 0) {
      setPendingWindowAction(action);
      return;
    }
    resetWindowLayoutImmediately();
  }, [resetWindowLayoutImmediately]);

  const handleSignOutRequest = useCallback(() => {
    const action: PendingWindowAction = { type: 'sign_out' };
    if (getUnsavedWindowIdsForAction(windowsRef.current, action).length > 0) {
      setPendingWindowAction(action);
      return;
    }
    onSignOut();
  }, [onSignOut]);

  const confirmPendingWindowAction = useCallback(() => {
    const action = pendingWindowAction;
    if (!action) return;
    setPendingWindowAction(null);
    if (action.type === 'close') {
      closeWindowImmediately(action.instanceId);
    } else if (action.type === 'back') {
      backWindowImmediately(action.instanceId);
    } else if (action.type === 'reset') {
      resetWindowLayoutImmediately();
    } else {
      onSignOut();
    }
  }, [
    pendingWindowAction,
    closeWindowImmediately,
    backWindowImmediately,
    resetWindowLayoutImmediately,
    onSignOut,
  ]);

  const handleUpdateBounds = useCallback((instanceId: string, bounds: WindowBounds) => {
    setWindows((prev) =>
      prev.map((w) => (w.instanceId === instanceId ? { ...w, bounds } : w))
    );
  }, []);

  const handleSetWindowDirty = useCallback((instanceId: string, dirty: boolean) => {
    setWindows((prev) => {
      const target = prev.find((w) => w.instanceId === instanceId);
      if (!target || target.isDirty === dirty) return prev;
      return prev.map((w) => (w.instanceId === instanceId ? { ...w, isDirty: dirty } : w));
    });
  }, []);

  // Warn before browser refresh/navigation while a child app reports unsaved work.
  useEffect(() => {
    if (!windows.some((window) => window.isDirty)) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [windows]);

  // Global keyboard shortcuts: Ctrl/Cmd+K (Spotlight Search), Alt+Tab (App Switcher), Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (pendingWindowAction) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setPendingWindowAction(null);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setLauncherOpen(false);
        openOrFocusApp('app:search');
      } else if (e.altKey && e.key === 'Tab') {
        if (windows.length > 0) {
          e.preventDefault();
          setSwitcherOpen((prev) => !prev);
        }
      } else if (e.key === 'Escape') {
        if (launcherOpen) setLauncherOpen(false);
        if (switcherOpen) setSwitcherOpen(false);
        if (accountMenuOpen) setAccountMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [windows.length, launcherOpen, switcherOpen, accountMenuOpen, openOrFocusApp, pendingWindowAction]);

  const handleTogglePin = async (appId: string) => {
    const next = preferences.pinned_app_ids.includes(appId)
      ? preferences.pinned_app_ids.filter((id) => id !== appId)
      : [...preferences.pinned_app_ids, appId];
    await onUpdatePreferences({ pinned_app_ids: next });
  };

  const handleToggleFavorite = async (appId: string) => {
    const next = preferences.favorite_app_ids.includes(appId)
      ? preferences.favorite_app_ids.filter((id) => id !== appId)
      : [...preferences.favorite_app_ids, appId];
    await onUpdatePreferences({ favorite_app_ids: next });
  };

  // Desktop Shortcuts: user pinned shortcuts + always surface newly cloned apps automatically for active face
  const desktopApps = useMemo(() => {
    const faceHiddenIds = new Set<string>(
      activeFace === 'positive'
        ? ['app:neg_overview', 'app:neg_sandbox']
        : activeFace === 'negative'
          ? ['app:overview']
          : []
    );
    const ordered: DesktopAppDefinition[] = [];
    const seen = new Set<string>();
    const addIfVisible = (app: DesktopAppDefinition | undefined) => {
      if (!app || seen.has(app.id) || faceHiddenIds.has(app.id)) return;
      seen.add(app.id);
      ordered.push(app);
    };

    if (activeFace === 'negative') {
      addIfVisible(appById.get('app:neg_overview'));
      addIfVisible(appById.get('app:neg_sandbox'));
    } else if (activeFace === 'balance') {
      addIfVisible(appById.get('app:balance'));
    }

    for (const id of preferences.desktop_shortcut_ids) {
      addIfVisible(appById.get(id));
    }
    if (activeFace !== 'balance') {
      addIfVisible(appById.get('app:balance'));
    }
    addIfVisible(appById.get('app:sector_catalogue'));
    addIfVisible(appById.get('app:hopedalot_awards'));
    addIfVisible(appById.get('app:game_sector'));
    addIfVisible(appById.get('app:recoin_economy'));
    addIfVisible(appById.get('app:atomic_earth'));
    // Also surface all authorized cloned/descendant apps right on the desktop if not already listed
    for (const app of registry) {
      if (app.category === 'cloned') {
        addIfVisible(app);
      }
    }
    return ordered;
  }, [preferences.desktop_shortcut_ids, appById, registry, activeFace]);

  // Dock Items: pinned apps + any currently running unpinned apps
  const dockApps = useMemo(() => {
    const seen = new Set<string>();
    const list: DesktopAppDefinition[] = [];
    for (const id of preferences.pinned_app_ids) {
      const app = appById.get(id);
      if (app && !seen.has(app.id)) {
        seen.add(app.id);
        list.push(app);
      }
    }
    for (const win of windows) {
      const app = appById.get(win.appId);
      if (app && !seen.has(app.id)) {
        seen.add(app.id);
        list.push(app);
      }
    }
    return list;
  }, [preferences.pinned_app_ids, windows, appById]);

  const launcherFilteredApps = useMemo(() => {
    const q = launcherSearch.trim().toLowerCase();
    return registry.filter((app) => {
      const matchesFilter =
        launcherFilter === 'all'
          ? true
          : launcherFilter === 'cloned'
            ? app.category === 'cloned'
            : launcherFilter === 'favorites'
              ? preferences.favorite_app_ids.includes(app.id)
              : launcherFilter === 'recent'
                ? preferences.recent_app_ids.includes(app.id)
                : launcherFilter === 'sector'
                  ? app.category === 'sector' || app.category === 'owner'
                  : app.category === 'system';

      if (!matchesFilter) return false;
      if (!q) return true;
      return (
        app.title.toLowerCase().includes(q) ||
        app.subtitle.toLowerCase().includes(q) ||
        app.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [
    registry,
    launcherFilter,
    launcherSearch,
    preferences.favorite_app_ids,
    preferences.recent_app_ids,
  ]);

  const latestExperiment = quantumExperiments[0] || null;
  const activeParadigmLabel = latestExperiment
    ? latestExperiment.paradigm === 'classical'
      ? 'Classical Solver'
      : latestExperiment.paradigm === 'hybrid'
        ? 'Hybrid VQE'
        : 'Quantum Sim'
    : 'Ready';

  const renderWindowContent = (win: DesktopWindowState, app: DesktopAppDefinition) => {
    if (app.id === 'app:overview') {
      return (
        <OverviewSectorsView
          user={user}
          policies={policies}
          sectors={sectors}
          descendants={descendants}
          quantumExperiments={quantumExperiments}
          reCases={reCases}
          auditLogs={auditLogs}
          offlineQueue={offlineQueue}
          isOnline={isOnline}
          lastSyncedAt={lastSyncedAt}
          syncing={syncing}
          personalRecoinBalance={personalRecoinBalance}
          personalEarnedBalance={personalWallet?.earned_balance ?? 0}
          onSyncNow={onSyncNow}
          onNavigate={(target) => {
            if (target === 'app:recoin_economy') {
              setWalletFocusKey((k) => k + 1);
            }
            openOrFocusApp(target);
          }}
        />
      );
    }

    if (app.id === 'app:neg_overview') {
      return (
        <NegativeLabOverviewApp
          user={user}
          negativeConfig={ecosystemConfigs.negative}
          sectors={sectors}
          negativeDescendants={negativeDescendants}
          negativeExperiments={negativeExperiments}
          negativeReCases={negativeReCases}
          sandboxRuns={sandboxSimulations}
          challenges={negativeChallenges}
          onRefresh={onRefresh}
          onOpenApp={(targetId: string) => openOrFocusApp(targetId)}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:neg_sandbox') {
      return (
        <NegativeSandboxApp
          negativeConfig={ecosystemConfigs.negative}
          sandboxRuns={sandboxSimulations}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:balance') {
      return (
        <BalanceEvaluationApp
          user={user}
          ecosystemConfigs={ecosystemConfigs}
          balanceReports={balanceReports}
          checkpoints={ecosystemCheckpoints}
          channels={connectionChannels}
          recoinState={recoinState}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:descendants') {
      return (
        <DescendantForgeView
          user={user}
          sectors={sectors}
          descendants={
            activeFace === 'balance'
              ? descendants
              : descendants.filter((d) => (d.ecosystem_face || 'positive') === primaryFace)
          }
          ecosystemFace={primaryFace}
          isOnline={isOnline}
          syncRevision={syncRevision}
          onRefresh={onRefresh}
          onQueueUpdated={onQueueUpdated}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
          onOpenDescendantApp={(dId) => openOrFocusApp(`descendant:${dId}`)}
        />
      );
    }

    if (app.id === 'app:quantum') {
      return (
        <QuantumSectorView
          policies={policies}
          experiments={
            activeFace === 'balance'
              ? quantumExperiments
              : quantumExperiments.filter((q) => (q.ecosystem_face || 'positive') === primaryFace)
          }
          hardwareProfiles={hardwareProfiles}
          ecosystemFace={primaryFace}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:reverse_engineering') {
      return (
        <ReverseEngineeringView
          user={user}
          cases={
            activeFace === 'balance'
              ? reCases
              : reCases.filter((r) => (r.ecosystem_face || 'positive') === primaryFace)
          }
          descendants={descendants}
          ecosystemFace={primaryFace}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:game_sector') {
      return (
        <GameSectorView
          user={user}
          modules={
            activeFace === 'balance'
              ? gameModules
              : gameModules.filter(
                  (m) => m.ecosystem_face === 'balance' || m.ecosystem_face === primaryFace
                )
          }
          sessions={gameSessions}
          ecosystemFace={primaryFace}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:hopedalot_awards') {
      return (
        <HopedalotCompetitionsView
          user={user}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:recoin_economy') {
      return (
        <RecoinEconomyView
          user={user}
          recoinState={recoinState}
          wallets={recoinWallets}
          loveContributions={loveContributions}
          valueRegistry={valueRegistry}
          ulveesExchanges={ulveesExchanges}
          intelligence={economicIntelligence}
          walletFocusKey={walletFocusKey}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:atomic_earth') {
      return (
        <AtomicEarthView
          user={user}
          projects={atomicProjects}
          digitalTwins={digitalTwins}
          reinvestments={reinvestments}
          capabilityNotice={atomicCapabilityNotice}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:will') {
      return (
        <WillIntelligenceView
          user={user}
          sessions={willSessions}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:social_hub') {
      return (
        <SocialConnectivityHubView
          user={user}
          policies={policies}
          communities={socialCommunities}
          messages={socialMessages}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:os_intelligence') {
      return (
        <UniversalOsView
          user={user}
          profiles={osProfiles}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:creation_registry' && user.role === 'owner') {
      return <CreationRegistryView onRefresh={onRefresh} />;
    }

    if (app.id === 'app:sponsorship') {
      return (
        <SponsorshipGovernanceView
          user={user}
          launchGovernance={launchGovernance}
          records={sponsorshipRecords}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:owner_authority' && user.role === 'owner') {
      return <OwnerAuthorityView onGlobalRefresh={onRefresh} />;
    }

    if (app.id === 'app:afekaye' && user.role === 'owner') {
      return (
        <AfekayeView
          policies={policies}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
        />
      );
    }

    if (app.id === 'app:files') {
      return (
        <FilesManagerApp
          user={user}
          descendants={descendants}
          quantumExperiments={quantumExperiments}
          reCases={reCases}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
          onOpenApp={(targetId: string) => openOrFocusApp(targetId)}
        />
      );
    }

    if (app.id === 'app:connections') {
      return (
        <ConnectionGovernanceApp
          user={user}
          channels={connectionChannels}
          sectors={sectors}
          descendants={descendants}
          onRefresh={onRefresh}
        />
      );
    }

    if (app.id === 'app:security') {
      return (
        <SecurityPermissionsApp
          user={user}
          policies={policies}
          onOpenOwnerConsole={() => openOrFocusApp('app:owner_authority')}
        />
      );
    }

    if (app.id === 'app:notifications') {
      return (
        <NotificationsCenterApp
          auditLogs={auditLogs}
          offlineQueue={offlineQueue}
          isOnline={isOnline}
          onMarkAllRead={() =>
            setReviewedAuditCount(
              auditLogs.filter((l) => l.outcome === 'denied' || l.severity !== 'info').length
            )
          }
        />
      );
    }

    if (app.id === 'app:sector_catalogue') {
      return <SectorDiscoveryCatalogueView />;
    }

    if (app.id === 'app:search') {
      return (
        <UniversalSearchApp
          registry={registry}
          sectors={sectors}
          descendants={descendants}
          quantumExperiments={quantumExperiments}
          reCases={reCases}
          onOpenApp={(targetId: string) => openOrFocusApp(targetId)}
        />
      );
    }

    if (app.id === 'app:apps_manager') {
      return (
        <AppManagerApp
          registry={registry}
          windows={windows}
          preferences={preferences}
          onOpenApp={(targetId: string) => openOrFocusApp(targetId)}
          onFocusWindow={handleFocusWindow}
          onCloseWindow={handleCloseWindow}
          onToggleFavorite={handleToggleFavorite}
          onTogglePin={handleTogglePin}
        />
      );
    }

    if (app.id === 'app:system_monitor') {
      return (
        <SystemMonitorApp
          windows={windows}
          isOnline={isOnline}
          onFocusWindow={handleFocusWindow}
          onCloseWindow={handleCloseWindow}
        />
      );
    }
    if (app.id === 'app:settings') {
      return (
        <SettingsPersonalizationApp
          preferences={preferences}
          registry={registry}
          offlineQueue={offlineQueue}
          lastSyncedAt={lastSyncedAt}
          onUpdatePreferences={onUpdatePreferences}
          onResetWindowLayout={handleResetWindowLayout}
        />
      );
    }

    if (app.descendantId) {
      return (
        <ContainedDescendantAppView
          descendantId={app.descendantId}
          user={user}
          onRefresh={onRefresh}
          onDirtyChange={(dirty: boolean) => handleSetWindowDirty(win.instanceId, dirty)}
          onOpenWindow={(targetId) => openOrFocusApp(targetId)}
        />
      );
    }

    return null;
  };

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col text-slate-100 select-none relative"
      style={{ background: theme.surfaceStyle }}
    >
      {/* Wallpaper Backdrop with Measured Contrast Scrim */}
      {!wallpaperFailed && (
        <img
          src={theme.wallpaperUrl}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          onError={() => setWallpaperFailed(true)}
          className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-20 mix-blend-screen"
        />
      )}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 ${theme.gridOpacityClass}`}
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(148,163,184,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.22) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
        }}
      />

      {/* TOP SYSTEM STATUS BAR */}
      <header className="relative z-40 min-h-11 shrink-0 bg-[#070A12]/90 backdrop-blur-md border-b border-slate-800/90 px-2.5 sm:px-5 py-1.5 flex flex-wrap md:flex-nowrap items-center justify-between gap-2 sm:gap-3 text-xs">
        {/* Top-Left: Individual RECOIN Balance + Launcher + Search */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            data-testid="top-left-recoin-balance"
            onClick={() => {
              setWalletFocusKey((k) => k + 1);
              openOrFocusApp('app:recoin_economy');
            }}
            title={`Your RECOIN balance: ${personalRecoinBalance.toLocaleString()} RC (Earned: ${personalWallet?.earned_balance ?? 0} RC). Tap to open your wallet and transaction history.`}
            aria-label={`Your RECOIN balance: ${personalRecoinBalance.toLocaleString()} RC. Open wallet and transaction history.`}
            className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-200 flex items-center gap-1.5 transition-colors whitespace-nowrap font-mono tabular-nums"
          >
            <Coins className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="font-bold text-amber-300">
              {personalRecoinBalance.toLocaleString()}
            </span>
            <span className="text-[10px] text-amber-200/80">RC</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setLauncherOpen((prev) => !prev);
              setAccountMenuOpen(false);
            }}
            aria-expanded={launcherOpen}
            className={`px-2 sm:px-2.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              launcherOpen
                ? 'bg-cyan-500 text-slate-950 font-semibold'
                : 'bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-slate-100'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden xs:inline sm:inline">Launcher</span>
          </button>

          <button
            type="button"
            onClick={() => openOrFocusApp('app:search')}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center gap-1.5 whitespace-nowrap"
            title="Universal Search (Ctrl+K)"
          >
            <Search className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Search</span>
          </button>

          {windows.length > 0 && (
            <button
              type="button"
              onClick={() => setSwitcherOpen((prev) => !prev)}
              className="hidden md:flex px-2.5 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-800 text-slate-300 items-center gap-1.5 whitespace-nowrap font-mono tabular-nums"
              title="Switch Active Window (Alt+Tab)"
            >
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              <span>{windows.length} Open</span>
            </button>
          )}
        </div>

        {/* Center: Dual-Ecosystem Switcher (POSITIVE · NEGATIVE · BALANCE) & Identity */}
        <div className="flex items-center gap-2 min-w-0">
          <div
            role="group"
            aria-label="Dual-ecosystem workspace switcher"
            className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-900 border border-slate-800"
          >
            {(
              [
                {
                  id: 'positive',
                  label: 'POSITIVE',
                  activeClass: 'bg-cyan-500 text-slate-950 font-semibold',
                },
                {
                  id: 'negative',
                  label: 'NEGATIVE',
                  activeClass: 'bg-rose-500 text-slate-950 font-semibold',
                },
                {
                  id: 'balance',
                  label: 'BALANCE',
                  activeClass: 'bg-violet-500 text-slate-950 font-semibold',
                },
              ] as const
            ).map((face) => (
              <button
                key={face.id}
                type="button"
                onClick={() => {
                  setActiveFace(face.id);
                  if (face.id === 'negative') openOrFocusApp('app:neg_overview');
                  if (face.id === 'balance') openOrFocusApp('app:balance');
                }}
                className={`px-2 sm:px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors whitespace-nowrap ${
                  activeFace === face.id
                    ? face.activeClass
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {face.label}
              </button>
            ))}
          </div>
          <span className="hidden xl:inline text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="hidden xl:inline font-mono text-cyan-300 whitespace-nowrap">
            {activeParadigmLabel}
          </span>
          <span className="hidden xl:inline text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="hidden xl:inline font-mono text-slate-400 whitespace-nowrap">
            QPU {policies.allow_quantum_hardware_connectors ? 'Authorized' : 'Locked'}
          </span>
        </div>

        {/* Right: Connectivity, Alerts, Time & Account */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onSyncNow}
            disabled={!isOnline || syncing}
            title={
              isOnline
                ? `${SYNC_STATUS_LABELS[syncStatus]} · rev ${syncRevision} · ${offlineQueue.length} queued`
                : 'Offline snapshot active — local mutations saved locally'
            }
            className="px-2 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center gap-1.5 font-mono tabular-nums"
          >
            {isOnline ? (
              <Wifi
                className={`w-3.5 h-3.5 ${
                  syncStatus === 'conflict_review' || syncStatus === 'retry_required'
                    ? 'text-rose-400'
                    : 'text-emerald-400'
                }`}
              />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span className="hidden sm:inline">
              {syncing ? 'Synchronizing' : SYNC_STATUS_LABELS[syncStatus]}
            </span>
            {offlineQueue.length > 0 && (
              <span className="text-amber-300">({offlineQueue.length})</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => openOrFocusApp('app:notifications')}
            aria-label={`Notifications (${unreadAlertsCount})`}
            className="relative px-2 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center gap-1.5"
          >
            <Bell className="w-3.5 h-3.5 text-amber-300" />
            {unreadAlertsCount > 0 && (
              <span className="font-mono tabular-nums text-[11px] text-amber-300">
                {unreadAlertsCount}
              </span>
            )}
          </button>

          <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900/60 border border-slate-800/80 font-mono tabular-nums text-slate-200">
            <Clock className="w-3 h-3 text-slate-400" />
            <span>
              {clockNow.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <span className="hidden md:inline text-slate-500">
              {clockNow.toLocaleDateString([], { month: 'short', day: 'numeric' })}
            </span>
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setAccountMenuOpen((prev) => !prev)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 flex items-center gap-1.5 whitespace-nowrap"
            >
              <span className="max-w-[110px] truncate font-medium">{user.display_name}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>

            {accountMenuOpen && (
              <div className="absolute right-0 mt-2 w-64 rounded-xl bg-[#0B101B] border border-slate-700 shadow-2xl p-3 space-y-2.5 z-50 text-xs">
                <div className="pb-2 border-b border-slate-800 space-y-0.5">
                  <p className="font-semibold text-slate-100 truncate">{user.display_name}</p>
                  <p className="font-mono text-slate-400 truncate">{user.email}</p>
                  <p className="font-mono text-cyan-300">
                    {user.role === 'owner'
                      ? 'Verified Original Owner · Tier 10'
                      : `${user.role} · Tier ${user.clearance_tier}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:security')}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
                >
                  Security &amp; Permissions
                </button>
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:settings')}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
                >
                  Desktop Personalisation
                </button>
                <button
                  type="button"
                  onClick={handleSignOutRequest}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg bg-rose-950/50 hover:bg-rose-950/80 text-rose-200 flex items-center gap-2"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* SYNC NOTICE BANNER (IF ACTIVE) */}
      {syncBanner && (
        <div className="relative z-30 bg-slate-900/95 border-b border-slate-700 px-4 py-2 text-xs text-slate-200 flex items-center justify-between gap-4">
          <span>{syncBanner}</span>
          <button
            type="button"
            onClick={onDismissSyncBanner}
            className="text-slate-400 hover:text-slate-100"
          >
            Dismiss
          </button>
        </div>
      )}
      {windowRestoreWarning && (
        <div
          role="status"
          className="relative z-30 bg-amber-950/95 border-b border-amber-700 px-4 py-2 text-xs text-amber-100 flex items-center justify-between gap-4"
        >
          <span>{windowRestoreWarning}</span>
          <button
            type="button"
            onClick={() => setWindowRestoreWarning(null)}
            className="text-amber-300 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* MAIN DESKTOP CANVAS + MANAGED WINDOWS */}
      <main ref={workspaceRef} className="relative flex-1 min-h-0 overflow-hidden">
        {/* Desktop Canvas Grid */}
        <div className="absolute inset-0 overflow-y-auto p-4 sm:p-6 lg:p-8 flex flex-col lg:flex-row justify-between gap-6 items-start">
          {/* Desktop Application & Cloned App Icons Grid */}
          <section
            aria-label="Desktop applications and contained cloned apps"
            className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4 w-full lg:max-w-3xl"
          >
            {desktopApps.map((app) => {
              const runningCount = windows.filter((w) => w.appId === app.id).length;
              return (
                <button
                  key={app.id}
                  type="button"
                  onClick={() => openOrFocusApp(app.id)}
                  className="group p-3 rounded-xl bg-slate-950/45 hover:bg-slate-900/80 border border-transparent hover:border-slate-700/80 transition-all flex flex-col items-center text-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                >
                  <div className="relative">
                    <div
                      className={`w-12 h-12 sm:w-14 sm:h-14 rounded-2xl border flex items-center justify-center transition-transform group-hover:scale-105 ${app.accentBg} ${app.accentText} ${app.accentBorder}`}
                    >
                      <DesktopAppIcon icon={app.icon} className="w-6 h-6" />
                    </div>
                    {runningCount > 0 && (
                      <span
                        title={`${runningCount} open`}
                        className="absolute -bottom-1 -right-1 px-1.5 py-0.5 text-[10px] font-mono bg-cyan-500 text-slate-950 font-bold rounded-full"
                      >
                        {runningCount}
                      </span>
                    )}
                    {app.category === 'cloned' && (
                      <span
                        title="Contained internal descendant app"
                        className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-emerald-950 border border-emerald-500/60 text-emerald-300 flex items-center justify-center"
                      >
                        <ShieldCheck className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </div>
                  <div className="w-full min-w-0">
                    <p className="text-xs font-medium text-slate-100 truncate">
                      {app.shortTitle}
                    </p>
                    <p className="text-[10px] text-slate-400 truncate font-mono">
                      {app.category === 'cloned'
                        ? `v${app.descendant?.version}`
                        : app.category === 'owner'
                          ? 'Owner'
                          : app.category}
                    </p>
                  </div>
                </button>
              );
            })}
          </section>

          {/* Quantum Operating Environment Desktop Telemetry HUD */}
          {preferences.show_desktop_clock_widget && (
            <aside
              aria-label="Quantum computer operating environment status"
              className="w-full lg:w-[390px] shrink-0 bg-[#0A0F1A]/85 backdrop-blur-xl border border-slate-800/90 rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-[11px] font-mono text-cyan-400">
                    Quantum Computer Operating Environment
                  </p>
                  <div className="text-3xl font-mono font-bold tabular-nums text-slate-50 mt-1">
                    {clockNow.toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {clockNow.toLocaleDateString([], {
                      weekday: 'long',
                      month: 'long',
                      day: 'numeric',
                    })}
                  </p>
                </div>

                {/* Crisp Inline Qubit Lattice Emblem */}
                <svg
                  viewBox="0 0 88 88"
                  className="w-16 h-16 shrink-0"
                  role="img"
                  aria-label="Quantum state lattice diagram"
                >
                  <circle cx="44" cy="44" r="36" fill="none" stroke="#1e293b" strokeWidth="1.2" />
                  <ellipse
                    cx="44"
                    cy="44"
                    rx="36"
                    ry="14"
                    fill="none"
                    stroke="#0891b2"
                    strokeWidth="1.2"
                  />
                  <ellipse
                    cx="44"
                    cy="44"
                    rx="14"
                    ry="36"
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="1.2"
                    opacity="0.7"
                  />
                  <circle cx="44" cy="44" r="4" fill="#22d3ee" />
                  <circle cx="44" cy="8" r="3" fill="#34d399" />
                  <circle cx="74" cy="54" r="3" fill="#f59e0b" />
                </svg>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:quantum')}
                  className="p-3 rounded-xl bg-slate-900/75 hover:bg-slate-900 border border-slate-800 text-left transition-colors"
                >
                  <div className="text-slate-500">Compute Runs</div>
                  <div className="text-base font-bold text-cyan-300 mt-0.5">
                    {quantumExperiments.length} Manifests
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Classical · Sim · Hybrid
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:apps_manager')}
                  className="p-3 rounded-xl bg-slate-900/75 hover:bg-slate-900 border border-slate-800 text-left transition-colors"
                >
                  <div className="text-slate-500">Contained Clones</div>
                  <div className="text-base font-bold text-emerald-300 mt-0.5">
                    {descendants.length} Apps
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Internal Sandbox Only</div>
                </button>
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:connections')}
                  className="p-3 rounded-xl bg-slate-900/75 hover:bg-slate-900 border border-slate-800 text-left transition-colors"
                >
                  <div className="text-slate-500">Gateway Channels</div>
                  <div className="text-base font-bold text-slate-100 mt-0.5">
                    {connectionChannels.length} Governed
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Owner Policy Checked</div>
                </button>
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:system_monitor')}
                  className="p-3 rounded-xl bg-slate-900/75 hover:bg-slate-900 border border-slate-800 text-left transition-colors"
                >
                  <div className="text-slate-500">Active Windows</div>
                  <div className="text-base font-bold text-slate-100 mt-0.5">
                    {windows.length} Open
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {telemetry ? `${telemetry.memory_mb.heap_used} MB Heap` : 'Inspect Telemetry'}
                  </div>
                </button>
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => openOrFocusApp('app:quantum')}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold flex items-center gap-1.5"
                >
                  <Atom className="w-3.5 h-3.5" />
                  <span>Open Quantum Lab</span>
                </button>
                {user.role === 'owner' && (
                  <button
                    type="button"
                    onClick={() => openOrFocusApp('app:afekaye')}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-medium flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>AFEKAYE</span>
                  </button>
                )}
              </div>
            </aside>
          )}
        </div>

        {/* MANAGED APPLICATION WINDOWS */}
        {windows.map((win) => {
          const app = appById.get(win.appId);
          if (!app) return null;
          return (
            <DesktopWindowFrame
              key={win.instanceId}
              win={win}
              app={app}
              isActive={
                activeInstanceId === win.instanceId ||
                (!win.isMinimized && win.zIndex === maxZIndex)
              }
              isCompactViewport={isCompactViewport}
              workspaceRect={workspaceRect}
              onFocus={handleFocusWindow}
              onMinimize={handleMinimizeWindow}
              onToggleMaximize={handleToggleMaximize}
              onRequestClose={(id, force) => handleCloseWindow(id, force)}
              onBack={handleBackWindow}
              onUpdateBounds={handleUpdateBounds}
              onNewInstance={(appId) => openOrFocusApp(appId, true)}
            >
              {renderWindowContent(win, app)}
            </DesktopWindowFrame>
          );
        })}

        {pendingWindowAction && (
          <div className="absolute inset-0 z-[90] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
            <section
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="unsaved-work-title"
              className="w-full max-w-md rounded-2xl border border-amber-700/70 bg-slate-950 p-5 shadow-2xl"
            >
              <h2 id="unsaved-work-title" className="text-base font-semibold text-amber-100">
                Unsaved work
              </h2>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                {pendingWindowAction.type === 'reset'
                  ? `Resetting the desktop will close ${windows.filter((window) => window.isDirty).length} window(s) with unsaved work.`
                  : pendingWindowAction.type === 'sign_out'
                    ? `Signing out will close ${windows.filter((window) => window.isDirty).length} window(s) with unsaved work.`
                    : pendingWindowAction.type === 'back'
                      ? `Going back will replace ${windows.find((window) => window.instanceId === pendingWindowAction.instanceId)?.title ?? 'this application'} in its window and discard its unsaved work.`
                      : `Closing ${windows.find((window) => window.instanceId === pendingWindowAction.instanceId)?.title ?? 'this application'} will discard its unsaved work.`}
              </p>
              <div className="mt-5 flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingWindowAction(null)}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  onClick={confirmPendingWindowAction}
                  className="rounded-lg border border-rose-500/60 bg-rose-950/70 px-3 py-2 text-xs font-semibold text-rose-100 hover:bg-rose-900"
                >
                  Discard and Continue
                </button>
              </div>
            </section>
          </div>
        )}

        {/* APPLICATION LAUNCHER OVERLAY */}
        {launcherOpen && (
          <div
            role="dialog"
            aria-label="Recursive Earth Application Launcher"
            className="absolute inset-0 z-50 bg-slate-950/70 backdrop-blur-md p-4 sm:p-8 flex items-center justify-center"
            onClick={(e) => {
              if (e.target === e.currentTarget) setLauncherOpen(false);
            }}
          >
            <div className="w-full max-w-4xl max-h-full bg-[#0A0F1A] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Monitor className="w-4 h-4 text-cyan-400" />
                    <h2 className="font-display text-base font-bold text-slate-100">
                      Recursive Earth Application Launcher
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLauncherOpen(false)}
                    aria-label="Close application launcher"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="search"
                      autoFocus
                      value={launcherSearch}
                      onChange={(e) => setLauncherSearch(e.target.value)}
                      placeholder="Filter core sectors, contained cloned apps, or system tools..."
                      className="w-full pl-9 pr-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg text-xs">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'cloned', label: 'Cloned Apps' },
                        { id: 'favorites', label: 'Favourites' },
                        { id: 'recent', label: 'Recent' },
                        { id: 'sector', label: 'Quantum & Sectors' },
                        { id: 'system', label: 'System' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setLauncherFilter(tab.id)}
                        className={`px-2.5 py-1 rounded-md whitespace-nowrap ${
                          launcherFilter === tab.id
                            ? 'bg-cyan-500 text-slate-950 font-semibold'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {launcherFilteredApps.map((app) => {
                  const isRunning = windows.some((w) => w.appId === app.id);
                  return (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => openOrFocusApp(app.id)}
                      className="p-3.5 rounded-xl bg-slate-900/65 hover:bg-slate-900 border border-slate-800 hover:border-cyan-500/40 text-left flex items-start gap-3 transition-colors"
                    >
                      <div
                        className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${app.accentBg} ${app.accentText} ${app.accentBorder}`}
                      >
                        <DesktopAppIcon icon={app.icon} className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-100 truncate">
                            {app.title}
                          </p>
                          {isRunning && (
                            <span className="font-mono text-[10px] text-cyan-300 shrink-0">
                              Running
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">
                          {app.subtitle}
                        </p>
                      </div>
                    </button>
                  );
                })}
                {launcherFilteredApps.length === 0 && (
                  <div className="col-span-full py-10 text-center text-xs text-slate-500">
                    No applications match your filter criteria.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ALT+TAB WINDOW SWITCHER */}
        {switcherOpen && windows.length > 0 && (
          <div
            role="dialog"
            aria-label="Open application switcher"
            className="absolute inset-0 z-50 bg-slate-950/60 backdrop-blur-sm p-4 flex items-center justify-center"
            onClick={() => setSwitcherOpen(false)}
          >
            <div
              className="w-full max-w-xl bg-[#0A0F1A] border border-slate-700 rounded-2xl p-4 space-y-3 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-xs font-mono text-slate-400">
                Switch Running Application Window (Alt+Tab)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {windows.map((win) => {
                  const app = appById.get(win.appId);
                  if (!app) return null;
                  return (
                    <button
                      key={win.instanceId}
                      type="button"
                      onClick={() => handleFocusWindow(win.instanceId)}
                      className={`p-3 rounded-xl border text-left flex items-center gap-3 ${
                        activeInstanceId === win.instanceId
                          ? 'bg-cyan-500/15 border-cyan-500/50'
                          : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div
                        className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${app.accentBg} ${app.accentText} ${app.accentBorder}`}
                      >
                        <DesktopAppIcon icon={app.icon} className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-100 truncate">
                          {win.title}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400">
                          {win.isMinimized ? 'Minimised' : 'Active'}
                          {win.isDirty ? ' · Unsaved' : ''}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* BOTTOM DOCK / TASKBAR */}
      <footer className="relative z-40 shrink-0 px-3 pb-2.5 pt-1 flex justify-center">
        <nav
          aria-label="Desktop dock and running applications"
          className={`max-w-full overflow-x-auto flex items-center bg-[#070A12]/90 backdrop-blur-xl border border-slate-800/90 rounded-2xl shadow-2xl ${
            preferences.compact_dock ? 'gap-1.5 px-2.5 py-1.5' : 'gap-2 px-3 py-2'
          }`}
        >
          <button
            type="button"
            onClick={() => setLauncherOpen((prev) => !prev)}
            title="All Applications Launcher"
            aria-label="All Applications Launcher"
            className="w-10 h-10 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 flex items-center justify-center shrink-0"
          >
            <LayoutGrid className="w-4 h-4" />
          </button>

          <div className="w-px h-6 bg-slate-800 shrink-0" aria-hidden="true" />

          {dockApps.map((app) => {
            const matchingWindows = windows.filter((w) => w.appId === app.id);
            const hasRunning = matchingWindows.length > 0;
            const isFront = matchingWindows.some(
              (w) => !w.isMinimized && w.instanceId === activeInstanceId
            );
            return (
              <button
                key={app.id}
                type="button"
                title={app.title}
                aria-label={app.title}
                onClick={() => {
                  if (hasRunning) {
                    const targetWin = matchingWindows[0];
                    if (isFront && !targetWin.isMinimized) {
                      handleMinimizeWindow(targetWin.instanceId);
                    } else {
                      handleFocusWindow(targetWin.instanceId);
                    }
                  } else {
                    openOrFocusApp(app.id);
                  }
                }}
                className={`relative rounded-xl border flex flex-col items-center justify-center transition-all shrink-0 ${
                  preferences.compact_dock ? 'w-9 h-9' : 'w-10 h-10 sm:w-11 sm:h-11'
                } ${
                  isFront
                    ? `${app.accentBg} ${app.accentText} border-cyan-400/70`
                    : `${app.accentBg} ${app.accentText} ${app.accentBorder} opacity-90 hover:opacity-100`
                }`}
              >
                <DesktopAppIcon icon={app.icon} className="w-4 h-4 sm:w-5 sm:h-5" />
                {hasRunning && (
                  <span
                    className={`absolute bottom-0.5 h-1 rounded-full ${
                      isFront ? 'w-4 bg-cyan-300' : 'w-1.5 bg-slate-300'
                    }`}
                  />
                )}
              </button>
            );
          })}

          {windows.length > 0 && (
            <>
              <div className="w-px h-6 bg-slate-800 shrink-0" aria-hidden="true" />
              <button
                type="button"
                onClick={() => {
                  setWindows((prev) => prev.map((w) => ({ ...w, isMinimized: true })));
                  setActiveInstanceId(null);
                }}
                title="Show Desktop (minimise all windows cleanly)"
                className="px-2.5 h-9 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-slate-300 whitespace-nowrap shrink-0"
              >
                Desktop
              </button>
            </>
          )}
        </nav>
      </footer>
    </div>
  );
};