import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { DesktopEnvironment } from './components/desktop/DesktopEnvironment';
import { ProjectArchiveDownloadGate } from './components/ProjectArchiveDownloadGate';
import { ApiError, apiRequest, setAuthToken } from './lib/api';
import {
  clearOfflineMutation,
  listOfflineMutations,
  loadOfflineSnapshot,
  saveOfflineSnapshot,
  updateOfflineMutation,
  persistOfflineAcknowledgements,
  validateOfflineReconcileResults,
  isValidOfflineRevision,
} from './lib/offlineSync';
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
} from './types/recursiveEarth';

interface EcosystemSnapshot {
  user: EcosystemUser;
  policies: PlatformPolicies;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  quantum_experiments: QuantumExperimentRecord[];
  hardware_profiles: QuantumHardwareProfile[];
  reverse_engineering_cases: ReverseEngineeringCase[];
  audit_logs: AuditLogEntry[];
  connection_channels?: ConnectionGovernanceChannel[];
  desktop_preferences?: DesktopUserPreferences;
  telemetry?: SystemTelemetryReport;
  ecosystem_configs?: Record<PrimaryEcosystemId, EcosystemFaceConfig>;
  sandbox_simulations?: SandboxSimulationRun[];
  balance_reports?: BalanceComparisonReport[];
  ecosystem_checkpoints?: EcosystemCheckpoint[];
  will_sessions?: WillSession[];
  game_modules?: GameSectorModule[];
  game_sessions?: GameSessionRecord[];
  os_profiles?: OsInteroperabilityProfile[];
  social_communities?: SocialCommunity[];
  social_messages?: SocialMessage[];
  launch_governance?: LaunchGovernanceState;
  sponsorship_records?: SponsorshipRecord[];
  recoin_state?: {
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  };
  negative_challenges?: NegativeChallengeRecord[];
  economy_overview?: {
    recoin_state: {
      policy: RecoinPolicy;
      ledger: RecoinLedgerEntry[];
      balances: Record<string, number>;
    };
    wallets: RecoinWallet[];
    love_contributions: LoveContributionRecord[];
    value_registry: UniversalValueRegistryItem[];
    ulvees_exchanges: UlveesExchangeRecord[];
    intelligence: EconomicIntelligenceSnapshot;
  };
  atomic_overview?: {
    projects: AtomicCreationProject[];
    digital_twins: DigitalTwinRecord[];
    reinvestments: ReinvestmentRecord[];
    capability_notice: string;
  };
  sync_revision?: number;
}

const DEFAULT_DESKTOP_PREFS: DesktopUserPreferences = {
  theme: 'sovereign-obsidian',
  pinned_app_ids: [
    'app:overview',
    'app:descendants',
    'app:quantum',
    'app:game_sector',
    'app:recoin_economy',
    'app:reverse_engineering',
    'app:files',
    'app:connections',
    'app:owner_authority',
    'app:afekaye',
  ],
  desktop_shortcut_ids: [
    'app:overview',
    'app:descendants',
    'app:quantum',
    'app:game_sector',
    'app:recoin_economy',
    'app:atomic_earth',
    'app:reverse_engineering',
    'app:social_hub',
    'app:os_intelligence',
    'app:files',
    'app:connections',
    'app:security',
    'app:system_monitor',
    'app:settings',
    'app:owner_authority',
    'app:afekaye',
  ],
  recent_app_ids: ['app:overview'],
  favorite_app_ids: ['app:descendants', 'app:quantum', 'app:game_sector', 'app:afekaye'],
  compact_dock: false,
  show_desktop_clock_widget: true,
  updated_at: new Date().toISOString(),
};

const DEFAULT_LAUNCH_GOVERNANCE: LaunchGovernanceState = {
  status: 'beta',
  declared_by: null,
  declared_at: null,
  sunset_triggered: false,
  sunset_triggered_at: null,
  notes: 'Controlled pre-launch phase.',
};

export default function App() {
  const [downloadRouteMode, setDownloadRouteMode] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/+$/, '') === '/download-project'
  );
  const [user, setUser] = useState<EcosystemUser | null>(null);
  const [policies, setPolicies] = useState<PlatformPolicies | null>(null);
  const [sectors, setSectors] = useState<EcosystemSector[]>([]);
  const [descendants, setDescendants] = useState<DescendantApp[]>([]);
  const [quantumExperiments, setQuantumExperiments] = useState<QuantumExperimentRecord[]>([]);
  const [hardwareProfiles, setHardwareProfiles] = useState<QuantumHardwareProfile[]>([]);
  const [reCases, setReCases] = useState<ReverseEngineeringCase[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [connectionChannels, setConnectionChannels] = useState<ConnectionGovernanceChannel[]>([]);
  const [desktopPreferences, setDesktopPreferences] =
    useState<DesktopUserPreferences>(DEFAULT_DESKTOP_PREFS);
  const [telemetry, setTelemetry] = useState<SystemTelemetryReport | null>(null);
  const [ecosystemConfigs, setEcosystemConfigs] = useState<
    Record<PrimaryEcosystemId, EcosystemFaceConfig>
  >({
    positive: {
      id: 'positive',
      name: 'POSITIVE Ecosystem',
      mandate: 'Constructive creation and optimization.',
      status: 'active',
      cpu_quota_pct: 55,
      memory_quota_mb: 2048,
      storage_quota_mb: 4096,
      allow_autonomous_experiments: true,
      allow_destructive_sandbox: false,
      policy_notes: '',
      updated_at: new Date().toISOString(),
    },
    negative: {
      id: 'negative',
      name: 'NEGATIVE Ecosystem',
      mandate: 'Adversarial stress, fault testing, and recovery.',
      status: 'active',
      cpu_quota_pct: 45,
      memory_quota_mb: 1536,
      storage_quota_mb: 2048,
      allow_autonomous_experiments: true,
      allow_destructive_sandbox: true,
      policy_notes: '',
      updated_at: new Date().toISOString(),
    },
  });
  const [sandboxSimulations, setSandboxSimulations] = useState<SandboxSimulationRun[]>([]);
  const [balanceReports, setBalanceReports] = useState<BalanceComparisonReport[]>([]);
  const [ecosystemCheckpoints, setEcosystemCheckpoints] = useState<EcosystemCheckpoint[]>([]);

  const [willSessions, setWillSessions] = useState<WillSession[]>([]);
  const [gameModules, setGameModules] = useState<GameSectorModule[]>([]);
  const [gameSessions, setGameSessions] = useState<GameSessionRecord[]>([]);
  const [osProfiles, setOsProfiles] = useState<OsInteroperabilityProfile[]>([]);
  const [socialCommunities, setSocialCommunities] = useState<SocialCommunity[]>([]);
  const [socialMessages, setSocialMessages] = useState<SocialMessage[]>([]);
  const [launchGovernance, setLaunchGovernance] =
    useState<LaunchGovernanceState>(DEFAULT_LAUNCH_GOVERNANCE);
  const [sponsorshipRecords, setSponsorshipRecords] = useState<SponsorshipRecord[]>([]);
  const [recoinState, setRecoinState] = useState<{
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  } | null>(null);
  const [recoinWallets, setRecoinWallets] = useState<RecoinWallet[]>([]);
  const [loveContributions, setLoveContributions] = useState<LoveContributionRecord[]>([]);
  const [valueRegistry, setValueRegistry] = useState<UniversalValueRegistryItem[]>([]);
  const [ulveesExchanges, setUlveesExchanges] = useState<UlveesExchangeRecord[]>([]);
  const [economicIntelligence, setEconomicIntelligence] =
    useState<EconomicIntelligenceSnapshot | null>(null);
  const [negativeChallenges, setNegativeChallenges] = useState<NegativeChallengeRecord[]>([]);
  const [atomicProjects, setAtomicProjects] = useState<AtomicCreationProject[]>([]);
  const [digitalTwins, setDigitalTwins] = useState<DigitalTwinRecord[]>([]);
  const [reinvestments, setReinvestments] = useState<ReinvestmentRecord[]>([]);
  const [atomicCapabilityNotice, setAtomicCapabilityNotice] = useState(
    'Virtual Atomic Earth & Digital Twin telemetry are strictly simulated until Owner connects physical hardware.'
  );

  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [offlineQueue, setOfflineQueue] = useState<OfflineMutation[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncRevision, setSyncRevision] = useState<number>(1);
  const [syncStatus, setSyncStatus] = useState<SyncStatusState>(
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online'
  );
  const [syncBanner, setSyncBanner] = useState<string | null>(null);

  const refreshOfflineQueue = useCallback(async () => {
    const q = await listOfflineMutations();
    if (q === null) {
      setSyncStatus('retry_required');
      setSyncBanner('The local offline queue could not be read. Existing queued changes have been left untouched.');
      return;
    }
    setOfflineQueue(q);
    if (!navigator.onLine) {
      setSyncStatus(q.length > 0 ? 'saved_locally' : 'offline');
    } else if (q.some((m) => m.status === 'conflict_review')) {
      setSyncStatus('conflict_review');
    } else if (q.some((m) => m.status === 'retry_required')) {
      setSyncStatus('retry_required');
    } else if (q.length > 0) {
      setSyncStatus('pending');
    }
  }, []);

  const userRef = useRef(user);
  userRef.current = user;

  const loadEcosystem = useCallback(async () => {
    try {
      const data = await apiRequest<EcosystemSnapshot>('/api/ecosystem/overview');
      setUser(data.user);
      setPolicies(data.policies);
      setSectors(data.sectors);
      setDescendants(data.descendants);
      setQuantumExperiments(data.quantum_experiments);
      setHardwareProfiles(data.hardware_profiles);
      setReCases(data.reverse_engineering_cases);
      setAuditLogs(data.audit_logs);
      setConnectionChannels(data.connection_channels || []);
      if (data.desktop_preferences) {
        setDesktopPreferences(data.desktop_preferences);
      }
      if (data.telemetry) {
        setTelemetry(data.telemetry);
      }
      if (data.ecosystem_configs) {
        setEcosystemConfigs(data.ecosystem_configs);
      }
      if (data.sandbox_simulations) {
        setSandboxSimulations(data.sandbox_simulations);
      }
      if (data.balance_reports) {
        setBalanceReports(data.balance_reports);
      }
      if (data.ecosystem_checkpoints) {
        setEcosystemCheckpoints(data.ecosystem_checkpoints);
      }
      setWillSessions(data.will_sessions || []);
      setGameModules(data.game_modules || []);
      setGameSessions(data.game_sessions || []);
      setOsProfiles(data.os_profiles || []);
      setSocialCommunities(data.social_communities || []);
      setSocialMessages(data.social_messages || []);
      if (data.launch_governance) {
        setLaunchGovernance(data.launch_governance);
      }
      setSponsorshipRecords(data.sponsorship_records || []);
      if (data.recoin_state) {
        setRecoinState(data.recoin_state);
      }
      setNegativeChallenges(data.negative_challenges || []);
      if (data.economy_overview) {
        setRecoinState(data.economy_overview.recoin_state);
        setRecoinWallets(data.economy_overview.wallets || []);
        setLoveContributions(data.economy_overview.love_contributions || []);
        setValueRegistry(data.economy_overview.value_registry || []);
        setUlveesExchanges(data.economy_overview.ulvees_exchanges || []);
        setEconomicIntelligence(data.economy_overview.intelligence || null);
      }
      if (data.atomic_overview) {
        setAtomicProjects(data.atomic_overview.projects || []);
        setDigitalTwins(data.atomic_overview.digital_twins || []);
        setReinvestments(data.atomic_overview.reinvestments || []);
        if (data.atomic_overview.capability_notice) {
          setAtomicCapabilityNotice(data.atomic_overview.capability_notice);
        }
      }
      if (typeof data.sync_revision === 'number') {
        setSyncRevision(data.sync_revision);
      }
      const now = new Date().toISOString();
      setLastSyncedAt(now);
      const pendingQueue = await listOfflineMutations();
      const localWarnings: string[] = [];
      if (pendingQueue === null) {
        setSyncStatus('retry_required');
        localWarnings.push(
          'Cloud data loaded, but the local offline queue could not be read. No queued changes were synchronized or discarded.'
        );
      } else if (pendingQueue.some((m) => m.status === 'conflict_review')) {
        setSyncStatus('conflict_review');
      } else if (pendingQueue.some((m) => m.status === 'retry_required')) {
        setSyncStatus('retry_required');
      } else if (pendingQueue.length > 0) {
        setSyncStatus('pending');
      } else {
        setSyncStatus('last_successful_sync');
      }
      const localSnapshotSaved = await saveOfflineSnapshot(`snapshot_${data.user.id}`, data);
      if (!localSnapshotSaved) {
        localWarnings.push(
          'The local offline snapshot could not be saved. Offline recovery may be unavailable until browser storage is available.'
        );
      }
      if (localWarnings.length > 0) {
        setSyncBanner(localWarnings.join(' '));
      }
    } catch (err) {
      const currentUser = userRef.current;
      let cachedSnapshotLoaded = false;
      if (currentUser) {
        const cached = await loadOfflineSnapshot<EcosystemSnapshot>(`snapshot_${currentUser.id}`);
        if (cached.status === 'found') {
          cachedSnapshotLoaded = true;
          setSectors(cached.data.sectors);
          setDescendants(cached.data.descendants);
          setQuantumExperiments(cached.data.quantum_experiments);
          setHardwareProfiles(cached.data.hardware_profiles);
          setReCases(cached.data.reverse_engineering_cases);
          setConnectionChannels(cached.data.connection_channels || []);
          setGameModules(cached.data.game_modules || []);
          setGameSessions(cached.data.game_sessions || []);
          setOsProfiles(cached.data.os_profiles || []);
          setSocialCommunities(cached.data.social_communities || []);
          setSocialMessages(cached.data.social_messages || []);
          if (cached.data.recoin_state) {
            setRecoinState(cached.data.recoin_state);
          }
          if (cached.data.economy_overview) {
            setRecoinState(cached.data.economy_overview.recoin_state);
            setRecoinWallets(cached.data.economy_overview.wallets || []);
            setLoveContributions(cached.data.economy_overview.love_contributions || []);
            setValueRegistry(cached.data.economy_overview.value_registry || []);
            setUlveesExchanges(cached.data.economy_overview.ulvees_exchanges || []);
            setEconomicIntelligence(cached.data.economy_overview.intelligence || null);
          }
          if (cached.data.atomic_overview) {
            setAtomicProjects(cached.data.atomic_overview.projects || []);
            setDigitalTwins(cached.data.atomic_overview.digital_twins || []);
            setReinvestments(cached.data.atomic_overview.reinvestments || []);
          }
          if (cached.data.negative_challenges) {
            setNegativeChallenges(cached.data.negative_challenges);
          }
          if (cached.data.desktop_preferences) {
            setDesktopPreferences(cached.data.desktop_preferences);
          }
          setLastSyncedAt(cached.saved_at);
        } else if (cached.status === 'unavailable') {
          setSyncBanner(
            `Offline snapshot could not be read; stored data was left untouched. ${cached.message}`
          );
        }
      }
      if (!navigator.onLine) {
        setSyncStatus(cachedSnapshotLoaded ? 'saved_locally' : 'offline');
        setSyncBanner(
          cachedSnapshotLoaded
            ? 'Offline mode active: reading authorized local snapshot.'
            : 'Offline mode active, but no readable local snapshot is available. Reconnect to restore the latest data.'
        );
      } else if (err instanceof Error && err.message.includes('401')) {
        setSyncStatus('sign_in_required');
        setUser(null);
      } else {
        setSyncStatus('retry_required');
      }
    }
  }, []);

  const handleSyncReconcile = useCallback(async () => {
    if (!navigator.onLine) {
      setSyncStatus(offlineQueue.length > 0 ? 'saved_locally' : 'offline');
      return;
    }
    setSyncing(true);
    setSyncStatus('synchronizing');
    try {
      const queued = await listOfflineMutations();
      if (queued === null) {
        throw new Error('The local offline queue is unavailable; no queued changes were synchronized or cleared.');
      }
      let hasConflict = false;
      let hasRetry = false;
      if (queued.length > 0) {
        type ReconcileResponse = {
          results: {
            id: string;
            transaction_id: string;
            status:
              | 'applied'
              | 'already_applied_idempotent'
              | 'conflict_review'
              | 'rejected_unauthorized'
              | 'error';
            message: string;
            current_revision: number;
            persistence_failed?: boolean;
          }[];
          current_revision?: number;
          persistence_failed?: boolean;
          audit_warning?: string;
        };
        let res: ReconcileResponse;
        try {
          res = await apiRequest<ReconcileResponse>('/api/sync/reconcile', {
            method: 'POST',
            body: { mutations: queued },
          });
        } catch (error) {
          // HTTP 409 is used only when one or more per-item commits failed.
          // Preserve and process the complete response so already committed
          // items can be acknowledged locally while failed items remain queued.
          if (!(error instanceof ApiError) || error.status !== 409 ||
              !error.data || typeof error.data !== 'object' ||
              (error.data as ReconcileResponse).persistence_failed !== true ||
              !Array.isArray((error.data as ReconcileResponse).results)) {
            throw error;
          }
          res = error.data as ReconcileResponse;
        }
        const acknowledgement = validateOfflineReconcileResults(queued, res.results);
        if (!acknowledgement.ok) {
          throw new Error(
            `Offline reconciliation response was incomplete or invalid: ${acknowledgement.reason} All queued mutations were retained.`
          );
        }
        if (!isValidOfflineRevision(res.current_revision)) {
          throw new Error('Offline reconciliation returned an invalid server revision. All unprocessed queued mutations were retained.');
        }
        const persisted = await persistOfflineAcknowledgements(queued, acknowledgement.results, {
          clear: clearOfflineMutation,
          update: updateOfflineMutation,
        });
        if (!persisted.ok) {
          await refreshOfflineQueue();
          throw new Error(
            `Offline acknowledgement cleanup stopped at "${persisted.failedId}". ` +
            `Completed locally: ${persisted.completedIds.length}; retained for safe replay: ${persisted.remainingIds.join(', ') || 'none'}. ` +
            `The server may already have applied retained items; retry uses idempotent transaction receipts. ${persisted.message}`
          );
        }
        setSyncRevision(res.current_revision);
        hasConflict = acknowledgement.results.some((item) => item.status === 'conflict_review');
        hasRetry = acknowledgement.results.some((item) =>
          item.status !== 'applied' &&
          item.status !== 'already_applied_idempotent' &&
          item.status !== 'conflict_review'
        );
        const summary = res.results.map((r) => `${r.status}: ${r.message}`).join(' | ');
        setSyncBanner([summary, res.audit_warning].filter(Boolean).join(' | '));
      }
      await refreshOfflineQueue();
      await loadEcosystem();
      if (hasConflict) {
        setSyncStatus('conflict_review');
      } else if (hasRetry) {
        setSyncStatus('retry_required');
      } else {
        setSyncStatus('last_successful_sync');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sync reconciliation failed.';
      if (msg.includes('401')) {
        setSyncStatus('sign_in_required');
      } else {
        setSyncStatus('retry_required');
      }
      setSyncBanner(msg);
    } finally {
      setSyncing(false);
    }
  }, [loadEcosystem, offlineQueue.length, refreshOfflineQueue]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setSyncStatus('online');
      void handleSyncReconcile();
    };
    const onOffline = () => {
      setIsOnline(false);
      setSyncStatus(offlineQueue.length > 0 ? 'saved_locally' : 'offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [handleSyncReconcile, offlineQueue.length]);

  useEffect(() => {
    if (user) {
      void loadEcosystem();
      void refreshOfflineQueue();
    }
  }, [user?.id, loadEcosystem, refreshOfflineQueue]);

  const handleUpdatePreferences = useCallback(
    async (patch: Partial<DesktopUserPreferences>) => {
      setDesktopPreferences((prev) => ({
        ...prev,
        ...patch,
        updated_at: new Date().toISOString(),
      }));
      if (!navigator.onLine) return;
      try {
        const res = await apiRequest<{ desktop_preferences: DesktopUserPreferences }>(
          '/api/desktop/preferences',
          {
            method: 'PATCH',
            body: patch,
          }
        );
        setDesktopPreferences(res.desktop_preferences);
      } catch {
        // Retain optimistic UI update if transient network error
      }
    },
    []
  );

  const handleSignOut = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on sign out
    }
    setAuthToken(null);
    setUser(null);
    setPolicies(null);
    setSyncStatus('sign_in_required');
  };

  if (!user || !policies) {
    return (
      <AuthGate
        downloadPrompt={downloadRouteMode}
        onAuthenticated={({ user: authedUser, policies: authedPolicies, login_coin }) => {
          setUser(authedUser);
          setPolicies(authedPolicies);
          if (login_coin?.awarded && login_coin.amount > 0) {
            setSyncBanner(
              `+${login_coin.amount} RECOIN Login Coin verified and added to your personal wallet.`
            );
          }
        }}
      />
    );
  }

  if (downloadRouteMode) {
    return (
      <ProjectArchiveDownloadGate
        user={user}
        onEnterDesktop={() => {
          setDownloadRouteMode(false);
          if (typeof window !== 'undefined') {
            window.history.replaceState({}, '', '/');
          }
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <DesktopEnvironment
      user={user}
      policies={policies}
      sectors={sectors}
      descendants={descendants}
      quantumExperiments={quantumExperiments}
      hardwareProfiles={hardwareProfiles}
      reCases={reCases}
      auditLogs={auditLogs}
      connectionChannels={connectionChannels}
      preferences={desktopPreferences}
      telemetry={telemetry}
      ecosystemConfigs={ecosystemConfigs}
      sandboxSimulations={sandboxSimulations}
      balanceReports={balanceReports}
      ecosystemCheckpoints={ecosystemCheckpoints}
      willSessions={willSessions}
      gameModules={gameModules}
      gameSessions={gameSessions}
      osProfiles={osProfiles}
      socialCommunities={socialCommunities}
      socialMessages={socialMessages}
      launchGovernance={launchGovernance}
      sponsorshipRecords={sponsorshipRecords}
      recoinState={recoinState}
      recoinWallets={recoinWallets}
      loveContributions={loveContributions}
      valueRegistry={valueRegistry}
      ulveesExchanges={ulveesExchanges}
      economicIntelligence={economicIntelligence}
      negativeChallenges={negativeChallenges}
      atomicProjects={atomicProjects}
      digitalTwins={digitalTwins}
      reinvestments={reinvestments}
      atomicCapabilityNotice={atomicCapabilityNotice}
      offlineQueue={offlineQueue}
      isOnline={isOnline}
      lastSyncedAt={lastSyncedAt}
      syncing={syncing}
      syncStatus={syncStatus}
      syncRevision={syncRevision}
      syncBanner={syncBanner}
      onDismissSyncBanner={() => setSyncBanner(null)}
      onSyncNow={handleSyncReconcile}
      onRefresh={loadEcosystem}
      onQueueUpdated={refreshOfflineQueue}
      onUpdatePreferences={handleUpdatePreferences}
      onSignOut={handleSignOut}
    />
  );
}
