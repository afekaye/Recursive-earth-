import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {
  ActorIsolationState,
  AfekayeSession,
  AntiReverseEngineeringPolicy,
  AtomicCreationProject,
  AuditArchiveStatus,
  AuditLogEntry,
  BackupManifest,
  BackupSystemStatus,
  BackupTriggerKind,
  BackupVerificationReport,
  BalanceComparisonReport,
  BalanceEvaluationScope,
  CheckpointConflictDetail,
  CheckpointConflictReport,
  ConnectionChannelStatus,
  ConnectionDirection,
  ConnectionEvaluationResult,
  ConnectionGovernanceChannel,
  CreationDomainKind,
  CreationLifecycleStage,
  CreationRegistryEntry,
  DescendantApp,
  DescendantIntegrityCheck,
  DescendantRuntimeLaunch,
  EncryptedBackupBundle,
  EncryptedRestoreResult,
  StagedImportPreview,
  DesktopThemeId,
  DesktopUserPreferences,
  DigitalTwinRecord,
  DisplacedCheckpointArchiveMeta,
  EarthScaleLevel,
  EconomicIntelligenceSnapshot,
  EcosystemCheckpoint,
  EcosystemFaceConfig,
  EcosystemLaunchStatus,
  EcosystemSector,
  EcosystemUser,
  ExternalAuthMechanism,
  ExternalConnectorCatalogItem,
  GameSectorModule,
  GameSessionRecord,
  HydrationConflictRecord,
  IpResearchException,
  LaunchGovernanceState,
  LoveCategory,
  LoveContributionRecord,
  NegativeChallengeRecord,
  OfflineMutation,
  OsArchitectureKind,
  OsInteroperabilityProfile,
  PlatformPolicies,
  PrimaryEcosystemId,
  QuantumExperimentRecord,
  QuantumHardwareProfile,
  RecoinIssuanceCategory,
  RecoinLedgerEntry,
  RecoinPolicy,
  RecoinWallet,
  ReinvestmentRecord,
  ReverseEngineeringCase,
  SandboxSimulationRun,
  SecurityIncidentCategory,
  SecurityIncidentRecord,
  SocialCommunity,
  SocialMessage,
  SponsorshipRecord,
  SystemTelemetryReport,
  UcreCreationDna,
  UlveesExchangeRecord,
  UniversalValueRegistryItem,
  UserPermissions,
  WebAuthnCredentialMeta,
  WillSession,
} from '../src/types/recursiveEarth.ts';
import { runQuantumStatevectorSimulation } from './quantumEngine.ts';
import {
  enqueueReceiptOutboxEntry,
  listPendingReceiptOutbox,
  MAX_PENDING_RECEIPT_OUTBOX_ENTRIES,
  type ReceiptOutboxState,
} from './receiptArchive/receiptOutbox.ts';
import {
  loadNativeReceiptDescriptorAddon,
  openNativeReceiptStoreDirectory,
} from './receiptArchive/nativeAddonLoader.ts';
import type {
  NativeReceiptDirectoryCapability,
  NativeReceiptEntryMetadata,
  NativeReceiptFileCapability,
} from './receiptArchive/nativeCapability.ts';
import { removePinnedDirectoryTree } from './receiptArchive/nativeDirectoryCleanup.ts';
import { NativeStoreTransactionCoordinator } from './nativeStoreTransactionCoordinator.ts';
import { NativeOwnerProofLedger, type OwnerProofSigner } from './receiptArchive/ownerProofLifecycle.ts';
import { NativeOwnerProofKeyRegistry } from './receiptArchive/ownerProofKeyRegistry.ts';
import { NativeOwnerProofTargetSetV3Ledger } from './receiptArchive/ownerProofTargetSetV3Ledger.ts';
import { CANONICAL_INNOVATION_JOURNAL_FILE, MAX_CANONICAL_JOURNAL_BYTES } from './innovationEngine/canonicalJournal.ts';
import { CANONICAL_LEASE_HISTORY_FILE, MAX_CANONICAL_LEASE_HISTORY_BYTES } from './innovationEngine/canonicalLeaseHistory.ts';
import { CANONICAL_EMERGENCY_STOP_OUTBOX_FILE, MAX_EMERGENCY_STOP_OUTBOX_BYTES } from './innovationEngine/canonicalEmergencyStopOutbox.ts';
import {
  createDefaultAntiRePolicy,
  listProtectedIpSummaries,
  SecurityAnomalyMonitor,
  signDescendantManifest,
  verifyDescendantManifestSeal,
  verifyIpVaultIntegrity,
  verifyProductionBundleIntegrity,
  type SignedDescendantSeal,
} from './ipProtection.ts';
import { hashSecret, isSupabaseConfigured, verifySecret } from './security.ts';
import {
  syncAfekayeSessionToSupabase,
  syncAuditLogToSupabase,
  syncDescendantToSupabase,
  syncPoliciesToSupabase,
  syncProfileToSupabase,
  syncQuantumExperimentToSupabase,
  syncReCaseToSupabase,
  syncSectorToSupabase,
  fetchSupabaseSnapshot,
  probeSupabaseStatus,
  type HydratedSupabaseSnapshot,
  type SupabaseStatusReport,
} from './supabaseSync.ts';
import {
  archiveDisplacedCheckpointRecords,
  archiveOverflowAuditEntries,
  atomicWriteFile,
  buildBackupImportDiff,
  createBackupBundle,
  createEncryptedBackupBundle,
  decryptAndVerifyEncryptedBackupInIsolation,
  recoverNativeEncryptedImportStages,
  readNativeEncryptedImportStagePayload,
  removeNativeEncryptedImportStage,
  hashFileSha256Sync,
  hasValidBackupStructure,
  listBackupManifests,
  listQuarantinedFiles,
  quarantineCorruptFile,
  readArchivedAuditEntries,
  readAuditArchiveSummary,
  recoverStateFromBackups,
  sha256Hex,
  verifyBackupRestorability,
} from './backupManager.ts';

interface StoredUser extends EcosystemUser {
  password_hash: string | null;
}

interface RecursiveEarthState {
  owner_email: string;
  owner_claimed: boolean;
  users: StoredUser[];
  policies: PlatformPolicies;
  sectors: EcosystemSector[];
  descendants: DescendantApp[];
  reverse_engineering_cases: ReverseEngineeringCase[];
  quantum_experiments: QuantumExperimentRecord[];
  hardware_profiles: QuantumHardwareProfile[];
  afekaye_sessions: AfekayeSession[];
  audit_logs: AuditLogEntry[];
  revoked_session_ids: string[];
  connection_channels?: ConnectionGovernanceChannel[];
  desktop_preferences?: Record<string, DesktopUserPreferences>;
  anti_re_policy?: AntiReverseEngineeringPolicy;
  security_incidents?: SecurityIncidentRecord[];
  actor_isolations?: Record<string, ActorIsolationState>;
  ip_exceptions?: IpResearchException[];
  ecosystem_configs?: Record<PrimaryEcosystemId, EcosystemFaceConfig>;
  sandbox_simulations?: SandboxSimulationRun[];
  balance_reports?: BalanceComparisonReport[];
  ecosystem_checkpoints?: EcosystemCheckpoint[];
  recoin_policy?: RecoinPolicy;
  recoin_ledger?: RecoinLedgerEntry[];
  will_sessions?: WillSession[];
  game_modules?: GameSectorModule[];
  game_sessions?: GameSessionRecord[];
  os_profiles?: OsInteroperabilityProfile[];
  social_communities?: SocialCommunity[];
  social_messages?: SocialMessage[];
  launch_governance?: LaunchGovernanceState;
  sponsorship_records?: SponsorshipRecord[];
  sync_revisions?: Record<string, number>;
  processed_tx_ids?: string[];
  /** Durable request-identity receipts; unlike processed_tx_ids this ledger is not truncated. */
  offline_tx_receipts?: Record<
    string,
    {
      actor_id: string;
      request_fingerprint: string;
      base_revision: number;
      endpoint: string;
      method: string;
      committed_at: string;
    }
  >;
  /** Bounded pending archive outbox; offline_tx_receipts remains authoritative. */
  receipt_outbox?: ReceiptOutboxState;
  creation_overrides?: Record<
    string,
    {
      status: CreationRegistryEntry['status'];
      lifecycle_state: CreationRegistryEntry['lifecycle_state'];
      decision: string;
      at: string;
    }
  >;
  ucre_records?: UcreCreationDna[];
  negative_challenges?: NegativeChallengeRecord[];
  recoin_wallets?: RecoinWallet[];
  love_contributions?: LoveContributionRecord[];
  value_registry?: UniversalValueRegistryItem[];
  ulvees_exchanges?: UlveesExchangeRecord[];
  atomic_projects?: AtomicCreationProject[];
  digital_twins?: DigitalTwinRecord[];
  reinvestments?: ReinvestmentRecord[];
  owner_passkeys?: WebAuthnCredentialMeta[];
  login_award_timestamps?: Record<string, string>;
  awarded_login_session_ids?: string[];
  sync_conflicts?: HydrationConflictRecord[];
  displaced_checkpoint_archives?: DisplacedCheckpointArchiveMeta[];
}

const DEFAULT_OWNER_EMAIL = 'oladepobabatunde16@gmail.com';
const VALID_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function resolveValidOwnerEmail(candidate?: string | null): string {
  const envEmail = process.env.RECURSIVE_EARTH_OWNER_EMAIL?.trim().toLowerCase();
  if (envEmail && VALID_EMAIL_REGEX.test(envEmail)) return envEmail;
  const cand = candidate?.trim().toLowerCase();
  if (cand && VALID_EMAIL_REGEX.test(cand)) return cand;
  return DEFAULT_OWNER_EMAIL;
}

function createDefaultEcosystemConfigs(now: string): Record<PrimaryEcosystemId, EcosystemFaceConfig> {
  return {
    positive: {
      id: 'positive',
      name: 'POSITIVE Ecosystem',
      mandate:
        'Constructive creation, harmonious quantum & classical optimization, resilient descendant engineering, and growth.',
      status: 'active',
      cpu_quota_pct: 55,
      memory_quota_mb: 2048,
      storage_quota_mb: 4096,
      allow_autonomous_experiments: true,
      allow_destructive_sandbox: false,
      policy_notes: 'Production constructive workspace guarded by Owner RLS policies.',
      updated_at: now,
    },
    negative: {
      id: 'negative',
      name: 'NEGATIVE Ecosystem',
      mandate:
        'Adversarial stress testing, fault-injection research, deconstruction, counter-hypothesis exploration, and safe recovery.',
      status: 'active',
      cpu_quota_pct: 45,
      memory_quota_mb: 1536,
      storage_quota_mb: 2048,
      allow_autonomous_experiments: true,
      allow_destructive_sandbox: true,
      policy_notes:
        'First-class independent ecosystem. Destructive & failure tests execute strictly in isolated ephemeral sandboxes.',
      updated_at: now,
    },
  };
}

function createDefaultConnectionChannels(now: string): ConnectionGovernanceChannel[] {
  return [
    {
      id: '70000000-0000-4000-8000-000000000001',
      name: 'BiospherePulse → Quantum Sector Statevector Bus',
      direction: 'internal_to_internal',
      source_kind: 'descendant_app',
      source_id: '30000000-0000-4000-8000-000000000001',
      source_label: 'BiospherePulse Telemetry',
      target_kind: 'core_sector',
      target_id: '20000000-0000-4000-8000-000000000002',
      target_label: 'QUANTUM-LAB',
      data_scope: 'Aggregated ecological telemetry tensors (non-PII)',
      status: 'approved',
      owner_approved: true,
      isolation_enforced: true,
      last_evaluated_at: now,
      notes: 'Contained internal bus verified under descendant lineage policy.',
    },
    {
      id: '70000000-0000-4000-8000-000000000002',
      name: 'AeroLattice Sovereign → External Partner Webhook',
      direction: 'internal_to_external',
      source_kind: 'descendant_app',
      source_id: '30000000-0000-4000-8000-000000000003',
      source_label: 'AeroLattice Sovereign Kernel',
      target_kind: 'external_service',
      target_id: 'ext-webhook-partner',
      target_label: 'External Telemetry Sink',
      data_scope: 'Protected architecture payloads',
      status: 'blocked',
      owner_approved: false,
      isolation_enforced: true,
      last_evaluated_at: now,
      notes: 'Blocked by owner-only descendant isolation and disabled external integrations policy.',
    },
    {
      id: '70000000-0000-4000-8000-000000000003',
      name: 'Licensed Partner Dataset → Reverse Engineering Intake',
      direction: 'external_to_internal',
      source_kind: 'external_service',
      source_id: 'ext-licensed-feed',
      source_label: 'Signed Partner Repository',
      target_kind: 'core_sector',
      target_id: '20000000-0000-4000-8000-000000000003',
      target_label: 'RE-DEPT',
      data_scope: 'Authorized architecture manifests only',
      status: 'owner_review_required',
      owner_approved: false,
      isolation_enforced: true,
      last_evaluated_at: now,
      notes: 'Requires Owner external-integration approval and active RE clearance.',
    },
    {
      id: '70000000-0000-4000-8000-000000000004',
      name: 'Federated Cloud Sync Relay (External ↔ External via Gateway)',
      direction: 'external_to_external',
      source_kind: 'external_service',
      source_id: 'ext-remote-node-a',
      source_label: 'External Sensor Cloud A',
      target_kind: 'external_service',
      target_id: 'ext-archive-b',
      target_label: 'External Archive B',
      data_scope: 'Mediated metadata exchange',
      status: 'blocked',
      owner_approved: false,
      isolation_enforced: true,
      last_evaluated_at: now,
      notes: 'Cross-external platform transit disabled unless Owner enables external integrations & sharing.',
    },
  ];
}

function createDefaultRecoinPolicy(now: string): RecoinPolicy {
  const startMs = new Date(now).getTime();
  const endIso = new Date(startMs + 15 * 365.25 * 24 * 3600 * 1000).toISOString();
  return {
    enabled: true,
    reward_per_verified_balance_eval: 10,
    reward_per_verified_game_module: 15,
    reward_per_verified_sandbox_fix: 12,
    login_coin_reward: 5,
    login_cooldown_minutes: 15,
    positive_reward_amount: 12,
    negative_challenge_reward: 15,
    balance_judgment_reward: 10,
    love_contribution_base_reward: 18,
    generosity_years_total: 15,
    generosity_program_start: now,
    generosity_program_end: endIso,
    generosity_allocation_per_user: 100000,
    billing_enabled: false,
    treasury_reserve_ratio_pct: 25,
    launch_day_project_valuation_units: 10000000,
    launch_day_valuation_basis:
      'Internal Recursive Earth Unit Reference (Non-Market, Pending Formal Legal/Financial Review)',
    daily_user_cap: 250,
    reject_manufactured_disputes: true,
    reject_spam_and_duplicates: true,
    require_owner_approval_above: 40,
    updated_at: now,
  };
}

function createDefaultWallets(
  now: string,
  users: EcosystemUser[],
  descendants: DescendantApp[],
  generosityPerUser = 100000
): RecoinWallet[] {
  const wallets: RecoinWallet[] = [
    {
      id: 'wallet-treasury',
      owner_type: 'treasury',
      owner_id: 'treasury',
      owner_label: 'Recursive Earth Sovereign Treasury',
      balance: 10000000,
      generosity_balance: 0,
      earned_balance: 10000000,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-reserve',
      owner_type: 'reserve',
      owner_id: 'reserve',
      owner_label: '15-Year Generosity & Resilience Reserve',
      balance: 2500000,
      generosity_balance: 2500000,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-intel-positive',
      owner_type: 'intelligence',
      owner_id: 'positive',
      owner_label: 'POSITIVE Intelligence Pool',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-intel-negative',
      owner_type: 'intelligence',
      owner_id: 'negative',
      owner_label: 'NEGATIVE Challenger Pool',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-intel-balance',
      owner_type: 'intelligence',
      owner_id: 'balance',
      owner_label: 'BALANCE Neutral Judge Pool',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-intel-afekaye',
      owner_type: 'intelligence',
      owner_id: 'afekaye',
      owner_label: 'AFEKAYE Sovereign Pool',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: 'wallet-intel-will',
      owner_type: 'intelligence',
      owner_id: 'will',
      owner_label: 'WILL Bounded Assistant Pool',
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    },
  ];
  for (const u of users) {
    wallets.push({
      id: `wallet-user-${u.id}`,
      owner_type: 'user',
      owner_id: u.id,
      owner_label: `${u.display_name} (${u.role})`,
      balance: generosityPerUser,
      generosity_balance: generosityPerUser,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: u.role === 'suspended',
      created_at: now,
      updated_at: now,
    });
  }
  for (const d of descendants) {
    wallets.push({
      id: `wallet-desc-${d.id}`,
      owner_type: 'descendant',
      owner_id: d.id,
      owner_label: d.name,
      balance: 0,
      generosity_balance: 0,
      earned_balance: 0,
      login_rewards_balance: 0,
      intelligence_balance: 0,
      frozen: false,
      created_at: now,
      updated_at: now,
    });
  }
  return wallets;
}

function buildSeedUcreRecords(now: string, descendants: DescendantApp[]): UcreCreationDna[] {
  return descendants.map((d) => ({
    id: `ucre-${d.id}`,
    creation_id: d.id,
    creation_title: d.name,
    creation_type: 'descendant_app',
    domain_classification: 'digital',
    purpose: d.purpose,
    structure: d.blueprint_spec.runtime,
    components: d.blueprint_spec.modules,
    relationships: [
      `sector:${d.sector_id}`,
      d.parent_descendant_id ? `parent:${d.parent_descendant_id}` : 'root:gen0',
    ],
    dependencies: d.blueprint_spec.modules,
    inputs: ['Authorized User Session', 'Policy Matrix'],
    outputs: ['Contained Desktop Runtime', 'Signed Audit Trail'],
    creator_id: d.owner_id,
    creator_name: d.owner_name,
    parent_ucre_id: d.parent_descendant_id ? `ucre-${d.parent_descendant_id}` : null,
    lineage_path: d.lineage_path,
    version: d.version,
    permissions_summary: `policy=${d.access_policy}, export_locked=${d.export_locked}`,
    lifecycle_stage: 'validated',
    provenance_hash: crypto
      .createHash('sha256')
      .update(`${d.id}:${d.name}:${d.version}`)
      .digest('hex')
      .slice(0, 16),
    testing_status: 'validated',
    physical_validation_required: false,
    created_at: d.created_at || now,
    updated_at: d.updated_at || now,
  }));
}

function createDefaultAtomicSeed(now: string, ownerEmail: string): {
  projects: AtomicCreationProject[];
  twins: DigitalTwinRecord[];
  valueRegistry: UniversalValueRegistryItem[];
} {
  const projId = 'a1000000-0000-4000-8000-000000000001';
  const twinId = 'd1000000-0000-4000-8000-000000000001';
  const ucreId = 'ucre-atomic-0001';
  return {
    projects: [
      {
        id: projId,
        title: 'Carbon-Silicate Thermal Lattice Sensor Housing',
        scale_level: 'atomic',
        epistemic_status: 'simulation',
        lifecycle_stage: 'simulated',
        physical_capability_status: 'simulation_only_no_physical_hardware',
        ucre_id: ucreId,
        atomic_model_summary:
          'Simulated SiC hexagonal micro-lattice thermal dissipation shell modeled for environmental sensor enclosures.',
        materials_spec: ['Silicon Carbide (SiC) Polytype 4H-Sim', 'Aerogel Thermal Gasket (Sim)'],
        safety_constraints: [
          'No live physical fabrication equipment attached',
          'Simulated thermal stress envelope <= 420K',
          'Requires certified materials lab sign-off prior to physical production',
        ],
        machine_design: {
          machine_name: '5-Axis Micro-Mill & Sintering Fixture v1 (Simulation)',
          cad_spec_ref: 'CAD://recursive-earth/atomic/sic-lattice-v1.step.sim',
          bom_items: ['SiC Precursor Blank (Sim)', 'Fixture Clamp Plate', 'Thermal Sensor Port'],
          manufacturing_plan: 'Simulated 3-stage precision milling + inspection verification plan.',
          cnc_or_instruction_program: 'G21 G90 ; Simulated mm absolute\nG00 X0 Y0 Z5\nG01 Z-1.2 F120 ; Lattice pass',
        },
        positive_notes: 'High simulated thermal stability and modular sensor compatibility.',
        negative_hazards: [
          'Micro-fracture risk under rapid 180K thermal shock in simulated cycle #4',
          'Physical material batch tolerance unverified (no physical hardware)',
        ],
        balance_verdict: 'Approved for continued simulation & digital-twin testing; blocked from physical production until lab verification.',
        digital_twin_id: twinId,
        owner_validated: false,
        created_by: ownerEmail,
        created_at: now,
        updated_at: now,
      },
    ],
    twins: [
      {
        id: twinId,
        project_id: projId,
        twin_name: 'SiC Thermal Lattice Digital Twin #01',
        data_source: 'simulated_telemetry',
        physical_hardware_connected: false,
        specifications: {
          material: '4H-SiC (Simulated)',
          scale: 'atomic -> human housing',
          hardware_link: 'NONE (Simulated Telemetry Only)',
        },
        operating_state: 'idle_sim',
        telemetry_metrics: {
          temperature_k: 298.4,
          stability_pct: 96.2,
          wear_index: 0.04,
        },
        maintenance_history: ['Initialized synthetic baseline twin'],
        test_results: ['Simulated finite-element thermal pass: 96.2% stability'],
        version: '1.0.0',
        provenance_hash: crypto.createHash('sha256').update(projId).digest('hex').slice(0, 16),
        updated_at: now,
      },
    ],
    valueRegistry: [
      {
        id: 'val-launch-ref-001',
        title: 'Launch-Day Recursive Earth Internal Project Valuation Reference',
        asset_kind: 'project_valuation',
        ucre_id: null,
        valuation_units: 10000000,
        valuation_method: 'Owner-configured internal ecosystem unit reference (non-market)',
        evidence: ['All 12 governance sectors active', '15-Year Generosity Programme active (billing_enabled=false)'],
        attribution: ownerEmail,
        provenance_hash: crypto.createHash('sha256').update('launch-day-val-ref').digest('hex').slice(0, 16),
        owner_approved: true,
        external_market_claim: false,
        legal_review_status: 'pending_legal_review',
        created_at: now,
      },
    ],
  };
}

function createDefaultGameModules(now: string, ownerId: string, ownerName: string): GameSectorModule[] {
  return [
    {
      id: '30000000-0000-4000-8000-000000000005',
      slug: 'echoquest-sovereign-sim',
      name: 'EchoQuest Sovereign Sim',
      genre: 'ecosystem_sim',
      description:
        'Interactive contained quantum-ecological strategy simulation operating strictly inside Recursive Earth GAME-SECTOR.',
      ecosystem_face: 'positive',
      sector_id: '20000000-0000-4000-8000-000000000006',
      creator_id: ownerId,
      creator_name: ownerName,
      version: '1.0.0',
      lineage_path: ['Recursive Earth (Gen 0)', 'GAME-SECTOR', 'EchoQuest Sovereign Sim (v1.0.0)'],
      parent_module_id: null,
      access_policy: 'authorized_loves',
      status: 'active',
      contained_only: true,
      plays_count: 0,
      high_score: 0,
      rules_manifest: {
        max_entities: 64,
        allow_multiplayer_internal: true,
        external_network_blocked: true,
      },
      created_at: now,
      updated_at: now,
    },
  ];
}

function createDefaultOsProfiles(now: string, ownerEmail: string): OsInteroperabilityProfile[] {
  return [
    {
      id: 'os-prof-desktop-web',
      name: 'Workstation Desktop Browser / Electron Shell',
      architecture_kind: 'desktop',
      os_family: 'Windows / macOS / Linux Desktop',
      sandbox_mode: 'strict_container',
      capabilities: ['window_manager', 'indexeddb_sync', 'ptt_voice_optional'],
      status: 'authorized',
      owner_approved: true,
      created_by: ownerEmail,
      last_verified_at: now,
      notes: 'Primary contained desktop environment with zero ambient host filesystem privileges.',
    },
    {
      id: 'os-prof-android-mobile',
      name: 'Android Mobile Touch Shell',
      architecture_kind: 'mobile',
      os_family: 'Android OS (Chromium PWA)',
      sandbox_mode: 'strict_container',
      capabilities: ['full_sheet_windows', 'touch_gestures', 'offline_outbox'],
      status: 'authorized',
      owner_approved: true,
      created_by: ownerEmail,
      last_verified_at: now,
      notes: 'Responsive touch adaptation preserving full Owner and Love governance checks.',
    },
    {
      id: 'os-prof-server-node',
      name: 'Linux Express Policy & Quantum Server',
      architecture_kind: 'server',
      os_family: 'Linux x86_64 Node Runtime',
      sandbox_mode: 'least_privilege_bridge',
      capabilities: ['statevector_sim', 'hmac_signing', 'supabase_rls_bridge'],
      status: 'authorized',
      owner_approved: true,
      created_by: ownerEmail,
      last_verified_at: now,
      notes: 'Server-authoritative runtime holding encrypted IP vault and credential boundaries.',
    },
    {
      id: 'os-prof-embedded-edge',
      name: 'Embedded Ecological Telemetry Node',
      architecture_kind: 'embedded',
      os_family: 'RTOS / ARM Cortex-M',
      sandbox_mode: 'read_only_telemetry',
      capabilities: ['signed_sensor_ingest'],
      status: 'owner_review_required',
      owner_approved: false,
      created_by: ownerEmail,
      last_verified_at: now,
      notes: 'Requires explicit Owner review before bidirectional edge bridge activation.',
    },
  ];
}

function createDefaultSocialCommunities(now: string, ownerId: string): {
  communities: SocialCommunity[];
  messages: SocialMessage[];
} {
  const c1 = '80000000-0000-4000-8000-000000000001';
  const c2 = '80000000-0000-4000-8000-000000000002';
  return {
    communities: [
      {
        id: c1,
        name: 'Recursive Earth Stewards Commons',
        description: 'Internal ecosystem governance, cross-sector alignment, and release reviews.',
        visibility: 'internal_loves',
        ecosystem_face: 'balance',
        member_ids: [ownerId],
        external_bridge_enabled: false,
        status: 'active',
        created_by: ownerId,
        created_at: now,
      },
      {
        id: c2,
        name: 'Quantum & Descendant Builders Guild',
        description: 'Collaborative circuit verification, descendant containment reviews, and GAME-SECTOR design.',
        visibility: 'internal_loves',
        ecosystem_face: 'positive',
        member_ids: [ownerId],
        external_bridge_enabled: false,
        status: 'active',
        created_by: ownerId,
        created_at: now,
      },
    ],
    messages: [
      {
        id: '81000000-0000-4000-8000-000000000001',
        community_id: c1,
        sender_id: ownerId,
        sender_name: 'Original Owner',
        sender_role: 'owner',
        scope: 'internal_network',
        content:
          'Welcome to the internal Recursive Earth Social & Connectivity Hub. External notices require explicit Connection Gateway and Owner bridge approval.',
        moderated: false,
        created_at: now,
      },
    ],
  };
}

function createDefaultLaunchGovernance(): LaunchGovernanceState {
  return {
    status: 'pre_launch',
    declared_by: null,
    declared_at: null,
    sunset_triggered: false,
    sunset_triggered_at: null,
    notes: 'Pre-launch ecosystem development phase; governed sponsorship workflows permitted.',
  };
}

function createDefaultSponsorshipRecords(now: string, ownerEmail: string): SponsorshipRecord[] {
  return [
    {
      id: '90000000-0000-4000-8000-000000000001',
      sponsor_name: 'Open Quantum Science Compute Fellowship',
      category: 'compute_credits',
      target_scope: 'Quantum Simulation & Clean-Room Research Benchmarks',
      requested_support: 'Non-dilutive simulation cluster credits prior to full launch',
      fit_score: 92,
      status: 'draft',
      created_by: ownerEmail,
      notes: 'Automatically paused if Owner declares full_launch_operational (Sunset Rule).',
      created_at: now,
      updated_at: now,
    },
  ];
}

function createDefaultDesktopPrefs(now: string): DesktopUserPreferences {
  return {
    theme: 'sovereign-obsidian',
    pinned_app_ids: [
      'app:overview',
      'app:descendants',
      'app:game_sector',
      'app:quantum',
      'app:reverse_engineering',
      'app:social_hub',
      'app:connections',
      'app:owner_authority',
      'app:afekaye',
    ],
    desktop_shortcut_ids: [
      'app:overview',
      'app:descendants',
      'app:game_sector',
      'app:recoin_economy',
      'app:atomic_earth',
      'app:quantum',
      'app:reverse_engineering',
      'app:social_hub',
      'app:will',
      'app:os_intelligence',
      'app:files',
      'app:connections',
      'app:creation_registry',
      'app:sponsorship',
      'app:security',
      'app:system_monitor',
      'app:settings',
      'app:owner_authority',
      'app:afekaye',
    ],
    recent_app_ids: ['app:overview'],
    favorite_app_ids: ['app:descendants', 'app:game_sector', 'app:quantum', 'app:afekaye'],
    compact_dock: false,
    show_desktop_clock_widget: true,
    updated_at: now,
  };
}

const DATA_FILE = path.resolve(
  process.env.RECURSIVE_EARTH_DATA_FILE || path.join(process.cwd(), '.recursive-earth-state.json')
);
const DEFAULT_BACKUP_ROOT = path.resolve(
  process.env.RECURSIVE_EARTH_BACKUP_ROOT || path.join(process.cwd(), 'backups')
);

/** Open/create a private backup directory strictly beneath the retained store root. */
function openNativePrivateDirectory(
  retainedRoot: NativeReceiptDirectoryCapability,
  retainedRootPath: string,
  targetPath: string,
): NativeReceiptDirectoryCapability {
  const relative = path.relative(retainedRootPath, path.resolve(targetPath));
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new Error('Native backup directory must be a child of the retained store root.');
  }
  const components = relative.split(path.sep);
  let current = retainedRoot;
  const owned: NativeReceiptDirectoryCapability[] = [];
  try {
    for (const component of components) {
      if (!component || component === '.' || component === '..' || component.includes('/')) {
        throw new Error('Native backup directory contains an unsafe path component.');
      }
      try {
        current.mkdir(component, 0o700);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      }
      const child = current.openChild(component);
      owned.push(child);
      child.assertPrivate();
      if (current !== retainedRoot) {
        current.close();
        const previousIndex = owned.indexOf(current);
        if (previousIndex >= 0) owned.splice(previousIndex, 1);
      }
      current = child;
    }
    return current;
  } catch (error) {
    const closeErrors: unknown[] = [];
    for (const directory of owned.reverse()) {
      try { directory.close(); } catch (closeError) { closeErrors.push(closeError); }
    }
    if (closeErrors.length) {
      throw new AggregateError([error, ...closeErrors], 'Native backup directory opening failed and a retained descriptor could not be closed.');
    }
    throw error;
  }
}

function isValidLoadedState(candidate: unknown): candidate is RecursiveEarthState {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const parsed = candidate as Partial<RecursiveEarthState>;
  if (!Array.isArray(parsed.users) || parsed.users.length === 0) return false;
  if (!parsed.users.some((u) => u && u.role === 'owner' && typeof u.email === 'string')) return false;
  if (!parsed.policies || typeof parsed.policies !== 'object' || Array.isArray(parsed.policies)) return false;
  if (!Array.isArray(parsed.sectors) || parsed.sectors.length === 0) return false;
  if (!Array.isArray(parsed.descendants)) return false;
  return true;
}

function createInitialState(): RecursiveEarthState {
  const now = new Date().toISOString();
  const ownerEmail = resolveValidOwnerEmail();
  const ownerId = '10000000-0000-4000-8000-000000000001';
  const stewardId = '10000000-0000-4000-8000-000000000002';
  const loveResearcherId = '10000000-0000-4000-8000-000000000003';

  const sectorCoreId = '20000000-0000-4000-8000-000000000001';
  const sectorQuantumId = '20000000-0000-4000-8000-000000000002';
  const sectorReId = '20000000-0000-4000-8000-000000000003';
  const sectorDescendantId = '20000000-0000-4000-8000-000000000004';

  const gen1Id = '30000000-0000-4000-8000-000000000001';
  const gen2Id = '30000000-0000-4000-8000-000000000002';
  const gen1ProtectedId = '30000000-0000-4000-8000-000000000003';

  const bellGates = [
    { id: 'g1', gate: 'H' as const, target: 0, step: 0 },
    { id: 'g2', gate: 'CNOT' as const, control: 0, target: 1, step: 1 },
  ];
  const bellResult = runQuantumStatevectorSimulation({
    nQubits: 2,
    gates: bellGates,
    shots: 1024,
    seed: 42,
    errorMitigation: 'zne_linear',
    paradigm: 'quantum_simulation',
  });

  return {
    owner_email: ownerEmail,
    owner_claimed: false,
    users: [
      {
        id: ownerId,
        email: ownerEmail,
        display_name: 'Original Owner',
        role: 'owner',
        clearance_tier: 10,
        permissions: {
          can_create_descendant: true,
          can_use_reverse_engineering: true,
          can_run_quantum_sim: true,
          can_connect_quantum_hardware: true,
          can_export_protected: true,
          can_share_external: true,
          can_modify_sectors: true,
          can_use_will: true,
          can_access_game_sector: true,
          can_manage_sponsorship: true,
          can_use_os_intelligence: true,
          can_access_recoin: true,
          can_access_atomic_earth: true,
        },
        password_hash: null,
        created_at: now,
        updated_at: now,
      },
      {
        id: stewardId,
        email: 'steward.aria@recursive.earth',
        display_name: 'Aria Chen (Steward)',
        role: 'steward',
        clearance_tier: 6,
        permissions: {
          can_create_descendant: true,
          can_use_reverse_engineering: true,
          can_run_quantum_sim: true,
          can_connect_quantum_hardware: false,
          can_export_protected: false,
          can_share_external: false,
          can_modify_sectors: false,
          can_use_will: true,
          can_access_game_sector: true,
          can_manage_sponsorship: false,
          can_use_os_intelligence: true,
          can_access_recoin: true,
          can_access_atomic_earth: true,
        },
        password_hash: null,
        created_at: now,
        updated_at: now,
      },
      {
        id: loveResearcherId,
        email: 'love.marcus@recursive.earth',
        display_name: 'Marcus Vance (Love)',
        role: 'love',
        clearance_tier: 3,
        permissions: {
          can_create_descendant: true,
          can_use_reverse_engineering: false,
          can_run_quantum_sim: true,
          can_connect_quantum_hardware: false,
          can_export_protected: false,
          can_share_external: false,
          can_modify_sectors: false,
          can_use_will: false,
          can_access_game_sector: true,
          can_manage_sponsorship: false,
          can_use_os_intelligence: false,
          can_access_recoin: true,
          can_access_atomic_earth: true,
        },
        password_hash: null,
        created_at: now,
        updated_at: now,
      },
    ],
    policies: {
      id: 'global',
      allow_new_descendants: true,
      allow_external_integrations: false,
      allow_commercialization: false,
      allow_protected_exports: false,
      allow_cross_user_sharing: false,
      allow_quantum_hardware_connectors: false,
      require_owner_approval_for_re: true,
      allow_afekaye_collective_answer: false,
      allow_will_assistant: true,
      allow_social_external_bridges: false,
      allow_sponsorship_intelligence: true,
      allow_os_interoperability: true,
      architecture_release_channel: '2.4.0-sovereign',
      updated_at: now,
    },
    sectors: [
      {
        id: sectorCoreId,
        code: 'CORE-GOVERNANCE',
        name: 'Core Platform & Governance',
        description:
          'Foundational identity, Supabase Row Level Security enforcement, offline sync reconciliation, and Owner authority controls.',
        status: 'locked_owner_only',
        access_policy: 'owner_only',
        architecture_version: '2.4.0',
        allowed_user_ids: [ownerId],
        governance_notes: 'Architecture mutations require verified original owner signature.',
        updated_at: now,
      },
      {
        id: sectorDescendantId,
        code: 'DESCENDANT-FORGE',
        name: 'Descendant Applications Forge',
        description:
          'Generates autonomous descendant applications with verifiable lineage, generation tracking, and capability-scoped boundaries.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '2.1.3',
        allowed_user_ids: [],
        governance_notes: 'Forking and export remain bound by per-descendant owner policy.',
        updated_at: now,
      },
      {
        id: sectorQuantumId,
        code: 'QUANTUM-SOLVER',
        name: 'Quantum Computation & Problem-Solving',
        description:
          'Separates classical solvers, statevector quantum simulations, hybrid variational loops, and policy-gated physical quantum hardware.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '3.0.1',
        allowed_user_ids: [],
        governance_notes: 'Qiskit simulation and error mitigation enabled; hardware connectors gated by owner.',
        updated_at: now,
      },
      {
        id: sectorReId,
        code: 'REVERSE-ENG-DEPT',
        name: 'Authorized Reverse Engineering',
        description:
          'Clean-room architecture decomposition, code analysis, screenshot analysis, and comparative evaluation under strict authorization.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '1.8.0',
        allowed_user_ids: [ownerId, stewardId],
        governance_notes: 'All cases require explicit authorization attestation and audit logging.',
        updated_at: now,
      },
      {
        id: '20000000-0000-4000-8000-000000000006',
        code: 'GAME-SECTOR',
        name: 'Interactive Game & Simulation Sector',
        description:
          'Contained Recursive Earth sector for interactive simulations, provenance-tracked game modules, analytics, and Owner governance.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '1.0.0',
        allowed_user_ids: [],
        governance_notes: 'All game modules execute strictly inside Recursive Earth containment with zero external leakage.',
        updated_at: now,
      },
      {
        id: '20000000-0000-4000-8000-000000000007',
        code: 'RECOIN-SECTOR',
        name: 'Universal RECOIN, LOVE & ULVEES Economy',
        description:
          'Universal RECOIN wallets, Login Coin issuance, 15-Year Generosity Programme, LOVE contribution valuation, ULVEES exchange, and Owner economic controls.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '1.0.0',
        allowed_user_ids: [],
        governance_notes: 'Internal economic units only; zero external market/redeemability claim without legal clearance.',
        updated_at: now,
      },
      {
        id: '20000000-0000-4000-8000-000000000008',
        code: 'ATOMIC-EARTH',
        name: 'Atomic Earth, Scale Layer & Digital Twins',
        description:
          'Virtual Atomic Earth modeling, atomic-to-planetary scale bridging, machine CAD/BOM generation, and simulated Digital Twins.',
        status: 'active',
        access_policy: 'authorized_loves',
        architecture_version: '1.0.0',
        allowed_user_ids: [],
        governance_notes: 'Strictly simulation-only until Owner connects and authorizes verified physical lab/manufacturing hardware.',
        updated_at: now,
      },
    ],
    descendants: [
      {
        id: gen1Id,
        slug: 'terragrid-telemetry',
        name: 'TerraGrid Telemetry',
        purpose: 'Distributed ecological sensor aggregation and anomaly verification node.',
        owner_id: ownerId,
        owner_name: 'Original Owner',
        sector_id: sectorDescendantId,
        parent_descendant_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'TerraGrid Telemetry (Gen 1)'],
        generation_number: 1,
        version: '1.2.0',
        version_history: [
          {
            version: '1.0.0',
            changelog: 'Initial autonomous descendant genesis from Recursive Earth core.',
            released_at: now,
            released_by: ownerEmail,
          },
          {
            version: '1.2.0',
            changelog: 'Added offline Merkle reconciliation and strict read-only telemetry policy.',
            released_at: now,
            released_by: ownerEmail,
          },
        ],
        access_policy: 'authorized_loves',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: true,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: ['calibration_weights.bin', 'rls_policy_manifest.sql'],
        export_locked: true,
        blueprint_spec: {
          runtime: 'TypeScript / Edge Worker + Offline IndexedDB Sync',
          modules: ['TelemetryIngestor', 'MerkleVerifier', 'PolicyGuard'],
          security_invariants: ['Server-side RLS enforced', 'No raw export of calibration weights'],
        },
        created_at: now,
        updated_at: now,
      },
      {
        id: gen2Id,
        slug: 'terragrid-coastal-node',
        name: 'TerraGrid Coastal Node',
        purpose: 'Specialized tidal & watershed predictive descendant evolved from TerraGrid Telemetry.',
        owner_id: stewardId,
        owner_name: 'Aria Chen (Steward)',
        sector_id: sectorDescendantId,
        parent_descendant_id: gen1Id,
        lineage_path: [
          'Recursive Earth (Gen 0)',
          'TerraGrid Telemetry (Gen 1)',
          'TerraGrid Coastal Node (Gen 2)',
        ],
        generation_number: 2,
        version: '1.0.0',
        version_history: [
          {
            version: '1.0.0',
            changelog: 'Evolved from TerraGrid Telemetry v1.2.0 for coastal hydrodynamics.',
            released_at: now,
            released_by: 'steward.aria@recursive.earth',
          },
        ],
        access_policy: 'sector_scoped',
        permissions: {
          allow_fork: true,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: ['coastal_bathymetry_model.json'],
        export_locked: true,
        blueprint_spec: {
          runtime: 'Cross-Platform PWA + Node Sync Relay',
          modules: ['TidalSolver', 'SensorMeshAdapter', 'LineageAttestor'],
          security_invariants: ['Preserves Gen 1 lineage signature', 'Cross-user export disabled'],
        },
        created_at: now,
        updated_at: now,
      },
      {
        id: gen1ProtectedId,
        slug: 'aegis-vault-kernel',
        name: 'Aegis Vault Kernel',
        purpose: 'Owner-exclusive cryptographic policy engine and key-escrow architecture.',
        owner_id: ownerId,
        owner_name: 'Original Owner',
        sector_id: sectorCoreId,
        parent_descendant_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'Aegis Vault Kernel (Gen 1)'],
        generation_number: 1,
        version: '2.0.4',
        version_history: [
          {
            version: '2.0.4',
            changelog: 'Hardened zero-exposure credential boundaries.',
            released_at: now,
            released_by: ownerEmail,
          },
        ],
        access_policy: 'owner_only',
        permissions: {
          allow_fork: false,
          allow_export: false,
          allow_reverse_engineering: false,
          allow_commercialization: false,
          allow_external_share: false,
        },
        protected_resources: ['vault_root_policy.json', 'scrypt_kdf_parameters.ts'],
        export_locked: true,
        blueprint_spec: {
          runtime: 'Server-Only Node/Express Security Module',
          modules: ['ScryptVerifier', 'OwnerTokenMint', 'AuditSink'],
          security_invariants: ['Owner-only visibility', 'Zero client bundle exposure'],
        },
        created_at: now,
        updated_at: now,
      },
    ],
    reverse_engineering_cases: [
      {
        id: '40000000-0000-4000-8000-000000000001',
        title: 'TerraGrid Telemetry Architecture Audit',
        analysis_type: 'architecture',
        authorization_scope: 'self_owned',
        authorization_reference: 'OWNER-AUTH-2026-TG01',
        owner_verified: true,
        created_by: ownerId,
        created_by_name: 'Original Owner',
        target_descendant_id: gen1Id,
        input_summary:
          'Authorized internal decomposition of TerraGrid Telemetry sync pipeline to verify zero-leakage offline conflict resolution.',
        decomposition_report: {
          executive_summary:
            'TerraGrid Telemetry separates local IndexedDB mutation queuing from server-authoritative permission enforcement cleanly, preventing offline privilege escalation.',
          authorization_assessment:
            'Verified self-owned descendant resource under OWNER-AUTH-2026-TG01. Clean-room inspection authorized.',
          system_decomposition: {
            layers: [
              {
                name: 'Edge Ingestion Layer',
                responsibility: 'Normalizes ecological telemetry frames and attaches deterministic timestamps.',
                interfaces: ['TelemetryFrameV1', 'OfflineQueueAdapter'],
              },
              {
                name: 'Reconciliation Relay',
                responsibility: 'Replays queued offline mutations against live server RLS policies.',
                interfaces: ['POST /api/sync/reconcile'],
              },
            ],
            dependencies: ['IndexedDB Storage API', 'Express Policy Middleware', 'Supabase RLS'],
          },
          comparative_evaluation: {
            strengths: [
              'Server re-validates every queued offline write upon reconnect.',
              'Lineage chain remains cryptographically traceable to Gen 0.',
            ],
            weaknesses: [
              'Large binary calibration payloads require chunked verification.',
            ],
            alternative_architectures: [
              'CRDT-based state merge for multi-steward non-privileged annotations.',
            ],
          },
          authorized_prototype_plan: {
            clean_room_approach:
              'Re-implement telemetry batching with explicit schema validation before queue persistence.',
            recommended_modules: ['BatchValidator', 'ReplayGuard', 'ConflictResolver'],
            verification_steps: [
              'Simulate offline revocation of user permission and confirm server rejects replay.',
            ],
          },
          documentation_markdown:
            '## TerraGrid Telemetry Decomposition\n\nAll offline mutations remain untrusted proposals until reconciled by server policy checks.',
        },
        status: 'completed',
        created_at: now,
      },
    ],
    quantum_experiments: [
      {
        id: '50000000-0000-4000-8000-000000000001',
        title: 'Bell Pair Entanglement + ZNE Baseline',
        paradigm: 'quantum_simulation',
        hardware_verified: false,
        qubit_count: 2,
        shots: 1024,
        seed: 42,
        error_mitigation: 'zne_linear',
        gates: bellGates,
        result_summary: bellResult,
        reproducibility_hash: bellResult.reproducibility_hash,
        created_by: ownerId,
        created_at: now,
      },
    ],
    hardware_profiles: [
      {
        id: 'ibm-brisbane-policy',
        provider: 'IBM Quantum Runtime',
        backend_name: 'ibm_brisbane (127-qubit Eagle r3)',
        qubit_capacity: 127,
        connectivity: 'Heavy-hexagonal lattice',
        status: 'policy_blocked',
        requires_owner_approval: true,
        notes: 'Physical QPU job submission disabled until Owner enables Quantum Hardware Connectors.',
      },
      {
        id: 'aws-braket-aria',
        provider: 'Amazon Braket / IonQ',
        backend_name: 'IonQ Aria-1 (25 trapped-ion qubits)',
        qubit_capacity: 25,
        connectivity: 'All-to-all trapped-ion',
        status: 'policy_blocked',
        requires_owner_approval: true,
        notes: 'Requires server-side IAM credentials and Owner hardware authorization.',
      },
    ],
    afekaye_sessions: [],
    audit_logs: [
      {
        id: '60000000-0000-4000-8000-000000000001',
        actor_id: ownerId,
        actor_email: ownerEmail,
        event_type: 'PLATFORM_INITIALIZED',
        severity: 'info',
        resource_type: 'platform',
        resource_id: 'global',
        outcome: 'recorded',
        details: 'Recursive Earth governance policies and sector boundaries initialized.',
        created_at: now,
      },
    ],
    revoked_session_ids: [],
    connection_channels: createDefaultConnectionChannels(now),
    desktop_preferences: {},
    anti_re_policy: createDefaultAntiRePolicy(now),
    security_incidents: [],
    actor_isolations: {},
    ip_exceptions: [],
    ecosystem_configs: createDefaultEcosystemConfigs(now),
    sandbox_simulations: [],
    balance_reports: [],
    ecosystem_checkpoints: [],
    recoin_policy: createDefaultRecoinPolicy(now),
    recoin_ledger: [],
    will_sessions: [],
    game_modules: createDefaultGameModules(now, ownerId, 'Original Owner'),
    game_sessions: [],
    os_profiles: createDefaultOsProfiles(now, ownerEmail),
    social_communities: createDefaultSocialCommunities(now, ownerId).communities,
    social_messages: createDefaultSocialCommunities(now, ownerId).messages,
    launch_governance: createDefaultLaunchGovernance(),
    sponsorship_records: createDefaultSponsorshipRecords(now, ownerEmail),
    sync_revisions: { descendants: 1 },
    processed_tx_ids: [],
    offline_tx_receipts: {},
    receipt_outbox: {},
    creation_overrides: {},
    ucre_records: [],
    negative_challenges: [],
    recoin_wallets: [],
    love_contributions: [],
    value_registry: createDefaultAtomicSeed(now, ownerEmail).valueRegistry,
    ulvees_exchanges: [],
    atomic_projects: createDefaultAtomicSeed(now, ownerEmail).projects,
    digital_twins: createDefaultAtomicSeed(now, ownerEmail).twins,
    reinvestments: [],
    owner_passkeys: [],
    login_award_timestamps: {},
    awarded_login_session_ids: [],
  };
}

export function mergeHydratedStateSafely(
  localState: RecursiveEarthState,
  remote: HydratedSupabaseSnapshot
): {
  nextState: RecursiveEarthState;
  mergedCounts: Record<string, number>;
  rejectedRemoteCounts: Record<string, number>;
  conflicts: HydrationConflictRecord[];
} {
  const next = JSON.parse(JSON.stringify(localState)) as RecursiveEarthState;
  if (!Array.isArray(next.sync_conflicts)) next.sync_conflicts = [];
  if (!next.sync_revisions) next.sync_revisions = { descendants: 1 };

  const mergedCounts: Record<string, number> = {
    profiles: 0,
    policies: 0,
    sectors: 0,
    descendants: 0,
    reverse_engineering_cases: 0,
    quantum_experiments: 0,
    afekaye_sessions: 0,
    audit_logs: 0,
  };
  const rejectedRemoteCounts: Record<string, number> = {
    profiles: 0,
    policies: 0,
    sectors: 0,
    descendants: 0,
  };
  const conflictsThisPass: HydrationConflictRecord[] = [];

  const parseMs = (iso?: string | null): number => {
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };

  const recordConflict = (conflict: Omit<HydrationConflictRecord, 'id' | 'detected_at' | 'resolved' | 'resolved_at' | 'resolved_by' | 'resolution_choice'>) => {
    const nowIso = new Date().toISOString();
    const existing = next.sync_conflicts!.find(
      (c) =>
        !c.resolved &&
        c.entity_type === conflict.entity_type &&
        c.entity_id === conflict.entity_id &&
        c.conflict_kind === conflict.conflict_kind
    );
    if (existing) {
      existing.reason = conflict.reason;
      existing.detected_at = nowIso;
      existing.local_summary = conflict.local_summary;
      existing.remote_summary = conflict.remote_summary;
      existing.local_snapshot = conflict.local_snapshot;
      existing.remote_snapshot = conflict.remote_snapshot;
      conflictsThisPass.push(existing);
      return;
    }
    const created: HydrationConflictRecord = {
      ...conflict,
      id: crypto.randomUUID(),
      detected_at: nowIso,
      resolved: false,
      resolved_at: null,
      resolved_by: null,
      resolution_choice: null,
    };
    next.sync_conflicts!.unshift(created);
    if (next.sync_conflicts!.length > 250) {
      next.sync_conflicts = next.sync_conflicts!.slice(0, 250);
    }
    conflictsThisPass.push(created);
  };

  // 1. Profiles: never downgrade Owner role and never let stale remote overwrite newer local profiles
  const localUserById = new Map(next.users.map((u) => [u.id, u]));
  for (const p of remote.profiles || []) {
    const existing =
      localUserById.get(p.id) ||
      next.users.find((u) => u.email.toLowerCase() === String(p.email || '').toLowerCase());
    if (!existing) {
      next.users.push({ ...p, password_hash: null });
      localUserById.set(p.id, next.users[next.users.length - 1]);
      mergedCounts.profiles++;
      continue;
    }

    const localMs = parseMs(existing.updated_at);
    const remoteMs = parseMs(p.updated_at);
    const mergedPerms = {
      ...existing.permissions,
      ...(p.permissions || {}),
    };

    if (existing.role === 'owner' && p.role !== 'owner') {
      rejectedRemoteCounts.profiles++;
      recordConflict({
        entity_type: 'user',
        entity_id: existing.id,
        entity_label: existing.email,
        conflict_kind: 'divergent_branch_preserved',
        reason: 'Rejected remote profile update attempting to alter Original Owner role.',
        local_summary: { role: existing.role, updated_at: existing.updated_at },
        remote_summary: { role: p.role, updated_at: p.updated_at },
        local_snapshot: { ...existing, password_hash: undefined },
        remote_snapshot: p,
      });
      continue;
    }

    const differs =
      existing.role !== p.role ||
      existing.clearance_tier !== p.clearance_tier ||
      existing.display_name !== p.display_name ||
      JSON.stringify(existing.permissions) !== JSON.stringify(mergedPerms);

    if (remoteMs < localMs && differs) {
      rejectedRemoteCounts.profiles++;
      recordConflict({
        entity_type: 'user',
        entity_id: existing.id,
        entity_label: existing.email,
        conflict_kind: 'stale_remote_rejected',
        reason: `Remote profile update (${p.updated_at}) is older than local profile (${existing.updated_at}).`,
        local_summary: { role: existing.role, clearance_tier: existing.clearance_tier, updated_at: existing.updated_at },
        remote_summary: { role: p.role, clearance_tier: p.clearance_tier, updated_at: p.updated_at },
        local_snapshot: { ...existing, password_hash: undefined },
        remote_snapshot: p,
      });
    } else if (remoteMs === localMs && (existing.role !== p.role || existing.clearance_tier !== p.clearance_tier)) {
      rejectedRemoteCounts.profiles++;
      recordConflict({
        entity_type: 'user',
        entity_id: existing.id,
        entity_label: existing.email,
        conflict_kind: 'divergent_branch_preserved',
        reason: 'Remote and local profiles share updated_at timestamp with conflicting role or clearance.',
        local_summary: { role: existing.role, clearance_tier: existing.clearance_tier, updated_at: existing.updated_at },
        remote_summary: { role: p.role, clearance_tier: p.clearance_tier, updated_at: p.updated_at },
        local_snapshot: { ...existing, password_hash: undefined },
        remote_snapshot: p,
      });
    } else if (remoteMs > localMs) {
      Object.assign(existing, p, {
        password_hash: existing.password_hash,
        permissions: mergedPerms,
      });
      mergedCounts.profiles++;
    }
  }

  // 2. Policies: preserve newer local policies and newer optional policy toggles omitted by SQL schema
  if (remote.policies) {
    const localPol = next.policies;
    const remotePol = remote.policies;
    const localPolMs = parseMs(localPol.updated_at);
    const remotePolMs = parseMs(remotePol.updated_at);
    const corePolicyKeys: Array<keyof PlatformPolicies> = [
      'allow_new_descendants',
      'allow_external_integrations',
      'allow_commercialization',
      'allow_protected_exports',
      'allow_cross_user_sharing',
      'allow_quantum_hardware_connectors',
      'require_owner_approval_for_re',
      'architecture_release_channel',
    ];
    const policyDiffers = corePolicyKeys.some((k) => localPol[k] !== remotePol[k]);

    if (remotePolMs < localPolMs && policyDiffers) {
      rejectedRemoteCounts.policies++;
      recordConflict({
        entity_type: 'policy',
        entity_id: 'global',
        entity_label: 'Platform Policies',
        conflict_kind: 'stale_remote_rejected',
        reason: `Remote policies (${remotePol.updated_at}) are older than local policies (${localPol.updated_at}).`,
        local_summary: { updated_at: localPol.updated_at, allow_new_descendants: localPol.allow_new_descendants },
        remote_summary: { updated_at: remotePol.updated_at, allow_new_descendants: remotePol.allow_new_descendants },
        local_snapshot: localPol,
        remote_snapshot: remotePol,
      });
    } else if (remotePolMs === localPolMs && policyDiffers) {
      rejectedRemoteCounts.policies++;
      recordConflict({
        entity_type: 'policy',
        entity_id: 'global',
        entity_label: 'Platform Policies',
        conflict_kind: 'divergent_branch_preserved',
        reason: 'Remote and local policies have identical timestamps with differing governance flags.',
        local_summary: { updated_at: localPol.updated_at, allow_new_descendants: localPol.allow_new_descendants },
        remote_summary: { updated_at: remotePol.updated_at, allow_new_descendants: remotePol.allow_new_descendants },
        local_snapshot: localPol,
        remote_snapshot: remotePol,
      });
    } else if (remotePolMs > localPolMs) {
      next.policies = {
        ...localPol,
        ...remotePol,
        allow_afekaye_collective_answer:
          typeof remotePol.allow_afekaye_collective_answer === 'boolean'
            ? remotePol.allow_afekaye_collective_answer
            : localPol.allow_afekaye_collective_answer,
        allow_will_assistant:
          typeof remotePol.allow_will_assistant === 'boolean'
            ? remotePol.allow_will_assistant
            : localPol.allow_will_assistant,
        allow_social_external_bridges:
          typeof remotePol.allow_social_external_bridges === 'boolean'
            ? remotePol.allow_social_external_bridges
            : localPol.allow_social_external_bridges,
        allow_sponsorship_intelligence:
          typeof remotePol.allow_sponsorship_intelligence === 'boolean'
            ? remotePol.allow_sponsorship_intelligence
            : localPol.allow_sponsorship_intelligence,
        allow_os_interoperability:
          typeof remotePol.allow_os_interoperability === 'boolean'
            ? remotePol.allow_os_interoperability
            : localPol.allow_os_interoperability,
      };
      next.hardware_profiles = next.hardware_profiles.map((hw) => ({
        ...hw,
        status: next.policies.allow_quantum_hardware_connectors
          ? 'authorized_ready'
          : 'policy_blocked',
      }));
      mergedCounts.policies++;
    }
  }

  // 3. Sectors: timestamp-guarded merge
  const sectorMap = new Map(next.sectors.map((s) => [s.id, s]));
  for (const r of remote.sectors || []) {
    const localS = sectorMap.get(r.id);
    if (!localS) {
      sectorMap.set(r.id, r);
      mergedCounts.sectors++;
      continue;
    }
    const localMs = parseMs(localS.updated_at);
    const remoteMs = parseMs(r.updated_at);
    const differs =
      localS.status !== r.status ||
      localS.access_policy !== r.access_policy ||
      localS.architecture_version !== r.architecture_version ||
      localS.name !== r.name ||
      localS.description !== r.description ||
      localS.governance_notes !== r.governance_notes;

    if (remoteMs < localMs && differs) {
      rejectedRemoteCounts.sectors++;
      recordConflict({
        entity_type: 'sector',
        entity_id: localS.id,
        entity_label: localS.code || localS.name,
        conflict_kind: 'stale_remote_rejected',
        reason: `Remote sector (${r.updated_at}) is older than local sector (${localS.updated_at}).`,
        local_summary: { status: localS.status, access_policy: localS.access_policy, updated_at: localS.updated_at },
        remote_summary: { status: r.status, access_policy: r.access_policy, updated_at: r.updated_at },
        local_snapshot: localS,
        remote_snapshot: r,
      });
    } else if (remoteMs === localMs && differs) {
      rejectedRemoteCounts.sectors++;
      recordConflict({
        entity_type: 'sector',
        entity_id: localS.id,
        entity_label: localS.code || localS.name,
        conflict_kind: 'divergent_branch_preserved',
        reason: 'Remote and local sector updates share timestamp with differing governance state.',
        local_summary: { status: localS.status, access_policy: localS.access_policy, updated_at: localS.updated_at },
        remote_summary: { status: r.status, access_policy: r.access_policy, updated_at: r.updated_at },
        local_snapshot: localS,
        remote_snapshot: r,
      });
    } else if (remoteMs > localMs) {
      sectorMap.set(r.id, {
        ...localS,
        ...r,
        allowed_user_ids: Array.isArray(r.allowed_user_ids) ? r.allowed_user_ids : localS.allowed_user_ids,
      });
      mergedCounts.sectors++;
    }
  }
  next.sectors = Array.from(sectorMap.values());

  // 4. Descendants: monotonic lineage, version_history subset check, and divergent branch preservation
  const descMap = new Map(next.descendants.map((d) => [d.id, d]));
  const historyKey = (v: { version: string; released_at: string }) => `${v.version}|${v.released_at}`;

  for (const r of remote.descendants || []) {
    const localD = descMap.get(r.id);
    if (!localD) {
      const normalizedRemote: DescendantApp = {
        ...r,
        ecosystem_face: r.ecosystem_face || 'positive',
        version_history:
          Array.isArray(r.version_history) && r.version_history.length > 0
            ? r.version_history
            : [
                {
                  version: r.version || '1.0.0',
                  changelog: 'Hydrated from remote snapshot.',
                  released_at: r.updated_at || r.created_at || new Date().toISOString(),
                  released_by: next.owner_email,
                },
              ],
        lineage_path:
          Array.isArray(r.lineage_path) && r.lineage_path.length > 0
            ? r.lineage_path
            : ['Recursive Earth (Gen 0)', 'Hydrated Remote', `${r.name} (Gen ${r.generation_number || 1})`],
      };
      descMap.set(r.id, normalizedRemote);
      mergedCounts.descendants++;
      continue;
    }

    const localMs = parseMs(localD.updated_at);
    const remoteMs = parseMs(r.updated_at);
    const localHist = Array.isArray(localD.version_history) ? localD.version_history : [];
    const remoteHist = Array.isArray(r.version_history) ? r.version_history : [];
    const localKeys = new Set(localHist.map(historyKey));
    const remoteKeys = new Set(remoteHist.map(historyKey));

    const remoteHasAllLocal = [...localKeys].every((k) => remoteKeys.has(k));
    const localHasAllRemote = [...remoteKeys].every((k) => localKeys.has(k));

    const sameCoreContent =
      localKeys.size === remoteKeys.size &&
      remoteHasAllLocal &&
      localD.version === r.version &&
      localD.generation_number === r.generation_number &&
      localMs === remoteMs &&
      localD.name === r.name &&
      localD.purpose === r.purpose &&
      localD.access_policy === r.access_policy &&
      localD.export_locked === r.export_locked;

    if (sameCoreContent) {
      continue;
    }

    if (
      (!remoteHasAllLocal && !localHasAllRemote) ||
      (remoteMs > localMs && !remoteHasAllLocal) ||
      (localMs > remoteMs && !localHasAllRemote)
    ) {
      rejectedRemoteCounts.descendants++;
      recordConflict({
        entity_type: 'descendant',
        entity_id: localD.id,
        entity_label: localD.name,
        conflict_kind: 'divergent_branch_preserved',
        reason: `Descendant "${localD.name}" has divergent local (v${localD.version}, ${localHist.length} versions) and remote (v${r.version}, ${remoteHist.length} versions) revision histories.`,
        local_summary: {
          version: localD.version,
          versions_count: localHist.length,
          generation_number: localD.generation_number,
          updated_at: localD.updated_at,
        },
        remote_summary: {
          version: r.version,
          versions_count: remoteHist.length,
          generation_number: r.generation_number,
          updated_at: r.updated_at,
        },
        local_snapshot: localD,
        remote_snapshot: r,
      });
      continue;
    }

    const isStaleRemote =
      r.generation_number < localD.generation_number ||
      remoteMs < localMs ||
      (remoteMs === localMs && localHist.length > remoteHist.length && localHasAllRemote);

    if (isStaleRemote) {
      rejectedRemoteCounts.descendants++;
      recordConflict({
        entity_type: 'descendant',
        entity_id: localD.id,
        entity_label: localD.name,
        conflict_kind: 'stale_remote_rejected',
        reason: `Rejected stale remote snapshot for "${localD.name}" (remote v${r.version} @ ${r.updated_at} vs local v${localD.version} @ ${localD.updated_at}).`,
        local_summary: {
          version: localD.version,
          versions_count: localHist.length,
          generation_number: localD.generation_number,
          updated_at: localD.updated_at,
        },
        remote_summary: {
          version: r.version,
          versions_count: remoteHist.length,
          generation_number: r.generation_number,
          updated_at: r.updated_at,
        },
        local_snapshot: localD,
        remote_snapshot: r,
      });
      continue;
    }

    if (remoteMs === localMs && remoteHasAllLocal && localHasAllRemote) {
      rejectedRemoteCounts.descendants++;
      recordConflict({
        entity_type: 'descendant',
        entity_id: localD.id,
        entity_label: localD.name,
        conflict_kind: 'divergent_branch_preserved',
        reason: `Descendant "${localD.name}" shares updated_at (${localD.updated_at}) with differing remote metadata/policy.`,
        local_summary: { version: localD.version, access_policy: localD.access_policy, updated_at: localD.updated_at },
        remote_summary: { version: r.version, access_policy: r.access_policy, updated_at: r.updated_at },
        local_snapshot: localD,
        remote_snapshot: r,
      });
      continue;
    }

    // Strictly newer fast-forward remote revision: preserve local ecosystem_face if remote omitted it
    descMap.set(r.id, {
      ...r,
      ecosystem_face: r.ecosystem_face || localD.ecosystem_face || 'positive',
    });
    mergedCounts.descendants++;
  }
  next.descendants = Array.from(descMap.values());
  if (mergedCounts.descendants > 0) {
    next.sync_revisions.descendants = (next.sync_revisions.descendants || 1) + 1;
  }

  // 5. Append-only historical collections: add missing remote records without clobbering existing local metadata
  const mergeAppendOnly = <T extends { id: string }>(localArr: T[], remoteArr: T[], key: string): T[] => {
    const map = new Map(localArr.map((item) => [item.id, item]));
    for (const r of remoteArr || []) {
      if (!map.has(r.id)) {
        map.set(r.id, r);
        mergedCounts[key] = (mergedCounts[key] || 0) + 1;
      }
    }
    return Array.from(map.values());
  };

  next.reverse_engineering_cases = mergeAppendOnly(
    next.reverse_engineering_cases,
    remote.reCases || [],
    'reverse_engineering_cases'
  );
  next.quantum_experiments = mergeAppendOnly(
    next.quantum_experiments,
    remote.quantumExperiments || [],
    'quantum_experiments'
  );
  next.afekaye_sessions = mergeAppendOnly(
    next.afekaye_sessions,
    remote.afekayeSessions || [],
    'afekaye_sessions'
  );
  next.audit_logs = mergeAppendOnly(next.audit_logs, remote.auditLogs || [], 'audit_logs').sort(
    (a, b) => (a.created_at < b.created_at ? 1 : -1)
  );

  return {
    nextState: next,
    mergedCounts,
    rejectedRemoteCounts,
    conflicts: conflictsThisPass,
  };
}

export interface NativeStorePersistenceDependencies {
  storeDirectory: NativeReceiptDirectoryCapability;
  backupDirectory: NativeReceiptDirectoryCapability;
  quarantineDirectory: NativeReceiptDirectoryCapability;
  auditArchiveDirectory?: NativeReceiptDirectoryCapability;
  displacedCheckpointDirectory?: NativeReceiptDirectoryCapability;
  onTransactionPhase?: (phase: import('./nativeStoreTransactionCoordinator.ts').NativeStoreTransactionPhase, index?: number) => void;
  importStagingDirectory?: NativeReceiptDirectoryCapability;
  beforeCapabilityClose?: (name: 'quarantine' | 'backup' | 'displaced' | 'staging' | 'store') => void;
}

export interface NativeStorePersistencePaths {
  storeDirectoryPath: string;
  backupDirectoryPath: string;
  quarantineDirectoryPath: string;
  auditArchiveDirectoryPath?: string;
  displacedCheckpointDirectoryPath?: string;
  importStagingDirectoryPath?: string;
}

export type NativeStorePersistenceFactory = (
  paths: NativeStorePersistencePaths,
) => NativeStorePersistenceDependencies;

function createNativeStorePersistenceDependencies(
  paths: NativeStorePersistencePaths,
): NativeStorePersistenceDependencies {
  const addon = loadNativeReceiptDescriptorAddon();
  const storeDirectory = openNativeReceiptStoreDirectory(addon, paths.storeDirectoryPath);
  let backupDirectory: NativeReceiptDirectoryCapability | null = null;
  let quarantineDirectory: NativeReceiptDirectoryCapability | null = null;
  let auditArchiveDirectory: NativeReceiptDirectoryCapability | null = null;
  let displacedCheckpointDirectory: NativeReceiptDirectoryCapability | null = null;
  let importStagingDirectory: NativeReceiptDirectoryCapability | null = null;
  try {
    backupDirectory = openNativePrivateDirectory(storeDirectory, paths.storeDirectoryPath, paths.backupDirectoryPath);
    quarantineDirectory = openNativePrivateDirectory(storeDirectory, paths.storeDirectoryPath, paths.quarantineDirectoryPath);
    auditArchiveDirectory = paths.auditArchiveDirectoryPath
      ? openNativePrivateDirectory(storeDirectory, paths.storeDirectoryPath, paths.auditArchiveDirectoryPath)
      : null;
    displacedCheckpointDirectory = paths.displacedCheckpointDirectoryPath
      ? openNativePrivateDirectory(storeDirectory, paths.storeDirectoryPath, paths.displacedCheckpointDirectoryPath)
      : null;
    importStagingDirectory = paths.importStagingDirectoryPath
      ? openNativePrivateDirectory(storeDirectory, paths.storeDirectoryPath, paths.importStagingDirectoryPath)
      : null;
    return {
      storeDirectory,
      backupDirectory,
      quarantineDirectory,
      auditArchiveDirectory: auditArchiveDirectory ?? undefined,
      displacedCheckpointDirectory: displacedCheckpointDirectory ?? undefined,
      importStagingDirectory: importStagingDirectory ?? undefined,
    };
  } catch (error) {
    const closeErrors: unknown[] = [];
    for (const directory of [importStagingDirectory, displacedCheckpointDirectory, auditArchiveDirectory, quarantineDirectory, backupDirectory, storeDirectory]) {
      if (!directory) continue;
      try { directory.close(); } catch (closeError) { closeErrors.push(closeError); }
    }
    if (closeErrors.length) throw new AggregateError([error, ...closeErrors], 'Native persistence dependency construction and cleanup failed.');
    throw error;
  }
}

export class RecursiveEarthStore {
  private state: RecursiveEarthState;
  private channelRequestTimestamps = new Map<string, number[]>();
  private descendantSeals = new Map<string, SignedDescendantSeal>();
  public readonly anomalyMonitor = new SecurityAnomalyMonitor();
  private readonly dataFile: string;
  private readonly lastGoodFile: string;
  private readonly localBackupDir: string;
  private readonly quarantineDir: string;
  private readonly importStagingDir: string;
  private readonly auditArchiveDir: string;
  private readonly displacedCheckpointDir: string;
  /** Retained descriptor root used for all production primary/.last-good commits. */
  private readonly nativeStoreDirectory: NativeReceiptDirectoryCapability | null;
  private readonly nativeStoreTransactions: NativeStoreTransactionCoordinator | null;
  private readonly nativeBackupTransactions: NativeStoreTransactionCoordinator | null;
  private readonly nativeAuditTransactions: NativeStoreTransactionCoordinator | null;
  private readonly nativeDisplacedCheckpointTransactions: NativeStoreTransactionCoordinator | null;
  private nativeDisplacedCheckpointDirectory: NativeReceiptDirectoryCapability | null = null;
  private nativeAuditDirectory: NativeReceiptDirectoryCapability | null = null;
  private nativeBackupDirectory: NativeReceiptDirectoryCapability | null = null;
  private nativeQuarantineDirectory: NativeReceiptDirectoryCapability | null = null;
  private nativeImportStagingDirectory: NativeReceiptDirectoryCapability | null = null;
  private lastPersistAt: string | null = null;
  private lastPersistError: string | null = null;
  private lastRecordAuditPersisted = true;
  private lastAuditArchivedAt: string | null = null;
  private lastAuditArchiveError: string | null = null;
  private persistenceBlockedOnCorruption = false;
  private lifecycleClosed = false;
  private readonly closedNativeCapabilities = new Set<NativeReceiptDirectoryCapability>();
  private readonly beforeNativeCapabilityClose?: NativeStorePersistenceDependencies['beforeCapabilityClose'];
  private lastRecoveryEvent: BackupSystemStatus['last_recovery_event'] = null;
  private lastEncryptedExportAt: string | null = null;
  private lastEncryptedRestoreAt: string | null = null;
  private importPreviewInFlight = false;
  private stagedEncryptedImports = new Map<
    string,
    {
      stageId: string;
      backupId: string;
      stagedDir: string;
      stagedFilePath: string;
      stageName?: string;
      stageEntry?: NativeReceiptEntryMetadata;
      payloadSha256: string;
      expiresAtMs: number;
      preview: StagedImportPreview;
      preserveForRecovery?: boolean;
    }
  >();

  constructor(options?: { dataFile?: string; backupRoot?: string; nativePersistenceFactory?: NativeStorePersistenceFactory }) {
    this.dataFile = path.resolve(options?.dataFile || DATA_FILE);
    this.lastGoodFile = `${this.dataFile}.last-good`;
    const backupRoot = path.resolve(options?.backupRoot || DEFAULT_BACKUP_ROOT);
    this.localBackupDir = path.join(backupRoot, 'local');
    this.quarantineDir = path.join(backupRoot, 'quarantine');
    this.importStagingDir = path.join(backupRoot, 'staging');
    this.auditArchiveDir = path.join(backupRoot, 'audit-archive');
    this.displacedCheckpointDir = path.join(backupRoot, 'displaced-checkpoints');
    if (options?.nativePersistenceFactory && process.env.NODE_ENV === 'production') {
      throw new Error('Custom native persistence factories are test-only and cannot replace production native capability loading.');
    }
    const nativePersistenceRequired =
      Boolean(options?.nativePersistenceFactory) ||
      process.env.NODE_ENV === 'production' || Boolean(process.env.RE_NATIVE_DIRFD_ADDON?.trim());
    const nativeDependencies = nativePersistenceRequired
      ? (options?.nativePersistenceFactory || createNativeStorePersistenceDependencies)({
          storeDirectoryPath: path.dirname(this.dataFile),
          backupDirectoryPath: this.localBackupDir,
          quarantineDirectoryPath: this.quarantineDir,
          auditArchiveDirectoryPath: this.auditArchiveDir,
          displacedCheckpointDirectoryPath: this.displacedCheckpointDir,
          importStagingDirectoryPath: this.importStagingDir,
        })
      : null;
    this.nativeStoreDirectory = nativeDependencies?.storeDirectory ?? null;
    this.nativeBackupDirectory = nativeDependencies?.backupDirectory ?? null;
    this.nativeQuarantineDirectory = nativeDependencies?.quarantineDirectory ?? null;
    this.nativeAuditDirectory = nativeDependencies?.auditArchiveDirectory ?? null;
    this.nativeDisplacedCheckpointDirectory = nativeDependencies?.displacedCheckpointDirectory ?? null;
    this.nativeImportStagingDirectory = nativeDependencies?.importStagingDirectory ?? null;
    this.beforeNativeCapabilityClose = nativeDependencies?.beforeCapabilityClose;
    this.nativeStoreTransactions = this.nativeStoreDirectory
      ? new NativeStoreTransactionCoordinator(this.nativeStoreDirectory, nativeDependencies?.onTransactionPhase)
      : null;
    this.nativeBackupTransactions = this.nativeBackupDirectory
      ? new NativeStoreTransactionCoordinator(this.nativeBackupDirectory, undefined, this.nativeStoreDirectory ?? undefined)
      : null;
    this.nativeAuditTransactions = this.nativeAuditDirectory
      ? new NativeStoreTransactionCoordinator(this.nativeAuditDirectory, undefined, this.nativeStoreDirectory ?? undefined)
      : null;
    this.nativeDisplacedCheckpointTransactions = this.nativeDisplacedCheckpointDirectory
      ? new NativeStoreTransactionCoordinator(this.nativeDisplacedCheckpointDirectory, undefined, this.nativeStoreDirectory ?? undefined)
      : null;
    try {
      // Recover state, backup pairs, audit archive index/chunk pairs and displaced archive/manifest pairs before any reader selects a recovery point.
      this.nativeStoreTransactions?.recover();
      this.nativeBackupTransactions?.recover();
      this.nativeAuditTransactions?.recover();
      this.nativeDisplacedCheckpointTransactions?.recover();
      this.state = this.loadFromDisk();
      if (this.nativeImportStagingDirectory) this.recoverNativeImportStagesAtStartup();
    } catch (startupError) {
      const closeErrors: unknown[] = [];
      for (const directory of [this.nativeImportStagingDirectory, this.nativeDisplacedCheckpointDirectory, this.nativeAuditDirectory, this.nativeQuarantineDirectory, this.nativeBackupDirectory, this.nativeStoreDirectory]) {
        if (!directory) continue;
        try { directory.close(); } catch (closeError) { closeErrors.push(closeError); }
      }
      if (closeErrors.length) {
        throw new AggregateError(
          [startupError, ...closeErrors],
          'Startup failed and one or more retained native persistence descriptors could not be closed safely.',
        );
      }
      throw startupError;
    }
    for (const d of this.state.descendants) {
      this.descendantSeals.set(d.id, signDescendantManifest(d));
    }
  }

  /**
   * Execute a read-only callback while all coordinator-managed persistence
   * domains are fenced by the retained primary store directory capability.
   * Writers must use coordinators configured with this same global directory.
   */
  public runWithConsistentReadSnapshot<T>(read: () => T): T {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (!this.nativeStoreTransactions) {
      throw new Error('Consistent persistence snapshots require the native shared writer registry.');
    }
    return this.nativeStoreTransactions.runWithConsistentReadSnapshot(read);
  }

  /**
   * Read the canonical innovation-engine journal from the retained store root.
   * This is deliberately descriptor-relative and shares the same coordinator
   * instance and writer lock as primary/.last-good state commits.
   */
  public readCanonicalJournalBytes(): Buffer | null {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical innovation journal requires the native shared store transaction coordinator.');
    }
    const snapshot = this.readNativeStoreFile(CANONICAL_INNOVATION_JOURNAL_FILE, MAX_CANONICAL_JOURNAL_BYTES);
    return snapshot.existed ? Buffer.from(snapshot.bytes!) : null;
  }

  /**
   * Compare-and-swap publication for the canonical innovation-engine journal.
   * No alternate path-based writer is permitted. Unknown post-intent outcomes
   * poison this store instance and require close plus fresh-process recovery.
   */
  public commitCanonicalJournalBytes(bytes: Buffer, expectedCurrentSha256: string | null): void {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (this.persistenceBlockedOnCorruption) {
      throw new Error('Store persistence is blocked pending fresh-process reconciliation.');
    }
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical innovation journal requires the native shared store transaction coordinator.');
    }
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CANONICAL_JOURNAL_BYTES ||
        (expectedCurrentSha256 !== null && !/^[a-f0-9]{64}$/.test(expectedCurrentSha256))) {
      throw new Error('Canonical innovation journal commit arguments are invalid.');
    }
    try {
      this.nativeStoreTransactions.commit([{
        name: CANONICAL_INNOVATION_JOURNAL_FILE,
        bytes: Buffer.from(bytes),
        expectedCurrentSha256,
      }]);
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'CONFLICT') {
        this.persistenceBlockedOnCorruption = true;
        this.lastPersistError = `Canonical innovation journal commit is uncertain: ${error instanceof Error ? error.message : String(error)}`;
      }
      throw error;
    }
  }

  /**
   * Read canonical quorum lease history from the existing retained store root.
   * It deliberately shares the one native store descriptor and coordinator
   * instance used by RecursiveEarthStore primary/.last-good and journal commits.
   */
  public readCanonicalLeaseHistoryBytes(): Buffer | null {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical lease history requires the native shared store transaction coordinator.');
    }
    const snapshot = this.readNativeStoreFile(CANONICAL_LEASE_HISTORY_FILE, MAX_CANONICAL_LEASE_HISTORY_BYTES);
    return snapshot.existed ? Buffer.from(snapshot.bytes!) : null;
  }

  /**
   * Compare-and-swap publication under the exact same coordinator instance as
   * canonical journal and primary/.last-good. No pathname fallback or second
   * coordinator is permitted. Unknown outcomes poison this store for fresh-process
   * recovery, matching the canonical journal durability boundary.
   */
  public commitCanonicalLeaseHistoryBytes(bytes: Buffer, expectedCurrentSha256: string | null): void {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (this.persistenceBlockedOnCorruption) {
      throw new Error('Store persistence is blocked pending fresh-process reconciliation.');
    }
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical lease history requires the native shared store transaction coordinator.');
    }
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CANONICAL_LEASE_HISTORY_BYTES ||
        (expectedCurrentSha256 !== null && !/^[a-f0-9]{64}$/.test(expectedCurrentSha256))) {
      throw new Error('Canonical lease history commit arguments are invalid.');
    }
    try {
      this.nativeStoreTransactions.commit([{
        name: CANONICAL_LEASE_HISTORY_FILE,
        bytes: Buffer.from(bytes),
        expectedCurrentSha256,
      }]);
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'CONFLICT') {
        this.persistenceBlockedOnCorruption = true;
        this.lastPersistError = `Canonical lease history commit is uncertain: ${error instanceof Error ? error.message : String(error)}`;
      }
      throw error;
    }
  }

  /**
   * Read the inert canonical emergency-stop outbox using the existing retained
   * store descriptor. No pathname fallback or separate coordinator is allowed.
   */
  public readCanonicalEmergencyStopOutboxBytes(): Buffer | null {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical emergency-stop outbox requires the native shared store transaction coordinator.');
    }
    const snapshot = this.readNativeStoreFile(CANONICAL_EMERGENCY_STOP_OUTBOX_FILE, MAX_EMERGENCY_STOP_OUTBOX_BYTES);
    return snapshot.existed ? Buffer.from(snapshot.bytes!) : null;
  }

  /**
   * Compare-and-swap publication shares the exact NativeStoreTransactionCoordinator
   * instance used by primary/.last-good, the canonical journal and lease history.
   * An uncertain post-intent result poisons this store pending fresh-process recovery.
   */
  public commitCanonicalEmergencyStopOutboxBytes(bytes: Buffer, expectedCurrentSha256: string | null): void {
    if (this.lifecycleClosed) throw new Error('RecursiveEarthStore is closed.');
    if (this.persistenceBlockedOnCorruption) {
      throw new Error('Store persistence is blocked pending fresh-process reconciliation.');
    }
    if (!this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('Canonical emergency-stop outbox requires the native shared store transaction coordinator.');
    }
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_EMERGENCY_STOP_OUTBOX_BYTES ||
        (expectedCurrentSha256 !== null && !/^[a-f0-9]{64}$/.test(expectedCurrentSha256))) {
      throw new Error('Canonical emergency-stop outbox commit arguments are invalid.');
    }
    try {
      this.nativeStoreTransactions.commit([{
        name: CANONICAL_EMERGENCY_STOP_OUTBOX_FILE,
        bytes: Buffer.from(bytes),
        expectedCurrentSha256,
      }]);
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'CONFLICT') {
        this.persistenceBlockedOnCorruption = true;
        this.lastPersistError = `Canonical emergency-stop outbox commit is uncertain: ${error instanceof Error ? error.message : String(error)}`;
      }
      throw error;
    }
  }

  /**
   * Close retained native capabilities after the HTTP server has drained.
   * Closing the store directory is also the final kernel-lock release fence
   * for a transaction whose durable outcome is uncertain.
   */
  public close(): void {
    // Fail closed immediately, but retain per-capability completion so a
    // transient close failure can be retried without double-closing handles
    // that were already released successfully.
    this.lifecycleClosed = true;
    const errors: unknown[] = [];
    const capabilities = [
      ['quarantine', this.nativeQuarantineDirectory],
      ['backup', this.nativeBackupDirectory],
      ['audit', this.nativeAuditDirectory],
      ['displaced', this.nativeDisplacedCheckpointDirectory],
      ['staging', this.nativeImportStagingDirectory],
      ['store', this.nativeStoreDirectory],
    ] as const;
    for (const [name, directory] of capabilities) {
      if (!directory || this.closedNativeCapabilities.has(directory)) continue;
      try {
        if (name !== 'audit') this.beforeNativeCapabilityClose?.(name);
        directory.close();
        this.closedNativeCapabilities.add(directory);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'RecursiveEarthStore close is incomplete; retry close to release remaining native capabilities.');
  }

  public isClosed(): boolean {
    return this.lifecycleClosed;
  }

  private enforceAuditRetentionWithArchival(targetState: RecursiveEarthState): {
    archivedOk: boolean;
    newArchivedCount: number;
    error?: string;
  } {
    const RETENTION_CEILING = 500;
    if (!Array.isArray(targetState.audit_logs)) {
      targetState.audit_logs = [];
      return { archivedOk: true, newArchivedCount: 0 };
    }
    if (targetState.audit_logs.length <= RETENTION_CEILING) {
      return { archivedOk: true, newArchivedCount: 0 };
    }
    const kept = targetState.audit_logs.slice(0, RETENTION_CEILING);
    const overflow = targetState.audit_logs.slice(RETENTION_CEILING);
    const res = archiveOverflowAuditEntries(
      this.auditArchiveDir,
      overflow,
      this.nativeAuditDirectory ?? undefined,
      this.nativeAuditTransactions ?? undefined,
    );
    if (!res.ok) {
      this.lastAuditArchiveError =
        res.error || 'Audit archival failed; active audit_logs kept intact to avoid silent loss.';
      return { archivedOk: false, newArchivedCount: 0, error: this.lastAuditArchiveError };
    }
    targetState.audit_logs = kept;
    this.lastAuditArchivedAt = new Date().toISOString();
    this.lastAuditArchiveError = null;
    return { archivedOk: true, newArchivedCount: res.newArchivedCount };
  }

  private restoreStateAfterFailedPersistence(previousState: RecursiveEarthState): void {
    const failureAudit = this.state.audit_logs.find(
      (item) => item.event_type === 'PERSISTENCE_WRITE_FAILED'
    );
    this.state = previousState;
    if (failureAudit && !this.state.audit_logs.some((item) => item.id === failureAudit.id)) {
      this.state.audit_logs.unshift(failureAudit);
      this.enforceAuditRetentionWithArchival(this.state);
    }
  }

  private pushAuditNoPersist(
    targetState: RecursiveEarthState,
    entry: Omit<AuditLogEntry, 'id' | 'created_at'>
  ): AuditLogEntry {
    const full: AuditLogEntry = {
      ...entry,
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    };
    if (!Array.isArray(targetState.audit_logs)) {
      targetState.audit_logs = [];
    }
    targetState.audit_logs.unshift(full);
    this.enforceAuditRetentionWithArchival(targetState);
    return full;
  }

  private createPreOperationBackup(
    trigger: BackupTriggerKind,
    actorEmail: string,
    actionDescription: string
  ): BackupManifest | null {
    try {
      const manifest = createBackupBundle({
        state: this.state,
        trigger,
        actorEmail,
        backupDir: this.localBackupDir,
        nativeDirectory: this.nativeBackupDirectory ?? undefined,
        nativeTransactions: this.nativeBackupTransactions ?? undefined,
        reason: `Automatic pre-operation safety backup before ${actionDescription}.`,
        preOperationAction: actionDescription,
      });
      const auditResult = this.recordAuditDurably({
        actor_id: null,
        actor_email: actorEmail,
        event_type: 'BACKUP_PRE_OP_CREATED',
        severity: 'info',
        resource_type: 'backup',
        resource_id: manifest.id,
        outcome: 'allowed',
        details: `Created pre-operation backup ${manifest.id} before ${actionDescription} (${manifest.compressed_bytes}B gzip).`,
      });
      if (!auditResult.persisted) {
        // The backup artifact alone is not enough to authorize a protected
        // mutation: its creation record must also be committed locally.
        return null;
      }
      return manifest;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown backup creation error';
      this.recordAuditDurably({
        actor_id: null,
        actor_email: actorEmail,
        event_type: 'BACKUP_CREATE_FAILED',
        severity: 'critical',
        resource_type: 'backup',
        resource_id: trigger,
        outcome: 'denied',
        details: `Failed to create pre-operation backup before ${actionDescription}: ${msg}`,
      });
      return null;
    }
  }

  private loadFromDisk(): RecursiveEarthState {
    // Production reads use the retained directory descriptor. Resolve the file once
    // through that capability so a pathname swap cannot redirect startup state.
    const primarySnapshot = this.nativeStoreDirectory
      ? this.readNativeStoreFile(path.basename(this.dataFile))
      : null;
    if (primarySnapshot ? primarySnapshot.existed : fs.existsSync(this.dataFile)) {
      let parseFailureReason: string | null = null;
      let raw = '';
      let parsedCandidate: unknown = null;

      try {
        raw = primarySnapshot
          ? primarySnapshot.bytes!.toString('utf-8')
          : fs.readFileSync(this.dataFile, 'utf-8');
        if (!raw.trim()) {
          parseFailureReason = 'Primary state file is empty.';
        } else {
          parsedCandidate = JSON.parse(raw);
          if (!isValidLoadedState(parsedCandidate)) {
            const struct = hasValidBackupStructure(parsedCandidate);
            parseFailureReason = struct.errors.join(' | ') || 'Primary state file failed structural validation.';
          }
        }
      } catch (err) {
        parseFailureReason = err instanceof Error ? err.message : 'Failed to read or parse primary state file.';
      }

      if (!parseFailureReason && isValidLoadedState(parsedCandidate)) {
        const parsed = parsedCandidate;
        const preMigrationSnapshot = JSON.parse(raw) as RecursiveEarthState;
        const now = new Date().toISOString();
        let dirty = false;

        // Auto-repair corrupted owner_email without losing existing user data or history
        const validOwnerEmail = resolveValidOwnerEmail(parsed.owner_email);
          if (!parsed.owner_email || !VALID_EMAIL_REGEX.test(parsed.owner_email)) {
            parsed.owner_email = validOwnerEmail;
            dirty = true;
          }
          const ownerUser = parsed.users.find((u) => u.role === 'owner');
          if (ownerUser) {
            if (!VALID_EMAIL_REGEX.test(ownerUser.email) || ownerUser.email !== parsed.owner_email) {
              ownerUser.email = parsed.owner_email;
              dirty = true;
            }
            if (!ownerUser.password_hash && parsed.owner_claimed) {
              parsed.owner_claimed = false;
              dirty = true;
            }
          }

          if (!Array.isArray(parsed.connection_channels)) {
            parsed.connection_channels = createDefaultConnectionChannels(now);
            dirty = true;
          }
          if (!parsed.desktop_preferences || typeof parsed.desktop_preferences !== 'object') {
            parsed.desktop_preferences = {};
            dirty = true;
          }
          if (!parsed.anti_re_policy || typeof parsed.anti_re_policy !== 'object') {
            parsed.anti_re_policy = createDefaultAntiRePolicy(now);
            dirty = true;
          }
          if (!Array.isArray(parsed.security_incidents)) {
            parsed.security_incidents = [];
            dirty = true;
          }
          if (!parsed.actor_isolations || typeof parsed.actor_isolations !== 'object') {
            parsed.actor_isolations = {};
            dirty = true;
          }
          if (!Array.isArray(parsed.ip_exceptions)) {
            parsed.ip_exceptions = [];
            dirty = true;
          }

          // Hydrate Dual-Ecosystem structures non-destructively
          if (!parsed.ecosystem_configs || !parsed.ecosystem_configs.positive || !parsed.ecosystem_configs.negative) {
            parsed.ecosystem_configs = createDefaultEcosystemConfigs(now);
            dirty = true;
          }
          if (!Array.isArray(parsed.sandbox_simulations)) {
            parsed.sandbox_simulations = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.balance_reports)) {
            parsed.balance_reports = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.ecosystem_checkpoints)) {
            parsed.ecosystem_checkpoints = [];
            dirty = true;
          }

          const negSectorId = '20000000-0000-4000-8000-000000000005';
          if (!parsed.sectors.some((s) => s.id === negSectorId || s.code === 'NEG-CORE')) {
            parsed.sectors.push({
              id: negSectorId,
              code: 'NEG-CORE',
              name: 'Negative Adversarial & Failure Lab',
              description:
                'First-class NEGATIVE ecosystem hub for fault injection, adversarial stress, deconstruction, and recovery validation.',
              status: 'active',
              access_policy: 'authorized_loves',
              architecture_version: '2.0.0',
              allowed_user_ids: [],
              governance_notes: 'All destructive probes execute strictly inside isolated sandboxes.',
              updated_at: now,
            });
            dirty = true;
          }

          const negDescId = '30000000-0000-4000-8000-000000000004';
          if (!parsed.descendants.some((d) => d.id === negDescId)) {
            parsed.descendants.push({
              id: negDescId,
              slug: 'vipershield-counter-sandbox',
              name: 'ViperShield Counter-Sandbox',
              purpose:
                'Autonomous NEGATIVE descendant simulating cascade faults, resource spikes, and clean rollback against target topologies.',
              owner_id: ownerUser?.id || '10000000-0000-4000-8000-000000000001',
              owner_name: ownerUser?.display_name || 'Original Owner',
              sector_id: negSectorId,
              ecosystem_face: 'negative',
              parent_descendant_id: null,
              lineage_path: ['Recursive Earth (Gen 0)', 'NEGATIVE Ecosystem', 'ViperShield Counter-Sandbox (Gen 1)'],
              generation_number: 1,
              version: '1.1.0',
              version_history: [
                {
                  version: '1.1.0',
                  changelog: 'Initialized first-class NEGATIVE ecosystem sandbox descendant.',
                  released_at: now,
                  released_by: validOwnerEmail,
                },
              ],
              access_policy: 'authorized_loves',
              permissions: {
                allow_fork: true,
                allow_export: false,
                allow_reverse_engineering: true,
                allow_commercialization: false,
                allow_external_share: false,
              },
              protected_resources: ['fault_injection_matrix.json', 'rollback_verifier.ts'],
              export_locked: true,
              blueprint_spec: {
                runtime: 'Ephemeral NEGATIVE Sandbox Container + State Verifier',
                modules: ['ChaosFaultDriver', 'IsolationBoundaryGuard', 'RecoveryVerifier'],
                security_invariants: [
                  'Zero mutation of POSITIVE production data',
                  'Strict BALANCE audit mirror enabled',
                ],
              },
              created_at: now,
              updated_at: now,
            });
            dirty = true;
          }

          const crossChannelId = '70000000-0000-4000-8000-000000000005';
          if (!parsed.connection_channels.some((c) => c.id === crossChannelId)) {
            parsed.connection_channels.push({
              id: crossChannelId,
              name: 'POSITIVE ↔ NEGATIVE Balance Evaluation Mirror',
              direction: 'positive_to_negative',
              boundary_type: 'internal_contained',
              source_kind: 'core_sector',
              source_id: '20000000-0000-4000-8000-000000000001',
              source_label: 'POSITIVE Core Governance',
              target_kind: 'core_sector',
              target_id: negSectorId,
              target_label: 'NEG-CORE Sandbox',
              data_scope: 'Read-only synthetic stress mirror (zero production writes)',
              can_read: true,
              can_write: false,
              allowed_actions: ['read_metadata'],
              persistence_mode: 'persistent',
              rate_limit_rpm: 30,
              daily_usage_quota: 500,
              usage_count: 0,
              status: 'owner_review_required',
              owner_approved: false,
              isolation_enforced: true,
              last_evaluated_at: now,
              notes: 'Cross-ecosystem telemetry bridge requires explicit Owner approval before activation.',
            });
            dirty = true;
          }

          // Hydrate Master Spec Extensions Non-Destructively (preserving all existing records)
          if (typeof parsed.policies.allow_afekaye_collective_answer !== 'boolean') {
            parsed.policies.allow_afekaye_collective_answer = false;
            dirty = true;
          }
          if (typeof parsed.policies.allow_will_assistant !== 'boolean') {
            parsed.policies.allow_will_assistant = true;
            dirty = true;
          }
          if (typeof parsed.policies.allow_social_external_bridges !== 'boolean') {
            parsed.policies.allow_social_external_bridges = false;
            dirty = true;
          }
          if (typeof parsed.policies.allow_sponsorship_intelligence !== 'boolean') {
            parsed.policies.allow_sponsorship_intelligence = true;
            dirty = true;
          }
          if (typeof parsed.policies.allow_os_interoperability !== 'boolean') {
            parsed.policies.allow_os_interoperability = true;
            dirty = true;
          }

          for (const u of parsed.users) {
            if (typeof u.permissions.can_use_will !== 'boolean') {
              u.permissions.can_use_will = u.role === 'owner' || u.role === 'steward';
              dirty = true;
            }
            if (typeof u.permissions.can_access_game_sector !== 'boolean') {
              u.permissions.can_access_game_sector = u.role !== 'restricted' && u.role !== 'suspended';
              dirty = true;
            }
            if (typeof u.permissions.can_manage_sponsorship !== 'boolean') {
              u.permissions.can_manage_sponsorship = u.role === 'owner';
              dirty = true;
            }
            if (typeof u.permissions.can_use_os_intelligence !== 'boolean') {
              u.permissions.can_use_os_intelligence = u.role === 'owner' || u.role === 'steward';
              dirty = true;
            }
            if (typeof u.permissions.can_access_recoin !== 'boolean') {
              u.permissions.can_access_recoin = u.role !== 'restricted' && u.role !== 'suspended';
              dirty = true;
            }
            if (typeof u.permissions.can_access_atomic_earth !== 'boolean') {
              u.permissions.can_access_atomic_earth = u.role !== 'restricted' && u.role !== 'suspended';
              dirty = true;
            }
          }

          const gameSectorId = '20000000-0000-4000-8000-000000000006';
          if (!parsed.sectors.some((s) => s.id === gameSectorId || s.code === 'GAME-SECTOR')) {
            parsed.sectors.push({
              id: gameSectorId,
              code: 'GAME-SECTOR',
              name: 'Interactive Game & Simulation Sector',
              description:
                'Contained Recursive Earth sector for interactive simulations, provenance-tracked game modules, analytics, and Owner governance.',
              status: 'active',
              access_policy: 'authorized_loves',
              architecture_version: '1.0.0',
              allowed_user_ids: [],
              governance_notes: 'All game modules execute strictly inside Recursive Earth containment with zero external leakage.',
              updated_at: now,
            });
            dirty = true;
          }

          const recoinSectorId = '20000000-0000-4000-8000-000000000007';
          if (!parsed.sectors.some((s) => s.id === recoinSectorId || s.code === 'RECOIN-SECTOR')) {
            parsed.sectors.push({
              id: recoinSectorId,
              code: 'RECOIN-SECTOR',
              name: 'Universal RECOIN, LOVE & ULVEES Economy',
              description:
                'Universal RECOIN wallets, Login Coin issuance, 15-Year Generosity Programme, LOVE contribution valuation, ULVEES exchange, and Owner economic controls.',
              status: 'active',
              access_policy: 'authorized_loves',
              architecture_version: '1.0.0',
              allowed_user_ids: [],
              governance_notes: 'Internal economic units only; zero external market/redeemability claim without legal clearance.',
              updated_at: now,
            });
            dirty = true;
          }

          const atomicSectorId = '20000000-0000-4000-8000-000000000008';
          if (!parsed.sectors.some((s) => s.id === atomicSectorId || s.code === 'ATOMIC-EARTH')) {
            parsed.sectors.push({
              id: atomicSectorId,
              code: 'ATOMIC-EARTH',
              name: 'Atomic Earth, Scale Layer & Digital Twins',
              description:
                'Virtual Atomic Earth modeling, atomic-to-planetary scale bridging, machine CAD/BOM generation, and simulated Digital Twins.',
              status: 'active',
              access_policy: 'authorized_loves',
              architecture_version: '1.0.0',
              allowed_user_ids: [],
              governance_notes: 'Strictly simulation-only until Owner connects and authorizes verified physical lab/manufacturing hardware.',
              updated_at: now,
            });
            dirty = true;
          }

          if (!Array.isArray(parsed.game_modules) || parsed.game_modules.length === 0) {
            parsed.game_modules = createDefaultGameModules(
              now,
              ownerUser?.id || '10000000-0000-4000-8000-000000000001',
              ownerUser?.display_name || 'Original Owner'
            );
            dirty = true;
          }
          if (!Array.isArray(parsed.game_sessions)) {
            parsed.game_sessions = [];
            dirty = true;
          }
          if (!parsed.recoin_policy) {
            parsed.recoin_policy = createDefaultRecoinPolicy(now);
            dirty = true;
          } else {
            const defRp = createDefaultRecoinPolicy(now);
            if (typeof parsed.recoin_policy.login_coin_reward !== 'number') {
              parsed.recoin_policy.login_coin_reward = defRp.login_coin_reward;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.login_cooldown_minutes !== 'number') {
              parsed.recoin_policy.login_cooldown_minutes = defRp.login_cooldown_minutes;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.positive_reward_amount !== 'number') {
              parsed.recoin_policy.positive_reward_amount = defRp.positive_reward_amount;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.negative_challenge_reward !== 'number') {
              parsed.recoin_policy.negative_challenge_reward = defRp.negative_challenge_reward;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.balance_judgment_reward !== 'number') {
              parsed.recoin_policy.balance_judgment_reward = defRp.balance_judgment_reward;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.love_contribution_base_reward !== 'number') {
              parsed.recoin_policy.love_contribution_base_reward = defRp.love_contribution_base_reward;
              dirty = true;
            }
            if (typeof parsed.recoin_policy.generosity_years_total !== 'number') {
              parsed.recoin_policy.generosity_years_total = defRp.generosity_years_total;
              parsed.recoin_policy.generosity_program_start = defRp.generosity_program_start;
              parsed.recoin_policy.generosity_program_end = defRp.generosity_program_end;
              parsed.recoin_policy.generosity_allocation_per_user = defRp.generosity_allocation_per_user;
              parsed.recoin_policy.billing_enabled = false;
              parsed.recoin_policy.treasury_reserve_ratio_pct = defRp.treasury_reserve_ratio_pct;
              parsed.recoin_policy.launch_day_project_valuation_units = defRp.launch_day_project_valuation_units;
              parsed.recoin_policy.launch_day_valuation_basis = defRp.launch_day_valuation_basis;
              dirty = true;
            }
          }
          if (!Array.isArray(parsed.recoin_ledger)) {
            parsed.recoin_ledger = [];
            dirty = true;
          }
          const seededWallets = createDefaultWallets(
            now,
            parsed.users.map((u) => {
              const { password_hash: _ph, ...rest } = u;
              return rest;
            }),
            parsed.descendants,
            parsed.recoin_policy.generosity_allocation_per_user || 100000
          );
          if (!Array.isArray(parsed.recoin_wallets) || parsed.recoin_wallets.length === 0) {
            parsed.recoin_wallets = seededWallets;
            dirty = true;
          } else {
            const existingIds = new Set(parsed.recoin_wallets.map((w) => w.id));
            for (const sw of seededWallets) {
              if (!existingIds.has(sw.id)) {
                parsed.recoin_wallets.push(sw);
                dirty = true;
              }
            }
          }
          if (!Array.isArray(parsed.ucre_records) || parsed.ucre_records.length === 0) {
            parsed.ucre_records = buildSeedUcreRecords(now, parsed.descendants);
            dirty = true;
          }
          if (!Array.isArray(parsed.negative_challenges)) {
            parsed.negative_challenges = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.love_contributions)) {
            parsed.love_contributions = [];
            dirty = true;
          }
          const atomicSeed = createDefaultAtomicSeed(now, validOwnerEmail);
          if (!Array.isArray(parsed.value_registry) || parsed.value_registry.length === 0) {
            parsed.value_registry = atomicSeed.valueRegistry;
            dirty = true;
          }
          if (!Array.isArray(parsed.ulvees_exchanges)) {
            parsed.ulvees_exchanges = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.atomic_projects) || parsed.atomic_projects.length === 0) {
            parsed.atomic_projects = atomicSeed.projects;
            dirty = true;
          }
          if (!Array.isArray(parsed.digital_twins) || parsed.digital_twins.length === 0) {
            parsed.digital_twins = atomicSeed.twins;
            dirty = true;
          }
          if (!Array.isArray(parsed.reinvestments)) {
            parsed.reinvestments = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.owner_passkeys)) {
            parsed.owner_passkeys = [];
            dirty = true;
          }
          if (!parsed.login_award_timestamps) {
            parsed.login_award_timestamps = {};
            dirty = true;
          }
          if (!Array.isArray(parsed.awarded_login_session_ids)) {
            parsed.awarded_login_session_ids = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.will_sessions)) {
            parsed.will_sessions = [];
            dirty = true;
          }
          if (!Array.isArray(parsed.os_profiles) || parsed.os_profiles.length === 0) {
            parsed.os_profiles = createDefaultOsProfiles(now, validOwnerEmail);
            dirty = true;
          }
          if (!Array.isArray(parsed.social_communities) || parsed.social_communities.length === 0) {
            const defSocial = createDefaultSocialCommunities(
              now,
              ownerUser?.id || '10000000-0000-4000-8000-000000000001'
            );
            parsed.social_communities = defSocial.communities;
            if (!Array.isArray(parsed.social_messages)) {
              parsed.social_messages = defSocial.messages;
            }
            dirty = true;
          }
          if (!Array.isArray(parsed.social_messages)) {
            parsed.social_messages = [];
            dirty = true;
          }
          if (!parsed.launch_governance) {
            parsed.launch_governance = createDefaultLaunchGovernance();
            dirty = true;
          }
          if (!Array.isArray(parsed.sponsorship_records)) {
            parsed.sponsorship_records = createDefaultSponsorshipRecords(now, validOwnerEmail);
            dirty = true;
          }
          if (!parsed.sync_revisions) {
            parsed.sync_revisions = { descendants: 1 };
            dirty = true;
          }
          if (!Array.isArray(parsed.processed_tx_ids)) {
            parsed.processed_tx_ids = [];
            dirty = true;
          }
          if (!parsed.offline_tx_receipts || typeof parsed.offline_tx_receipts !== 'object' || Array.isArray(parsed.offline_tx_receipts)) {
            parsed.offline_tx_receipts = {};
            dirty = true;
          }
          // Legacy states begin with an empty additive outbox. A present but
          // malformed outbox is deliberately preserved for fail-closed validation.
          if (parsed.receipt_outbox === undefined) {
            parsed.receipt_outbox = {};
            dirty = true;
          }
          if (!parsed.creation_overrides) {
            parsed.creation_overrides = {};
            dirty = true;
          }

          // Surface newly reconciled sectors & Ecosystem shortcuts cleanly for existing user prefs
          if (parsed.desktop_preferences) {
            for (const prefs of Object.values(parsed.desktop_preferences)) {
              if (prefs && Array.isArray(prefs.desktop_shortcut_ids)) {
                for (const mustHave of [
                  'app:game_sector',
                  'app:recoin_economy',
                  'app:atomic_earth',
                  'app:social_hub',
                  'app:os_intelligence',
                ]) {
                  if (!prefs.desktop_shortcut_ids.includes(mustHave)) {
                    prefs.desktop_shortcut_ids.push(mustHave);
                    dirty = true;
                  }
                }
              }
            }
          }

        if (dirty) {
          try {
            const preMig = createBackupBundle({
              state: preMigrationSnapshot,
              trigger: 'pre_startup_migration',
              actorEmail: parsed.owner_email || resolveValidOwnerEmail(),
              backupDir: this.localBackupDir,
              nativeDirectory: this.nativeBackupDirectory ?? undefined,
        nativeTransactions: this.nativeBackupTransactions ?? undefined,
              reason: 'Automatic pre-operation safety backup before startup schema backfill.',
              preOperationAction: 'loadFromDisk:startup_backfill',
            });
            this.pushAuditNoPersist(parsed, {
              actor_id: null,
              actor_email: parsed.owner_email || resolveValidOwnerEmail(),
              event_type: 'BACKUP_PRE_OP_CREATED',
              severity: 'info',
              resource_type: 'backup',
              resource_id: preMig.id,
              outcome: 'allowed',
              details: `Created pre-migration backup ${preMig.id} before startup backfill.`,
            });
          } catch (err) {
            this.pushAuditNoPersist(parsed, {
              actor_id: null,
              actor_email: parsed.owner_email || resolveValidOwnerEmail(),
              event_type: 'BACKUP_CREATE_FAILED',
              severity: 'critical',
              resource_type: 'backup',
              resource_id: 'pre_startup_migration',
              outcome: 'denied',
              details: `Startup pre-migration backup failed: ${err instanceof Error ? err.message : 'unknown error'}`,
            });
            // Fail startup closed: do not persist a migrated candidate without
            // an independently verified pre-migration recovery point.
            throw new Error(
              `Startup migration blocked because mandatory pre-migration backup failed: ${err instanceof Error ? err.message : 'unknown error'}`,
              { cause: err }
            );
          }
          if (!this.persistToDisk(parsed)) {
            throw new Error(
              `Startup migration could not be committed to durable storage: ${this.lastPersistError || 'unknown persistence failure'}`
            );
          }
        } else if (!(this.nativeStoreDirectory
          ? this.readNativeStoreFile(path.basename(this.lastGoodFile)).existed
          : fs.existsSync(this.lastGoodFile))) {
          try {
            if (this.nativeStoreDirectory) {
              if (!this.nativeStoreTransactions) {
                throw new Error('Native store transaction coordinator is unavailable for startup .last-good promotion.');
              }
              // Startup recovery is a store-generation write too. Route it through
              // the same journal and directory lock as ordinary primary/.last-good
              // commits so a crash cannot leave an unjournaled shadow generation.
              this.nativeStoreTransactions.commit([{
                name: path.basename(this.lastGoodFile),
                bytes: Buffer.from(raw),
              }]);
            } else {
              atomicWriteFile(this.lastGoodFile, raw);
            }
            this.lastPersistAt = new Date().toISOString();
          } catch (err) {
            this.lastPersistError =
              err instanceof Error ? err.message : 'Unable to write shadow .last-good state file.';
          }
        }
        return parsed;
      }

      // Primary state file exists but is unreadable, truncated, or structurally corrupt.
      // Native mode quarantines the exact pinned inode and recovers only through
      // retained store/backup directory descriptors; no pathname fallback is permitted.
      // Non-native development mode retains the legacy quarantine/recovery path.
      // NEVER blindly overwrite disk with createInitialState().
      let quarantined: ReturnType<typeof quarantineCorruptFile> = null;
      try {
        quarantined = quarantineCorruptFile(
          this.dataFile,
          this.quarantineDir,
          parseFailureReason || 'Primary state file corruption detected during startup.',
          this.nativeStoreDirectory && this.nativeQuarantineDirectory
            ? { sourceDirectory: this.nativeStoreDirectory, quarantineDirectory: this.nativeQuarantineDirectory }
            : undefined,
        );
      } catch (qErr) {
        this.lastPersistError = `Corruption quarantine failed: ${qErr instanceof Error ? qErr.message : 'unknown error'}`;
        if (this.nativeStoreDirectory) {
          this.persistenceBlockedOnCorruption = true;
          throw new Error(
            'Descriptor-pinned corruption quarantine failed or has uncertain durability; startup recovery is blocked pending Owner inspection.',
            { cause: qErr },
          );
        }
      }

      const recovered = recoverStateFromBackups<RecursiveEarthState>({
        lastGoodFile: this.lastGoodFile,
        backupDir: this.localBackupDir,
        validateState: isValidLoadedState,
        nativeDirectory: this.nativeBackupDirectory ?? undefined,
        nativeStoreDirectory: this.nativeStoreDirectory ?? undefined,
        nativeBackupTransactions: this.nativeBackupTransactions ?? undefined,
      });

      if (recovered) {
        const recState = recovered.recoveredState;
        const recoveryNow = new Date().toISOString();
        const ownerEmail = recState.owner_email || resolveValidOwnerEmail();
        if (quarantined) {
          this.pushAuditNoPersist(recState, {
            actor_id: null,
            actor_email: ownerEmail,
            event_type: 'STATE_CORRUPTION_QUARANTINED',
            severity: 'critical',
            resource_type: 'persistence',
            resource_id: quarantined.filename,
            outcome: 'recorded',
            details: `Quarantined corrupt primary state file as ${quarantined.filename}: ${quarantined.reason}`,
          });
        }
        this.pushAuditNoPersist(recState, {
          actor_id: null,
          actor_email: ownerEmail,
          event_type: 'STATE_RECOVERED_FROM_BACKUP',
          severity: 'warning',
          resource_type: 'backup',
          resource_id: recovered.backupId || 'last-good',
          outcome: 'allowed',
          details: `Recovered local ecosystem state from ${recovered.source}${recovered.backupId ? ` (${recovered.backupId})` : ''}.`,
        });
        this.lastRecoveryEvent = {
          recovered_at: recoveryNow,
          source: recovered.source,
          backup_id: recovered.backupId,
          quarantined_file: quarantined?.filename ?? null,
          details: `Recovered from ${recovered.source}${recovered.backupId ? ` (${recovered.backupId})` : ''} after quarantining corrupt state file.`,
        };
        if (!this.persistToDisk(recState)) {
          throw new Error(
            `Startup recovery after corruption could not be committed to durable storage: ${this.lastPersistError || 'unknown persistence failure'}`
          );
        }
        return recState;
      }

      // No valid backup was available after corrupt state detection:
      // Block disk writes so fallback seed NEVER overwrites or replaces unrecovered data.
      this.persistenceBlockedOnCorruption = true;
      this.lastPersistError =
        'Primary state file was corrupt and no verified backup or .last-good copy succeeded recovery. Disk writes are blocked pending Owner inspection.';
      const emergencyFallback = createInitialState();
      this.pushAuditNoPersist(emergencyFallback, {
        actor_id: null,
        actor_email: emergencyFallback.owner_email,
        event_type: 'STATE_CORRUPTION_QUARANTINED',
        severity: 'critical',
        resource_type: 'persistence',
        resource_id: quarantined?.filename ?? path.basename(this.dataFile),
        outcome: 'denied',
        details: `Corrupt primary state quarantined (${quarantined?.filename ?? 'in-place'}) with no verified local backup available; automatic overwrite blocked.`,
      });
      return emergencyFallback;
    }

    // Primary state file is absent on disk: check shadow .last-good / backups first before seeding
    const recoveredMissing = recoverStateFromBackups<RecursiveEarthState>({
      lastGoodFile: this.lastGoodFile,
      backupDir: this.localBackupDir,
      validateState: isValidLoadedState,
      nativeDirectory: this.nativeBackupDirectory ?? undefined,
      nativeStoreDirectory: this.nativeStoreDirectory ?? undefined,
        nativeBackupTransactions: this.nativeBackupTransactions ?? undefined,
    });
    if (recoveredMissing) {
      const recState = recoveredMissing.recoveredState;
      const recoveryNow = new Date().toISOString();
      this.pushAuditNoPersist(recState, {
        actor_id: null,
        actor_email: recState.owner_email || resolveValidOwnerEmail(),
        event_type: 'STATE_RECOVERED_FROM_BACKUP',
        severity: 'warning',
        resource_type: 'backup',
        resource_id: recoveredMissing.backupId || 'last-good',
        outcome: 'allowed',
        details: `Primary state file was missing; restored from ${recoveredMissing.source}${recoveredMissing.backupId ? ` (${recoveredMissing.backupId})` : ''}.`,
      });
      this.lastRecoveryEvent = {
        recovered_at: recoveryNow,
        source: recoveredMissing.source,
        backup_id: recoveredMissing.backupId,
        quarantined_file: null,
        details: `Restored missing primary state from ${recoveredMissing.source}${recoveredMissing.backupId ? ` (${recoveredMissing.backupId})` : ''}.`,
      };
      if (!this.persistToDisk(recState)) {
        throw new Error(
          `Startup recovery could not be committed to durable storage: ${this.lastPersistError || 'unknown persistence failure'}`
        );
      }
      return recState;
    }

    const fresh = createInitialState();
    if (!this.persistToDisk(fresh)) {
      throw new Error(
        `Initial state could not be committed to durable storage: ${this.lastPersistError || 'unknown persistence failure'}`
      );
    }
    return fresh;
  }

  private readNativeStoreFile(name: string, maxBytes = 128 * 1024 * 1024): { existed: boolean; bytes?: Buffer } {
    if (!this.nativeStoreTransactions) throw new Error('Native store snapshot coordinator is unavailable.');
    return this.nativeStoreTransactions.runWithConsistentReadSnapshot(
      () => this.readNativeStoreFileLocked(name, maxBytes),
    );
  }

  private readNativeStoreFileLocked(name: string, maxBytes = 128 * 1024 * 1024): { existed: boolean; bytes?: Buffer } {
    const directory = this.nativeStoreDirectory!;
    let file: NativeReceiptFileCapability;
    try {
      file = directory.openRead(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { existed: false };
      throw error;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const chunk = file.read(Math.min(1024 * 1024, maxBytes + 1 - total));
        if (chunk.length === 0) break;
        total += chunk.length;
        if (total > maxBytes) {
          throw new Error(`Native store snapshot exceeds the configured ${maxBytes}-byte safety limit.`);
        }
        chunks.push(chunk);
      }
      // Confirm the opened inode's size and high-resolution timestamps still
      // match its open-time snapshot, rejecting concurrent in-place mutation.
      file.assertUnchanged();
      // Confirm the directory entry still names the inode that was opened.
      // This separately rejects rename/replacement races during the read.
      directory.assertEntryIdentity(name, file);
      return { existed: true, bytes: Buffer.concat(chunks, total) };
    } finally {
      file.close();
    }
  }

  private publishNativeStoreFile(name: string, bytes: Buffer): void {
    const directory = this.nativeStoreDirectory!;
    if (bytes.length > 128 * 1024 * 1024) {
      throw new Error('Native store write exceeds the 128 MiB safety limit.');
    }
    const stageName = `.${name}.${crypto.randomUUID()}.stage`;
    let file: NativeReceiptFileCapability | null = null;
    try {
      file = directory.createExclusive(stageName, 0o600);
      let offset = 0;
      while (offset < bytes.length) {
        const written = file.write(bytes.subarray(offset));
        if (!Number.isInteger(written) || written <= 0 || written > bytes.length - offset) {
          throw new Error('Native store write returned an invalid byte count.');
        }
        offset += written;
      }
      file.sync();
      file.close();
      file = null;
      directory.publish(stageName, name, false);
      directory.sync();
    } finally {
      if (file) {
        try { file.close(); } catch { /* preserve the primary transaction error */ }
      }
      try { directory.unlink(stageName); } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          // A failed staging cleanup is surfaced by the next inventory/recovery pass.
        }
      }
    }
  }

  private removeNativeStoreFile(name: string): void {
    try {
      this.nativeStoreDirectory!.unlink(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
    this.nativeStoreDirectory!.sync();
  }

  private restoreNativeStoreFile(name: string, snapshot: { existed: boolean; bytes?: Buffer }): void {
    if (snapshot.existed) this.publishNativeStoreFile(name, snapshot.bytes!);
    else this.removeNativeStoreFile(name);
  }

  private persistToDiskWithNative(
    targetState: RecursiveEarthState,
    options?: { skipLastGood?: boolean; allowRestoreCommit?: boolean },
  ): boolean {
    const primaryName = path.basename(this.dataFile);
    const lastGoodName = path.basename(this.lastGoodFile);
    try {
      if (!this.nativeStoreTransactions) {
        throw new Error('Native store transaction coordinator is unavailable.');
      }
      const serialized = Buffer.from(JSON.stringify(targetState, null, 2));
      const entries = [{ name: primaryName, bytes: serialized }];
      if (!options?.skipLastGood) entries.push({ name: lastGoodName, bytes: serialized });
      this.nativeStoreTransactions.commit(entries);
      this.lastPersistAt = new Date().toISOString();
      this.lastPersistError = null;
      return true;
    } catch (error) {
      // Any coordinator failure blocks further writes in this process. If intent
      // was durable, the retained directory lock fences writers until this store
      // instance is closed and startup recovery replays the journal.
      this.persistenceBlockedOnCorruption = true;
      const originalMessage = error instanceof Error ? error.message : 'Native durable transaction failed.';
      const message = `${originalMessage}; native store transaction is blocked pending fresh-process reconciliation.`;
      this.lastPersistError = message;
      if (this.state) {
        this.pushAuditNoPersist(this.state, {
          actor_id: null,
          actor_email: this.state.owner_email || 'system',
          event_type: 'PERSISTENCE_WRITE_FAILED',
          severity: 'critical',
          resource_type: 'persistence',
          resource_id: primaryName,
          outcome: 'denied',
          details: `Native durable store transaction failed: ${message}`,
        });
      }
      console.error('[RecursiveEarthStore] PERSISTENCE_WRITE_FAILED:', message);
      return false;
    }
  }

  private persistToDisk(
    targetState: RecursiveEarthState = this.state,
    options?: { skipLastGood?: boolean; allowRestoreCommit?: boolean }
  ): boolean {
    if (this.lifecycleClosed) {
      this.lastPersistError = 'RecursiveEarthStore is closed; persistence is unavailable.';
      return false;
    }
    if (this.persistenceBlockedOnCorruption && !options?.allowRestoreCommit) {
      this.lastPersistError =
        'Atomic persistence blocked to protect unrecovered quarantined state from being overwritten.';
      return false;
    }

    if (this.nativeStoreDirectory) {
      return this.persistToDiskWithNative(targetState, options);
    }

    type FileSnapshot = { existed: boolean; bytes?: Buffer };
    const captureFile = (filePath: string): FileSnapshot => {
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile()) {
          throw new Error(`Refusing persistence transaction: ${filePath} is not a regular file.`);
        }
        return { existed: true, bytes: fs.readFileSync(filePath) };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          return { existed: false };
        }
        throw err;
      }
    };
    const restoreFile = (filePath: string, snapshot: FileSnapshot): void => {
      if (snapshot.existed) {
        atomicWriteFile(filePath, snapshot.bytes!);
      } else if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        const dirFd = fs.openSync(path.dirname(filePath), 'r');
        try {
          fs.fsyncSync(dirFd);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EBADF', 'EISDIR'].includes(code || '')) {
            throw err;
          }
        } finally {
          fs.closeSync(dirFd);
        }
      }
    };

    let primarySnapshot: FileSnapshot | null = null;
    let lastGoodSnapshot: FileSnapshot | null = null;
    let primaryWriteAttempted = false;
    let lastGoodWriteAttempted = false;
    try {
      // Capture both recovery files before changing either one. Non-regular targets
      // are rejected up front rather than risking an incomplete rollback.
      primarySnapshot = captureFile(this.dataFile);
      if (!options?.skipLastGood) {
        lastGoodSnapshot = captureFile(this.lastGoodFile);
      }

      const serialized = JSON.stringify(targetState, null, 2);
      primaryWriteAttempted = true;
      atomicWriteFile(this.dataFile, serialized);
      if (!options?.skipLastGood) {
        lastGoodWriteAttempted = true;
        atomicWriteFile(this.lastGoodFile, serialized);
      }
      this.lastPersistAt = new Date().toISOString();
      this.lastPersistError = null;
      return true;
    } catch (err) {
      const originalMessage = err instanceof Error ? err.message : 'Atomic persistence write failed.';
      const rollbackErrors: string[] = [];
      if (primaryWriteAttempted && primarySnapshot) {
        try {
          restoreFile(this.dataFile, primarySnapshot);
        } catch (rollbackErr) {
          rollbackErrors.push(`primary: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
        }
      }
      if (lastGoodWriteAttempted && lastGoodSnapshot) {
        try {
          restoreFile(this.lastGoodFile, lastGoodSnapshot);
        } catch (rollbackErr) {
          rollbackErrors.push(`last-good: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
        }
      }
      if (rollbackErrors.length > 0) {
        this.persistenceBlockedOnCorruption = true;
      }

      const msg = rollbackErrors.length > 0
        ? `${originalMessage}; exact-file rollback failed (${rollbackErrors.join('; ')}). Persistence is now blocked pending recovery.`
        : `${originalMessage}; original persistence files were restored.`;
      this.lastPersistError = msg;
      if (this.state) {
        this.pushAuditNoPersist(this.state, {
          actor_id: null,
          actor_email: this.state.owner_email || 'system',
          event_type: 'PERSISTENCE_WRITE_FAILED',
          severity: 'critical',
          resource_type: 'persistence',
          resource_id: path.basename(this.dataFile),
          outcome: 'denied',
          details: `Atomic state persistence failed: ${msg}`,
        });
      }
      console.error('[RecursiveEarthStore] PERSISTENCE_WRITE_FAILED:', msg);
      return false;
    }
  }

  public isOwnerAuthConfigured(): {
    envPasscodeActive: boolean;
    ownerClaimed: boolean;
    ownerEmail: string;
    claimSecretConfigured: boolean;
  } {
    const envPasscodeActive = Boolean(process.env.RECURSIVE_EARTH_OWNER_PASSCODE?.trim());
    const claimSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET?.trim() || '';
    return {
      envPasscodeActive,
      ownerClaimed: this.state.owner_claimed,
      ownerEmail: this.state.owner_email,
      claimSecretConfigured: claimSecret.length >= 32,
    };
  }

  public claimOwnerPassword(
    email: string,
    password: string,
    suppliedClaimSecret?: string
  ): { ok: boolean; error?: string; user?: EcosystemUser } {
    const envPass = process.env.RECURSIVE_EARTH_OWNER_PASSCODE?.trim();
    if (envPass) {
      return {
        ok: false,
        error: 'Owner passcode is managed by environment secret and cannot be re-claimed.',
      };
    }
    if (this.state.owner_claimed) {
      return {
        ok: false,
        error: 'Original Owner credentials have already been claimed. Please sign in.',
      };
    }
    const configuredClaimSecret = process.env.RECURSIVE_EARTH_OWNER_CLAIM_SECRET?.trim() || '';
    if (configuredClaimSecret.length < 32) {
      return {
        ok: false,
        error: 'First-run Owner claim is disabled until RECURSIVE_EARTH_OWNER_CLAIM_SECRET is configured with at least 32 characters.',
      };
    }
    const suppliedSecret = typeof suppliedClaimSecret === 'string' ? suppliedClaimSecret : '';
    const expectedBytes = Buffer.from(configuredClaimSecret, 'utf8');
    const suppliedBytes = Buffer.from(suppliedSecret, 'utf8');
    if (
      suppliedBytes.length !== expectedBytes.length ||
      !crypto.timingSafeEqual(suppliedBytes, expectedBytes)
    ) {
      return { ok: false, error: 'Invalid first-run Owner claim authorization secret.' };
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail !== this.state.owner_email) {
      return {
        ok: false,
        error: `Only the verified Original Owner (${this.state.owner_email}) may claim Owner Authority.`,
      };
    }
    if (password.length < 8) {
      return { ok: false, error: 'Owner password must be at least 8 characters.' };
    }

    const owner = this.state.users.find((u) => u.role === 'owner');
    if (!owner) {
      return { ok: false, error: 'Owner profile record not found.' };
    }
    const preClaimBackup = this.createPreOperationBackup('pre_owner_claim', owner.email, 'claimOwnerPassword');
    if (!preClaimBackup) {
      return { ok: false, error: 'Owner claim aborted because the mandatory pre-operation backup failed.' };
    }
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    owner.password_hash = hashSecret(password);
    owner.updated_at = new Date().toISOString();
    this.state.owner_claimed = true;
    const claimAudit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OWNER_AUTHORITY_CLAIMED',
      severity: 'critical',
      resource_type: 'auth',
      resource_id: owner.id,
      outcome: 'allowed',
      details: 'Original Owner claimed first-run scrypt authentication credentials.',
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return {
        ok: false,
        error: this.lastPersistError || 'Owner claim was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(claimAudit);
    void syncProfileToSupabase(this.sanitizeUser(owner));
    return { ok: true, user: this.sanitizeUser(owner) };
  }

  public authenticateUser(email: string, password: string): {
    ok: boolean;
    user?: EcosystemUser;
    error?: string;
    persistenceFailed?: boolean;
  } {
    const normalizedEmail = email.trim().toLowerCase();
    const user = this.state.users.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!user) {
      const failureAudit = this.recordAuditDurably({
        actor_id: null,
        actor_email: normalizedEmail || 'unknown',
        event_type: 'AUTH_FAILED',
        severity: 'warning',
        resource_type: 'auth',
        resource_id: null,
        outcome: 'denied',
        details: 'Sign-in attempted for unknown ecosystem account.',
      });
      return {
        ok: false,
        persistenceFailed: !failureAudit.persisted,
        error: 'Invalid credentials.',
      };
    }

    if (user.role === 'suspended') {
      const failureAudit = this.recordAuditDurably({
        actor_id: user.id,
        actor_email: user.email,
        event_type: 'SUSPENDED_LOGIN_BLOCKED',
        severity: 'warning',
        resource_type: 'auth',
        resource_id: user.id,
        outcome: 'denied',
        details: 'Suspended account attempted sign-in.',
      });
      return {
        ok: false,
        persistenceFailed: !failureAudit.persisted,
        error: 'Account is suspended by Owner policy.',
      };
    }

    if (user.role === 'owner') {
      const envPass = process.env.RECURSIVE_EARTH_OWNER_PASSCODE?.trim();
      if (envPass) {
        const a = Buffer.from(password);
        const b = Buffer.from(envPass);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          const failureAudit = this.recordAuditDurably({
            actor_id: user.id,
            actor_email: user.email,
            event_type: 'OWNER_AUTH_FAILED',
            severity: 'critical',
            resource_type: 'auth',
            resource_id: user.id,
            outcome: 'denied',
            details: 'Invalid Owner passcode attempt.',
          });
          return {
            ok: false,
            persistenceFailed: !failureAudit.persisted,
            error: 'Invalid Owner credentials.',
          };
        }
        const auditResult = this.recordAuditDurably({
          actor_id: user.id,
          actor_email: user.email,
          event_type: 'OWNER_SIGNED_IN',
          severity: 'info',
          resource_type: 'auth',
          resource_id: user.id,
          outcome: 'allowed',
          details: 'Verified Original Owner authenticated via environment passcode.',
        });
        if (!auditResult.persisted) {
          return { ok: false, error: 'Authentication was blocked because its security audit could not be committed to durable storage.' };
        }
        return { ok: true, user: this.sanitizeUser(user) };
      }

      if (!user.password_hash) {
        return {
          ok: false,
          error:
            'Owner password has not been set yet. Switch to "Claim Owner Authority" to create your password.',
        };
      }
      if (!verifySecret(password, user.password_hash)) {
        const failureAudit = this.recordAuditDurably({
          actor_id: user.id,
          actor_email: user.email,
          event_type: 'OWNER_AUTH_FAILED',
          severity: 'critical',
          resource_type: 'auth',
          resource_id: user.id,
          outcome: 'denied',
          details: 'Invalid Owner password attempt.',
        });
        return {
          ok: false,
          persistenceFailed: !failureAudit.persisted,
          error: 'Invalid Owner credentials.',
        };
      }
      const auditResult = this.recordAuditDurably({
        actor_id: user.id,
        actor_email: user.email,
        event_type: 'OWNER_SIGNED_IN',
        severity: 'info',
        resource_type: 'auth',
        resource_id: user.id,
        outcome: 'allowed',
        details: 'Verified Original Owner authenticated.',
      });
      if (!auditResult.persisted) {
        return { ok: false, error: 'Authentication was blocked because its security audit could not be committed to durable storage.' };
      }
      return { ok: true, user: this.sanitizeUser(user) };
    }

    // Love / Steward authentication
    if (!user.password_hash || !verifySecret(password, user.password_hash)) {
      const failureAudit = this.recordAuditDurably({
        actor_id: user.id,
        actor_email: user.email,
        event_type: 'LOVE_AUTH_FAILED',
        severity: 'warning',
        resource_type: 'auth',
        resource_id: user.id,
        outcome: 'denied',
        details: 'Invalid password or credentials not provisioned by Owner.',
      });
      return {
        ok: false,
        persistenceFailed: !failureAudit.persisted,
        error: 'Invalid credentials or account password not yet provisioned by Owner.',
      };
    }

    const auditResult = this.recordAuditDurably({
      actor_id: user.id,
      actor_email: user.email,
      event_type: 'LOVE_SIGNED_IN',
      severity: 'info',
      resource_type: 'auth',
      resource_id: user.id,
      outcome: 'allowed',
      details: `Authorized user (${user.role}) authenticated.`,
    });
    if (!auditResult.persisted) {
      return { ok: false, error: 'Authentication was blocked because its security audit could not be committed to durable storage.' };
    }
    return { ok: true, user: this.sanitizeUser(user) };
  }

  public getUserById(id: string): EcosystemUser | null {
    const found = this.state.users.find((u) => u.id === id);
    return found ? this.sanitizeUser(found) : null;
  }

  public getUserByEmail(email: string): EcosystemUser | null {
    const normalized = email.trim().toLowerCase();
    const found = this.state.users.find((u) => u.email.toLowerCase() === normalized);
    return found ? this.sanitizeUser(found) : null;
  }

  public getOwnerId(): string {
    return this.state.users.find((u) => u.role === 'owner')?.id || '10000000-0000-4000-8000-000000000001';
  }

  public isSessionRevoked(sid: string): boolean {
    return this.state.revoked_session_ids.includes(sid);
  }

  public revokeSession(sid: string): boolean {
    if (!sid.trim()) return false;
    if (this.state.revoked_session_ids.includes(sid)) return true;

    const previousState = structuredClone(this.state);
    this.state.revoked_session_ids.push(sid);
    if (!this.persistToDisk()) {
      // Keep the failed-write diagnostic, but do not leave an uncommitted
      // revocation active in memory when the durable commit did not succeed.
      const failureAudit = this.state.audit_logs.find(
        (item) => item.event_type === 'PERSISTENCE_WRITE_FAILED'
      );
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((item) => item.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return false;
    }
    return true;
  }

  public sanitizeUser(u: StoredUser): EcosystemUser {
    const { password_hash: _ph, ...rest } = u;
    return rest;
  }

  public listUsersForOwner(): EcosystemUser[] {
    return this.state.users.map((u) => this.sanitizeUser(u));
  }

  public createLoveUser(params: {
    email: string;
    display_name: string;
    role: 'steward' | 'love' | 'restricted';
    clearance_tier: number;
    password: string;
    permissions: UserPermissions;
    actor: EcosystemUser;
  }): { ok: boolean; user?: EcosystemUser; error?: string; persistenceFailed?: boolean } {
    const normalized = params.email.trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) {
      return { ok: false, error: 'Valid email is required.' };
    }
    if (params.password.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters.' };
    }
    if (this.state.users.some((u) => u.email.toLowerCase() === normalized)) {
      return { ok: false, error: 'A user with this email already exists.' };
    }
    const preProvisionBackup = this.createPreOperationBackup(
      'pre_user_governance',
      params.actor.email,
      `createLoveUser(${normalized})`
    );
    if (!preProvisionBackup) {
      return {
        ok: false,
        persistenceFailed: true,
        error: 'User provisioning aborted because the mandatory pre-operation backup failed.',
      };
    }

    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    const now = new Date().toISOString();
    const newUser: StoredUser = {
      id: crypto.randomUUID(),
      email: normalized,
      display_name: params.display_name.trim() || normalized.split('@')[0],
      role: params.role,
      clearance_tier: Math.max(1, Math.min(9, params.clearance_tier)),
      permissions: params.permissions,
      password_hash: hashSecret(params.password),
      created_at: now,
      updated_at: now,
    };
    this.state.users.push(newUser);
    this.ensureWallet(
      `wallet-user-${newUser.id}`,
      'user',
      newUser.id,
      `${newUser.display_name} (${newUser.role})`,
      this.getRecoinState().policy.generosity_allocation_per_user ?? 100000
    );
    const provisionAudit = this.pushAuditNoPersist(this.state, {
      actor_id: params.actor.id,
      actor_email: params.actor.email,
      event_type: 'LOVE_PROVISIONED',
      severity: 'info',
      resource_type: 'user',
      resource_id: newUser.id,
      outcome: 'allowed',
      details: `Owner provisioned ${newUser.email} with role ${newUser.role}.`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'User provisioning was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(provisionAudit);
    void syncProfileToSupabase(this.sanitizeUser(newUser));
    return { ok: true, user: this.sanitizeUser(newUser) };
  }

  public updateUserGovernance(
    targetUserId: string,
    updates: {
      role?: EcosystemUser['role'];
      clearance_tier?: number;
      permissions?: Partial<UserPermissions>;
      new_password?: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; user?: EcosystemUser; error?: string; persistenceFailed?: boolean } {
    const target = this.state.users.find((u) => u.id === targetUserId);
    if (!target) return { ok: false, error: 'User not found.' };

    const allowedRoles: EcosystemUser['role'][] = [
      'owner',
      'steward',
      'love',
      'restricted',
      'suspended',
    ];
    if (updates.role !== undefined && !allowedRoles.includes(updates.role)) {
      return { ok: false, error: 'Invalid account role.' };
    }
    if (target.role === 'owner' && updates.role && updates.role !== 'owner') {
      return { ok: false, error: 'Original Owner authority cannot be downgraded.' };
    }
    if (updates.clearance_tier !== undefined &&
      (typeof updates.clearance_tier !== 'number' || !Number.isFinite(updates.clearance_tier))) {
      return { ok: false, error: 'Clearance tier must be a finite number.' };
    }
    if (updates.new_password !== undefined &&
      (typeof updates.new_password !== 'string' || updates.new_password.length < 8)) {
      return { ok: false, error: 'New password must contain at least eight characters.' };
    }
    if (updates.permissions !== undefined) {
      const allowedPermissionKeys: (keyof UserPermissions)[] = [
        'can_create_descendant',
        'can_use_reverse_engineering',
        'can_run_quantum_sim',
        'can_connect_quantum_hardware',
        'can_export_protected',
        'can_share_external',
        'can_modify_sectors',
        'can_use_will',
        'can_access_game_sector',
        'can_manage_sponsorship',
        'can_use_os_intelligence',
        'can_access_recoin',
        'can_access_atomic_earth',
      ];
      const rawPermissions = updates.permissions as unknown;
      if (!rawPermissions || typeof rawPermissions !== 'object' || Array.isArray(rawPermissions)) {
        return { ok: false, error: 'Permission updates must be an object of boolean capabilities.' };
      }
      const permissionEntries = Object.entries(rawPermissions as Record<string, unknown>);
      if (permissionEntries.some(([key, value]) =>
        !allowedPermissionKeys.includes(key as keyof UserPermissions) || typeof value !== 'boolean'
      )) {
        return {
          ok: false,
          error: 'Permission updates must use known capability keys and literal boolean values.',
        };
      }
    }

    const preGovernanceBackup = this.createPreOperationBackup(
      'pre_user_governance',
      actor.email,
      `updateUserGovernance(${target.email})`
    );
    if (!preGovernanceBackup) {
      return {
        ok: false,
        persistenceFailed: true,
        error: 'User governance update aborted because the mandatory pre-operation backup failed.',
      };
    }
    // Keep an in-memory rollback point for this high-impact governance mutation.
    // The pre-operation backup has already succeeded; the commit below must still
    // be durable before success is returned or the profile is synchronized remotely.
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    if (updates.role && target.role !== 'owner') {
      target.role = updates.role;
    }
    if (typeof updates.clearance_tier === 'number') {
      target.clearance_tier = target.role === 'owner' ? 10 : Math.max(1, Math.min(9, updates.clearance_tier));
    }
    if (updates.permissions !== undefined) {
      target.permissions = { ...target.permissions, ...updates.permissions };
    }
    if (typeof updates.new_password === 'string') {
      target.password_hash = hashSecret(updates.new_password);
    }
    target.updated_at = new Date().toISOString();
    const governanceAudit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'USER_GOVERNANCE_UPDATED',
      severity: 'warning',
      resource_type: 'user',
      resource_id: target.id,
      outcome: 'allowed',
      details: `Owner updated permissions/role for ${target.email} (role=${target.role}).`,
    });
    if (!this.persistToDisk()) {
      // Preserve the persistence-failure evidence in memory while discarding the
      // uncommitted governance mutation and its success audit event.
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'User governance update was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(governanceAudit);
    void syncProfileToSupabase(this.sanitizeUser(target));
    return { ok: true, user: this.sanitizeUser(target) };
  }

  public getPolicies(): PlatformPolicies {
    return this.state.policies;
  }

  public updatePolicies(patch: Partial<PlatformPolicies>, actor: EcosystemUser): PlatformPolicies {
    const prePolicyBackup = this.createPreOperationBackup('pre_policy_update', actor.email, 'updatePolicies');
    if (!prePolicyBackup) {
      throw new Error('Global policy update aborted because the mandatory pre-operation backup failed.');
    }
    // Global policy changes affect platform-wide authority and must not be
    // acknowledged or synchronized until their local state commit is durable.
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    this.state.policies = {
      ...this.state.policies,
      ...patch,
      id: 'global',
      updated_at: new Date().toISOString(),
    };
    // Reflect hardware connector policy immediately on hardware profiles
    this.state.hardware_profiles = this.state.hardware_profiles.map((hw) => ({
      ...hw,
      status: this.state.policies.allow_quantum_hardware_connectors ? 'authorized_ready' : 'policy_blocked',
    }));
    const policyAudit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'GLOBAL_POLICY_UPDATED',
      severity: 'critical',
      resource_type: 'platform_policies',
      resource_id: 'global',
      outcome: 'allowed',
      details: `Owner updated global ecosystem policies (release=${this.state.policies.architecture_release_channel}).`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      throw new Error(this.lastPersistError || 'Global policy update was not committed to durable storage.');
    }
    void syncAuditLogToSupabase(policyAudit);
    void syncPoliciesToSupabase(this.state.policies);
    return this.state.policies;
  }

  public listSectorsForUser(user: EcosystemUser): EcosystemSector[] {
    if (user.role === 'owner') return this.state.sectors;
    if (user.role === 'suspended') return [];
    return this.state.sectors.filter((sector) => {
      if (sector.status === 'archived') return false;
      if (sector.access_policy === 'owner_only') return false;
      const explicitlyAllowed = sector.allowed_user_ids.includes(user.id);
      if (user.role === 'restricted') {
        return sector.access_policy === 'public_read' || explicitlyAllowed;
      }
      if (sector.allowed_user_ids.length > 0 && !explicitlyAllowed) return false;
      return true;
    });
  }

  public createSector(
    input: {
      code: string;
      name: string;
      description: string;
      access_policy: EcosystemSector['access_policy'];
      governance_notes: string;
    },
    actor: EcosystemUser
  ): EcosystemSector {
    const now = new Date().toISOString();
    const sector: EcosystemSector = {
      id: crypto.randomUUID(),
      code: input.code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '-'),
      name: input.name.trim(),
      description: input.description.trim(),
      status: input.access_policy === 'owner_only' ? 'locked_owner_only' : 'active',
      access_policy: input.access_policy,
      architecture_version: '1.0.0',
      allowed_user_ids: [],
      governance_notes: input.governance_notes.trim(),
      updated_at: now,
    };
    const previousState = structuredClone(this.state);
    this.state.sectors.push(sector);
    this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'SECTOR_CREATED',
      severity: 'info',
      resource_type: 'sector',
      resource_id: sector.id,
      outcome: 'allowed',
      details: `Owner established new sector ${sector.code} (${sector.access_policy}).`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      throw new Error(this.lastPersistError || 'Sector creation was not committed to durable storage.');
    }
    void syncSectorToSupabase(sector);
    return sector;
  }

  public updateSector(
    sectorId: string,
    patch: Partial<Pick<EcosystemSector, 'status' | 'access_policy' | 'architecture_version' | 'governance_notes'>>,
    actor: EcosystemUser
  ): EcosystemSector | null {
    const sector = this.state.sectors.find((s) => s.id === sectorId);
    if (!sector) return null;
    const preSectorBackup = this.createPreOperationBackup(
      'pre_sector_update',
      actor.email,
      `updateSector(${sector.code})`
    );
    if (!preSectorBackup) {
      throw new Error('Sector update aborted because the mandatory pre-operation backup failed.');
    }
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    Object.assign(sector, patch, { updated_at: new Date().toISOString() });
    const sectorAudit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'SECTOR_GOVERNANCE_UPDATED',
      severity: 'warning',
      resource_type: 'sector',
      resource_id: sector.id,
      outcome: 'allowed',
      details: `Owner updated sector ${sector.code}: status=${sector.status}, policy=${sector.access_policy}.`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      throw new Error(this.lastPersistError || 'Sector update was not committed to durable storage.');
    }
    void syncAuditLogToSupabase(sectorAudit);
    const committedSector = this.state.sectors.find((item) => item.id === sectorId);
    if (committedSector) void syncSectorToSupabase(committedSector);
    return committedSector || null;
  }

  public hasActiveIpException(
    userId: string,
    scope: IpResearchException['scope'],
    descendantId?: string | null
  ): boolean {
    const now = Date.now();
    return (this.state.ip_exceptions || []).some(
      (ex) =>
        !ex.revoked &&
        ex.user_id === userId &&
        ex.scope === scope &&
        new Date(ex.expires_at).getTime() > now &&
        (!ex.target_descendant_id || ex.target_descendant_id === descendantId)
    );
  }

  public sanitizeDescendantForActor(desc: DescendantApp, actor: EcosystemUser): DescendantApp {
    if (actor.role === 'owner' || desc.owner_id === actor.id) {
      return desc;
    }
    const policy = this.getAntiRePolicy();
    if (!policy.block_non_owner_source_access) {
      return desc;
    }
    if (this.hasActiveIpException(actor.id, 'descendant_manifest', desc.id)) {
      return desc;
    }
    return {
      ...desc,
      protected_resources:
        desc.protected_resources.length > 0
          ? [`[SEALED: ${desc.protected_resources.length} Proprietary Resource(s) — Owner Authorization Required]`]
          : [],
      blueprint_spec: {
        ...desc.blueprint_spec,
        modules: ['ContainedRuntimeInterface (Source Redacted)'],
        security_invariants: [
          ...desc.blueprint_spec.security_invariants,
          'Non-owner source & internal architecture redacted server-side',
        ],
      },
    };
  }

  public listDescendantsForUser(user: EcosystemUser): DescendantApp[] {
    if (user.role === 'owner') return this.state.descendants;
    if (user.role === 'suspended') return [];
    const visibleSectorIds = new Set(this.listSectorsForUser(user).map((sector) => sector.id));
    return this.state.descendants
      .filter((d) => {
        // Owner-only is an authority boundary, not merely a visibility default:
        // creators must not regain access through the self-owned shortcut.
        if (d.access_policy === 'owner_only') return false;
        if (d.access_policy === 'sector_scoped') {
          // Sector-scoped descendants inherit the complete sector visibility
          // decision even for their creator; ownership must not bypass a later
          // sector restriction, archive, or removal from allowed_user_ids.
          // A missing or invisible sector must fail closed.
          return visibleSectorIds.has(d.sector_id);
        }
        if (user.role === 'restricted') {
          return d.owner_id === user.id || visibleSectorIds.has(d.sector_id);
        }
        if (d.owner_id === user.id) return true;
        return true;
      })
      .map((d) => this.sanitizeDescendantForActor(d, user));
  }

  public getDescendantById(id: string): DescendantApp | undefined {
    return this.state.descendants.find((d) => d.id === id);
  }

  public createDescendant(
    params: {
      name: string;
      purpose: string;
      sector_id: string;
      ecosystem_face?: PrimaryEcosystemId;
      parent_descendant_id?: string | null;
      access_policy: DescendantApp['access_policy'];
      permissions: DescendantApp['permissions'];
      protected_resources: string[];
      runtime: string;
      modules: string[];
    },
    actor: EcosystemUser,
    options?: { skipPersist?: boolean }
  ): { ok: boolean; descendant?: DescendantApp; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot create descendants.' };
    }
    const face: PrimaryEcosystemId = params.ecosystem_face === 'negative' ? 'negative' : 'positive';
    const faceCfg = this.getEcosystemConfigs()[face];
    if (faceCfg && faceCfg.status !== 'active' && actor.role !== 'owner') {
      return {
        ok: false,
        error: `${face.toUpperCase()} ecosystem is currently ${faceCfg.status} by Owner governance.`,
      };
    }
    if (actor.role !== 'owner') {
      const visibleSector = this.listSectorsForUser(actor).some((sector) => sector.id === params.sector_id);
      if (!visibleSector) {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'DESCENDANT_CREATE_SECTOR_ACCESS_DENIED',
          severity: 'warning',
          resource_type: 'sector',
          resource_id: params.sector_id || null,
          outcome: 'denied',
          details: 'Non-Owner descendant creation was blocked because the target sector is missing or not visible to the actor.',
        });
        return {
          ok: false,
          persistenceFailed: !denialAudit.persisted,
          error: 'You do not have access to create descendants in the selected sector.',
        };
      }
    }

    if (!this.state.policies.allow_new_descendants && actor.role !== 'owner') {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'DESCENDANT_CREATE_BLOCKED',
        severity: 'warning',
        resource_type: 'descendant',
        resource_id: null,
        outcome: 'denied',
        details: 'Global policy currently disallows new descendant creation by non-owners.',
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'Descendant creation is locked by Owner policy.',
      };
    }
    if (actor.role !== 'owner' && actor.permissions.can_create_descendant !== true) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'DESCENDANT_CREATE_DENIED',
        severity: 'warning',
        resource_type: 'descendant',
        resource_id: null,
        outcome: 'denied',
        details: 'User lacks can_create_descendant permission.',
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'You do not have permission to create descendant applications.',
      };
    }

    let generation = 1;
    let lineagePath = [
      'Recursive Earth (Gen 0)',
      `${face.toUpperCase()} Ecosystem`,
      `${params.name.trim()} (Gen 1)`,
    ];

    if (params.parent_descendant_id) {
      const parent = this.getDescendantById(params.parent_descendant_id);
      if (!parent) {
        return { ok: false, error: 'Parent descendant not found.' };
      }
      if (
        actor.role !== 'owner' &&
        !this.listDescendantsForUser(actor).some((visible) => visible.id === parent.id)
      ) {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'DESCENDANT_PARENT_VISIBILITY_DENIED',
          severity: 'warning',
          resource_type: 'descendant',
          resource_id: parent.id,
          outcome: 'denied',
          details: 'Non-Owner descendant creation was blocked because the parent descendant is not visible to the actor.',
        });
        return {
          ok: false,
          persistenceFailed: !denialAudit.persisted,
          error: 'You do not have access to derive a descendant from the selected parent.',
        };
      }
      if (actor.role !== 'owner' && parent.owner_id !== actor.id) {
        if (parent.access_policy === 'owner_only' || parent.permissions.allow_fork !== true) {
          const denialAudit = this.recordAuditDurably({
            actor_id: actor.id,
            actor_email: actor.email,
            event_type: 'UNAUTHORIZED_FORK_ATTEMPT',
            severity: 'critical',
            resource_type: 'descendant',
            resource_id: parent.id,
            outcome: 'denied',
            details: `Blocked unauthorized fork/lineage derivation from protected descendant ${parent.name}.`,
          });
          return {
            ok: false,
            persistenceFailed: !denialAudit.persisted,
            error: `Permission denied: "${parent.name}" does not permit unauthorized forking or derivation.`,
          };
        }
      }
      generation = parent.generation_number + 1;
      lineagePath = [...parent.lineage_path, `${params.name.trim()} (Gen ${generation})`];
    }

    const now = new Date().toISOString();
    const baseSlug = params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'descendant';
    const slug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;

    const descendant: DescendantApp = {
      id: crypto.randomUUID(),
      slug,
      name: params.name.trim(),
      purpose: params.purpose.trim(),
      owner_id: actor.id,
      owner_name: actor.display_name,
      sector_id: params.sector_id,
      ecosystem_face: face,
      parent_descendant_id: params.parent_descendant_id || null,
      lineage_path: lineagePath,
      generation_number: generation,
      version: '1.0.0',
      version_history: [
        {
          version: '1.0.0',
          changelog: params.parent_descendant_id
            ? `Evolved as Generation ${generation} descendant.`
            : 'Initial Generation 1 descendant genesis.',
          released_at: now,
          released_by: actor.email,
        },
      ],
      access_policy: params.access_policy,
      permissions: {
        allow_fork: params.permissions.allow_fork === true,
        allow_export:
          actor.role === 'owner'
            ? params.permissions.allow_export === true
            : params.permissions.allow_export === true && this.state.policies.allow_protected_exports,
        allow_reverse_engineering: params.permissions.allow_reverse_engineering === true,
        allow_commercialization:
          actor.role === 'owner'
            ? params.permissions.allow_commercialization === true
            : params.permissions.allow_commercialization === true && this.state.policies.allow_commercialization,
        allow_external_share:
          actor.role === 'owner'
            ? params.permissions.allow_external_share === true
            : params.permissions.allow_external_share === true && this.state.policies.allow_cross_user_sharing,
      },
      protected_resources: params.protected_resources.filter(Boolean),
      export_locked: params.permissions.allow_export !== true,
      blueprint_spec: {
        runtime: params.runtime || 'Cross-Platform Web + Node Sync',
        modules: params.modules.length > 0 ? params.modules : ['CoreIdentity', 'PolicyGuard', 'SyncEngine'],
        security_invariants: [
          'Server-enforced access policy',
          'Immutable lineage chain preserved',
        ],
      },
      created_at: now,
      updated_at: now,
    };

    const previousState = structuredClone(this.state);
    const previousSeals = new Map(this.descendantSeals);
    this.state.descendants.push(descendant);
    this.descendantSeals.set(descendant.id, signDescendantManifest(descendant));
    if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
    this.state.sync_revisions.descendants = (this.state.sync_revisions.descendants || 1) + 1;

    // Auto-create UCRE Creation DNA & Descendant Wallet
    if (!Array.isArray(this.state.ucre_records)) this.state.ucre_records = [];
    this.state.ucre_records.unshift({
      id: `ucre-${descendant.id}`,
      creation_id: descendant.id,
      creation_title: descendant.name,
      creation_type: 'descendant_app',
      domain_classification: 'digital',
      purpose: descendant.purpose,
      structure: descendant.blueprint_spec.runtime,
      components: descendant.blueprint_spec.modules,
      relationships: [
        `sector:${descendant.sector_id}`,
        `face:${face}`,
        descendant.parent_descendant_id ? `parent:${descendant.parent_descendant_id}` : 'root:gen0',
      ],
      dependencies: descendant.blueprint_spec.modules,
      inputs: ['Authorized Session', 'Governance Channel'],
      outputs: ['Contained Runtime Workspace', 'Signed Telemetry'],
      creator_id: actor.id,
      creator_name: actor.display_name,
      parent_ucre_id: descendant.parent_descendant_id ? `ucre-${descendant.parent_descendant_id}` : null,
      lineage_path: descendant.lineage_path,
      version: descendant.version,
      permissions_summary: `policy=${descendant.access_policy}, export_locked=${descendant.export_locked}`,
      lifecycle_stage: 'tested',
      provenance_hash: crypto
        .createHash('sha256')
        .update(`${descendant.id}:${descendant.name}:${descendant.version}`)
        .digest('hex')
        .slice(0, 16),
      testing_status: 'tested',
      physical_validation_required: false,
      created_at: now,
      updated_at: now,
    });
    this.ensureWallet(`wallet-desc-${descendant.id}`, 'descendant', descendant.id, descendant.name, 0);

    if (face === 'positive') {
      const posAmount = this.getRecoinState().policy.positive_reward_amount ?? 12;
      this.awardVerifiedRecoin({
        recipient: actor,
        amount: posAmount,
        reason: `POSITIVE constructive descendant creation: ${descendant.name}`,
        verified_source_type: 'positive_descendant',
        verified_source_id: descendant.id,
        dedupeKey: `pos-desc:${descendant.id}`,
        issuance_category: 'positive_intelligence',
        intelligence_pool_id: 'wallet-intel-positive',
      }, { skipPersist: true });
    }

    this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'DESCENDANT_CREATED',
      severity: 'info',
      resource_type: 'descendant',
      resource_id: descendant.id,
      outcome: 'allowed',
      details: `Created & signed descendant "${descendant.name}" (Gen ${descendant.generation_number}).`,
    });
    if (!options?.skipPersist && !this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      this.descendantSeals.clear();
      for (const [id, seal] of previousSeals) this.descendantSeals.set(id, seal);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Descendant creation was not committed to durable storage.' };
    }
    if (!options?.skipPersist) {
      void syncDescendantToSupabase(descendant);
    }
    return { ok: true, descendant };
  }

  public evolveDescendantVersion(
    descendantId: string,
    params: { new_version: string; changelog: string; lock_export?: boolean },
    actor: EcosystemUser,
    options?: { skipPersist?: boolean }
  ): { ok: boolean; descendant?: DescendantApp; error?: string; persistenceFailed?: boolean } {
    const desc = this.getDescendantById(descendantId);
    if (!desc) return { ok: false, error: 'Descendant not found.' };
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot evolve descendant versions.' };
    }
    if (
      actor.role !== 'owner' &&
      !this.listDescendantsForUser(actor).some((visible) => visible.id === desc.id)
    ) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'UNAUTHORIZED_EVOLUTION_ATTEMPT',
        severity: 'critical',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: `Denied unauthorized version evolution on "${desc.name}".`,
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'Only the descendant owner or Original Owner can release new versions.',
      };
    }
    const previousState = structuredClone(this.state);
    const previousSeals = new Map(this.descendantSeals);
    const now = new Date().toISOString();
    desc.version = params.new_version.trim() || desc.version;
    desc.version_history.unshift({
      version: desc.version,
      changelog: params.changelog.trim() || 'Iterative architecture evolution.',
      released_at: now,
      released_by: actor.email,
    });
    if (typeof params.lock_export === 'boolean') {
      desc.export_locked = params.lock_export;
      desc.permissions.allow_export = !params.lock_export;
    }
    desc.updated_at = now;
    if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
    this.state.sync_revisions.descendants = (this.state.sync_revisions.descendants || 1) + 1;
    this.descendantSeals.set(desc.id, signDescendantManifest(desc));
    this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'DESCENDANT_VERSION_EVOLVED',
      severity: 'info',
      resource_type: 'descendant',
      resource_id: desc.id,
      outcome: 'allowed',
      details: `Descendant "${desc.name}" evolved to v${desc.version} (re-signed).`,
    });
    if (!options?.skipPersist && !this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      this.descendantSeals.clear();
      for (const [id, seal] of previousSeals) this.descendantSeals.set(id, seal);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Descendant evolution was not committed to durable storage.' };
    }
    if (!options?.skipPersist) {
      void syncDescendantToSupabase(desc);
    }
    return { ok: true, descendant: desc };
  }

  public attemptDescendantExport(
    descendantId: string,
    actor: EcosystemUser
  ): { ok: boolean; payload?: Record<string, unknown>; error?: string; persistenceFailed?: boolean } {
    const desc = this.getDescendantById(descendantId);
    if (!desc) return { ok: false, error: 'Descendant not found.' };
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot export descendant resources.' };
    }

    const isOwner = actor.role === 'owner';
    const isDescOwner = desc.owner_id === actor.id;

    if (!isOwner && !this.listDescendantsForUser(actor).some((item) => item.id === desc.id)) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'PROTECTED_EXPORT_BLOCKED',
        severity: 'warning',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: 'Blocked direct-ID export because the descendant is not visible under the actor’s access policy.',
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'Access denied: this descendant is not available to your account.',
      };
    }

    if (!isOwner) {
      if (desc.access_policy === 'owner_only') {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'PROTECTED_EXPORT_BLOCKED',
          severity: 'critical',
          resource_type: 'descendant',
          resource_id: desc.id,
          outcome: 'denied',
          details: `Blocked export of owner-only descendant "${desc.name}".`,
        });
        return {
          ok: false,
          persistenceFailed: !denialAudit.persisted,
          error: 'Access denied: Owner-only descendant cannot be exported.',
        };
      }
      if (
        desc.export_locked ||
        desc.permissions.allow_export !== true ||
        !this.state.policies.allow_protected_exports ||
        (!isDescOwner && actor.permissions.can_export_protected !== true)
      ) {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'PROTECTED_EXPORT_BLOCKED',
          severity: 'critical',
          resource_type: 'descendant',
          resource_id: desc.id,
          outcome: 'denied',
          details: `Blocked unauthorized export/copy of protected resources on "${desc.name}".`,
        });
        return {
          ok: false,
          persistenceFailed: !denialAudit.persisted,
          error:
            'Export blocked by server security policy: Protected resources are export-locked or lack Owner export clearance.',
        };
      }
    }

    const integrity = this.verifyDescendantIntegrity(desc.id);
    if (this.getAntiRePolicy().require_signed_descendants && integrity.tampered) {
      const incident = this.recordSecurityIncident({
        category: 'signature_tamper_detected',
        severity: 'critical',
        actor_id: actor.id,
        actor_email: actor.email,
        source_ip: 'internal',
        endpoint: `/api/descendants/${desc.id}/export`,
        details: `Blocked export of "${desc.name}": ${integrity.message}`,
        action_taken: 'quarantined_manifest',
      });
      return {
        ok: false,
        persistenceFailed: incident.persistenceFailed === true,
        error: incident.persistenceFailed
          ? 'Export remains blocked: manifest tampering was detected, but its critical security incident could not be durably recorded.'
          : `Export blocked: "${desc.name}" failed cryptographic manifest integrity verification.`,
      };
    }

    const exportAudit = this.recordAuditDurably({
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'DESCENDANT_EXPORTED',
      severity: 'info',
      resource_type: 'descendant',
      resource_id: desc.id,
      outcome: 'allowed',
      details: `Authorized manifest export for "${desc.name}" v${desc.version}.`,
    });
    if (!exportAudit.persisted) {
      return {
        ok: false,
        persistenceFailed: true,
        error: 'Descendant export was blocked because its security audit could not be committed to durable storage.',
      };
    }
    return {
      ok: true,
      payload: {
        exported_at: new Date().toISOString(),
        lineage_preserved: true,
        contained_policy_enforced: true,
        integrity_seal: this.getDescendantSeal(desc.id),
        descendant: this.sanitizeDescendantForActor(desc, actor),
      },
    };
  }

  public listReverseEngineeringCases(user: EcosystemUser): ReverseEngineeringCase[] {
    if (user.role === 'owner') return this.state.reverse_engineering_cases;
    if (user.permissions.can_use_reverse_engineering !== true) return [];
    return this.state.reverse_engineering_cases.filter((c) => c.created_by === user.id);
  }

  public addReverseEngineeringCase(newCase: ReverseEngineeringCase): boolean {
    const previousState = structuredClone(this.state);
    this.state.reverse_engineering_cases.unshift(newCase);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return false;
    }
    void syncReCaseToSupabase(newCase);
    return true;
  }

  public listQuantumExperiments(user: EcosystemUser): QuantumExperimentRecord[] {
    if (user.role === 'owner') return this.state.quantum_experiments;
    return this.state.quantum_experiments.filter(
      (e) => e.created_by === user.id || e.created_by === this.getOwnerId()
    );
  }

  public addQuantumExperiment(exp: QuantumExperimentRecord): boolean {
    const previousState = structuredClone(this.state);
    this.state.quantum_experiments.unshift(exp);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return false;
    }
    void syncQuantumExperimentToSupabase(exp);
    return true;
  }

  public getHardwareProfiles(): QuantumHardwareProfile[] {
    return this.state.hardware_profiles;
  }

  public listAfekayeSessions(): AfekayeSession[] {
    return this.state.afekaye_sessions;
  }

  public addAfekayeSession(session: AfekayeSession): boolean {
    const previousState = structuredClone(this.state);
    this.state.afekaye_sessions.unshift(session);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return false;
    }
    void syncAfekayeSessionToSupabase(session, this.getOwnerId());
    return true;
  }

  // ---------------------------------------------------------------------------
  // Contained Descendant Runtime & Policy Controls
  // ---------------------------------------------------------------------------
  public launchDescendantContained(
    descendantId: string,
    actor: EcosystemUser
  ): { ok: boolean; launch?: DescendantRuntimeLaunch; error?: string; persistenceFailed?: boolean } {
    const desc = this.getDescendantById(descendantId);
    if (!desc) {
      return { ok: false, error: 'Descendant application not found.' };
    }
    const isOwner = actor.role === 'owner';
    const isRestricted = actor.role === 'restricted' || actor.role === 'suspended';
    const isCreator = desc.owner_id === actor.id;
    if (!isOwner && !this.listDescendantsForUser(actor).some((item) => item.id === desc.id)) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'DESCENDANT_CONTAINMENT_BLOCKED',
        severity: 'warning',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: 'Blocked direct-ID launch because the descendant is not visible under the actor’s access policy.',
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'Access denied: this descendant is not available to your account.',
      };
    }
    if (!isOwner && desc.access_policy === 'owner_only') {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'DESCENDANT_CONTAINMENT_BLOCKED',
        severity: 'critical',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: `Blocked unauthorized internal launch of owner-only descendant "${desc.name}".`,
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: `Access denied: "${desc.name}" is restricted to Original Owner authority.`,
      };
    }

    const sector = this.state.sectors.find((s) => s.id === desc.sector_id) || null;
    if (!isOwner && sector && sector.access_policy === 'owner_only') {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'DESCENDANT_SECTOR_BLOCKED',
        severity: 'warning',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: `Blocked launch of "${desc.name}" because host sector ${sector.code} is owner-only.`,
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: `Host sector "${sector.name}" is restricted to Owner-only access.`,
      };
    }

    const integrity = this.verifyDescendantIntegrity(desc.id);
    if (this.getAntiRePolicy().require_signed_descendants && integrity.tampered) {
      const incident = this.recordSecurityIncident({
        category: 'signature_tamper_detected',
        severity: 'critical',
        actor_id: actor.id,
        actor_email: actor.email,
        source_ip: 'internal',
        endpoint: `/api/descendants/${desc.id}/launch`,
        details: `Blocked launch of "${desc.name}": ${integrity.message}`,
        action_taken: 'quarantined_manifest',
      });
      return {
        ok: false,
        persistenceFailed: incident.persistenceFailed === true,
        error: incident.persistenceFailed
          ? 'Launch remains blocked: manifest tampering was detected, but its critical security incident could not be durably recorded.'
          : `Containment Integrity Alert: "${desc.name}" failed cryptographic signature verification.`,
      };
    }

    const channels = this.listConnectionChannelsForUser(actor).filter(
      (c) =>
        (c.source_kind === 'descendant_app' && c.source_id === desc.id) ||
        (c.target_kind === 'descendant_app' && c.target_id === desc.id)
    );

    const launchAudit = this.recordAuditDurably({
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'DESCENDANT_CONTAINED_LAUNCH',
      severity: 'info',
      resource_type: 'descendant',
      resource_id: desc.id,
      outcome: 'allowed',
      details: `Launched contained workspace for "${desc.name}" v${desc.version} inside Recursive Earth Desktop.`,
    });
    if (!launchAudit.persisted) {
      return {
        ok: false,
        persistenceFailed: true,
        error: 'Contained descendant launch was blocked because its security audit could not be committed to durable storage.',
      };
    }

    return {
      ok: true,
      launch: {
        contained: true,
        external_hosting_permitted: false,
        launched_at: new Date().toISOString(),
        descendant: this.sanitizeDescendantForActor(desc, actor),
        sector,
        allowed_actions: {
          can_evolve: isOwner || (!isRestricted && isCreator),
          can_fork:
            isOwner ||
            (!isRestricted &&
              (isCreator || (desc.permissions.allow_fork === true && actor.permissions.can_create_descendant === true))),
          can_export:
            isOwner ||
            (!isRestricted &&
              !desc.export_locked &&
              desc.permissions.allow_export === true &&
              this.state.policies.allow_protected_exports &&
              (isCreator || actor.permissions.can_export_protected === true)),
          can_edit_policy: isOwner || (!isRestricted && isCreator),
          can_request_external_bridge:
            isOwner ||
            (!isRestricted &&
              this.state.policies.allow_external_integrations &&
              desc.permissions.allow_external_share === true &&
              actor.permissions.can_share_external === true),
        },
        connected_channels: channels,
      },
    };
  }

  public updateDescendantPolicy(
    descendantId: string,
    patch: {
      access_policy?: DescendantApp['access_policy'];
      permissions?: Partial<DescendantApp['permissions']>;
      export_locked?: boolean;
      protected_resources?: string[];
    },
    actor: EcosystemUser
  ): { ok: boolean; descendant?: DescendantApp; error?: string; persistenceFailed?: boolean } {
    const desc = this.getDescendantById(descendantId);
    if (!desc) return { ok: false, error: 'Descendant not found.' };
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot alter descendant policies.' };
    }

    const isOwner = actor.role === 'owner';
    if (
      !isOwner &&
      !this.listDescendantsForUser(actor).some((visible) => visible.id === desc.id)
    ) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'UNAUTHORIZED_DESCENDANT_POLICY_EDIT',
        severity: 'critical',
        resource_type: 'descendant',
        resource_id: desc.id,
        outcome: 'denied',
        details: `Denied unauthorized policy edit on descendant "${desc.name}".`,
      });
      return {
        ok: false,
        persistenceFailed: !denialAudit.persisted,
        error: 'Only the Original Owner or creator can alter descendant policies.',
      };
    }

    const previousState = structuredClone(this.state);
    const previousSeal = this.descendantSeals.get(desc.id) || null;
    if (patch.access_policy && ['owner_only', 'authorized_loves', 'sector_scoped'].includes(patch.access_policy)) {
      desc.access_policy = patch.access_policy;
    }
    if (patch.permissions) {
      const next = { ...desc.permissions, ...patch.permissions };
      desc.permissions = {
        allow_fork: next.allow_fork === true,
        allow_export: isOwner
          ? next.allow_export === true
          : next.allow_export === true && this.state.policies.allow_protected_exports,
        allow_reverse_engineering: next.allow_reverse_engineering === true,
        allow_commercialization: isOwner
          ? next.allow_commercialization === true
          : next.allow_commercialization === true && this.state.policies.allow_commercialization,
        allow_external_share: isOwner
          ? next.allow_external_share === true
          : next.allow_external_share === true && this.state.policies.allow_cross_user_sharing,
      };
      if (desc.permissions.allow_export !== true) {
        desc.export_locked = true;
      }
    }
    if (typeof patch.export_locked === 'boolean') {
      desc.export_locked = patch.export_locked || desc.permissions.allow_export !== true;
      if (desc.export_locked) {
        desc.permissions.allow_export = false;
      }
    }
    if (Array.isArray(patch.protected_resources)) {
      desc.protected_resources = patch.protected_resources
        .map((r) => String(r).trim())
        .filter(Boolean);
    }
    desc.updated_at = new Date().toISOString();
    this.descendantSeals.set(desc.id, signDescendantManifest(desc));

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'DESCENDANT_POLICY_UPDATED',
      severity: 'warning',
      resource_type: 'descendant',
      resource_id: desc.id,
      outcome: 'allowed',
      details: `Updated policy on "${desc.name}" (access=${desc.access_policy}, exportLocked=${desc.export_locked}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      if (previousSeal) this.descendantSeals.set(desc.id, previousSeal);
      else this.descendantSeals.delete(desc.id);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Descendant policy update was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    const committedDescendant = this.getDescendantById(desc.id);
    if (committedDescendant) void syncDescendantToSupabase(committedDescendant);
    return { ok: true, descendant: committedDescendant || undefined };
  }

  // ---------------------------------------------------------------------------
  // Unified Connection Governance Gateway
  // ---------------------------------------------------------------------------
  public listConnectionChannelsForUser(user: EcosystemUser): ConnectionGovernanceChannel[] {
    const all = this.state.connection_channels || [];
    if (user.role === 'owner') return all;
    if (user.role === 'restricted' || user.role === 'suspended') return [];
    const allowedDescendantIds = new Set(this.listDescendantsForUser(user).map((d) => d.id));
    const visibleSectorIds = new Set(this.listSectorsForUser(user).map((sector) => sector.id));
    return all.filter((channel) => {
      if (
        channel.allowed_user_ids?.length &&
        !channel.allowed_user_ids.includes(user.id)
      ) return false;
      if (
        (channel.source_kind === 'external_service' || channel.target_kind === 'external_service') &&
        user.permissions.can_share_external !== true
      ) return false;

      const endpointDescendantIds = [
        ...(channel.source_kind === 'descendant_app' ? [channel.source_id] : []),
        ...(channel.target_kind === 'descendant_app' ? [channel.target_id] : []),
      ];
      if (endpointDescendantIds.some((id) => !allowedDescendantIds.has(id))) return false;
      if (
        channel.allowed_descendant_ids?.length &&
        endpointDescendantIds.some((id) => !channel.allowed_descendant_ids!.includes(id))
      ) return false;

      const endpointSectorIds = [
        ...(channel.source_kind === 'core_sector' ? [channel.source_id] : []),
        ...(channel.target_kind === 'core_sector' ? [channel.target_id] : []),
      ];
      if (endpointSectorIds.some((id) => !visibleSectorIds.has(id))) return false;
      if (
        channel.allowed_sector_ids?.length &&
        endpointSectorIds.some((id) => !channel.allowed_sector_ids!.includes(id))
      ) return false;

      return true;
    });
  }

  public evaluateConnectionRequest(
    input: {
      direction: ConnectionDirection;
      source_kind: 'core_sector' | 'descendant_app' | 'external_service';
      source_id: string;
      target_kind: 'core_sector' | 'descendant_app' | 'external_service';
      target_id: string;
      external_uri?: string;
    },
    actor: EcosystemUser
  ): ConnectionEvaluationResult {
    const now = new Date().toISOString();
    const policies = this.state.policies;
    const reasons: string[] = [];
    const enforced: string[] = [
      'Server-side Connection Governance Gateway',
      'No independent descendant public endpoints',
    ];
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return {
        allowed: false,
        decision: 'blocked_by_user_permission',
        reasons: ['Restricted accounts cannot use the Connection Governance Gateway.'],
        enforced_controls: ['Restricted/Suspended role boundary'],
        evaluated_at: now,
      };
    }

    // SSRF & unsafe scheme check for any external target string
    if (input.external_uri && input.external_uri.trim()) {
      try {
        const parsed = new URL(input.external_uri.trim());
        const host = parsed.hostname.toLowerCase();
        const isUnsafeHost =
          host === 'localhost' ||
          host === '127.0.0.1' ||
          host === '::1' ||
          host === '169.254.169.254' ||
          host.startsWith('10.') ||
          host.startsWith('192.168.') ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(host);
        if (!['https:', 'http:'].includes(parsed.protocol) || isUnsafeHost) {
          const denialAudit = this.recordAuditDurably({
            actor_id: actor.id,
            actor_email: actor.email,
            event_type: 'CONNECTION_SSRF_BLOCKED',
            severity: 'critical',
            resource_type: 'connection_gateway',
            resource_id: input.target_id,
            outcome: 'denied',
            details: `Blocked unsafe or private network connection URI target on ${input.direction}.`,
          });
          return {
            allowed: false,
            persistenceFailed: !denialAudit.persisted,
            decision: 'blocked_by_ssrf_guard',
            reasons: ['Target endpoint violates HTTPS / private-network SSRF boundary rules.'],
            enforced_controls: [...enforced, 'SSRF private/loopback address guard'],
            evaluated_at: now,
          };
        }
      } catch {
        return {
          allowed: false,
          decision: 'blocked_by_ssrf_guard',
          reasons: ['External endpoint must be a valid https:// URL.'],
          enforced_controls: [...enforced, 'URL syntax validator'],
          evaluated_at: now,
        };
      }
    }

    // Descendant isolation checks
    const checkDescendantIsolation = (descId: string, roleLabel: string): boolean => {
      const desc = this.getDescendantById(descId);
      if (!desc) {
        reasons.push(`${roleLabel} descendant does not exist.`);
        return false;
      }
      enforced.push(`Descendant isolation (${desc.name}: ${desc.access_policy})`);
      if (
        actor.role !== 'owner' &&
        !this.listDescendantsForUser(actor).some((visibleDescendant) => visibleDescendant.id === descId)
      ) {
        reasons.push(`${roleLabel} descendant "${desc.name}" is not visible under the actor's current access policy.`);
        return false;
      }
      if (actor.role !== 'owner' && desc.access_policy === 'owner_only') {
        reasons.push(`${roleLabel} descendant "${desc.name}" is locked to Original Owner only.`);
        return false;
      }
      if (desc.access_policy === 'sector_scoped' && !this.state.sectors.some((sector) => sector.id === desc.sector_id)) {
        reasons.push(`${roleLabel} descendant "${desc.name}" references a missing host sector.`);
        return false;
      }
      if (
        (input.direction === 'internal_to_external' || input.direction === 'external_to_internal') &&
        desc.permissions.allow_external_share !== true &&
        actor.role !== 'owner'
      ) {
        reasons.push(`Descendant "${desc.name}" prohibits external bridges (allow_external_share=false).`);
        return false;
      }
      if (input.direction === 'internal_to_external' && desc.export_locked && actor.role !== 'owner') {
        reasons.push(`Descendant "${desc.name}" is export-locked; outbound transfer denied.`);
        return false;
      }
      if (actor.role !== 'owner' && desc.access_policy === 'sector_scoped') {
        const hostSector = this.state.sectors.find((s) => s.id === desc.sector_id);
        if (hostSector && hostSector.access_policy === 'owner_only') {
          reasons.push(`${roleLabel} descendant "${desc.name}" belongs to an Owner-only sector.`);
          return false;
        }
      }
      return true;
    };

    const checkSectorAccess = (sectorId: string, roleLabel: string): boolean => {
      const sector = this.state.sectors.find((s) => s.id === sectorId);
      if (!sector) {
        reasons.push(`${roleLabel} sector does not exist.`);
        return false;
      }
      enforced.push(`Sector boundary (${sector.code}: ${sector.access_policy})`);
      if (actor.role !== 'owner' && !this.listSectorsForUser(actor).some((visibleSector) => visibleSector.id === sectorId)) {
        reasons.push(`${roleLabel} sector "${sector.name}" is not visible under the actor's current access policy.`);
        return false;
      }
      return true;
    };

    if (input.source_kind === 'core_sector' && !checkSectorAccess(input.source_id, 'Source')) {
      return {
        allowed: false,
        decision: 'blocked_by_owner_policy',
        reasons,
        enforced_controls: enforced,
        evaluated_at: now,
      };
    }

    if (input.target_kind === 'core_sector' && !checkSectorAccess(input.target_id, 'Target')) {
      return {
        allowed: false,
        decision: 'blocked_by_owner_policy',
        reasons,
        enforced_controls: enforced,
        evaluated_at: now,
      };
    }

    if (input.source_kind === 'descendant_app' && !checkDescendantIsolation(input.source_id, 'Source')) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'CONNECTION_GOVERNANCE_DENIED',
        severity: 'warning',
        resource_type: 'connection_gateway',
        resource_id: input.source_id,
        outcome: 'denied',
        details: `Denied ${input.direction}: ${reasons[0]}`,
      });
      return {
        allowed: false,
        persistenceFailed: !denialAudit.persisted,
        decision: 'blocked_by_descendant_isolation',
        reasons,
        enforced_controls: enforced,
        evaluated_at: now,
      };
    }

    if (input.target_kind === 'descendant_app' && !checkDescendantIsolation(input.target_id, 'Target')) {
      const denialAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'CONNECTION_GOVERNANCE_DENIED',
        severity: 'warning',
        resource_type: 'connection_gateway',
        resource_id: input.target_id,
        outcome: 'denied',
        details: `Denied ${input.direction}: ${reasons[0]}`,
      });
      return {
        allowed: false,
        persistenceFailed: !denialAudit.persisted,
        decision: 'blocked_by_descendant_isolation',
        reasons,
        enforced_controls: enforced,
        evaluated_at: now,
      };
    }

    // External policies check
    const involvesExternal = [
      'internal_to_external',
      'external_to_internal',
      'external_to_external',
    ].includes(input.direction);
    const isCrossEcosystem =
      input.direction === 'positive_to_negative' || input.direction === 'negative_to_positive';
    if (isCrossEcosystem) {
      enforced.push('Cross-ecosystem POSITIVE ↔ NEGATIVE non-leakage boundary');
      if (actor.role !== 'owner' && actor.permissions.can_share_external !== true) {
        return {
          allowed: false,
          decision: 'blocked_by_owner_policy',
          reasons: [
            'Cross-ecosystem POSITIVE ↔ NEGATIVE bridges require explicit Owner approval & governance clearance.',
          ],
          enforced_controls: enforced,
          evaluated_at: now,
        };
      }
    }
    if (involvesExternal) {
      enforced.push(`Owner External Integrations Policy (${policies.allow_external_integrations ? 'enabled' : 'disabled'})`);
      if (!policies.allow_external_integrations && actor.role !== 'owner') {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'CONNECTION_GOVERNANCE_DENIED',
          severity: 'warning',
          resource_type: 'connection_gateway',
          resource_id: input.target_id,
          outcome: 'denied',
          details: `Blocked ${input.direction} connection: Owner policy disallows external integrations.`,
        });
        return {
          allowed: false,
          persistenceFailed: !denialAudit.persisted,
          decision: 'blocked_by_owner_policy',
          reasons: ['Owner global policy currently disables external integrations.'],
          enforced_controls: enforced,
          evaluated_at: now,
        };
      }
      if (actor.role !== 'owner' && actor.permissions.can_share_external !== true) {
        const denialAudit = this.recordAuditDurably({
          actor_id: actor.id,
          actor_email: actor.email,
          event_type: 'CONNECTION_GOVERNANCE_DENIED',
          severity: 'warning',
          resource_type: 'connection_gateway',
          resource_id: input.target_id,
          outcome: 'denied',
          details: `Blocked ${input.direction} connection: User lacks can_share_external permission.`,
        });
        return {
          allowed: false,
          persistenceFailed: !denialAudit.persisted,
          decision: 'blocked_by_user_permission',
          reasons: ['Your account lacks Owner-granted can_share_external permission.'],
          enforced_controls: enforced,
          evaluated_at: now,
        };
      }
    }

    if (input.direction === 'external_to_external' && !policies.allow_cross_user_sharing && actor.role !== 'owner') {
      return {
        allowed: false,
        decision: 'blocked_by_owner_policy',
        reasons: ['External-to-external federated relay requires Owner cross-sharing & integration approval.'],
        enforced_controls: [...enforced, 'Cross-external platform relay lock'],
        evaluated_at: now,
      };
    }

    const auditResult = this.recordAuditDurably({
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'CONNECTION_GOVERNANCE_EVALUATED',
      severity: 'info',
      resource_type: 'connection_gateway',
      resource_id: `${input.source_id}->${input.target_id}`,
      outcome: 'allowed',
      details: `Permitted ${input.direction} route under active Owner governance policies.`,
    });
    if (!auditResult.persisted) {
      return {
        allowed: false,
        decision: 'blocked_by_persistence',
        reasons: ['Connection request denied because its security audit could not be committed to durable storage.'],
        enforced_controls: [...enforced, 'Durable security audit commit required'],
        evaluated_at: now,
        persistenceFailed: true,
      };
    }

    return {
      allowed: true,
      decision: 'allowed',
      reasons: ['All Owner global policies, user permissions, sector rules, and descendant isolation invariants satisfied.'],
      enforced_controls: enforced,
      evaluated_at: now,
    };
  }

  public getAvailableExternalConnectors(): ExternalConnectorCatalogItem[] {
    const specs: Omit<ExternalConnectorCatalogItem, 'credential_configured'>[] = [
      {
        connector_key: 'google_workspace',
        name: 'Google Workspace (Drive, Gmail, Calendar)',
        category: 'Google',
        auth_mechanism: 'oauth2',
        supported_methods: 'OAuth 2.0 PKCE + Server Token Mediation',
        secret_env_var: 'GOOGLE_CLIENT_ID',
        minimum_scopes: 'drive.readonly, calendar.readonly',
        notes: 'Requires explicit Owner approval and user-scoped minimal OAuth scopes.',
      },
      {
        connector_key: 'microsoft_graph',
        name: 'Microsoft 365 / Graph API',
        category: 'Microsoft',
        auth_mechanism: 'oauth2',
        supported_methods: 'Microsoft Identity OAuth 2.0 + Graph REST',
        secret_env_var: 'MICROSOFT_GRAPH_TOKEN',
        minimum_scopes: 'User.Read, Files.Read',
        notes: 'Strictly read-only unless Owner enables write scope and sector binding.',
      },
      {
        connector_key: 'messaging_webhooks',
        name: 'Slack / Discord Signed Messaging',
        category: 'Messaging',
        auth_mechanism: 'webhook_hmac',
        supported_methods: 'Signed Outbound Webhook + Slash Verification',
        secret_env_var: 'MESSAGING_WEBHOOK_SECRET',
        minimum_scopes: 'post_governance_alerts',
        notes: 'Outbound audit and status alerts only; never exposes descendant secrets.',
      },
      {
        connector_key: 'cloud_object_storage',
        name: 'Cloud Object Storage (S3 / GCS)',
        category: 'Cloud Storage',
        auth_mechanism: 'api_key_secret',
        supported_methods: 'Server-Signed Presigned Bucket Access',
        secret_env_var: 'CLOUD_STORAGE_ACCESS_KEY',
        minimum_scopes: 'bucket:list, artifact:read',
        notes: 'Cannot receive protected descendant source exports while export_locked=true.',
      },
      {
        connector_key: 'stripe_payments',
        name: 'Stripe Billing & Metering',
        category: 'Payments',
        auth_mechanism: 'api_key_secret',
        supported_methods: 'Server Stripe REST + Signed Webhooks',
        secret_env_var: 'STRIPE_SECRET_KEY',
        minimum_scopes: 'customers:read, invoices:read',
        notes: 'Blocked unless Owner allows commercialization policy.',
      },
      {
        connector_key: 'github_research',
        name: 'GitHub Research Repositories',
        category: 'Developer & Research',
        auth_mechanism: 'api_key_secret',
        supported_methods: 'GitHub App Installation Token / REST v3',
        secret_env_var: 'GITHUB_TOKEN',
        minimum_scopes: 'metadata:read, contents:read',
        notes: 'Used for audited open-source research; descendant code stays contained.',
      },
      {
        connector_key: 'external_ai_service',
        name: 'External AI / Scientific Compute API',
        category: 'AI Services',
        auth_mechanism: 'api_key_secret',
        supported_methods: 'Server Proxy REST API (Zero Client Secret Exposure)',
        secret_env_var: 'GEMINI_API_KEY',
        minimum_scopes: 'inference:structured_reasoning',
        notes: 'Mediated strictly through server backend; AFEKAYE remains Owner-exclusive.',
      },
    ];

    return specs.map((item) => ({
      ...item,
      credential_configured: Boolean(process.env[item.secret_env_var]?.trim()),
    }));
  }

  public registerConnectionChannel(
    input: {
      name: string;
      direction: ConnectionDirection;
      connector_key?: string | null;
      auth_mechanism?: ExternalAuthMechanism;
      source_kind: 'core_sector' | 'descendant_app' | 'external_service';
      source_id: string;
      source_label: string;
      target_kind: 'core_sector' | 'descendant_app' | 'external_service';
      target_id: string;
      target_label: string;
      data_scope: string;
      can_read?: boolean;
      can_write?: boolean;
      allowed_actions?: string[];
      allowed_user_ids?: string[];
      allowed_sector_ids?: string[];
      allowed_descendant_ids?: string[];
      persistence_mode?: 'temporary' | 'persistent';
      expires_at?: string | null;
      rate_limit_rpm?: number;
      daily_usage_quota?: number;
      data_sharing_restriction?: string;
      notes?: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; channel?: ConnectionGovernanceChannel; evaluation: ConnectionEvaluationResult; error?: string; persistenceFailed?: boolean } {
    const evaluation = this.evaluateConnectionRequest(input, actor);
    const now = new Date().toISOString();
    const isOwner = actor.role === 'owner';
    const status: ConnectionChannelStatus = !evaluation.allowed
      ? 'blocked'
      : isOwner
        ? 'approved'
        : 'owner_review_required';

    const involvesExternal = [
      'internal_to_external',
      'external_to_internal',
      'external_to_external',
    ].includes(input.direction);
    const channel: ConnectionGovernanceChannel = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      direction: input.direction,
      boundary_type: involvesExternal ? 'external_gateway' : 'internal_contained',
      connector_key: input.connector_key ?? null,
      auth_mechanism: input.auth_mechanism || (involvesExternal ? 'oauth2' : 'internal_bus'),
      source_kind: input.source_kind,
      source_id: input.source_id,
      source_label: input.source_label,
      target_kind: input.target_kind,
      target_id: input.target_id,
      target_label: input.target_label,
      data_scope: input.data_scope.trim() || 'Authorized structured telemetry',
      can_read: typeof input.can_read === 'boolean' ? input.can_read : true,
      can_write: typeof input.can_write === 'boolean' ? input.can_write : false,
      allowed_actions: Array.isArray(input.allowed_actions) && input.allowed_actions.length > 0
        ? input.allowed_actions
        : ['read_metadata'],
      allowed_user_ids: Array.isArray(input.allowed_user_ids) ? input.allowed_user_ids : [],
      allowed_sector_ids: Array.isArray(input.allowed_sector_ids) ? input.allowed_sector_ids : [],
      allowed_descendant_ids: Array.isArray(input.allowed_descendant_ids)
        ? input.allowed_descendant_ids
        : input.source_kind === 'descendant_app'
          ? [input.source_id]
          : [],
      persistence_mode: input.persistence_mode === 'temporary' ? 'temporary' : 'persistent',
      expires_at: input.expires_at ?? null,
      rate_limit_rpm: Math.max(1, Math.min(600, Number(input.rate_limit_rpm) || 30)),
      daily_usage_quota: Math.max(1, Math.min(50000, Number(input.daily_usage_quota) || 500)),
      usage_count: 0,
      data_sharing_restriction:
        input.data_sharing_restriction?.trim() ||
        'Zero onward third-party sharing; protected descendant code & keys blocked.',
      last_connected_at: status === 'approved' ? now : null,
      last_error: evaluation.allowed ? null : evaluation.reasons[0] || 'Blocked by gateway.',
      revoked_at: null,
      status,
      owner_approved: status === 'approved',
      isolation_enforced: true,
      last_evaluated_at: now,
      notes: input.notes?.trim() || evaluation.reasons[0] || '',
    };

    const previousState = structuredClone(this.state);
    if (!Array.isArray(this.state.connection_channels)) {
      this.state.connection_channels = [];
    }
    this.state.connection_channels.unshift(channel);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        evaluation,
        persistenceFailed: true,
        error: this.lastPersistError || 'Connection channel registration was not committed to durable storage.',
      };
    }
    return { ok: evaluation.allowed, channel, evaluation };
  }

  public updateConnectionChannelStatus(
    channelId: string,
    patch: {
      status?: ConnectionChannelStatus;
      can_read?: boolean;
      can_write?: boolean;
      persistence_mode?: 'temporary' | 'persistent';
      expires_at?: string | null;
      rate_limit_rpm?: number;
      daily_usage_quota?: number;
      data_sharing_restriction?: string;
      allowed_user_ids?: string[];
      allowed_sector_ids?: string[];
      allowed_descendant_ids?: string[];
    },
    actor: EcosystemUser
  ): { ok: boolean; channel?: ConnectionGovernanceChannel; error?: string; persistenceFailed?: boolean } {
    if (actor.role !== 'owner') {
      return { ok: false, error: 'Only the Verified Original Owner may approve, modify, or revoke gateway channels.' };
    }
    const ch = (this.state.connection_channels || []).find((c) => c.id === channelId);
    if (!ch) return { ok: false, error: 'Connection channel not found.' };
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    if (patch.status) {
      ch.status = patch.status;
      ch.owner_approved = patch.status === 'approved';
      if (patch.status === 'revoked' || patch.status === 'blocked' || patch.status === 'suspended') {
        ch.revoked_at = patch.status === 'revoked' ? now : null;
        if (patch.status === 'suspended') {
          ch.last_error = 'Connection temporarily suspended by Original Owner.';
        }
      } else if (patch.status === 'approved') {
        ch.revoked_at = null;
        ch.last_error = null;
      }
    }
    if (typeof patch.can_read === 'boolean') ch.can_read = patch.can_read;
    if (typeof patch.can_write === 'boolean') ch.can_write = patch.can_write;
    if (patch.persistence_mode) ch.persistence_mode = patch.persistence_mode;
    if (patch.expires_at !== undefined) ch.expires_at = patch.expires_at;
    if (typeof patch.rate_limit_rpm === 'number') {
      ch.rate_limit_rpm = Math.max(1, Math.min(600, patch.rate_limit_rpm));
    }
    if (typeof patch.daily_usage_quota === 'number') {
      ch.daily_usage_quota = Math.max(1, Math.min(50000, patch.daily_usage_quota));
    }
    if (typeof patch.data_sharing_restriction === 'string') {
      ch.data_sharing_restriction = patch.data_sharing_restriction.trim();
    }
    if (Array.isArray(patch.allowed_user_ids)) ch.allowed_user_ids = patch.allowed_user_ids;
    if (Array.isArray(patch.allowed_sector_ids)) ch.allowed_sector_ids = patch.allowed_sector_ids;
    if (Array.isArray(patch.allowed_descendant_ids)) ch.allowed_descendant_ids = patch.allowed_descendant_ids;
    ch.last_evaluated_at = now;

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: patch.status === 'revoked' ? 'CONNECTION_CHANNEL_REVOKED' : 'CONNECTION_CHANNEL_UPDATED',
      severity: patch.status === 'revoked' || patch.status === 'blocked' ? 'warning' : 'info',
      resource_type: 'connection_gateway',
      resource_id: ch.id,
      outcome: 'allowed',
      details: `Owner updated channel "${ch.name}" (status=${ch.status}, read=${ch.can_read ?? true}, write=${ch.can_write ?? false}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Connection channel update was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, channel: ch };
  }

  public invokeGovernedChannelProbe(
    channelId: string,
    requestedAction: 'read' | 'write',
    actor: EcosystemUser
  ): { ok: boolean; channel?: ConnectionGovernanceChannel; evaluation: ConnectionEvaluationResult; persistenceFailed?: boolean; error?: string } {
    const now = new Date().toISOString();
    const ch = (this.state.connection_channels || []).find((c) => c.id === channelId);
    if (!ch) {
      return {
        ok: false,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_channel_revocation',
          reasons: ['Connection channel does not exist.'],
          enforced_controls: ['Channel existence check'],
          evaluated_at: now,
        },
      };
    }

    const denyChannelScope = (reason: string, control: string) => ({
      ok: false as const,
      evaluation: {
        allowed: false as const,
        decision: 'blocked_by_user_permission' as const,
        reasons: [reason],
        enforced_controls: [control],
        evaluated_at: now,
      },
    });

    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return denyChannelScope(
        'Restricted accounts cannot invoke governed connection channels.',
        'Restricted/Suspended role boundary'
      );
    }

    if (actor.role !== 'owner' && ch.allowed_user_ids && ch.allowed_user_ids.length > 0 && !ch.allowed_user_ids.includes(actor.id)) {
      return denyChannelScope(
        'Your account is not in this channel’s Owner-approved user allowlist.',
        'User allowlist filter'
      );
    }

    const usesExternalEndpoint =
      ch.source_kind === 'external_service' || ch.target_kind === 'external_service';
    if (usesExternalEndpoint && actor.permissions.can_share_external !== true) {
      return denyChannelScope(
        'External sharing requires explicit Owner-granted per-user permission.',
        'External sharing permission'
      );
    }

    if (actor.role !== 'owner') {
      const endpointSectorIds = [
        ...(ch.source_kind === 'core_sector' ? [ch.source_id] : []),
        ...(ch.target_kind === 'core_sector' ? [ch.target_id] : []),
      ];
      if (
        ch.allowed_sector_ids?.length &&
        endpointSectorIds.some((sectorId) => !ch.allowed_sector_ids!.includes(sectorId))
      ) {
        return denyChannelScope(
          'One or more channel sectors are outside the Owner-approved sector allowlist.',
          'Sector allowlist filter'
        );
      }

      const endpointDescendantIds = [
        ...(ch.source_kind === 'descendant_app' ? [ch.source_id] : []),
        ...(ch.target_kind === 'descendant_app' ? [ch.target_id] : []),
      ];
      if (
        ch.allowed_descendant_ids?.length &&
        endpointDescendantIds.some((descendantId) => !ch.allowed_descendant_ids!.includes(descendantId))
      ) {
        return denyChannelScope(
          'One or more channel descendants are outside the Owner-approved descendant allowlist.',
          'Descendant allowlist filter'
        );
      }
    }

    if (ch.allowed_actions?.length) {
      const permittedActions = requestedAction === 'read'
        ? ['read', 'read_metadata', 'read_status', 'read_public_status']
        : ['write', 'write_state', 'write_metadata'];
      if (!ch.allowed_actions.some((action) => permittedActions.includes(action))) {
        return denyChannelScope(
          `The channel action allowlist does not permit ${requestedAction} operations.`,
          'Action allowlist filter'
        );
      }
    }

    if (ch.status !== 'approved' || !ch.owner_approved || ch.revoked_at) {
      const previousState = structuredClone(this.state);
      ch.last_error = `Channel is ${ch.status}; Owner approval required.`;
      const audit = this.pushAuditNoPersist(this.state, {
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'CONNECTION_PROBE_DENIED',
        severity: 'warning',
        resource_type: 'connection_gateway',
        resource_id: ch.id,
        outcome: 'denied',
        details: `Denied ${requestedAction} via "${ch.name}": status=${ch.status}.`,
      });
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Connection denial diagnostic was not committed to durable storage.', evaluation: {
          allowed: false, decision: 'blocked_by_channel_revocation', reasons: ['Channel is not Owner-approved.'], enforced_controls: ['Owner approval & revocation gate'], evaluated_at: now,
        } };
      }
      void syncAuditLogToSupabase(audit);
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_channel_revocation',
          reasons: [`Channel "${ch.name}" is ${ch.status} and cannot process requests.`],
          enforced_controls: ['Owner approval & revocation gate'],
          evaluated_at: now,
        },
      };
    }

    if (ch.expires_at && new Date(ch.expires_at).getTime() < Date.now()) {
      const previousState = structuredClone(this.state);
      ch.last_error = 'Temporary permission expired.';
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Expired-channel diagnostic was not committed.', evaluation: { allowed: false, decision: 'blocked_by_expiration_or_quota', reasons: ['Channel permission grant has expired.'], enforced_controls: ['Permission expiration timer'], evaluated_at: now } };
      }
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_expiration_or_quota',
          reasons: ['Channel permission grant has expired; Owner renewal required.'],
          enforced_controls: ['Permission expiration timer'],
          evaluated_at: now,
        },
      };
    }

    const used = ch.usage_count ?? 0;
    const quota = ch.daily_usage_quota ?? 500;
    if (used >= quota) {
      const previousState = structuredClone(this.state);
      ch.last_error = `Daily quota reached (${used}/${quota}).`;
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Quota diagnostic was not committed.', evaluation: { allowed: false, decision: 'blocked_by_expiration_or_quota', reasons: ['Daily usage quota exhausted.'], enforced_controls: ['Rate & usage quota limiter'], evaluated_at: now } };
      }
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_expiration_or_quota',
          reasons: [`Daily usage quota exhausted (${used}/${quota}).`],
          enforced_controls: ['Rate & usage quota limiter'],
          evaluated_at: now,
        },
      };
    }

    if (requestedAction === 'read' && ch.can_read === false) {
      const previousState = structuredClone(this.state);
      ch.last_error = 'Read action denied on write-only channel.';
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Read-denial diagnostic was not committed.', evaluation: { allowed: false, decision: 'blocked_by_user_permission', reasons: ['Channel read is disabled.'], enforced_controls: ['Minimum least-privilege read/write scope'], evaluated_at: now } };
      }
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_user_permission',
          reasons: ['Channel is scoped with read disabled (can_read=false).'],
          enforced_controls: ['Minimum least-privilege read/write scope'],
          evaluated_at: now,
        },
      };
    }

    if (requestedAction === 'write' && ch.can_write === false) {
      const previousState = structuredClone(this.state);
      ch.last_error = 'Write action denied on read-only channel.';
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Write-denial diagnostic was not committed.', evaluation: { allowed: false, decision: 'blocked_by_user_permission', reasons: ['Channel write is disabled.'], enforced_controls: ['Minimum least-privilege read/write scope'], evaluated_at: now } };
      }
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_user_permission',
          reasons: ['Channel is scoped read-only (can_write=false).'],
          enforced_controls: ['Minimum least-privilege read/write scope'],
          evaluated_at: now,
        },
      };
    }

    const rpmLimit = ch.rate_limit_rpm ?? 30;
    const nowMs = Date.now();
    const recentHits = (this.channelRequestTimestamps.get(ch.id) || []).filter(
      (ts) => nowMs - ts < 60_000
    );
    if (recentHits.length >= rpmLimit) {
      const previousState = structuredClone(this.state);
      ch.last_error = `Rate limit exceeded (${recentHits.length}/${rpmLimit} RPM).`;
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Rate-limit diagnostic was not committed.', evaluation: { allowed: false, decision: 'blocked_by_expiration_or_quota', reasons: ['Per-minute rate limit exceeded.'], enforced_controls: ['Sliding 60s RPM rate limiter'], evaluated_at: now } };
      }
      return {
        ok: false,
        channel: ch,
        evaluation: {
          allowed: false,
          decision: 'blocked_by_expiration_or_quota',
          reasons: [`Per-minute rate limit exceeded (${rpmLimit} RPM).`],
          enforced_controls: ['Sliding 60s RPM rate limiter'],
          evaluated_at: now,
        },
      };
    }
    recentHits.push(nowMs);
    this.channelRequestTimestamps.set(ch.id, recentHits);

    const preEvaluationState = structuredClone(this.state);
    this.lastRecordAuditPersisted = true;
    const baseEval = this.evaluateConnectionRequest(
      {
        direction: ch.direction,
        source_kind: ch.source_kind,
        source_id: ch.source_id,
        target_kind: ch.target_kind,
        target_id: ch.target_id,
      },
      actor
    );
    if (!Boolean(this.lastRecordAuditPersisted)) {
      this.restoreStateAfterFailedPersistence(preEvaluationState);
      return {
        ok: false,
        persistenceFailed: true,
        channel: (this.state.connection_channels || []).find((item) => item.id === channelId),
        evaluation: {
          ...baseEval,
          allowed: false,
          decision: 'blocked_by_expiration_or_quota',
          reasons: ['The connection policy evaluation could not be durably audited; operation denied.'],
          enforced_controls: [...baseEval.enforced_controls, 'Durable policy audit'],
        },
      };
    }
    if (!baseEval.allowed) {
      const previousState = structuredClone(this.state);
      ch.last_error = baseEval.reasons[0] || 'Policy blocked';
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Policy-denial diagnostic was not committed.', channel: (this.state.connection_channels || []).find((item) => item.id === channelId), evaluation: baseEval };
      }
      return { ok: false, channel: ch, evaluation: baseEval };
    }

    const previousState = structuredClone(this.state);
    const previousRequestTimestamps = [...(this.channelRequestTimestamps.get(ch.id) || [])];
    ch.usage_count = used + 1;
    ch.last_connected_at = now;
    ch.last_error = null;
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'CONNECTION_GATEWAY_EXECUTED',
      severity: 'info',
      resource_type: 'connection_gateway',
      resource_id: ch.id,
      outcome: 'allowed',
      details: `Verified ${requestedAction} boundary check on "${ch.name}" (${ch.usage_count}/${quota}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      if (previousRequestTimestamps.length) this.channelRequestTimestamps.set(ch.id, previousRequestTimestamps);
      else this.channelRequestTimestamps.delete(ch.id);
      return {
        ok: false,
        persistenceFailed: true,
        channel: (this.state.connection_channels || []).find((item) => item.id === channelId),
        evaluation: {
          ...baseEval,
          allowed: false,
          decision: 'blocked_by_expiration_or_quota',
          reasons: ['The connection operation was not committed to durable storage; retry safely.'],
          enforced_controls: [...(baseEval.enforced_controls || []), 'Durable usage accounting'],
        },
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, channel: ch, evaluation: baseEval };
  }

  // ---------------------------------------------------------------------------
  // Per-User Desktop OS Preferences & System Telemetry
  // ---------------------------------------------------------------------------
  public getDesktopPreferences(userId: string): DesktopUserPreferences {
    const now = new Date().toISOString();
    const map = this.state.desktop_preferences || {};
    return map[userId] || createDefaultDesktopPrefs(now);
  }

  public updateDesktopPreferences(
    userId: string,
    patch: Partial<DesktopUserPreferences>
  ): DesktopUserPreferences {
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    if (!this.state.desktop_preferences) {
      this.state.desktop_preferences = {};
    }
    const current = this.getDesktopPreferences(userId);
    const validThemes: DesktopThemeId[] = [
      'sovereign-obsidian',
      'quantum-cryostat',
      'afekaye-amber',
      'lunar-slate',
    ];
    const next: DesktopUserPreferences = {
      theme: patch.theme && validThemes.includes(patch.theme) ? patch.theme : current.theme,
      pinned_app_ids: Array.isArray(patch.pinned_app_ids)
        ? patch.pinned_app_ids.filter((x): x is string => typeof x === 'string').slice(0, 24)
        : current.pinned_app_ids,
      desktop_shortcut_ids: Array.isArray(patch.desktop_shortcut_ids)
        ? patch.desktop_shortcut_ids.filter((x): x is string => typeof x === 'string').slice(0, 32)
        : current.desktop_shortcut_ids,
      recent_app_ids: Array.isArray(patch.recent_app_ids)
        ? patch.recent_app_ids.filter((x): x is string => typeof x === 'string').slice(0, 12)
        : current.recent_app_ids,
      favorite_app_ids: Array.isArray(patch.favorite_app_ids)
        ? patch.favorite_app_ids.filter((x): x is string => typeof x === 'string').slice(0, 24)
        : current.favorite_app_ids,
      compact_dock: typeof patch.compact_dock === 'boolean' ? patch.compact_dock : current.compact_dock,
      show_desktop_clock_widget:
        typeof patch.show_desktop_clock_widget === 'boolean'
          ? patch.show_desktop_clock_widget
          : current.show_desktop_clock_widget,
      updated_at: now,
    };
    this.state.desktop_preferences[userId] = next;
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      throw new Error(
        this.lastPersistError || 'Desktop preference update was not committed to durable storage.'
      );
    }
    return next;
  }

  public getSystemTelemetry(): SystemTelemetryReport {
    const mem = process.memoryUsage();
    return {
      server_time: new Date().toISOString(),
      uptime_seconds: Math.round(process.uptime()),
      node_version: process.version,
      memory_mb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heap_used: Math.round(mem.heapUsed / 1024 / 1024),
        heap_total: Math.round(mem.heapTotal / 1024 / 1024),
      },
      counts: {
        users: this.state.users.length,
        sectors: this.state.sectors.length,
        descendants: this.state.descendants.length,
        quantum_experiments: this.state.quantum_experiments.length,
        re_cases: this.state.reverse_engineering_cases.length,
        audit_logs: this.state.audit_logs.length,
        connection_channels: (this.state.connection_channels || []).length,
      },
      supabase_configured: isSupabaseConfigured(),
      gemini_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      revoked_sessions_count: this.state.revoked_session_ids.length,
    };
  }

  public listAuditLogs(user: EcosystemUser): AuditLogEntry[] {
    if (user.role === 'owner') return this.state.audit_logs.slice(0, 120);
    return this.state.audit_logs.filter((l) => l.actor_id === user.id).slice(0, 40);
  }

  public getAuditArchiveStatus(): AuditArchiveStatus {
    const readSnapshot = () => readAuditArchiveSummary(
      this.auditArchiveDir,
      this.state.audit_logs.length,
      this.lastAuditArchiveError,
      undefined,
      this.nativeAuditDirectory ?? undefined,
      this.nativeStoreTransactions ?? undefined,
    );
    return this.nativeStoreTransactions
      ? this.runWithConsistentReadSnapshot(readSnapshot)
      : readSnapshot();
  }

  public listArchivedAuditLogs(
    owner: EcosystemUser,
    limit = 200
  ): {
    ok: boolean;
    entries?: AuditLogEntry[];
    status?: AuditArchiveStatus;
    errors?: string[];
    error?: string;
  } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may inspect archived audit logs.' };
    }
    const readSnapshot = () => {
      const readRes = readArchivedAuditEntries(this.auditArchiveDir, limit, this.nativeAuditDirectory ?? undefined, this.nativeStoreTransactions ?? undefined);
      return {
        ok: true,
        entries: readRes.entries,
        errors: readRes.errors,
        status: this.getAuditArchiveStatus(),
      };
    };
    return this.nativeStoreTransactions
      ? this.runWithConsistentReadSnapshot(readSnapshot)
      : readSnapshot();
  }

  public listHydrationConflicts(owner: EcosystemUser): HydrationConflictRecord[] {
    if (owner.role !== 'owner') return [];
    return this.state.sync_conflicts || [];
  }

  public resolveHydrationConflict(
    conflictId: string,
    choice: 'kept_local' | 'accepted_remote',
    owner: EcosystemUser
  ): { ok: boolean; conflict?: HydrationConflictRecord; error?: string } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may resolve sync conflicts.' };
    }
    const conflicts = this.state.sync_conflicts || [];
    const target = conflicts.find((c) => c.id === conflictId);
    if (!target) return { ok: false, error: 'Sync conflict record not found.' };

    const previousState = structuredClone(this.state);
    const previousSeals = new Map(this.descendantSeals);
    if (choice === 'accepted_remote' && target.remote_snapshot) {
      if (target.entity_type === 'descendant') {
        const snap = target.remote_snapshot as DescendantApp;
        const idx = this.state.descendants.findIndex((d) => d.id === target.entity_id);
        const restored: DescendantApp = {
          ...snap,
          ecosystem_face:
            snap.ecosystem_face ||
            (idx >= 0 ? this.state.descendants[idx].ecosystem_face : undefined) ||
            'positive',
        };
        if (idx >= 0) {
          this.state.descendants[idx] = restored;
        } else {
          this.state.descendants.push(restored);
        }
        this.descendantSeals.set(restored.id, signDescendantManifest(restored));
        if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
        this.state.sync_revisions.descendants = (this.state.sync_revisions.descendants || 1) + 1;
      } else if (target.entity_type === 'sector') {
        const snap = target.remote_snapshot as EcosystemSector;
        const idx = this.state.sectors.findIndex((s) => s.id === target.entity_id);
        if (idx >= 0) this.state.sectors[idx] = snap;
      } else if (target.entity_type === 'policy') {
        const snap = target.remote_snapshot as PlatformPolicies;
        this.state.policies = { ...this.state.policies, ...snap };
      }
    }

    target.resolved = true;
    target.resolved_at = new Date().toISOString();
    target.resolved_by = owner.email;
    target.resolution_choice = choice;

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'SYNC_CONFLICT_RESOLVED',
      severity: 'info',
      resource_type: target.entity_type,
      resource_id: target.entity_id,
      outcome: 'allowed',
      details: `Owner resolved ${target.entity_type} hydration conflict (${target.conflict_kind}) with choice="${choice}".`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      this.descendantSeals.clear();
      for (const [id, seal] of previousSeals) this.descendantSeals.set(id, seal);
      return {
        ok: false,
        error: this.lastPersistError || 'Sync conflict resolution was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    const committedConflict = this.state.sync_conflicts?.find((item) => item.id === conflictId);
    return { ok: true, conflict: committedConflict };
  }

  public recordAudit(entry: Omit<AuditLogEntry, 'id' | 'created_at'>): AuditLogEntry {
    const full: AuditLogEntry = {
      ...entry,
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    };
    this.state.audit_logs.unshift(full);
    this.enforceAuditRetentionWithArchival(this.state);
    // Never publish an audit event remotely before its local state write succeeds.
    // A later successful state commit can still include this in-memory audit entry.
    const persisted = this.persistToDisk();
    this.lastRecordAuditPersisted = this.lastRecordAuditPersisted && persisted;
    if (persisted) {
      void syncAuditLogToSupabase(full);
    }
    return full;
  }

  /** Commit a standalone security/audit event and expose whether its local write succeeded. */
  public recordAuditDurably(
    entry: Omit<AuditLogEntry, 'id' | 'created_at'>
  ): { audit: AuditLogEntry; persisted: boolean } {
    const previousState = structuredClone(this.state);
    this.lastRecordAuditPersisted = true;
    const audit = this.recordAudit(entry);
    const persisted = this.lastRecordAuditPersisted;
    if (!persisted) {
      // A durable-only audit (for example, successful authentication) must not
      // linger in memory after its commit fails and later hitchhike on an
      // unrelated successful write. Preserve only the explicit failure diagnostic.
      const failureAudit = this.state.audit_logs.find(
        (item) => item.event_type === 'PERSISTENCE_WRITE_FAILED'
      );
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((item) => item.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      this.lastRecordAuditPersisted = false;
    }
    return { audit, persisted };
  }

  private commitHydratedState(nextState: RecursiveEarthState): { ok: boolean; error?: string } {
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    this.state = nextState;
    this.descendantSeals.clear();
    for (const descendant of this.state.descendants) {
      this.descendantSeals.set(descendant.id, signDescendantManifest(descendant));
    }

    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      this.descendantSeals.clear();
      for (const descendant of this.state.descendants) {
        this.descendantSeals.set(descendant.id, signDescendantManifest(descendant));
      }
      return {
        ok: false,
        error: this.lastPersistError || 'Hydrated state was not committed to durable storage.',
      };
    }
    return { ok: true };
  }

  public async getSupabaseStatus(): Promise<SupabaseStatusReport> {
    return probeSupabaseStatus();
  }

  public async hydrateAndSyncSupabase(): Promise<{
    status: SupabaseStatusReport;
    backupFailed?: boolean;
    persistenceFailed?: boolean;
    error?: string;
    mergedCounts: Record<string, number>;
    rejectedRemoteCounts?: Record<string, number>;
    conflictsDetected?: number;
  }> {
    const status = await probeSupabaseStatus();
    if (!status.connected || !status.tablesReady) {
      return { status, mergedCounts: {} };
    }

    // 1. Pull remote existing records safely without allowing stale remote snapshots to clobber newer local history
    const remote = await fetchSupabaseSnapshot();
    let mergedCounts: Record<string, number> = {
      profiles: 0,
      sectors: 0,
      descendants: 0,
      reverse_engineering_cases: 0,
      quantum_experiments: 0,
      afekaye_sessions: 0,
      audit_logs: 0,
    };
    let rejectedRemoteCounts: Record<string, number> = {};
    let conflictsDetected = 0;

    if (remote) {
      const preSyncBackup = this.createPreOperationBackup(
        'pre_supabase_sync',
        this.state.owner_email || resolveValidOwnerEmail(),
        'hydrateAndSyncSupabase(safe_lineage_merge)'
      );
      if (!preSyncBackup) {
        return {
          status,
          mergedCounts: {},
          backupFailed: true,
          error: 'Supabase hydration aborted because the mandatory pre-sync backup failed.',
        };
      }
      const mergeOut = mergeHydratedStateSafely(this.state, remote);
      mergedCounts = mergeOut.mergedCounts;
      rejectedRemoteCounts = mergeOut.rejectedRemoteCounts;
      conflictsDetected = mergeOut.conflicts.length;

      this.enforceAuditRetentionWithArchival(mergeOut.nextState);

      if (conflictsDetected > 0) {
        this.pushAuditNoPersist(mergeOut.nextState, {
          actor_id: null,
          actor_email: mergeOut.nextState.owner_email || resolveValidOwnerEmail(),
          event_type: 'SUPABASE_HYDRATION_CONFLICTS_DETECTED',
          severity: 'warning',
          resource_type: 'sync',
          resource_id: null,
          outcome: 'recorded',
          details: `Protected newer/divergent local state during Supabase hydration (${conflictsDetected} conflict(s) recorded for Founder review).`,
        });
      }

      const commit = this.commitHydratedState(mergeOut.nextState);
      if (!commit.ok) {
        return {
          status,
          mergedCounts: {},
          rejectedRemoteCounts,
          conflictsDetected,
          persistenceFailed: true,
          error: commit.error || 'Supabase hydration stopped because local persistence failed.',
        };
      }
    }

    // 2. Non-destructively ensure local records not yet in Supabase exist remotely (ignoreDuplicates = true)
    for (const u of this.state.users) {
      await syncProfileToSupabase(this.sanitizeUser(u), true);
    }
    await syncPoliciesToSupabase(this.state.policies, true);
    for (const s of this.state.sectors) {
      await syncSectorToSupabase(s, true);
    }
    for (const d of this.state.descendants) {
      await syncDescendantToSupabase(d, true);
    }
    for (const r of this.state.reverse_engineering_cases) {
      await syncReCaseToSupabase(r, true);
    }
    for (const q of this.state.quantum_experiments) {
      await syncQuantumExperimentToSupabase(q, true);
    }
    const ownerId = this.getOwnerId();
    for (const a of this.state.afekaye_sessions) {
      await syncAfekayeSessionToSupabase(a, ownerId, true);
    }
    for (const l of this.state.audit_logs.slice(0, 50)) {
      await syncAuditLogToSupabase(l);
    }

    const updatedStatus = await probeSupabaseStatus();
    return { status: updatedStatus, mergedCounts, rejectedRemoteCounts, conflictsDetected };
  }

  // ---------------------------------------------------------------------------
  // Anti-Reverse-Engineering Security, Signing & Anomaly Governance
  // ---------------------------------------------------------------------------
  public getAntiRePolicy(): AntiReverseEngineeringPolicy {
    if (!this.state.anti_re_policy) {
      this.state.anti_re_policy = createDefaultAntiRePolicy();
    }
    return this.state.anti_re_policy;
  }

  public updateAntiRePolicy(
    patch: Partial<AntiReverseEngineeringPolicy>,
    actor: EcosystemUser
  ): { ok: boolean; policy?: AntiReverseEngineeringPolicy; error?: string } {
    const previousState = structuredClone(this.state);
    const current = this.getAntiRePolicy();
    const next: AntiReverseEngineeringPolicy = {
      lock_native_language_internals:
        typeof patch.lock_native_language_internals === 'boolean'
          ? patch.lock_native_language_internals
          : current.lock_native_language_internals,
      block_non_owner_source_access:
        typeof patch.block_non_owner_source_access === 'boolean'
          ? patch.block_non_owner_source_access
          : current.block_non_owner_source_access,
      require_signed_descendants:
        typeof patch.require_signed_descendants === 'boolean'
          ? patch.require_signed_descendants
          : current.require_signed_descendants,
      enable_anomaly_rate_limiting:
        typeof patch.enable_anomaly_rate_limiting === 'boolean'
          ? patch.enable_anomaly_rate_limiting
          : current.enable_anomaly_rate_limiting,
      enable_temporary_isolation:
        typeof patch.enable_temporary_isolation === 'boolean'
          ? patch.enable_temporary_isolation
          : current.enable_temporary_isolation,
      block_external_ai_extraction:
        typeof patch.block_external_ai_extraction === 'boolean'
          ? patch.block_external_ai_extraction
          : current.block_external_ai_extraction,
      enumeration_threshold_rpm:
        typeof patch.enumeration_threshold_rpm === 'number'
          ? Math.max(4, Math.min(120, patch.enumeration_threshold_rpm))
          : current.enumeration_threshold_rpm,
      isolation_cooldown_seconds:
        typeof patch.isolation_cooldown_seconds === 'number'
          ? Math.max(30, Math.min(3600, patch.isolation_cooldown_seconds))
          : current.isolation_cooldown_seconds,
      updated_at: new Date().toISOString(),
    };
    this.state.anti_re_policy = next;
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'ANTI_RE_POLICY_UPDATED',
      severity: 'warning',
      resource_type: 'ip_protection',
      resource_id: 'anti_re_policy',
      outcome: 'allowed',
      details: `Owner updated Anti-RE policy (signed=${next.require_signed_descendants}, lockInternals=${next.lock_native_language_internals}, rateLimit=${next.enable_anomaly_rate_limiting}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        error: this.lastPersistError || 'Anti-RE policy update was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, policy: next };
  }

  public verifyDescendantIntegrity(descendantId: string): DescendantIntegrityCheck {
    const desc = this.getDescendantById(descendantId);
    if (!desc) {
      return {
        descendant_id: descendantId,
        descendant_name: 'Unknown',
        signed: false,
        signature_valid: false,
        content_sha256: '',
        tampered: true,
        verified_at: new Date().toISOString(),
        message: 'Descendant application not found.',
      };
    }
    const seal = this.descendantSeals.get(desc.id) || null;
    return verifyDescendantManifestSeal(desc, seal);
  }

  public getDescendantSeal(descendantId: string): SignedDescendantSeal | null {
    return this.descendantSeals.get(descendantId) || null;
  }

  public executeInterDescendantBridgeCall(
    sourceDescId: string,
    targetDescId: string,
    requestedAction: 'read_public_status' | 'read_source_internals',
    actor: EcosystemUser
  ): {
    ok: boolean;
    error?: string;
    persistenceFailed?: boolean;
    payload?: Record<string, unknown>;
  } {
    const sourceDesc = this.getDescendantById(sourceDescId);
    const targetDesc = this.getDescendantById(targetDescId);
    if (!sourceDesc || !targetDesc) {
      return { ok: false, error: 'Source or target descendant application not found.' };
    }
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot invoke inter-descendant bridge calls.' };
    }

    if (actor.role !== 'owner') {
      const visibleDescendantIds = new Set(this.listDescendantsForUser(actor).map((item) => item.id));
      if (!visibleDescendantIds.has(sourceDescId) || !visibleDescendantIds.has(targetDescId)) {
        const incident = this.recordSecurityIncident({
          category: 'inter_descendant_leak_blocked',
          severity: 'warning',
          actor_id: actor.id,
          actor_email: actor.email,
          source_ip: 'internal',
          endpoint: `/api/descendants/${sourceDescId}/bridge-call`,
          details: 'Blocked direct-ID bridge request because one or both descendants are not visible to the actor.',
          action_taken: 'blocked_403',
        });
        return {
          ok: false,
          persistenceFailed: incident.persistenceFailed === true,
          error: 'Access denied: one or both descendants are not available to your account.',
        };
      }
    }

    if (requestedAction === 'read_source_internals') {
      const hasException =
        actor.role === 'owner' ||
        this.hasActiveIpException(actor.id, 'descendant_manifest', targetDesc.id);
      if (!hasException) {
        const incident = this.recordSecurityIncident({
          category: 'inter_descendant_leak_blocked',
          severity: 'critical',
          actor_id: actor.id,
          actor_email: actor.email,
          source_ip: 'internal',
          endpoint: `/api/descendants/${sourceDescId}/bridge-call`,
          details: `Blocked inter-descendant source inspection from "${sourceDesc.name}" to "${targetDesc.name}".`,
          action_taken: 'blocked_403',
        });
        return {
          ok: false,
          persistenceFailed: incident.persistenceFailed === true,
          error:
            'Inter-descendant source code, compiler, and private library inspection is strictly prohibited without an explicit Owner exception.',
        };
      }
    }

    const approvedChannel = (this.state.connection_channels || []).find(
      (c) =>
        c.status === 'approved' &&
        c.owner_approved &&
        !c.revoked_at &&
        c.direction === 'internal_to_internal' &&
        ((c.source_id === sourceDescId && c.target_id === targetDescId) ||
          (c.source_id === targetDescId && c.target_id === sourceDescId))
    );

    if (!approvedChannel && actor.role !== 'owner') {
      const incident = this.recordSecurityIncident({
        category: 'inter_descendant_leak_blocked',
        severity: 'warning',
        actor_id: actor.id,
        actor_email: actor.email,
        source_ip: 'internal',
        endpoint: `/api/descendants/${sourceDescId}/bridge-call`,
        details: `Denied unapproved internal channel between "${sourceDesc.name}" and "${targetDesc.name}".`,
        action_taken: 'blocked_403',
      });
      return {
        ok: false,
        persistenceFailed: incident.persistenceFailed === true,
        error: 'Inter-descendant interface requires an explicit Owner-approved internal governance channel.',
      };
    }

    if (approvedChannel) {
      const probe = this.invokeGovernedChannelProbe(approvedChannel.id, 'read', actor);
      if (!probe.ok) {
        return { ok: false, error: probe.evaluation.reasons.join(' ') };
      }
    }

    const safeTarget = this.sanitizeDescendantForActor(targetDesc, actor);
    return {
      ok: true,
      payload: {
        bridge_verified: true,
        source_descendant: sourceDesc.name,
        target_descendant: safeTarget.name,
        target_version: safeTarget.version,
        interface_status: 'contained_active',
        modules_exposed: safeTarget.blueprint_spec.modules,
        source_code_exposed: false,
      },
    };
  }

  public getActiveActorIsolation(actorKey: string): ActorIsolationState | null {
    const map = this.state.actor_isolations || {};
    const entry = map[actorKey];
    if (!entry || !entry.active) return null;
    if (new Date(entry.isolated_until).getTime() <= Date.now()) {
      const previousState = structuredClone(this.state);
      entry.active = false;
      if (!this.persistToDisk()) {
        this.restoreStateAfterFailedPersistence(previousState);
        // Expiry is not effective until durably committed: retain the active
        // isolation so a transient disk failure cannot silently lift a restriction.
        return this.state.actor_isolations?.[actorKey] || entry;
      }
      return null;
    }
    return entry;
  }

  public clearActorIsolation(
    actorKey: string,
    owner: EcosystemUser
  ): { ok: boolean; error?: string; notFound?: boolean; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only the Verified Original Owner may clear actor isolation.' };
    }
    const map = this.state.actor_isolations || {};
    if (!map[actorKey]) return { ok: false, notFound: true, error: 'Actor isolation not found.' };

    const previousState = structuredClone(this.state);
    map[actorKey].active = false;
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'ACTOR_ISOLATION_RELEASED',
      severity: 'info',
      resource_type: 'ip_protection',
      resource_id: actorKey,
      outcome: 'allowed',
      details: `Owner cleared temporary isolation for actor key ${actorKey}.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Actor isolation release was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true };
  }

  public recordSecurityIncident(params: {
    category: SecurityIncidentCategory;
    severity: 'warning' | 'critical';
    actor_id: string | null;
    actor_email: string;
    source_ip: string;
    endpoint: string;
    details: string;
    action_taken: SecurityIncidentRecord['action_taken'];
    trackAnomaly?: boolean;
  }): {
    incident: SecurityIncidentRecord;
    anomalyTriggeredRateLimit: boolean;
    temporaryIsolationApplied: boolean;
    persistenceFailed?: boolean;
  } {
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const incident: SecurityIncidentRecord = {
      id: crypto.randomUUID(),
      category: params.category,
      severity: params.severity,
      actor_id: params.actor_id,
      actor_email: params.actor_email,
      source_ip: params.source_ip,
      endpoint: params.endpoint,
      details: params.details,
      action_taken: params.action_taken,
      created_at: now,
    };

    if (!Array.isArray(this.state.security_incidents)) {
      this.state.security_incidents = [];
    }
    this.state.security_incidents.unshift(incident);
    if (this.state.security_incidents.length > 300) {
      this.state.security_incidents = this.state.security_incidents.slice(0, 300);
    }

    let anomalyTriggeredRateLimit = false;
    let temporaryIsolationApplied = false;

    const policy = this.getAntiRePolicy();
    if (params.trackAnomaly && params.actor_email !== this.state.owner_email) {
      const actorKey = params.actor_id || `ip:${params.source_ip}`;
      const res = this.anomalyMonitor.recordSuspiciousProbe(
        actorKey,
        policy.enumeration_threshold_rpm
      );
      anomalyTriggeredRateLimit = policy.enable_anomaly_rate_limiting && res.shouldRateLimit429;
      if (policy.enable_temporary_isolation && res.shouldIsolateTemporarily) {
        if (!this.state.actor_isolations) {
          this.state.actor_isolations = {};
        }
        const existing = this.state.actor_isolations[actorKey];
        const until = new Date(
          Date.now() + policy.isolation_cooldown_seconds * 1000
        ).toISOString();
        this.state.actor_isolations[actorKey] = {
          actor_key: actorKey,
          actor_email: params.actor_email,
          reason: `Auto-isolation (${res.probeCountInWindow} suspicious probes/min): ${params.category}`,
          isolated_until: until,
          strike_count: (existing?.strike_count || 0) + 1,
          active: true,
        };
        temporaryIsolationApplied = true;
      }
    }

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: params.actor_id,
      actor_email: params.actor_email,
      event_type: `SEC_${params.category.toUpperCase()}`,
      severity: params.severity,
      resource_type: 'anti_re_defense',
      resource_id: incident.id,
      outcome: 'denied',
      details: `${params.details} (action=${params.action_taken})`,
    });

    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        incident,
        anomalyTriggeredRateLimit,
        temporaryIsolationApplied: false,
        persistenceFailed: true,
      };
    }
    void syncAuditLogToSupabase(audit);
    return { incident, anomalyTriggeredRateLimit, temporaryIsolationApplied };
  }

  public grantIpException(
    input: {
      user_id: string;
      scope: IpResearchException['scope'];
      target_descendant_id?: string | null;
      justification: string;
      hours_valid: number;
    },
    owner: EcosystemUser
  ): { ok: boolean; exception?: IpResearchException; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may grant IP exceptions.' };
    }
    const targetUser = this.state.users.find((u) => u.id === input.user_id);
    if (!targetUser) {
      return { ok: false, error: 'Target user not found.' };
    }
    const hours = Math.max(1, Math.min(168, Number(input.hours_valid) || 4));
    const now = new Date();
    const previousState = structuredClone(this.state);
    const record: IpResearchException = {
      id: crypto.randomUUID(),
      user_id: targetUser.id,
      user_email: targetUser.email,
      scope: input.scope,
      target_descendant_id: input.target_descendant_id || null,
      justification: input.justification.trim() || 'Owner-authorized research inspection',
      expires_at: new Date(now.getTime() + hours * 3600 * 1000).toISOString(),
      granted_by: owner.email,
      granted_at: now.toISOString(),
      revoked: false,
    };
    if (!Array.isArray(this.state.ip_exceptions)) {
      this.state.ip_exceptions = [];
    }
    this.state.ip_exceptions.unshift(record);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OWNER_IP_EXCEPTION_GRANTED',
      severity: 'warning',
      resource_type: 'ip_protection',
      resource_id: record.id,
      outcome: 'allowed',
      details: `Owner granted time-bound ${record.scope} exception to ${targetUser.email} for ${hours}h.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'IP exception grant was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, exception: record };
  }

  public revokeIpException(exceptionId: string, owner: EcosystemUser): {
    ok: boolean;
    error?: string;
    notFound?: boolean;
    persistenceFailed?: boolean;
  } {
    if (owner.role !== 'owner') return { ok: false, error: 'Only the Verified Original Owner may revoke IP exceptions.' };
    const found = (this.state.ip_exceptions || []).find((e) => e.id === exceptionId);
    if (!found) return { ok: false, notFound: true, error: 'IP exception not found.' };
    const previousState = structuredClone(this.state);
    found.revoked = true;
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OWNER_IP_EXCEPTION_REVOKED',
      severity: 'warning',
      resource_type: 'ip_protection',
      resource_id: found.id,
      outcome: 'allowed',
      details: `Owner revoked IP research exception for ${found.user_email}.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'IP exception revocation was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true };
  }

  public getIpProtectionSnapshot() {
    const isolations = Object.values(this.state.actor_isolations || {}).filter(
      (i) => i.active && new Date(i.isolated_until).getTime() > Date.now()
    );
    return {
      policy: this.getAntiRePolicy(),
      vault_integrity: verifyIpVaultIntegrity(),
      protected_ip_artifacts: listProtectedIpSummaries(),
      bundle_integrity: verifyProductionBundleIntegrity(),
      descendant_integrity: this.state.descendants.map((d) =>
        this.verifyDescendantIntegrity(d.id)
      ),
      incidents: (this.state.security_incidents || []).slice(0, 80),
      active_isolations: isolations,
      exceptions: (this.state.ip_exceptions || []).slice(0, 40),
    };
  }

  // ---------------------------------------------------------------------------
  // Dual-Ecosystem (POSITIVE, NEGATIVE, BALANCE) Architecture & Governance
  // ---------------------------------------------------------------------------
  public getEcosystemConfigs(): Record<PrimaryEcosystemId, EcosystemFaceConfig> {
    if (!this.state.ecosystem_configs) {
      this.state.ecosystem_configs = createDefaultEcosystemConfigs(new Date().toISOString());
    }
    return this.state.ecosystem_configs;
  }

  public getDualEcosystemSnapshot(user: EcosystemUser) {
    const isOwner = user.role === 'owner';
    return {
      ecosystem_configs: this.getEcosystemConfigs(),
      sandbox_simulations: (this.state.sandbox_simulations || [])
        .filter((record) => isOwner || record.created_by === user.email)
        .slice(0, 40),
      balance_reports: (this.state.balance_reports || [])
        .filter((record) => isOwner || record.created_by === user.email)
        .slice(0, 40),
      ecosystem_checkpoints: (this.state.ecosystem_checkpoints || [])
        .filter((checkpoint) => isOwner || checkpoint.created_by === user.email)
        .slice(0, 30),
    };
  }

  public updateEcosystemConfig(
    face: PrimaryEcosystemId,
    patch: Partial<
      Pick<
        EcosystemFaceConfig,
        | 'status'
        | 'cpu_quota_pct'
        | 'memory_quota_mb'
        | 'storage_quota_mb'
        | 'allow_autonomous_experiments'
        | 'allow_destructive_sandbox'
        | 'policy_notes'
      >
    >,
    owner: EcosystemUser
  ): { ok: boolean; config?: EcosystemFaceConfig; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may reconfigure ecosystem faces.' };
    }
    const previousState = structuredClone(this.state);
    const configs = this.getEcosystemConfigs();
    const target = configs[face];
    if (!target) return { ok: false, error: 'Invalid ecosystem face.' };

    if (patch.status && ['active', 'paused', 'isolated'].includes(patch.status)) {
      target.status = patch.status;
    }
    if (typeof patch.cpu_quota_pct === 'number') {
      target.cpu_quota_pct = Math.max(5, Math.min(95, Math.round(patch.cpu_quota_pct)));
    }
    if (typeof patch.memory_quota_mb === 'number') {
      target.memory_quota_mb = Math.max(256, Math.min(16384, Math.round(patch.memory_quota_mb)));
    }
    if (typeof patch.storage_quota_mb === 'number') {
      target.storage_quota_mb = Math.max(256, Math.min(32768, Math.round(patch.storage_quota_mb)));
    }
    if (typeof patch.allow_autonomous_experiments === 'boolean') {
      target.allow_autonomous_experiments = patch.allow_autonomous_experiments;
    }
    if (typeof patch.allow_destructive_sandbox === 'boolean') {
      target.allow_destructive_sandbox = patch.allow_destructive_sandbox;
    }
    if (typeof patch.policy_notes === 'string') {
      target.policy_notes = patch.policy_notes.trim().slice(0, 400);
    }
    target.updated_at = new Date().toISOString();

    this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'DUAL_ECOSYSTEM_CONFIG_UPDATED',
      severity: 'warning',
      resource_type: 'ecosystem_face',
      resource_id: face,
      outcome: 'allowed',
      details: `Owner updated ${face.toUpperCase()} ecosystem (status=${target.status}, cpu=${target.cpu_quota_pct}%, mem=${target.memory_quota_mb}MB).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Ecosystem configuration was not committed to durable storage.',
      };
    }
    return { ok: true, config: target };
  }

  public runNegativeSandboxSimulation(
    input: {
      scenario_type: SandboxSimulationRun['scenario_type'];
      title: string;
      target_model: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; simulation?: SandboxSimulationRun; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot execute NEGATIVE sandbox simulations.' };
    }
    const negConfig = this.getEcosystemConfigs().negative;
    if (negConfig.status !== 'active' && actor.role !== 'owner') {
      return {
        ok: false,
        error: `NEGATIVE ecosystem is currently ${negConfig.status} by Owner governance.`,
      };
    }
    if (!negConfig.allow_destructive_sandbox && actor.role !== 'owner') {
      return {
        ok: false,
        error: 'NEGATIVE destructive stress sandboxes are paused by Owner policy.',
      };
    }

    const scenarios: Record<
      SandboxSimulationRun['scenario_type'],
      { score: number; findings: string[]; recovery: string[] }
    > = {
      failure_cascade: {
        score: 88,
        findings: [
          'Simulated 3-node state desync inside ephemeral sandbox memory without touching POSITIVE data.',
          'Identified retry amplification window under stale Merkle cache.',
        ],
        recovery: [
          'Automatic circuit breaker tripped within 14ms.',
          'Ephemeral sandbox state rolled back cleanly to signed baseline.',
        ],
      },
      resource_exhaustion: {
        score: 84,
        findings: [
          'Simulated burst memory pressure up to NEGATIVE quota ceiling.',
          'Verified POSITIVE workspace heap and quotas remained 100% isolated.',
        ],
        recovery: [
          'Dropped low-priority queue frames before OOM threshold.',
          'Reclaimed sandbox heap allocations deterministically.',
        ],
      },
      corruption_recovery: {
        score: 94,
        findings: [
          'Injected synthetic bit-flip into cloned sandbox manifest copy.',
          'HMAC-SHA256 verifier detected tamper signature mismatch immediately.',
        ],
        recovery: [
          'Quarantined mutated sandbox artifact copy.',
          'Verified signed production manifest checksum unchanged.',
        ],
      },
      adversarial_stress: {
        score: 91,
        findings: [
          'Tested adversarial prompt extraction & enumeration bursts inside sandbox.',
          'Proportionate 429 throttle and anti-IP scrubber neutralized 100% of probes.',
        ],
        recovery: [
          'Security incident logged to immutable audit trail.',
          'Zero leakage across POSITIVE ↔ NEGATIVE channel.',
        ],
      },
      permission_probe: {
        score: 96,
        findings: [
          'Simulated privilege escalation from restricted role inside NEGATIVE harness.',
          'Server-side RBAC + RLS invariants denied every cross-face write.',
        ],
        recovery: [
          'Session boundary remained intact.',
          'Rollback verification confirmed zero residual mutations.',
        ],
      },
    };

    const previousState = structuredClone(this.state);
    const spec = scenarios[input.scenario_type] || scenarios.failure_cascade;
    const run: SandboxSimulationRun = {
      id: crypto.randomUUID(),
      ecosystem_face: 'negative',
      scenario_type: input.scenario_type,
      title: input.title.trim() || `NEGATIVE ${input.scenario_type.replace('_', ' ')} Stress Probe`,
      target_model: input.target_model.trim() || 'Synthetic Clone Topology',
      isolated_sandbox: true,
      production_data_touched: false,
      resilience_score: spec.score,
      findings: spec.findings,
      recovery_steps: spec.recovery,
      rollback_verified: true,
      created_by: actor.email,
      created_at: new Date().toISOString(),
    };

    if (!Array.isArray(this.state.sandbox_simulations)) {
      this.state.sandbox_simulations = [];
    }
    this.state.sandbox_simulations.unshift(run);
    if (this.state.sandbox_simulations.length > 60) {
      this.state.sandbox_simulations = this.state.sandbox_simulations.slice(0, 60);
    }

    this.awardVerifiedRecoin({
      recipient: actor,
      amount: this.getRecoinState().policy.reward_per_verified_sandbox_fix,
      reason: `NEGATIVE sandbox stress verification: ${run.title}`,
      verified_source_type: 'negative_sandbox',
      verified_source_id: run.id,
      dedupeKey: `neg-sb:${run.id}`,
      issuance_category: 'negative_intelligence',
      intelligence_pool_id: 'wallet-intel-negative',
    }, { skipPersist: true });

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'NEGATIVE_SANDBOX_EXECUTED',
      severity: 'info',
      resource_type: 'negative_sandbox',
      resource_id: run.id,
      outcome: 'allowed',
      details: `Executed isolated NEGATIVE sandbox "${run.title}" (resilience=${run.resilience_score}%, production_data_touched=false).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'NEGATIVE sandbox run was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, simulation: run };
  }

  public createBalanceComparison(
    input: { title: string; topic: string; evaluation_scope?: BalanceEvaluationScope; target_ref?: string },
    actor: EcosystemUser
  ): BalanceComparisonReport {
    const previousState = structuredClone(this.state);
    const scope: BalanceEvaluationScope =
      input.evaluation_scope === 'individual' || input.evaluation_scope === 'sector'
        ? input.evaluation_scope
        : 'ecosystem';
    const targetRef =
      input.target_ref?.trim() ||
      (scope === 'individual' ? actor.email : scope === 'sector' ? 'DESCENDANT-FORGE' : 'ALL-ECOSYSTEM');

    const posDescendants = this.state.descendants.filter(
      (d) => (d.ecosystem_face || 'positive') === 'positive'
    );
    const negDescendants = this.state.descendants.filter((d) => d.ecosystem_face === 'negative');
    const posExperiments = this.state.quantum_experiments.filter(
      (q) => (q.ecosystem_face || 'positive') === 'positive'
    );
    const negExperiments = this.state.quantum_experiments.filter(
      (q) => q.ecosystem_face === 'negative'
    );
    const sandboxes = this.state.sandbox_simulations || [];
    const configs = this.getEcosystemConfigs();

    const avgResilience =
      sandboxes.length > 0
        ? Math.round(sandboxes.reduce((acc, s) => acc + s.resilience_score, 0) / sandboxes.length)
        : 90;

    const posReliability = Math.min(99, 86 + posExperiments.length * 2);
    const negReliability = Math.min(99, avgResilience);
    const posSecurity = this.getAntiRePolicy().require_signed_descendants ? 95 : 78;
    const negSecurity = 94;

    const conflicts: string[] = [];
    if (configs.positive.cpu_quota_pct + configs.negative.cpu_quota_pct > 100) {
      conflicts.push(
        `Combined CPU quota allocation (${configs.positive.cpu_quota_pct + configs.negative.cpu_quota_pct}%) exceeds 100% baseline ceiling.`
      );
    }
    const crossChannels = (this.state.connection_channels || []).filter(
      (c) => c.direction === 'positive_to_negative' || c.direction === 'negative_to_positive'
    );
    const pendingCross = crossChannels.filter((c) => c.status !== 'approved').length;
    if (pendingCross > 0) {
      conflicts.push(`${pendingCross} cross-ecosystem channel(s) awaiting Owner authorization.`);
    }
    if (conflicts.length === 0) {
      conflicts.push('No unresolved resource or policy conflict between POSITIVE and NEGATIVE.');
    }

    const reportId = crypto.randomUUID();
    const recoinOut = this.awardVerifiedRecoin({
      recipient: actor,
      amount: this.getRecoinState().policy.reward_per_verified_balance_eval,
      reason: `Verified BALANCE (${scope}) evaluation: ${input.title.trim() || 'Architecture Review'}`,
      verified_source_type: 'balance_report',
      verified_source_id: reportId,
      dedupeKey: `balance:${scope}:${targetRef}:${input.topic.trim().toLowerCase()}`,
      issuance_category: 'balance_intelligence',
      intelligence_pool_id: 'wallet-intel-balance',
    }, { skipPersist: true });

    const report: BalanceComparisonReport = {
      id: reportId,
      title: input.title.trim() || 'Cross-Ecosystem Resilience & Architecture Evaluation',
      topic: input.topic.trim() || 'POSITIVE Constructive Outputs vs. NEGATIVE Stress Findings',
      evaluation_scope: scope,
      target_ref: targetRef,
      positive_evidence: [
        `Scope: ${scope.toUpperCase()} (${targetRef})`,
        `${posDescendants.length} constructive descendant app(s) active under lineage verification.`,
        `${posExperiments.length} quantum/classical computation manifest(s) recorded.`,
        `CPU quota allocated: ${configs.positive.cpu_quota_pct}% (${configs.positive.status}).`,
      ],
      negative_evidence: [
        `${negDescendants.length} adversarial research descendant(s) active in NEGATIVE workspace.`,
        `${sandboxes.length} isolated destructive/recovery sandbox run(s) & ${negExperiments.length} NEGATIVE compute run(s).`,
        `CPU quota allocated: ${configs.negative.cpu_quota_pct}% (${configs.negative.status}).`,
      ],
      positive_metrics: {
        reliability_score: posReliability,
        security_score: posSecurity,
        resource_cost: configs.positive.cpu_quota_pct,
      },
      negative_metrics: {
        reliability_score: negReliability,
        security_score: negSecurity,
        resource_cost: configs.negative.cpu_quota_pct,
      },
      conflicts_identified: conflicts,
      recommendation:
        posReliability >= negReliability
          ? 'Maintain dual-face balance: incorporate NEGATIVE rollback verifiers into POSITIVE release pipelines under Owner sign-off.'
          : 'Schedule POSITIVE resilience hardening checkpoint guided by NEGATIVE fault-cascade findings before next descendant evolution.',
      recoin_awarded: recoinOut.awardedAmount,
      neutral_observer_enforced: true,
      created_by: actor.email,
      created_at: new Date().toISOString(),
    };

    if (!Array.isArray(this.state.balance_reports)) {
      this.state.balance_reports = [];
    }
    this.state.balance_reports.unshift(report);
    if (this.state.balance_reports.length > 50) {
      this.state.balance_reports = this.state.balance_reports.slice(0, 50);
    }

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'BALANCE_EVALUATION_CREATED',
      severity: 'info',
      resource_type: 'balance_layer',
      resource_id: report.id,
      outcome: 'allowed',
      details: `BALANCE (${scope}) neutral observer generated "${report.title}" (recoin=${recoinOut.awardedAmount}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      throw Object.assign(
        new Error(this.lastPersistError || 'BALANCE evaluation was not committed to durable storage.'),
        { persistenceFailed: true }
      );
    }
    void syncAuditLogToSupabase(audit);
    return report;
  }

  public createEcosystemCheckpoint(
    face: PrimaryEcosystemId,
    label: string,
    owner: EcosystemUser
  ): { ok: boolean; checkpoint?: EcosystemCheckpoint; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may create ecosystem checkpoints.' };
    }
    const previousState = structuredClone(this.state);
    const faceDescendants = this.state.descendants
      .filter((d) => (d.ecosystem_face || 'positive') === face)
      .map((d) => JSON.parse(JSON.stringify(d)) as DescendantApp);
    const faceExperiments = this.state.quantum_experiments.filter(
      (q) => (q.ecosystem_face || 'positive') === face
    );
    const cp: EcosystemCheckpoint = {
      id: crypto.randomUUID(),
      ecosystem_face: face,
      label: label.trim() || `${face.toUpperCase()} Checkpoint (${new Date().toLocaleTimeString()})`,
      created_by: owner.email,
      created_at: new Date().toISOString(),
      sync_revision: this.state.sync_revisions?.descendants || 1,
      snapshot_summary: {
        descendants_count: faceDescendants.length,
        experiments_count: faceExperiments.length,
        channels_count: (this.state.connection_channels || []).length,
      },
      descendant_snapshots: faceDescendants,
    };

    if (!Array.isArray(this.state.ecosystem_checkpoints)) {
      this.state.ecosystem_checkpoints = [];
    }
    this.state.ecosystem_checkpoints.unshift(cp);
    if (this.state.ecosystem_checkpoints.length > 30) {
      this.state.ecosystem_checkpoints = this.state.ecosystem_checkpoints.slice(0, 30);
    }
    this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'ECOSYSTEM_CHECKPOINT_CREATED',
      severity: 'info',
      resource_type: 'ecosystem_checkpoint',
      resource_id: cp.id,
      outcome: 'allowed',
      details: `Owner created verified checkpoint "${cp.label}" for ${face.toUpperCase()} (rev=${cp.sync_revision}, ${cp.snapshot_summary.descendants_count} descendants).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Checkpoint creation was not committed to durable storage.',
      };
    }
    return { ok: true, checkpoint: cp };
  }

  public restoreEcosystemCheckpoint(
    checkpointId: string,
    owner: EcosystemUser,
    options?: { force?: boolean; confirm_phrase?: string }
  ): {
    ok: boolean;
    checkpoint?: EcosystemCheckpoint;
    conflict_report?: CheckpointConflictReport;
    displaced_archive?: DisplacedCheckpointArchiveMeta;
    status_code?: 400 | 403 | 404 | 409;
    error?: string;
    persistenceFailed?: boolean;
  } {
    if (owner.role !== 'owner') {
      return {
        ok: false,
        status_code: 403,
        error: 'Only Verified Original Owner may restore checkpoints.',
      };
    }
    const cp = (this.state.ecosystem_checkpoints || []).find((c) => c.id === checkpointId);
    if (!cp) {
      return { ok: false, status_code: 404, error: 'Checkpoint not found.' };
    }

    const liveFaceDescendants = this.state.descendants.filter(
      (d) => (d.ecosystem_face || 'positive') === cp.ecosystem_face
    );
    const cpById = new Map(cp.descendant_snapshots.map((d) => [d.id, d]));
    const liveRev = this.state.sync_revisions?.descendants || 1;
    const cpRev = typeof cp.sync_revision === 'number' ? cp.sync_revision : null;

    const postCheckpointIds: string[] = [];
    const downgradedIds: string[] = [];
    const lineageMismatchIds: string[] = [];
    const conflicts: CheckpointConflictDetail[] = [];

    const historySig = (v: { version: string; released_at: string }) => `${v.version}|${v.released_at}`;
    const parseMs = (iso?: string) => {
      if (!iso) return 0;
      const ms = Date.parse(iso);
      return Number.isFinite(ms) ? ms : 0;
    };

    for (const liveDesc of liveFaceDescendants) {
      const cpDesc = cpById.get(liveDesc.id);
      if (!cpDesc) {
        postCheckpointIds.push(liveDesc.id);
        conflicts.push({
          descendant_id: liveDesc.id,
          descendant_name: liveDesc.name,
          reason: 'post_checkpoint_descendant_would_be_deleted',
          live_version: liveDesc.version,
          live_updated_at: liveDesc.updated_at,
          detail: `Descendant "${liveDesc.name}" (v${liveDesc.version}) was created after checkpoint "${cp.label}" and would be removed by plain rollback.`,
        });
        continue;
      }

      const liveHist = Array.isArray(liveDesc.version_history) ? liveDesc.version_history : [];
      const cpHist = Array.isArray(cpDesc.version_history) ? cpDesc.version_history : [];
      const cpHistSet = new Set(cpHist.map(historySig));
      const newerEntriesMissingInCp = liveHist.some((entry) => !cpHistSet.has(historySig(entry)));
      const liveMs = parseMs(liveDesc.updated_at);
      const cpDescMs = parseMs(cpDesc.updated_at);

      if (newerEntriesMissingInCp || liveHist.length > cpHist.length) {
        downgradedIds.push(liveDesc.id);
        conflicts.push({
          descendant_id: liveDesc.id,
          descendant_name: liveDesc.name,
          reason: 'newer_version_history_would_be_downgraded',
          live_version: liveDesc.version,
          checkpoint_version: cpDesc.version,
          live_updated_at: liveDesc.updated_at,
          checkpoint_updated_at: cpDesc.updated_at,
          detail: `Descendant "${liveDesc.name}" has ${liveHist.length} version_history entries (v${liveDesc.version}) which would downgrade to ${cpHist.length} entries (v${cpDesc.version}).`,
        });
      } else if (liveMs > cpDescMs) {
        downgradedIds.push(liveDesc.id);
        conflicts.push({
          descendant_id: liveDesc.id,
          descendant_name: liveDesc.name,
          reason: 'newer_timestamp_would_be_regressed',
          live_version: liveDesc.version,
          checkpoint_version: cpDesc.version,
          live_updated_at: liveDesc.updated_at,
          checkpoint_updated_at: cpDesc.updated_at,
          detail: `Descendant "${liveDesc.name}" was updated (${liveDesc.updated_at}) after the checkpoint snapshot (${cpDesc.updated_at}).`,
        });
      }

      const livePathPrefix = JSON.stringify((liveDesc.lineage_path || []).slice(0, (cpDesc.lineage_path || []).length));
      const cpPathFull = JSON.stringify(cpDesc.lineage_path || []);
      if (
        liveDesc.generation_number > cpDesc.generation_number ||
        liveDesc.parent_descendant_id !== cpDesc.parent_descendant_id ||
        livePathPrefix !== cpPathFull
      ) {
        lineageMismatchIds.push(liveDesc.id);
        conflicts.push({
          descendant_id: liveDesc.id,
          descendant_name: liveDesc.name,
          reason: 'lineage_or_generation_mismatch',
          live_version: liveDesc.version,
          checkpoint_version: cpDesc.version,
          detail: `Lineage or generation mismatch detected on "${liveDesc.name}" (live Gen ${liveDesc.generation_number} vs checkpoint Gen ${cpDesc.generation_number}).`,
        });
      }
    }

    const faceIds = new Set<string>([
      ...liveFaceDescendants.map((d) => d.id),
      ...cp.descendant_snapshots.map((d) => d.id),
    ]);
    const linkedUcre = (this.state.ucre_records || []).filter((u) => faceIds.has(u.creation_id));
    const linkedOverrideKeys = Object.keys(this.state.creation_overrides || {}).filter((k) =>
      faceIds.has(k)
    );
    const linkedWallets = (this.state.recoin_wallets || []).filter(
      (w) => w.owner_type === 'descendant' && faceIds.has(w.owner_id)
    );

    const conflictReport: CheckpointConflictReport = {
      checkpoint_id: cp.id,
      checkpoint_label: cp.label,
      ecosystem_face: cp.ecosystem_face,
      checkpoint_created_at: cp.created_at,
      checkpoint_sync_revision: cpRev,
      live_sync_revision: liveRev,
      post_checkpoint_descendant_ids: postCheckpointIds,
      downgraded_descendant_ids: downgradedIds,
      lineage_mismatch_ids: lineageMismatchIds,
      linked_ucre_ids: linkedUcre.map((u) => u.id),
      linked_override_keys: linkedOverrideKeys,
      linked_wallet_ids: linkedWallets.map((w) => w.id),
      conflicts,
      requires_explicit_force: conflicts.length > 0,
      required_confirmation_phrase: 'CONFIRM FORCE CHECKPOINT RESTORE',
    };

    if (conflicts.length > 0 && !options?.force) {
      const refusalAudit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'ECOSYSTEM_CHECKPOINT_RESTORE_REFUSED',
        severity: 'warning',
        resource_type: 'ecosystem_checkpoint',
        resource_id: cp.id,
        outcome: 'denied',
        details: `Refused checkpoint restore "${cp.label}" (${cp.ecosystem_face}) to protect monotonic lineage: ${postCheckpointIds.length} post-checkpoint descendant(s), ${downgradedIds.length} version/timestamp downgrade(s), ${lineageMismatchIds.length} lineage mismatch(es).`,
      });
      return {
        ok: false,
        status_code: 409,
        persistenceFailed: !refusalAudit.persisted,
        conflict_report: conflictReport,
        error: `Checkpoint restore refused: ${conflicts.length} lineage/revision conflict(s) would delete post-checkpoint descendants or downgrade newer version_history. Review conflict_report or supply explicit Founder force authorization.`,
      };
    }

    if (options?.force && options.confirm_phrase !== 'CONFIRM FORCE CHECKPOINT RESTORE') {
      const denialAudit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'ECOSYSTEM_CHECKPOINT_FORCE_DENIED',
        severity: 'warning',
        resource_type: 'ecosystem_checkpoint',
        resource_id: cp.id,
        outcome: 'denied',
        details: `Denied forced checkpoint restore for "${cp.label}": missing or invalid confirmation phrase.`,
      });
      return {
        ok: false,
        status_code: denialAudit.persisted ? 400 : 409,
        persistenceFailed: !denialAudit.persisted,
        conflict_report: conflictReport,
        error: 'Explicit confirmation phrase "CONFIRM FORCE CHECKPOINT RESTORE" is required to override lineage conflict guards.',
      };
    }

    const preRestoreBackup = this.createPreOperationBackup(
      'pre_checkpoint_restore',
      owner.email,
      `restoreEcosystemCheckpoint(${cp.ecosystem_face}:${cp.id}${options?.force ? ':FORCED' : ''})`
    );
    if (!preRestoreBackup) {
      return {
        ok: false,
        status_code: 409,
        conflict_report: conflictReport,
        error: 'Checkpoint restore aborted because mandatory pre-operation safety backup failed.',
      };
    }

    const previousState = structuredClone(this.state);
    const previousSeals = new Map(this.descendantSeals);
    let displacedArchiveMeta: DisplacedCheckpointArchiveMeta | undefined;
    if (conflicts.length > 0 && options?.force) {
      const preservedOverrides: Record<string, unknown> = {};
      for (const k of linkedOverrideKeys) {
        if (this.state.creation_overrides?.[k]) {
          preservedOverrides[k] = this.state.creation_overrides[k];
        }
      }
      const archiveRes = archiveDisplacedCheckpointRecords(this.displacedCheckpointDir, {
        checkpointId: cp.id,
        ecosystemFace: cp.ecosystem_face,
        actorEmail: owner.email,
        displacedDescendants: liveFaceDescendants,
        preservedUcreRecords: linkedUcre,
        preservedCreationOverrides: preservedOverrides,
        preservedRecoinWallets: linkedWallets,
        conflictReport,
        nativeDirectory: this.nativeDisplacedCheckpointDirectory ?? undefined,
        nativeTransactions: this.nativeDisplacedCheckpointTransactions ?? undefined,
      });
      if (!archiveRes.ok || !archiveRes.meta) {
        const archiveFailureAudit = this.recordAuditDurably({
          actor_id: owner.id,
          actor_email: owner.email,
          event_type: 'ECOSYSTEM_CHECKPOINT_FORCE_DENIED',
          severity: 'critical',
          resource_type: 'ecosystem_checkpoint',
          resource_id: cp.id,
          outcome: 'denied',
          details: `Forced checkpoint restore aborted before mutation because displaced-record archival failed: ${archiveRes.error || 'unknown error'}`,
        });
        return {
          ok: false,
          status_code: 409,
          persistenceFailed: !archiveFailureAudit.persisted,
          conflict_report: conflictReport,
          error: `Forced checkpoint restore aborted because displaced records could not be archived cleanly: ${archiveRes.error || 'archive error'}`,
        };
      }
      displacedArchiveMeta = archiveRes.meta;
      if (!Array.isArray(this.state.displaced_checkpoint_archives)) {
        this.state.displaced_checkpoint_archives = [];
      }
      this.state.displaced_checkpoint_archives.unshift(displacedArchiveMeta);
    }

    const otherDescendants = this.state.descendants.filter(
      (d) => (d.ecosystem_face || 'positive') !== cp.ecosystem_face
    );
    const restoredFaceDescendants = cp.descendant_snapshots.map(
      (d) => JSON.parse(JSON.stringify(d)) as DescendantApp
    );
    this.state.descendants = [...otherDescendants, ...restoredFaceDescendants];

    if (!Array.isArray(this.state.ucre_records)) this.state.ucre_records = [];
    const ucreByCreationId = new Map(this.state.ucre_records.map((u) => [u.creation_id, u]));
    const nowIso = new Date().toISOString();
    for (const d of restoredFaceDescendants) {
      this.descendantSeals.set(d.id, signDescendantManifest(d));
      this.ensureWallet(`wallet-desc-${d.id}`, 'descendant', d.id, d.name, 0);
      const existingUcre = ucreByCreationId.get(d.id);
      if (!existingUcre) {
        this.state.ucre_records.unshift({
          id: `ucre-${d.id}`,
          creation_id: d.id,
          creation_title: d.name,
          creation_type: 'descendant_app',
          domain_classification: 'digital',
          purpose: d.purpose,
          structure: d.blueprint_spec.runtime,
          components: d.blueprint_spec.modules,
          relationships: [
            `sector:${d.sector_id}`,
            `face:${cp.ecosystem_face}`,
            d.parent_descendant_id ? `parent:${d.parent_descendant_id}` : 'root:gen0',
          ],
          dependencies: d.blueprint_spec.modules,
          inputs: ['Authorized Session', 'Governance Channel'],
          outputs: ['Contained Runtime Workspace', 'Signed Telemetry'],
          creator_id: d.owner_id,
          creator_name: d.owner_name,
          parent_ucre_id: d.parent_descendant_id ? `ucre-${d.parent_descendant_id}` : null,
          lineage_path: d.lineage_path,
          version: d.version,
          permissions_summary: `policy=${d.access_policy}, export_locked=${d.export_locked}`,
          lifecycle_stage: 'validated',
          provenance_hash: crypto
            .createHash('sha256')
            .update(`${d.id}:${d.name}:${d.version}`)
            .digest('hex')
            .slice(0, 16),
          testing_status: 'validated',
          physical_validation_required: false,
          created_at: d.created_at || nowIso,
          updated_at: d.updated_at || nowIso,
        });
      }
    }

    if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
    this.state.sync_revisions.descendants = (this.state.sync_revisions.descendants || 1) + 1;

    this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'ECOSYSTEM_CHECKPOINT_RESTORED',
      severity: 'critical',
      resource_type: 'ecosystem_checkpoint',
      resource_id: cp.id,
      outcome: 'allowed',
      details: `Owner restored ${cp.ecosystem_face.toUpperCase()} ecosystem from checkpoint "${cp.label}" (rev=${this.state.sync_revisions.descendants}, forced=${Boolean(options?.force)}${displacedArchiveMeta ? `, displaced_archive=${displacedArchiveMeta.id}` : ''}) while preserving UCRE, overrides, wallets, and sibling ecosystem.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      this.descendantSeals.clear();
      for (const [id, seal] of previousSeals) this.descendantSeals.set(id, seal);
      return {
        ok: false,
        status_code: 409,
        conflict_report: conflictReport,
        error: this.lastPersistError || 'Checkpoint restoration was not committed to durable storage.',
      };
    }
    return {
      ok: true,
      checkpoint: cp,
      conflict_report: conflictReport,
      displaced_archive: displacedArchiveMeta,
    };
  }

  // ---------------------------------------------------------------------------
  // RECOIN Internal Economic Intelligence (Configurable & Anti-Gaming)
  // ---------------------------------------------------------------------------
  public hasRecoinAccess(user: EcosystemUser): boolean {
    if (user.role === 'owner') return true;
    if (user.role === 'restricted' || user.role === 'suspended') return false;
    return user.permissions.can_access_recoin === true;
  }

  public getRecoinState(actor?: EcosystemUser): {
    policy: RecoinPolicy;
    ledger: RecoinLedgerEntry[];
    balances: Record<string, number>;
  } {
    if (!this.state.recoin_policy) {
      this.state.recoin_policy = createDefaultRecoinPolicy(new Date().toISOString());
    }
    if (!Array.isArray(this.state.recoin_ledger)) {
      this.state.recoin_ledger = [];
    }
    if (actor && !this.hasRecoinAccess(actor)) {
      return { policy: this.state.recoin_policy, ledger: [], balances: {} };
    }
    if (actor && actor.role !== 'owner') {
      const actorWalletId = `wallet-user-${actor.id}`;
      const ownLedger = this.state.recoin_ledger
        .filter(
          (entry) =>
            entry.recipient_id === actor.id ||
            entry.wallet_id === actorWalletId ||
            entry.verified_source_id === actorWalletId
        )
        .slice(0, 80);
      const actorWallet = (this.state.recoin_wallets || []).find((w) => w.id === actorWalletId);
      const ownLedgerTotal = ownLedger
        .filter((e) => e.status === 'awarded' && e.recipient_id === actor.id)
        .reduce((acc, e) => acc + e.amount, 0);
      return {
        policy: this.state.recoin_policy,
        ledger: ownLedger,
        balances: {
          [actor.email]: actorWallet ? actorWallet.balance : ownLedgerTotal,
        },
      };
    }
    const balances: Record<string, number> = {};
    for (const entry of this.state.recoin_ledger) {
      if (entry.status === 'awarded') {
        balances[entry.recipient_email] = (balances[entry.recipient_email] || 0) + entry.amount;
      }
    }
    return {
      policy: this.state.recoin_policy,
      ledger: this.state.recoin_ledger.slice(0, 80),
      balances,
    };
  }

  public updateRecoinPolicy(patch: Partial<RecoinPolicy>, owner: EcosystemUser): RecoinPolicy {
    const preRecoinBackup = this.createPreOperationBackup('pre_recoin_policy', owner.email, 'updateRecoinPolicy');
    if (!preRecoinBackup) {
      throw new Error('RECOIN policy update aborted because the mandatory pre-operation backup failed.');
    }
    const current = this.getRecoinState().policy;
    const next: RecoinPolicy = {
      ...current,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      reward_per_verified_balance_eval:
        typeof patch.reward_per_verified_balance_eval === 'number'
          ? Math.max(0, Math.min(500, patch.reward_per_verified_balance_eval))
          : current.reward_per_verified_balance_eval,
      reward_per_verified_game_module:
        typeof patch.reward_per_verified_game_module === 'number'
          ? Math.max(0, Math.min(500, patch.reward_per_verified_game_module))
          : current.reward_per_verified_game_module,
      reward_per_verified_sandbox_fix:
        typeof patch.reward_per_verified_sandbox_fix === 'number'
          ? Math.max(0, Math.min(500, patch.reward_per_verified_sandbox_fix))
          : current.reward_per_verified_sandbox_fix,
      login_coin_reward:
        typeof patch.login_coin_reward === 'number'
          ? Math.max(0, Math.min(100, patch.login_coin_reward))
          : current.login_coin_reward ?? 5,
      login_cooldown_minutes:
        typeof patch.login_cooldown_minutes === 'number'
          ? Math.max(0, Math.min(1440, patch.login_cooldown_minutes))
          : current.login_cooldown_minutes ?? 15,
      positive_reward_amount:
        typeof patch.positive_reward_amount === 'number'
          ? Math.max(0, Math.min(500, patch.positive_reward_amount))
          : current.positive_reward_amount ?? 12,
      negative_challenge_reward:
        typeof patch.negative_challenge_reward === 'number'
          ? Math.max(0, Math.min(500, patch.negative_challenge_reward))
          : current.negative_challenge_reward ?? 15,
      balance_judgment_reward:
        typeof patch.balance_judgment_reward === 'number'
          ? Math.max(0, Math.min(500, patch.balance_judgment_reward))
          : current.balance_judgment_reward ?? 10,
      love_contribution_base_reward:
        typeof patch.love_contribution_base_reward === 'number'
          ? Math.max(0, Math.min(500, patch.love_contribution_base_reward))
          : current.love_contribution_base_reward ?? 18,
      generosity_years_total:
        typeof patch.generosity_years_total === 'number'
          ? Math.max(1, Math.min(100, patch.generosity_years_total))
          : current.generosity_years_total ?? 15,
      generosity_allocation_per_user:
        typeof patch.generosity_allocation_per_user === 'number'
          ? Math.max(0, Math.min(10000000, patch.generosity_allocation_per_user))
          : current.generosity_allocation_per_user ?? 100000,
      billing_enabled:
        typeof patch.billing_enabled === 'boolean'
          ? patch.billing_enabled
          : current.billing_enabled === true,
      launch_day_project_valuation_units:
        typeof patch.launch_day_project_valuation_units === 'number'
          ? Math.max(0, patch.launch_day_project_valuation_units)
          : current.launch_day_project_valuation_units ?? 10000000,
      daily_user_cap:
        typeof patch.daily_user_cap === 'number'
          ? Math.max(0, Math.min(5000, patch.daily_user_cap))
          : current.daily_user_cap,
      reject_manufactured_disputes:
        typeof patch.reject_manufactured_disputes === 'boolean'
          ? patch.reject_manufactured_disputes
          : current.reject_manufactured_disputes,
      reject_spam_and_duplicates:
        typeof patch.reject_spam_and_duplicates === 'boolean'
          ? patch.reject_spam_and_duplicates
          : current.reject_spam_and_duplicates,
      require_owner_approval_above:
        typeof patch.require_owner_approval_above === 'number'
          ? Math.max(1, Math.min(1000, patch.require_owner_approval_above))
          : current.require_owner_approval_above,
      updated_at: new Date().toISOString(),
    };
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    this.state.recoin_policy = next;
    const recoinPolicyAudit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'RECOIN_POLICY_UPDATED',
      severity: 'warning',
      resource_type: 'recoin',
      resource_id: 'recoin_policy',
      outcome: 'allowed',
      details: `Owner updated RECOIN rules (enabled=${next.enabled}, login=${next.login_coin_reward}, cap=${next.daily_user_cap}/day, billing=${next.billing_enabled}).`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      throw new Error(this.lastPersistError || 'RECOIN policy update was not committed to durable storage.');
    }
    void syncAuditLogToSupabase(recoinPolicyAudit);
    return this.state.recoin_policy;
  }

  private ensureWallet(
    walletId: string,
    ownerType: RecoinWallet['owner_type'],
    ownerId: string,
    ownerLabel: string,
    initialGenerosity = 0
  ): RecoinWallet {
    if (!Array.isArray(this.state.recoin_wallets) || this.state.recoin_wallets.length === 0) {
      const ledgerHasHistory =
        Array.isArray(this.state.recoin_ledger) && this.state.recoin_ledger.length > 0;
      if (ledgerHasHistory) {
        throw new Error(
          'RECOIN wallet records are missing while ledger history exists; automatic wallet reinitialization is blocked to protect balances.'
        );
      }
      this.state.recoin_wallets = createDefaultWallets(
        new Date().toISOString(),
        this.state.users.map((u) => this.sanitizeUser(u)),
        this.state.descendants,
        this.getRecoinState().policy.generosity_allocation_per_user || 100000
      );
    }
    let w = this.state.recoin_wallets.find((item) => item.id === walletId);
    if (!w) {
      const now = new Date().toISOString();
      w = {
        id: walletId,
        owner_type: ownerType,
        owner_id: ownerId,
        owner_label: ownerLabel,
        balance: initialGenerosity,
        generosity_balance: initialGenerosity,
        earned_balance: 0,
        login_rewards_balance: 0,
        intelligence_balance: 0,
        frozen: false,
        created_at: now,
        updated_at: now,
      };
      this.state.recoin_wallets.push(w);
    }
    return w;
  }

  public awardVerifiedRecoin(params: {
    recipient: EcosystemUser;
    amount: number;
    reason: string;
    verified_source_type: string;
    verified_source_id: string;
    dedupeKey: string;
    issuance_category?: RecoinIssuanceCategory;
    intelligence_pool_id?:
      | 'wallet-intel-positive'
      | 'wallet-intel-negative'
      | 'wallet-intel-balance'
      | 'wallet-intel-afekaye'
      | 'wallet-intel-will';
  }, options?: { skipPersist?: boolean }): { awardedAmount: number; entry: RecoinLedgerEntry | null; persistenceFailed?: boolean } {
    if (!this.hasRecoinAccess(params.recipient)) {
      return { awardedAmount: 0, entry: null };
    }
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    const policy = this.getRecoinState().policy;
    if (!policy.enabled || params.amount <= 0) {
      this.state = previousState;
      return { awardedAmount: 0, entry: null };
    }
    const now = new Date();
    const dayPrefix = now.toISOString().slice(0, 10);
    const ledger = this.state.recoin_ledger || [];

    const isManufactured =
      policy.reject_manufactured_disputes &&
      /(test dispute|spam|fake conflict|manufacture)/i.test(params.reason);
    const isDuplicateToday =
      policy.reject_spam_and_duplicates &&
      ledger.some(
        (e) =>
          (e.event_id && e.event_id === params.dedupeKey) ||
          (e.recipient_id === params.recipient.id &&
            e.created_at.startsWith(dayPrefix) &&
            e.reason.toLowerCase() === params.reason.toLowerCase())
      );
    const dailyTotal = ledger
      .filter(
        (e) =>
          e.recipient_id === params.recipient.id &&
          e.created_at.startsWith(dayPrefix) &&
          e.status === 'awarded'
      )
      .reduce((acc, e) => acc + e.amount, 0);

    let status: RecoinLedgerEntry['status'] = 'awarded';
    let finalAmount = params.amount;
    if (isManufactured || isDuplicateToday || dailyTotal + params.amount > policy.daily_user_cap) {
      status = 'blocked_anti_gaming';
      finalAmount = 0;
    } else if (
      params.recipient.role !== 'owner' &&
      params.amount > policy.require_owner_approval_above
    ) {
      status = 'pending_owner_approval';
      finalAmount = 0;
    }

    const userWallet = this.ensureWallet(
      `wallet-user-${params.recipient.id}`,
      'user',
      params.recipient.id,
      `${params.recipient.display_name} (${params.recipient.role})`,
      policy.generosity_allocation_per_user ?? 100000
    );

    if (status === 'awarded' && finalAmount > 0) {
      userWallet.balance += finalAmount;
      userWallet.earned_balance += finalAmount;
      if (params.issuance_category === 'login_reward') {
        userWallet.login_rewards_balance += finalAmount;
      }
      userWallet.updated_at = now.toISOString();

      if (params.intelligence_pool_id) {
        const pool = this.ensureWallet(
          params.intelligence_pool_id,
          'intelligence',
          params.intelligence_pool_id.replace('wallet-intel-', ''),
          params.intelligence_pool_id
        );
        pool.balance += finalAmount;
        pool.intelligence_balance += finalAmount;
        pool.updated_at = now.toISOString();
      }
    }

    const entry: RecoinLedgerEntry = {
      id: crypto.randomUUID(),
      wallet_id: userWallet.id,
      event_id: params.dedupeKey,
      issuance_category: params.issuance_category || 'earned_coin',
      recipient_id: params.recipient.id,
      recipient_email: params.recipient.email,
      amount: status === 'awarded' ? params.amount : 0,
      reason: params.reason,
      verified_source_type: params.verified_source_type,
      verified_source_id: params.verified_source_id,
      status,
      created_at: now.toISOString(),
    };
    ledger.unshift(entry);
    this.state.recoin_ledger = ledger.slice(0, 300);
    if (options?.skipPersist) return { awardedAmount: finalAmount, entry };
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((item) => item.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((item) => item.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return { awardedAmount: 0, entry: null, persistenceFailed: true };
    }
    return { awardedAmount: finalAmount, entry };
  }

  public awardLoginCoin(
    user: EcosystemUser,
    sessionId: string
  ): { awarded: boolean; amount: number; reason: string; entry?: RecoinLedgerEntry | null } {
    if (!this.hasRecoinAccess(user)) {
      return { awarded: false, amount: 0, reason: 'RECOIN access requires explicit Owner-granted permission.' };
    }
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    const rejectLoginReward = (reason: string) => {
      this.state = previousState;
      return { awarded: false, amount: 0, reason };
    };
    const policy = this.getRecoinState().policy;
    const rewardAmount = policy.login_coin_reward ?? 5;
    if (!policy.enabled || rewardAmount <= 0) {
      return rejectLoginReward('RECOIN login reward disabled by policy.');
    }
    if (!Array.isArray(this.state.awarded_login_session_ids)) {
      this.state.awarded_login_session_ids = [];
    }
    if (this.state.awarded_login_session_ids.includes(sessionId)) {
      return rejectLoginReward('Login Coin already awarded for this authorized session (idempotent guard).');
    }

    if (!this.state.login_award_timestamps) {
      this.state.login_award_timestamps = {};
    }
    const lastIso = this.state.login_award_timestamps[user.id];
    const cooldownMs = Math.max(0, policy.login_cooldown_minutes ?? 15) * 60 * 1000;
    if (lastIso && cooldownMs > 0) {
      const elapsed = Date.now() - new Date(lastIso).getTime();
      if (elapsed < cooldownMs) {
        return rejectLoginReward(
          `Login Coin cooldown active (${policy.login_cooldown_minutes}m anti-farming guard).`
        );
      }
    }

    const userWallet = this.ensureWallet(
      `wallet-user-${user.id}`,
      'user',
      user.id,
      `${user.display_name} (${user.role})`,
      policy.generosity_allocation_per_user ?? 100000
    );
    if (userWallet.frozen) {
      return rejectLoginReward('Wallet is frozen by Owner governance.');
    }

    const now = new Date().toISOString();
    userWallet.balance += rewardAmount;
    userWallet.earned_balance += rewardAmount;
    userWallet.login_rewards_balance += rewardAmount;
    userWallet.updated_at = now;

    const entry: RecoinLedgerEntry = {
      id: crypto.randomUUID(),
      wallet_id: userWallet.id,
      event_id: `login:${sessionId}`,
      issuance_category: 'login_reward',
      recipient_id: user.id,
      recipient_email: user.email,
      amount: rewardAmount,
      reason: `Authorized Login Coin reward (session ${sessionId.slice(0, 8)})`,
      verified_source_type: 'authorized_login',
      verified_source_id: sessionId,
      status: 'awarded',
      created_at: now,
    };
    if (!Array.isArray(this.state.recoin_ledger)) this.state.recoin_ledger = [];
    this.state.recoin_ledger.unshift(entry);
    this.state.recoin_ledger = this.state.recoin_ledger.slice(0, 300);
    this.state.awarded_login_session_ids.unshift(sessionId);
    this.state.awarded_login_session_ids = this.state.awarded_login_session_ids.slice(0, 500);
    this.state.login_award_timestamps[user.id] = now;
    const loginRewardAudit = this.pushAuditNoPersist(this.state, {
      actor_id: user.id,
      actor_email: user.email,
      event_type: 'LOGIN_COIN_AWARDED',
      severity: 'info',
      resource_type: 'recoin',
      resource_id: entry.id,
      outcome: 'allowed',
      details: `Issued +${rewardAmount} Login Coin RECOIN on verified authentication (session ${sessionId.slice(0, 8)}).`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((item) => item.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((item) => item.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return {
        awarded: false,
        amount: 0,
        reason: this.lastPersistError || 'Login Coin was not committed to durable storage.',
        entry: null,
      };
    }
    void syncAuditLogToSupabase(loginRewardAudit);
    return {
      awarded: true,
      amount: rewardAmount,
      reason: `Awarded +${rewardAmount} RECOIN Login Coin.`,
      entry,
    };
  }

  // ---------------------------------------------------------------------------
  // WILL Intelligence (Bounded, Distinct Identity, Explicit Permission)
  // ---------------------------------------------------------------------------
  public hasWillAccess(user: EcosystemUser): boolean {
    if (user.role === 'restricted' || user.role === 'suspended') return false;
    if (this.state.policies.allow_will_assistant === false && user.role !== 'owner') {
      return false;
    }
    if (user.role === 'owner') return true;
    // "love" role NEVER auto-grants WILL privileges; explicit permission required
    return user.permissions.can_use_will === true;
  }

  public listWillSessions(user: EcosystemUser): WillSession[] {
    const all = this.state.will_sessions || [];
    if (user.role === 'owner') return all;
    return all.filter((s) => s.user_id === user.id);
  }

  public addWillSession(session: WillSession): boolean {
    const previousState = structuredClone(this.state);
    if (!Array.isArray(this.state.will_sessions)) this.state.will_sessions = [];
    this.state.will_sessions.unshift(session);
    this.state.will_sessions = this.state.will_sessions.slice(0, 100);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // GAME-SECTOR (Contained Ecosystem Game & Simulation Modules)
  // ---------------------------------------------------------------------------
  public hasGameAccess(user: EcosystemUser): boolean {
    const gameSector = this.state.sectors.find((sector) => sector.code === 'GAME-SECTOR');
    if (user.role === 'owner') return true;
    if (!gameSector || user.role === 'restricted' || user.role === 'suspended') return false;
    if (!this.listSectorsForUser(user).some((sector) => sector.id === gameSector.id)) return false;
    return user.permissions.can_access_game_sector === true;
  }

  public listGameModules(user: EcosystemUser): GameSectorModule[] {
    if (!this.hasGameAccess(user)) return [];
    const all = this.state.game_modules || [];
    if (user.role === 'owner') return all;
    return all.filter((module) => {
      if (module.access_policy === 'owner_only' && module.creator_id !== user.id) return false;
      if (
        module.access_policy === 'sector_scoped' &&
        !this.listSectorsForUser(user).some((sector) => sector.id === module.sector_id)
      ) {
        return false;
      }
      return true;
    });
  }

  public listGameSessions(user: EcosystemUser): GameSessionRecord[] {
    const all = this.state.game_sessions || [];
    if (user.role === 'owner') return all.slice(0, 50);
    return all.filter((s) => s.player_id === user.id).slice(0, 30);
  }

  public createGameModule(
    input: {
      name: string;
      genre: GameSectorModule['genre'];
      description: string;
      ecosystem_face?: PrimaryEcosystemId;
      parent_module_id?: string | null;
    },
    actor: EcosystemUser
  ): { ok: boolean; module?: GameSectorModule; error?: string; persistenceFailed?: boolean } {
    if (!this.hasGameAccess(actor)) {
      return { ok: false, error: 'GAME-SECTOR access denied for your account.' };
    }
    if (
      input.parent_module_id &&
      !this.listGameModules(actor).some((module) => module.id === input.parent_module_id)
    ) {
      return { ok: false, error: 'Parent game module not found or not visible to your account.' };
    }
    const now = new Date().toISOString();
    const slug = `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${crypto.randomBytes(2).toString('hex')}`;
    const mod: GameSectorModule = {
      id: crypto.randomUUID(),
      slug,
      name: input.name.trim(),
      genre: input.genre,
      description: input.description.trim() || 'Contained Recursive Earth interactive simulation.',
      ecosystem_face: input.ecosystem_face === 'negative' ? 'negative' : 'positive',
      sector_id: '20000000-0000-4000-8000-000000000006',
      creator_id: actor.id,
      creator_name: actor.display_name,
      version: '1.0.0',
      lineage_path: ['Recursive Earth (Gen 0)', 'GAME-SECTOR', `${input.name.trim()} (v1.0.0)`],
      parent_module_id: input.parent_module_id || null,
      access_policy: 'authorized_loves',
      status: 'active',
      contained_only: true,
      plays_count: 0,
      high_score: 0,
      rules_manifest: {
        max_entities: 64,
        allow_multiplayer_internal: true,
        external_network_blocked: true,
      },
      created_at: now,
      updated_at: now,
    };
    const previousState = structuredClone(this.state);
    if (!Array.isArray(this.state.game_modules)) this.state.game_modules = [];
    this.state.game_modules.unshift(mod);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'GAME_MODULE_CREATED',
      severity: 'info',
      resource_type: 'game_module',
      resource_id: mod.id,
      outcome: 'allowed',
      details: `Created contained GAME-SECTOR module "${mod.name}" (${mod.genre}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Game module creation was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, module: mod };
  }

  public recordGamePlay(
    moduleId: string,
    score: number,
    turnsCompleted: number,
    outcome: GameSessionRecord['outcome'],
    actor: EcosystemUser
  ): { ok: boolean; session?: GameSessionRecord; module?: GameSectorModule; error?: string; persistenceFailed?: boolean } {
    if (!this.hasGameAccess(actor)) {
      return { ok: false, error: 'GAME-SECTOR access denied.' };
    }
    const mod = (this.state.game_modules || []).find((m) => m.id === moduleId);
    if (!mod) return { ok: false, error: 'Game module not found.' };
    // Enforce the same module-level visibility rule used by listGameModules().
    // Direct-ID requests must not bypass owner_only or sector_scoped access.
    if (
      actor.role !== 'owner' &&
      mod.access_policy === 'owner_only' &&
      mod.creator_id !== actor.id
    ) {
      return { ok: false, error: 'This game module is restricted to its Owner or creator.' };
    }
    if (
      actor.role !== 'owner' &&
      mod.access_policy === 'sector_scoped' &&
      !this.listSectorsForUser(actor).some((sector) => sector.id === mod.sector_id)
    ) {
      return { ok: false, error: 'This game module belongs to a sector you cannot access.' };
    }
    if (mod.status !== 'active' && actor.role !== 'owner') {
      return { ok: false, error: `Game module "${mod.name}" is currently ${mod.status}.` };
    }
    const previousState = structuredClone(this.state);
    const cleanScore = Math.max(0, Math.min(100000, Math.round(score)));
    const cleanTurns = Math.max(1, Math.min(500, Math.round(turnsCompleted)));
    mod.plays_count += 1;
    if (cleanScore > mod.high_score) mod.high_score = cleanScore;
    mod.updated_at = new Date().toISOString();

    const session: GameSessionRecord = {
      id: crypto.randomUUID(),
      module_id: mod.id,
      module_name: mod.name,
      player_id: actor.id,
      player_email: actor.email,
      score: cleanScore,
      turns_completed: cleanTurns,
      outcome,
      created_at: mod.updated_at,
    };
    if (!Array.isArray(this.state.game_sessions)) this.state.game_sessions = [];
    this.state.game_sessions.unshift(session);
    this.state.game_sessions = this.state.game_sessions.slice(0, 100);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'GAME_SESSION_RECORDED',
      severity: 'info',
      resource_type: 'game_module',
      resource_id: mod.id,
      outcome: 'allowed',
      details: `Recorded ${outcome} in "${mod.name}" (score=${cleanScore}, turns=${cleanTurns}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Game play was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, session, module: mod };
  }

  public updateGameModuleGovernance(
    moduleId: string,
    patch: { status?: GameSectorModule['status']; access_policy?: GameSectorModule['access_policy'] },
    owner: EcosystemUser
  ): { ok: boolean; module?: GameSectorModule; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may govern GAME-SECTOR modules.' };
    }
    const mod = (this.state.game_modules || []).find((m) => m.id === moduleId);
    if (!mod) return { ok: false, error: 'Game module not found.' };
    const previousState = structuredClone(this.state);
    if (patch.status) mod.status = patch.status;
    if (patch.access_policy) mod.access_policy = patch.access_policy;
    mod.updated_at = new Date().toISOString();
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'GAME_MODULE_GOVERNED',
      severity: 'warning',
      resource_type: 'game_module',
      resource_id: mod.id,
      outcome: 'allowed',
      details: `Owner updated GAME-SECTOR module "${mod.name}" (status=${mod.status}, policy=${mod.access_policy}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Game module governance was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, module: mod };
  }

  // ---------------------------------------------------------------------------
  // Universal OS Intelligence Layer
  // ---------------------------------------------------------------------------
  public listOsProfiles(user: EcosystemUser): OsInteroperabilityProfile[] {
    if (!this.hasOsIntelligenceAccess(user)) return [];
    const all = this.state.os_profiles || [];
    if (user.role === 'owner') return all;
    return all.filter((p) => p.status === 'authorized');
  }

  public hasOsIntelligenceAccess(user: EcosystemUser): boolean {
    if (user.role === 'owner') return true;
    if (user.role === 'restricted' || user.role === 'suspended') return false;
    return user.permissions.can_use_os_intelligence === true;
  }

  public registerOsProfile(
    input: {
      name: string;
      architecture_kind: OsArchitectureKind;
      os_family: string;
      sandbox_mode: OsInteroperabilityProfile['sandbox_mode'];
      capabilities: string[];
      notes: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; profile?: OsInteroperabilityProfile; error?: string; persistenceFailed?: boolean } {
    if (!this.hasOsIntelligenceAccess(actor)) {
      return { ok: false, error: 'OS Intelligence access requires explicit Owner-granted permission.' };
    }
    if (this.state.policies.allow_os_interoperability === false && actor.role !== 'owner') {
      return { ok: false, error: 'Universal OS Interoperability is locked by Owner policy.' };
    }
    const now = new Date().toISOString();
    const isOwner = actor.role === 'owner';
    const profile: OsInteroperabilityProfile = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      architecture_kind: input.architecture_kind,
      os_family: input.os_family.trim(),
      sandbox_mode: input.sandbox_mode,
      capabilities: input.capabilities.slice(0, 10),
      status: isOwner ? 'authorized' : 'owner_review_required',
      owner_approved: isOwner,
      created_by: actor.email,
      last_verified_at: now,
      notes: input.notes.trim() || 'Least-privilege sandboxed interoperability profile.',
    };
    const previousState = structuredClone(this.state);
    if (!Array.isArray(this.state.os_profiles)) this.state.os_profiles = [];
    this.state.os_profiles.unshift(profile);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'OS_PROFILE_REGISTERED',
      severity: 'info',
      resource_type: 'os_profile',
      resource_id: profile.id,
      outcome: 'allowed',
      details: `Registered ${profile.architecture_kind} OS profile "${profile.name}" (status=${profile.status}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'OS profile registration was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, profile };
  }

  public updateOsProfileStatus(
    id: string,
    status: OsInteroperabilityProfile['status'],
    owner: EcosystemUser
  ): { ok: boolean; profile?: OsInteroperabilityProfile; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') return { ok: false, error: 'Owner authority required.' };
    const profile = (this.state.os_profiles || []).find((p) => p.id === id);
    if (!profile) return { ok: false, error: 'OS profile not found.' };
    const previousState = structuredClone(this.state);
    profile.status = status;
    profile.owner_approved = status === 'authorized';
    profile.last_verified_at = new Date().toISOString();
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OS_PROFILE_STATUS_UPDATED',
      severity: 'warning',
      resource_type: 'os_profile',
      resource_id: profile.id,
      outcome: 'allowed',
      details: `Owner set OS profile "${profile.name}" status=${status}.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'OS profile governance was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, profile };
  }

  // ---------------------------------------------------------------------------
  // Social Intelligence & Connectivity Hub
  // ---------------------------------------------------------------------------
  public listSocialCommunities(user: EcosystemUser): SocialCommunity[] {
    if (user.role === 'restricted' || user.role === 'suspended') return [];
    const all = this.state.social_communities || [];
    if (user.role === 'owner') return all;
    return all.filter((c) => {
      if (c.status === 'archived') return false;
      if (c.visibility === 'owner_only') return false;
      if (c.visibility === 'stewards_and_owner' && user.role !== 'steward') return false;
      return true;
    });
  }

  public listSocialMessages(communityId: string | undefined, user: EcosystemUser): SocialMessage[] {
    const allowedCommunityIds = new Set(this.listSocialCommunities(user).map((c) => c.id));
    return (this.state.social_messages || []).filter((m) => {
      if (!allowedCommunityIds.has(m.community_id)) return false;
      if (communityId && m.community_id !== communityId) return false;
      if (m.moderated && user.role !== 'owner') return false;
      return true;
    });
  }

  public createSocialCommunity(
    input: { name: string; description: string; visibility: SocialCommunity['visibility'] },
    actor: EcosystemUser
  ): { ok: boolean; community?: SocialCommunity; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot create communities.' };
    }
    const previousState = structuredClone(this.state);
    const vis =
      input.visibility === 'owner_only' && actor.role !== 'owner'
        ? 'internal_loves'
        : input.visibility;
    const community: SocialCommunity = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      description: input.description.trim(),
      visibility: vis,
      ecosystem_face: 'positive',
      member_ids: [actor.id],
      external_bridge_enabled: false,
      status: 'active',
      created_by: actor.id,
      created_at: new Date().toISOString(),
    };
    if (!Array.isArray(this.state.social_communities)) this.state.social_communities = [];
    this.state.social_communities.unshift(community);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'SOCIAL_COMMUNITY_CREATED',
      severity: 'info',
      resource_type: 'social_community',
      resource_id: community.id,
      outcome: 'allowed',
      details: `Created internal social community "${community.name}".`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Social community was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, community };
  }

  public postSocialMessage(
    communityId: string,
    content: string,
    scope: SocialMessage['scope'],
    actor: EcosystemUser
  ): { ok: boolean; message?: SocialMessage; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot post social messages.' };
    }
    const allowed = this.listSocialCommunities(actor).find((c) => c.id === communityId);
    if (!allowed) return { ok: false, error: 'Community not found or unauthorized.' };
    if (allowed.status !== 'active' && actor.role !== 'owner') {
      return { ok: false, error: `Community "${allowed.name}" is ${allowed.status}.` };
    }
    if (scope === 'governed_external_notice') {
      if (
        actor.role !== 'owner' &&
        (!this.state.policies.allow_social_external_bridges ||
          !this.state.policies.allow_external_integrations ||
          actor.permissions.can_share_external !== true)
      ) {
        return {
          ok: false,
          error:
            'External social notices are blocked unless Owner enables external integrations & social external bridges.',
        };
      }
    }
    const previousState = structuredClone(this.state);
    const msg: SocialMessage = {
      id: crypto.randomUUID(),
      community_id: allowed.id,
      sender_id: actor.id,
      sender_name: actor.display_name,
      sender_role: actor.role,
      scope,
      content: content.trim().slice(0, 2000),
      moderated: false,
      created_at: new Date().toISOString(),
    };
    if (!Array.isArray(this.state.social_messages)) this.state.social_messages = [];
    this.state.social_messages.unshift(msg);
    this.state.social_messages = this.state.social_messages.slice(0, 300);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Social message was not committed to durable storage.' };
    }
    return { ok: true, message: msg };
  }

  public moderateSocialMessage(
    msgId: string,
    moderated: boolean,
    owner: EcosystemUser
  ): { ok: boolean; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') return { ok: false, error: 'Owner authority required.' };
    const msg = (this.state.social_messages || []).find((m) => m.id === msgId);
    if (!msg) return { ok: false, error: 'Message not found.' };
    const previousState = structuredClone(this.state);
    msg.moderated = moderated;
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'SOCIAL_MESSAGE_MODERATED',
      severity: 'warning',
      resource_type: 'social_message',
      resource_id: msg.id,
      outcome: 'allowed',
      details: `Owner set moderated=${moderated} on social message.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Social moderation was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Sponsorship Intelligence & Mandatory Full-Launch Sunset Rule
  // ---------------------------------------------------------------------------
  public getSponsorshipSnapshot(): {
    launch_governance: LaunchGovernanceState;
    records: SponsorshipRecord[];
  } {
    if (!this.state.launch_governance) {
      this.state.launch_governance = createDefaultLaunchGovernance();
    }
    if (!Array.isArray(this.state.sponsorship_records)) {
      this.state.sponsorship_records = [];
    }
    return {
      launch_governance: this.state.launch_governance,
      records: this.state.sponsorship_records,
    };
  }

  public declareLaunchStatus(
    status: EcosystemLaunchStatus,
    notes: string,
    owner: EcosystemUser
  ): { ok: boolean; launch_governance?: LaunchGovernanceState; paused_count?: number; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may declare ecosystem launch status.' };
    }
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const isFullLaunch = status === 'full_launch_operational';
    const current = this.getSponsorshipSnapshot().launch_governance;
    const next: LaunchGovernanceState = {
      status,
      declared_by: owner.email,
      declared_at: now,
      sunset_triggered: isFullLaunch,
      sunset_triggered_at: isFullLaunch ? current.sunset_triggered_at || now : null,
      notes: notes.trim() || `Owner updated ecosystem launch phase to ${status}.`,
    };
    this.state.launch_governance = next;

    let pausedCount = 0;
    let audit: AuditLogEntry;
    if (isFullLaunch) {
      for (const rec of this.state.sponsorship_records || []) {
        if (rec.status === 'draft' || rec.status === 'pending_outbound') {
          rec.status = 'paused_by_sunset';
          rec.updated_at = now;
          rec.notes = `${rec.notes} [Auto-paused at full launch sunset ${now}]`.trim();
          pausedCount++;
        }
      }
      audit = this.pushAuditNoPersist(this.state, {
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'SPONSORSHIP_SUNSET_TRIGGERED',
        severity: 'critical',
        resource_type: 'sponsorship_governance',
        resource_id: 'full_launch_operational',
        outcome: 'allowed',
        details: `Full ecosystem launch declared; Sponsorship Sunset Rule active (${pausedCount} outbound requests auto-paused).`,
      });
    } else {
      audit = this.pushAuditNoPersist(this.state, {
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'LAUNCH_STATUS_UPDATED',
        severity: 'warning',
        resource_type: 'launch_governance',
        resource_id: status,
        outcome: 'allowed',
        details: `Owner updated ecosystem launch phase to ${status}.`,
      });
    }
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Launch governance was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, launch_governance: next, paused_count: pausedCount };
  }

  public createSponsorshipRequest(
    input: {
      sponsor_name: string;
      category: SponsorshipRecord['category'];
      target_scope: string;
      requested_support: string;
      notes?: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; record?: SponsorshipRecord; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot manage sponsorship requests.' };
    }
    if (actor.role !== 'owner' && actor.permissions.can_manage_sponsorship !== true) {
      return { ok: false, error: 'Sponsorship management clearance is required.' };
    }
    if (this.state.policies.allow_sponsorship_intelligence === false) {
      return { ok: false, error: 'Sponsorship intelligence is disabled by Owner policy.' };
    }
    const previousState = structuredClone(this.state);
    const { launch_governance } = this.getSponsorshipSnapshot();
    if (launch_governance.status === 'full_launch_operational' || launch_governance.sunset_triggered) {
      const sunsetAudit = this.recordAuditDurably({
        actor_id: actor.id,
        actor_email: actor.email,
        event_type: 'SPONSORSHIP_REQUEST_BLOCKED_SUNSET',
        severity: 'warning',
        resource_type: 'sponsorship',
        resource_id: null,
        outcome: 'denied',
        details: `Blocked new sponsorship request "${input.sponsor_name}": Sponsorship Sunset Rule is active (full_launch_operational).`,
      });
      return {
        ok: false,
        persistenceFailed: !sunsetAudit.persisted,
        error:
          'Sponsorship Sunset Rule Active: Recursive Earth has declared full ecosystem launch; new sponsorship requests, applications, and solicitations are permanently stopped.',
      };
    }

    const now = new Date().toISOString();
    const record: SponsorshipRecord = {
      id: crypto.randomUUID(),
      sponsor_name: input.sponsor_name.trim(),
      category: input.category,
      target_scope: input.target_scope.trim(),
      requested_support: input.requested_support.trim(),
      fit_score: 88,
      status: actor.role === 'owner' ? 'pending_outbound' : 'draft',
      created_by: actor.email,
      notes: input.notes?.trim() || 'Prepared via pre-launch Sponsorship Intelligence.',
      created_at: now,
      updated_at: now,
    };
    this.state.sponsorship_records!.unshift(record);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'SPONSORSHIP_REQUEST_CREATED',
      severity: 'info',
      resource_type: 'sponsorship',
      resource_id: record.id,
      outcome: 'allowed',
      details: `Prepared pre-launch sponsorship request for "${record.sponsor_name}".`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Sponsorship request was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, record };
  }

  public updateSponsorshipStatus(
    id: string,
    status: SponsorshipRecord['status'],
    owner: EcosystemUser
  ): { ok: boolean; record?: SponsorshipRecord; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') return { ok: false, error: 'Owner authority required.' };
    const previousState = structuredClone(this.state);
    const { launch_governance, records } = this.getSponsorshipSnapshot();
    const rec = records.find((r) => r.id === id);
    if (!rec) return { ok: false, error: 'Sponsorship record not found.' };
    if (
      (launch_governance.status === 'full_launch_operational' || launch_governance.sunset_triggered) &&
      (status === 'pending_outbound' || status === 'approved')
    ) {
      return {
        ok: false,
        error: 'Sunset Rule active: outbound sponsorship approvals cannot be initiated after full launch.',
      };
    }
    rec.status = status;
    rec.updated_at = new Date().toISOString();
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Sponsorship status was not committed to durable storage.' };
    }
    return { ok: true, record: rec };
  }

  // ---------------------------------------------------------------------------
  // Unified Owner Creation Registry (Aggregated Across Entire Ecosystem)
  // ---------------------------------------------------------------------------
  public listCreationRegistry(actor: EcosystemUser): CreationRegistryEntry[] {
    const entries: CreationRegistryEntry[] = [];
    const overrides = this.state.creation_overrides || {};
    const applyOverride = (
      sourceId: string,
      defaultStatus: CreationRegistryEntry['status'],
      defaultLifecycle: CreationRegistryEntry['lifecycle_state']
    ) => {
      const ov = overrides[sourceId];
      return {
        status: ov?.status || defaultStatus,
        lifecycle_state: ov?.lifecycle_state || defaultLifecycle,
        decisions: ov ? [ov.decision] : ['Owner governance active'],
      };
    };

    for (const d of this.listDescendantsForUser(actor)) {
      const ov = applyOverride(d.id, 'active', 'operational');
      entries.push({
        id: `reg-desc-${d.id}`,
        source_id: d.id,
        creation_type: 'descendant_app',
        title: d.name,
        purpose: d.purpose,
        creator_id: d.owner_id,
        creator_name: d.owner_name,
        creator_type: d.owner_id === this.getOwnerId() ? 'owner' : 'steward',
        ecosystem_face: d.ecosystem_face || 'positive',
        sector_code: this.state.sectors.find((s) => s.id === d.sector_id)?.code || 'DESCENDANT-FORGE',
        parent_creation_id: d.parent_descendant_id,
        lineage_path: d.lineage_path,
        provenance_hash: this.descendantSeals.get(d.id)?.content_sha256.slice(0, 16) || d.id.slice(0, 12),
        version: d.version,
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: d.access_policy === 'owner_only' ? 'owner_only' : 'verified_signed',
        permissions_summary: `policy=${d.access_policy}, export=${d.export_locked ? 'locked' : 'open'}`,
        dependencies: d.blueprint_spec.modules,
        descendant_count: this.state.descendants.filter((c) => c.parent_descendant_id === d.id).length,
        modifications_count: d.version_history.length,
        access_history: [{ actor: d.owner_name, action: 'created_version', at: d.updated_at }],
        governance_decisions: ov.decisions,
        created_at: d.created_at,
        updated_at: d.updated_at,
      });
    }

    for (const gm of this.listGameModules(actor)) {
      const ov = applyOverride(
        gm.id,
        gm.status === 'paused' ? 'paused' : 'active',
        gm.status === 'paused' ? 'under_review' : 'operational'
      );
      entries.push({
        id: `reg-game-${gm.id}`,
        source_id: gm.id,
        creation_type: 'game_module',
        title: gm.name,
        purpose: gm.description,
        creator_id: gm.creator_id,
        creator_name: gm.creator_name,
        creator_type: gm.creator_id === this.getOwnerId() ? 'owner' : 'love',
        ecosystem_face: gm.ecosystem_face,
        sector_code: 'GAME-SECTOR',
        parent_creation_id: gm.parent_module_id,
        lineage_path: gm.lineage_path,
        provenance_hash: gm.slug,
        version: gm.version,
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: 'contained',
        permissions_summary: `policy=${gm.access_policy}, external_blocked=true`,
        dependencies: ['GAME-SECTOR Runtime'],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: gm.creator_name, action: `plays=${gm.plays_count}`, at: gm.updated_at }],
        governance_decisions: ov.decisions,
        created_at: gm.created_at,
        updated_at: gm.updated_at,
      });
    }

    for (const q of this.listQuantumExperiments(actor)) {
      const ov = applyOverride(q.id, 'active', 'operational');
      entries.push({
        id: `reg-q-${q.id}`,
        source_id: q.id,
        creation_type: 'quantum_experiment',
        title: q.title,
        purpose: `${q.paradigm} · ${q.qubit_count} qubits · ${q.shots} shots`,
        creator_id: q.created_by,
        creator_name: this.getUserById(q.created_by)?.display_name || q.created_by,
        creator_type: q.created_by === this.getOwnerId() ? 'owner' : 'love',
        ecosystem_face: q.ecosystem_face || 'positive',
        sector_code: 'QUANTUM-SOLVER',
        parent_creation_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'QUANTUM-SOLVER', q.title],
        provenance_hash: q.reproducibility_hash,
        version: '1.0.0',
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: q.hardware_verified ? 'verified_signed' : 'contained',
        permissions_summary: `hardware_verified=${q.hardware_verified}`,
        dependencies: [q.paradigm, q.error_mitigation],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: q.created_by, action: 'executed_manifest', at: q.created_at }],
        governance_decisions: ov.decisions,
        created_at: q.created_at,
        updated_at: q.created_at,
      });
    }

    for (const r of this.listReverseEngineeringCases(actor)) {
      const ov = applyOverride(r.id, r.status === 'blocked' ? 'quarantined' : 'active', 'operational');
      entries.push({
        id: `reg-re-${r.id}`,
        source_id: r.id,
        creation_type: 'reverse_engineering_case',
        title: r.title,
        purpose: r.input_summary,
        creator_id: r.created_by,
        creator_name: r.created_by_name,
        creator_type: r.owner_verified ? 'owner' : 'steward',
        ecosystem_face: r.ecosystem_face || 'positive',
        sector_code: 'REVERSE-ENG-DEPT',
        parent_creation_id: r.target_descendant_id,
        lineage_path: ['Recursive Earth (Gen 0)', 'REVERSE-ENG-DEPT', r.title],
        provenance_hash: r.authorization_reference,
        version: '1.0.0',
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: r.owner_verified ? 'verified_signed' : 'restricted',
        permissions_summary: `scope=${r.authorization_scope}`,
        dependencies: r.decomposition_report?.system_decomposition?.dependencies || [],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: r.created_by_name, action: 're_analysis', at: r.created_at }],
        governance_decisions: ov.decisions,
        created_at: r.created_at,
        updated_at: r.created_at,
      });
    }

    if (actor.role === 'owner') {
      for (const a of this.listAfekayeSessions()) {
        const ov = applyOverride(a.id, 'active', 'operational');
        entries.push({
          id: `reg-afe-${a.id}`,
          source_id: a.id,
          creation_type: 'afekaye_output',
          title: `AFEKAYE: ${a.query.slice(0, 64)}`,
          purpose: a.structured_analysis.sector_impact_summary.slice(0, 140),
          creator_id: this.getOwnerId(),
          creator_name: 'AFEKAYE (Owner-Exclusive)',
          creator_type: 'internal_intelligence',
          ecosystem_face: 'balance',
          sector_code: a.sector_focus,
          parent_creation_id: null,
          lineage_path: ['Recursive Earth (Gen 0)', 'AFEKAYE', a.sector_focus],
          provenance_hash: a.id.slice(0, 12),
          version: '1.0.0',
          status: ov.status,
          lifecycle_state: ov.lifecycle_state,
          security_state: 'owner_only',
          permissions_summary: `owner_only · collective=${a.collective_enabled === true}`,
          dependencies: ['AFEKAYE'],
          descendant_count: 0,
          modifications_count: 1,
          access_history: [{ actor: 'Original Owner', action: 'investigated', at: a.created_at }],
          governance_decisions: ov.decisions,
          created_at: a.created_at,
          updated_at: a.created_at,
        });
      }
    }

    for (const w of this.listWillSessions(actor)) {
      const ov = applyOverride(w.id, 'active', 'operational');
      entries.push({
        id: `reg-will-${w.id}`,
        source_id: w.id,
        creation_type: 'will_output',
        title: `WILL: ${w.query.slice(0, 64)}`,
        purpose: w.response_summary.slice(0, 140),
        creator_id: w.user_id,
        creator_name: `WILL (for ${w.user_email})`,
        creator_type: 'internal_intelligence',
        ecosystem_face: 'positive',
        sector_code: w.context_scope,
        parent_creation_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'WILL Assistant', w.context_scope],
        provenance_hash: w.id.slice(0, 12),
        version: '1.0.0',
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: 'contained',
        permissions_summary: 'bounded_will_scope (no Owner elevation)',
        dependencies: ['WILL'],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: w.user_email, action: 'will_query', at: w.created_at }],
        governance_decisions: ov.decisions,
        created_at: w.created_at,
        updated_at: w.created_at,
      });
    }

    for (const sb of this.state.sandbox_simulations || []) {
      const ov = applyOverride(sb.id, 'active', 'operational');
      entries.push({
        id: `reg-neg-${sb.id}`,
        source_id: sb.id,
        creation_type: 'negative_sandbox',
        title: sb.title,
        purpose: `${sb.scenario_type} against ${sb.target_model} (resilience ${sb.resilience_score}%)`,
        creator_id: this.getOwnerId(),
        creator_name: sb.created_by,
        creator_type: 'automated_process',
        ecosystem_face: 'negative',
        sector_code: 'NEG-CORE',
        parent_creation_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'NEGATIVE Ecosystem', sb.title],
        provenance_hash: sb.id.slice(0, 12),
        version: '1.0.0',
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: 'contained',
        permissions_summary: 'isolated_sandbox=true, production_data_touched=false',
        dependencies: ['ChaosFaultDriver'],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: sb.created_by, action: 'sandbox_run', at: sb.created_at }],
        governance_decisions: ov.decisions,
        created_at: sb.created_at,
        updated_at: sb.created_at,
      });
    }

    for (const br of this.state.balance_reports || []) {
      const ov = applyOverride(br.id, 'active', 'operational');
      entries.push({
        id: `reg-bal-${br.id}`,
        source_id: br.id,
        creation_type: 'balance_report',
        title: br.title,
        purpose: `${br.evaluation_scope || 'ecosystem'} · ${br.topic}`,
        creator_id: this.getOwnerId(),
        creator_name: br.created_by,
        creator_type: 'internal_intelligence',
        ecosystem_face: 'balance',
        sector_code: 'BALANCE',
        parent_creation_id: null,
        lineage_path: ['Recursive Earth (Gen 0)', 'BALANCE', br.title],
        provenance_hash: br.id.slice(0, 12),
        version: '1.0.0',
        status: ov.status,
        lifecycle_state: ov.lifecycle_state,
        security_state: 'verified_signed',
        permissions_summary: `neutral_observer · recoin=${br.recoin_awarded || 0}`,
        dependencies: ['POSITIVE', 'NEGATIVE'],
        descendant_count: 0,
        modifications_count: 1,
        access_history: [{ actor: br.created_by, action: 'balance_eval', at: br.created_at }],
        governance_decisions: ov.decisions,
        created_at: br.created_at,
        updated_at: br.created_at,
      });
    }

    return entries.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  }

  public updateCreationLifecycle(
    sourceId: string,
    action: 'pause' | 'retire' | 'restore' | 'quarantine',
    owner: EcosystemUser
  ): { ok: boolean; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may modify Creation Registry lifecycles.' };
    }
    const preLifecycleBackup = this.createPreOperationBackup(
      'pre_creation_lifecycle',
      owner.email,
      `updateCreationLifecycle(${action}:${sourceId})`
    );
    if (!preLifecycleBackup) {
      return { ok: false, error: 'Creation lifecycle update aborted because the mandatory pre-operation backup failed.' };
    }
    const previousState = structuredClone(this.state);
    if (!this.state.creation_overrides) this.state.creation_overrides = {};
    const now = new Date().toISOString();
    const map: Record<
      'pause' | 'retire' | 'restore' | 'quarantine',
      {
        status: CreationRegistryEntry['status'];
        lifecycle_state: CreationRegistryEntry['lifecycle_state'];
      }
    > = {
      pause: { status: 'paused', lifecycle_state: 'under_review' },
      retire: { status: 'retired', lifecycle_state: 'retired' },
      restore: { status: 'active', lifecycle_state: 'restored' },
      quarantine: { status: 'quarantined', lifecycle_state: 'under_review' },
    };
    const next = map[action];
    this.state.creation_overrides[sourceId] = {
      status: next.status,
      lifecycle_state: next.lifecycle_state,
      decision: `Owner executed ${action} at ${now}`,
      at: now,
    };

    const gm = (this.state.game_modules || []).find((m) => m.id === sourceId);
    if (gm) {
      gm.status =
        action === 'restore'
          ? 'active'
          : action === 'quarantine'
            ? 'locked_owner_only'
            : 'paused';
      gm.updated_at = now;
    }

    const osProf = (this.state.os_profiles || []).find((p) => p.id === sourceId);
    if (osProf) {
      osProf.status = action === 'restore' ? 'authorized' : 'revoked';
      osProf.owner_approved = action === 'restore';
      osProf.last_verified_at = now;
    }

    const desc = this.state.descendants.find((d) => d.id === sourceId);
    if (desc && (action === 'quarantine' || action === 'retire')) {
      desc.access_policy = 'owner_only';
      desc.export_locked = true;
      desc.updated_at = now;
    }

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: `CREATION_${action.toUpperCase()}`,
      severity: action === 'quarantine' ? 'critical' : 'warning',
      resource_type: 'creation_registry',
      resource_id: sourceId,
      outcome: 'allowed',
      details: `Owner changed creation ${sourceId} lifecycle to ${next.status} (${next.lifecycle_state}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Creation lifecycle update was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Idempotent & Conflict-Aware Offline Sync Reconciliation
  // ---------------------------------------------------------------------------
  public getCurrentDescendantSyncRevision(): number {
    if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
    return this.state.sync_revisions.descendants || 1;
  }

  public reconcileOfflineMutations(
    mutations: OfflineMutation[],
    actor: EcosystemUser
  ): {
    results: {
      id: string;
      transaction_id: string;
      status: 'applied' | 'already_applied_idempotent' | 'conflict_review' | 'rejected_unauthorized' | 'error';
      message: string;
      current_revision: number;
      persistence_failed?: boolean;
    }[];
    current_revision: number;
    audit_persisted?: boolean;
  } {
    if (!this.state.sync_revisions) this.state.sync_revisions = { descendants: 1 };
    if (!Array.isArray(this.state.processed_tx_ids)) this.state.processed_tx_ids = [];
    if (!this.state.offline_tx_receipts || typeof this.state.offline_tx_receipts !== 'object') this.state.offline_tx_receipts = {};
    let pendingReceiptOutboxCount = 0;
    const results: {
      id: string;
      transaction_id: string;
      status: 'applied' | 'already_applied_idempotent' | 'conflict_review' | 'rejected_unauthorized' | 'error';
      message: string;
      current_revision: number;
      persistence_failed?: boolean;
    }[] = [];

    if (!Array.isArray(mutations) || mutations.length === 0) {
      return {
        results: [],
        current_revision: this.state.sync_revisions.descendants || 1,
      };
    }

    try {
      pendingReceiptOutboxCount = listPendingReceiptOutbox(
        this.state.receipt_outbox === undefined ? {} : this.state.receipt_outbox
      ).length;
    } catch {
      const serverRev = this.state.sync_revisions.descendants || 1;
      for (const m of mutations) {
        const txId = m && typeof m === 'object'
          ? String(m.transaction_id || m.id || 'unknown').trim() || 'unknown'
          : 'unknown';
        results.push({
          id: m && typeof m.id === 'string' ? m.id : txId,
          transaction_id: txId,
          status: 'error',
          message: 'Offline reconciliation halted: receipt outbox state is invalid and requires integrity review.',
          current_revision: serverRev,
          persistence_failed: true,
        });
      }
      return { results, current_revision: serverRev };
    }

    if (this.persistenceBlockedOnCorruption) {
      const serverRev = this.state.sync_revisions.descendants || 1;
      for (const m of mutations) {
        const txId =
          m && typeof m === 'object' ? String(m.transaction_id || m.id || 'unknown').trim() || 'unknown' : 'unknown';
        results.push({
          id: m && typeof m.id === 'string' ? m.id : txId,
          transaction_id: txId,
          status: 'error',
          message:
            'Offline reconciliation halted: local persistence is blocked pending corruption recovery.',
          current_revision: serverRev,
          persistence_failed: true,
        });
      }
      return { results, current_revision: serverRev };
    }

    const processedSet = new Set(this.state.processed_tx_ids);
    // Every mutation in one queued batch was authored against the same last-known
    // server revision. Compare against this fixed batch baseline, not the revision
    // incremented by earlier successful mutations in this same batch.
    const reconciliationBaseRevision = this.state.sync_revisions.descendants || 1;
    // Transaction IDs identify one logical mutation. Reject every entry sharing an ID
    // before applying any member of that collision group; never treat a second payload
    // in the same batch as an idempotent replay of the first.
    const transactionIdCounts = new Map<string, number>();
    for (const candidate of mutations) {
      if (!candidate || typeof candidate !== 'object') continue;
      const candidateId =
        typeof candidate.transaction_id === 'string' && candidate.transaction_id.trim()
          ? candidate.transaction_id.trim()
          : typeof candidate.id === 'string' ? candidate.id.trim() : '';
      if (candidateId) transactionIdCounts.set(candidateId, (transactionIdCounts.get(candidateId) || 0) + 1);
    }
    const duplicateTransactionIds = new Set(
      [...transactionIdCounts.entries()].filter(([, count]) => count > 1).map(([txId]) => txId)
    );

    for (const m of mutations) {
      const serverRev = this.state.sync_revisions?.descendants || 1;
      if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.endpoint !== 'string') {
        results.push({
          id: m && typeof (m as Partial<OfflineMutation>).id === 'string' ? String((m as Partial<OfflineMutation>).id) : 'invalid',
          transaction_id: 'invalid',
          status: 'error',
          message: 'Malformed offline mutation entry missing required id or endpoint.',
          current_revision: serverRev,
        });
        continue;
      }

      const txId = String(m.transaction_id || m.id).trim();
      if (!txId) {
        results.push({
          id: m.id,
          transaction_id: '',
          status: 'error',
          message: 'Offline mutation is missing a non-empty transaction_id.',
          current_revision: serverRev,
        });
        continue;
      }

      if (duplicateTransactionIds.has(txId)) {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'conflict_review',
          message: 'Duplicate transaction_id appears more than once in this reconciliation batch. All entries sharing this ID were rejected before mutation; review the queue identities.',
          current_revision: serverRev,
        });
        continue;
      }

      if (typeof m.actor_id !== 'string' || m.actor_id !== actor.id) {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'rejected_unauthorized',
          message: 'Offline mutation is bound to a different or unknown account. The queued entry was retained and was not applied.',
          current_revision: serverRev,
        });
        continue;
      }

      const canonicalizeForReceipt = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(canonicalizeForReceipt);
        if (value && typeof value === 'object') {
          return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, nested]) => [key, canonicalizeForReceipt(nested)])
          );
        }
        return value;
      };
      const requestFingerprint = sha256Hex(JSON.stringify({
        actor_id: actor.id,
        endpoint: m.endpoint,
        method: m.method,
        base_revision: m.base_revision,
        payload: canonicalizeForReceipt(m.payload),
      }));
      const priorReceipt = this.state.offline_tx_receipts?.[txId];
      if (priorReceipt) {
        const sameRequest = priorReceipt.actor_id === actor.id && priorReceipt.request_fingerprint === requestFingerprint;
        results.push({
          id: m.id,
          transaction_id: txId,
          status: sameRequest ? 'already_applied_idempotent' : 'conflict_review',
          message: sameRequest
            ? 'The exact transaction request was already committed (durable receipt verified).'
            : 'This transaction ID is already bound to a different actor or request fingerprint. Review required; no mutation was applied.',
          current_revision: serverRev,
        });
        continue;
      }

      // Backward compatibility for transaction IDs committed before durable request
      // receipts were introduced. New commits always receive a fingerprinted receipt.
      if (processedSet.has(txId)) {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'already_applied_idempotent',
          message: 'Mutation is present in the legacy processed-ID window; request fingerprint is unavailable for this historical receipt.',
          current_revision: serverRev,
        });
        continue;
      }

      if (
        !Number.isSafeInteger(m.base_revision) ||
        m.base_revision !== reconciliationBaseRevision
      ) {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'conflict_review',
          message: Number.isSafeInteger(m.base_revision)
            ? `Revision conflict: queued against rev ${m.base_revision}, server batch began at rev ${reconciliationBaseRevision}. Review before retrying.`
            : 'Offline mutation is missing a valid base_revision. Review before retrying.',
          current_revision: serverRev,
        });
        continue;
      }

      if (pendingReceiptOutboxCount >= MAX_PENDING_RECEIPT_OUTBOX_ENTRIES) {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'error',
          message: 'Receipt archive outbox is at its bounded capacity; mutation remains queued for retry after archive progress.',
          current_revision: serverRev,
        });
        continue;
      }

      const evolveMatch = m.endpoint.match(/^\/api\/descendants\/([a-zA-Z0-9-]+)\/evolve$/);
      if (
        (m.endpoint === '/api/descendants' && m.method === 'POST') ||
        (Boolean(evolveMatch) && m.method === 'POST')
      ) {
        const snapshotBeforeJson = JSON.stringify(this.state);
        const p = (m.payload ?? {}) as Record<string, unknown>;
        const out =
          m.endpoint === '/api/descendants'
            ? this.createDescendant(
                {
                  name: String(p.name || 'Offline Descendant'),
                  purpose: String(p.purpose || 'Created offline and reconciled upon reconnect.'),
                  sector_id: String(p.sector_id || '20000000-0000-4000-8000-000000000004'),
                  ecosystem_face: p.ecosystem_face === 'negative' ? 'negative' : 'positive',
                  parent_descendant_id:
                    typeof p.parent_descendant_id === 'string' ? p.parent_descendant_id : null,
                  access_policy: 'authorized_loves',
                  permissions: {
                    allow_fork: (p.permissions as Record<string, unknown>)?.allow_fork === true,
                    allow_export: false,
                    allow_reverse_engineering: false,
                    allow_commercialization: false,
                    allow_external_share: false,
                  },
                  protected_resources: [],
                  runtime: String(p.runtime || 'Offline-First Sync Node'),
                  modules: ['OfflineQueue', 'PolicyGuard'],
                },
                actor,
                { skipPersist: true }
              )
            : this.evolveDescendantVersion(
                evolveMatch![1],
                {
                  new_version: String(p.new_version || ''),
                  changelog: String(p.changelog || 'Offline version evolution reconciled.'),
                  lock_export: typeof p.lock_export === 'boolean' ? p.lock_export : undefined,
                },
                actor,
                { skipPersist: true }
              );

        if (out.ok) {
          if (!Array.isArray(this.state.processed_tx_ids)) {
            this.state.processed_tx_ids = [];
          }
          this.state.processed_tx_ids.unshift(txId);
          this.state.processed_tx_ids = this.state.processed_tx_ids.slice(0, 2000);
          const committedAt = new Date().toISOString();
          const authoritativeReceipt = {
            actor_id: actor.id,
            request_fingerprint: requestFingerprint,
            base_revision: m.base_revision!,
            endpoint: m.endpoint,
            method: m.method,
            committed_at: committedAt,
          };
          this.state.offline_tx_receipts![txId] = authoritativeReceipt;
          try {
            this.state.receipt_outbox = enqueueReceiptOutboxEntry(
              this.state.receipt_outbox === undefined ? {} : this.state.receipt_outbox,
              txId,
              authoritativeReceipt
            );
          } catch {
            this.restoreStateAfterFailedPersistence(JSON.parse(snapshotBeforeJson) as RecursiveEarthState);
            this.descendantSeals.clear();
            for (const d of this.state.descendants) {
              this.descendantSeals.set(d.id, signDescendantManifest(d));
            }
            results.push({
              id: m.id,
              transaction_id: txId,
              status: 'error',
              message: 'Receipt outbox enqueue failed validation; mutation was rolled back before durable commit.',
              current_revision: this.state.sync_revisions?.descendants || serverRev,
              persistence_failed: true,
            });
            continue;
          }
          const committed = this.persistToDisk();

          if (!committed) {
            // Roll back in-memory state if atomic disk write failed so client queue retains mutation safely
            const persistMsg = this.lastPersistError;
            this.restoreStateAfterFailedPersistence(JSON.parse(snapshotBeforeJson) as RecursiveEarthState);
            this.descendantSeals.clear();
            for (const d of this.state.descendants) {
              this.descendantSeals.set(d.id, signDescendantManifest(d));
            }
            results.push({
              id: m.id,
              transaction_id: txId,
              status: 'error',
              message: `Persistence failed (${persistMsg}); mutation retained in offline queue without silent data loss.`,
              current_revision: this.state.sync_revisions?.descendants || serverRev,
              persistence_failed: true,
            });
          } else {
            if (out.descendant) {
              void syncDescendantToSupabase(out.descendant);
            }
            pendingReceiptOutboxCount += 1;
            processedSet.add(txId);
            results.push({
              id: m.id,
              transaction_id: txId,
              status: 'applied',
              message:
                m.endpoint === '/api/descendants'
                  ? `Synced "${out.descendant?.name}".`
                  : `Evolved "${out.descendant?.name}" to v${out.descendant?.version}.`,
              current_revision: this.state.sync_revisions?.descendants || serverRev,
            });
          }
        } else {
          results.push({
            id: m.id,
            transaction_id: txId,
            status: 'rejected_unauthorized',
            message: out.error || 'Rejected by policy.',
            current_revision: this.state.sync_revisions?.descendants || serverRev,
          });
        }
      } else {
        results.push({
          id: m.id,
          transaction_id: txId,
          status: 'rejected_unauthorized',
          message: 'Mutation endpoint is not permitted for offline replay.',
          current_revision: serverRev,
        });
      }
    }

    const finalRev = this.state.sync_revisions?.descendants || 1;
    const audit = this.recordAuditDurably({
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'OFFLINE_SYNC_RECONCILED',
      severity: 'info',
      resource_type: 'sync',
      resource_id: null,
      outcome: 'recorded',
      details: `Reconciled ${results.length} offline queued mutations (rev=${finalRev}).`,
    });

    return {
      results,
      current_revision: finalRev,
      audit_persisted: audit.persisted,
    };
  }

  // ---------------------------------------------------------------------------
  // UCRE (Universal Creation Representation) & Creation DNA
  // ---------------------------------------------------------------------------
  public listUcreRecords(actor: EcosystemUser): UcreCreationDna[] {
    if (actor.role === 'restricted' || actor.role === 'suspended') return [];
    if (!Array.isArray(this.state.ucre_records) || this.state.ucre_records.length === 0) {
      this.state.ucre_records = buildSeedUcreRecords(
        new Date().toISOString(),
        this.state.descendants
      );
    }
    if (actor.role === 'owner') return this.state.ucre_records;
    const allowedDescIds = new Set(this.listDescendantsForUser(actor).map((d) => d.id));
    return this.state.ucre_records.filter(
      (u) => u.creator_id === actor.id || allowedDescIds.has(u.creation_id) || u.creation_type !== 'descendant_app'
    );
  }

  public createUcreRecord(
    input: {
      creation_title: string;
      creation_type: string;
      domain_classification: CreationDomainKind;
      purpose: string;
      structure: string;
      components: string[];
      relationships: string[];
      dependencies: string[];
      inputs: string[];
      outputs: string[];
      parent_ucre_id?: string | null;
      lifecycle_stage?: CreationLifecycleStage;
      physical_validation_required?: boolean;
    },
    actor: EcosystemUser,
    options?: { skipPersist?: boolean }
  ): UcreCreationDna {
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const id = `ucre-${crypto.randomUUID().slice(0, 8)}`;
    const parent = input.parent_ucre_id
      ? (this.state.ucre_records || []).find((r) => r.id === input.parent_ucre_id)
      : null;
    const requestedStage: CreationLifecycleStage = input.lifecycle_stage || 'concept';
    // Non-owners cannot self-validate or auto-promote directly to production
    const enforcedStage: CreationLifecycleStage =
      actor.role !== 'owner' && (requestedStage === 'validated' || requestedStage === 'production')
        ? 'tested'
        : requestedStage;

    const record: UcreCreationDna = {
      id,
      creation_id: id,
      creation_title: input.creation_title.trim(),
      creation_type: input.creation_type.trim() || 'ecosystem_blueprint',
      domain_classification: input.domain_classification || 'digital',
      purpose: input.purpose.trim(),
      structure: input.structure.trim() || 'Modular Recursive Earth UCRE Node',
      components: input.components.filter(Boolean),
      relationships: input.relationships.filter(Boolean),
      dependencies: input.dependencies.filter(Boolean),
      inputs: input.inputs.filter(Boolean),
      outputs: input.outputs.filter(Boolean),
      creator_id: actor.id,
      creator_name: actor.display_name,
      parent_ucre_id: parent?.id || null,
      lineage_path: parent
        ? [...parent.lineage_path, input.creation_title.trim()]
        : ['Recursive Earth (Gen 0)', 'UCRE', input.creation_title.trim()],
      version: '1.0.0',
      permissions_summary: `owner=${actor.email}, domain=${input.domain_classification}`,
      lifecycle_stage: enforcedStage,
      provenance_hash: crypto
        .createHash('sha256')
        .update(`${id}:${input.creation_title}:${actor.id}:${now}`)
        .digest('hex')
        .slice(0, 16),
      testing_status: enforcedStage === 'validated' || enforcedStage === 'production' ? 'validated' : 'simulated_only',
      physical_validation_required:
        input.physical_validation_required === true || input.domain_classification !== 'digital',
      created_at: now,
      updated_at: now,
    };
    if (!Array.isArray(this.state.ucre_records)) this.state.ucre_records = [];
    this.state.ucre_records.unshift(record);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'UCRE_DNA_REGISTERED',
      severity: 'info',
      resource_type: 'ucre',
      resource_id: record.id,
      outcome: 'allowed',
      details: `Registered UCRE Creation DNA "${record.creation_title}" (${record.domain_classification}, stage=${record.lifecycle_stage}, hash=${record.provenance_hash}).`,
    });
    if (!options?.skipPersist && !this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      throw Object.assign(
        new Error(this.lastPersistError || 'UCRE record was not committed to durable storage.'),
        { persistenceFailed: true }
      );
    }
    if (!options?.skipPersist) void syncAuditLogToSupabase(audit);
    return record;
  }

  // ---------------------------------------------------------------------------
  // NEGATIVE Permanent Rebellious Challenger (Bounded & Anti-Manufactured)
  // ---------------------------------------------------------------------------
  public listNegativeChallenges(): NegativeChallengeRecord[] {
    return (this.state.negative_challenges || []).slice(0, 60);
  }

  public executeNegativeChallenge(
    input: {
      target_scope: string;
      target_title: string;
      challenge_thesis: string;
      severity?: NegativeChallengeRecord['severity'];
    },
    actor: EcosystemUser
  ): { ok: boolean; challenge?: NegativeChallengeRecord; error?: string; persistenceFailed?: boolean } {
    if (actor.role === 'restricted' || actor.role === 'suspended') {
      return { ok: false, error: 'Restricted accounts cannot submit NEGATIVE challenges.' };
    }
    const negCfg = this.getEcosystemConfigs().negative;
    if (negCfg.status !== 'active' && actor.role !== 'owner') {
      return { ok: false, error: `NEGATIVE ecosystem is ${negCfg.status} by Owner governance.` };
    }
    const thesis = input.challenge_thesis.trim();
    if (thesis.length < 15) {
      return {
        ok: false,
        error: 'Substantive challenge thesis (min 15 chars) is required to prevent manufactured disputes.',
      };
    }

    const dayPrefix = new Date().toISOString().slice(0, 10);
    const isManufactured =
      /(fake conflict|test dispute|spam|manufacture|dummy challenge)/i.test(thesis) ||
      (this.state.negative_challenges || []).some(
        (c) =>
          c.created_at.startsWith(dayPrefix) &&
          c.challenged_by === actor.email &&
          c.challenge_thesis.toLowerCase() === thesis.toLowerCase()
      );

    const previousState = structuredClone(this.state);
    const id = crypto.randomUUID();
    let recoinAwarded = 0;
    if (!isManufactured) {
      const rewardOut = this.awardVerifiedRecoin({
        recipient: actor,
        amount: this.getRecoinState().policy.negative_challenge_reward ?? 15,
        reason: `NEGATIVE Rebellious Challenge verified: ${input.target_title.trim() || input.target_scope}`,
        verified_source_type: 'negative_challenge',
        verified_source_id: id,
        dedupeKey: `neg-chal:${id}`,
        issuance_category: 'negative_intelligence',
        intelligence_pool_id: 'wallet-intel-negative',
      }, { skipPersist: true });
      recoinAwarded = rewardOut.awardedAmount;
    }

    const challenge: NegativeChallengeRecord = {
      id,
      target_scope: input.target_scope.trim() || 'POSITIVE Assumption',
      target_title: input.target_title.trim() || 'System Architecture Assumption',
      challenge_thesis: thesis,
      hidden_weaknesses: isManufactured
        ? ['Rejected: Manufactured or duplicate dispute signature detected']
        : [
            `Single-point optimism bias identified in "${input.target_title.trim() || input.target_scope}"`,
            'Edge degradation scenario under concurrent quota contention and partial connectivity',
          ],
      contradictions: isManufactured
        ? ['Zero genuine architectural contradiction validated']
        : [
            'Assumed continuous steady-state throughput contradicts burst adversarial stress baselines',
            'Rollback dependency requires verified pre-mutation checkpoint isolation',
          ],
      alternative_proposal: isManufactured
        ? 'No reward issued; submit genuine evidence-backed technical critique.'
        : 'Enforce dual-path fail-closed validation + isolated BALANCE comparison before promotion.',
      manufactured_risk_check: isManufactured ? 'rejected_manufactured' : 'verified_genuine',
      severity: input.severity || 'high',
      recoin_awarded: recoinAwarded,
      challenged_by: actor.email,
      created_at: new Date().toISOString(),
    };

    if (!Array.isArray(this.state.negative_challenges)) {
      this.state.negative_challenges = [];
    }
    this.state.negative_challenges.unshift(challenge);
    this.state.negative_challenges = this.state.negative_challenges.slice(0, 60);

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: isManufactured ? 'NEGATIVE_CHALLENGE_REJECTED' : 'NEGATIVE_CHALLENGE_RECORDED',
      severity: isManufactured ? 'warning' : 'info',
      resource_type: 'negative_challenge',
      resource_id: challenge.id,
      outcome: isManufactured ? 'denied' : 'allowed',
      details: `NEGATIVE Rebellious Challenger evaluated "${challenge.target_title}" (status=${challenge.manufactured_risk_check}, recoin=${recoinAwarded}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'NEGATIVE challenge was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, challenge };
  }

  // ---------------------------------------------------------------------------
  // Universal RECOIN Economy, LOVE Contributions, ULVEES & Value Registry
  // ---------------------------------------------------------------------------
  public getEconomyOverview(actor: EcosystemUser): {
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
  } {
    const recoin_state = this.getRecoinState(actor);
    const policy = recoin_state.policy;
    if (!this.hasRecoinAccess(actor)) {
      const intelligence: EconomicIntelligenceSnapshot = {
        total_circulating: 0,
        generosity_issued: 0,
        treasury_reserve: 0,
        login_coins_issued: 0,
        positive_earnings: 0,
        negative_earnings: 0,
        balance_earnings: 0,
        love_earnings: 0,
        launch_day_unit_reference: policy.launch_day_project_valuation_units ?? 10000000,
        billing_status: policy.billing_enabled
          ? 'Commercial Billing Active'
          : `${policy.generosity_years_total ?? 15}-Year Generosity Programme Active (Billing Disabled)`,
        sustainability_index: 0,
        fraud_flags_count: 0,
        recommendations: [],
      };
      return {
        recoin_state,
        wallets: [],
        love_contributions: [],
        value_registry: [],
        ulvees_exchanges: [],
        intelligence,
      };
    }
    this.ensureWallet(
      `wallet-user-${actor.id}`,
      'user',
      actor.id,
      `${actor.display_name} (${actor.role})`,
      policy.generosity_allocation_per_user ?? 100000
    );
    const wallets = this.state.recoin_wallets || [];
    // Non-Owners receive only their own canonical user wallet. System treasury,
    // reserve, intelligence, and descendant wallets remain Owner-governed records.
    const visibleWallets =
      actor.role === 'owner'
        ? wallets
        : wallets.filter((wallet) => wallet.owner_type === 'user' && wallet.owner_id === actor.id);

    const ledgerForIntelligence = actor.role === 'owner' ? this.state.recoin_ledger || [] : recoin_state.ledger;
    // Global totals are aggregate-only transparency metrics; individual system wallet
    // records remain excluded from the non-Owner wallets array returned below.
    const walletsForIntelligence = wallets;
    const sumCat = (cat: RecoinIssuanceCategory) =>
      ledgerForIntelligence
        .filter((e) => e.status === 'awarded' && e.issuance_category === cat)
        .reduce((acc, e) => acc + e.amount, 0);

    const generosityIssued = walletsForIntelligence
      .filter((w) => w.owner_type === 'user')
      .reduce((acc, w) => acc + w.generosity_balance, 0);
    const totalCirculating = walletsForIntelligence
      .filter((w) => w.owner_type === 'user' || w.owner_type === 'descendant' || w.owner_type === 'intelligence')
      .reduce((acc, w) => acc + w.balance, 0);
    const treasuryReserve = walletsForIntelligence
      .filter((w) => w.owner_type === 'treasury' || w.owner_type === 'reserve')
      .reduce((acc, w) => acc + w.balance, 0);
    const fraudFlags = ledgerForIntelligence.filter((e) => e.status === 'blocked_anti_gaming').length;

    const intelligence: EconomicIntelligenceSnapshot = {
      total_circulating: totalCirculating,
      generosity_issued: generosityIssued,
      treasury_reserve: treasuryReserve,
      login_coins_issued: sumCat('login_reward'),
      positive_earnings: sumCat('positive_intelligence'),
      negative_earnings: sumCat('negative_intelligence'),
      balance_earnings: sumCat('balance_intelligence'),
      love_earnings: sumCat('love_contribution'),
      launch_day_unit_reference: policy.launch_day_project_valuation_units ?? 10000000,
      billing_status: policy.billing_enabled
        ? 'Commercial Billing Active'
        : `${policy.generosity_years_total ?? 15}-Year Generosity Programme Active (Billing Disabled)`,
      sustainability_index: Math.max(70, Math.min(99, 96 - fraudFlags * 2)),
      fraud_flags_count: fraudFlags,
      recommendations: [
        'Keep 15-Year Generosity allocations separated from earned activity RECOIN.',
        'Maintain anti-manufacturing & login cooldown guards across all issuance paths.',
        'Require Owner sign-off and legal review before any external market valuation claim.',
      ],
    };

    const visibleLoveContributions =
      actor.role === 'owner'
        ? (this.state.love_contributions || []).slice(0, 60)
        : (this.state.love_contributions || [])
            .filter((record) => record.contributor_id === actor.id)
            .slice(0, 60);
    const ownContributionIds = new Set(visibleLoveContributions.map((record) => record.id));
    const visibleValueRegistry =
      actor.role === 'owner'
        ? (this.state.value_registry || []).slice(0, 60)
        : (this.state.value_registry || [])
            .filter((item) => item.attribution === actor.email)
            .slice(0, 60);
    const visibleUlveesExchanges =
      actor.role === 'owner'
        ? (this.state.ulvees_exchanges || []).slice(0, 60)
        : (this.state.ulvees_exchanges || [])
            .filter(
              (record) =>
                ownContributionIds.has(record.source_id) ||
                record.to_wallet_id === `wallet-user-${actor.id}`
            )
            .slice(0, 60);

    return {
      recoin_state,
      wallets: visibleWallets,
      love_contributions: visibleLoveContributions,
      value_registry: visibleValueRegistry,
      ulvees_exchanges: visibleUlveesExchanges,
      intelligence,
    };
  }

  public submitLoveContribution(
    input: { love_category: LoveCategory; title: string; description: string },
    actor: EcosystemUser
  ): {
    ok: boolean;
    contribution?: LoveContributionRecord;
    value_item?: UniversalValueRegistryItem;
    ulvees_record?: UlveesExchangeRecord;
    error?: string;
    persistenceFailed?: boolean;
  } {
    if (!this.hasRecoinAccess(actor)) {
      return { ok: false, error: 'RECOIN access requires explicit Owner-granted permission.' };
    }
    const title = input.title.trim();
    const description = input.description.trim();
    if (title.length < 4 || description.length < 12) {
      return {
        ok: false,
        error: 'Provide a meaningful LOVE contribution title (min 4 chars) and description (min 12 chars).',
      };
    }

    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const contribId = crypto.randomUUID();
    const valId = crypto.randomUUID();
    const ulveesId = crypto.randomUUID();
    const policy = this.getRecoinState().policy;
    const baseReward = policy.love_contribution_base_reward ?? 18;

    const valueScore = Math.min(100, 65 + Math.round(description.length / 10));
    const recoinOut = this.awardVerifiedRecoin({
      recipient: actor,
      amount: baseReward,
      reason: `LOVE ${input.love_category} valued via ULVEES: ${title}`,
      verified_source_type: 'love_contribution',
      verified_source_id: contribId,
      dedupeKey: `love:${actor.id}:${title.toLowerCase()}`,
      issuance_category: 'love_contribution',
    }, { skipPersist: true });

    const valueItem: UniversalValueRegistryItem = {
      id: valId,
      title: `LOVE (${input.love_category}): ${title}`,
      asset_kind: 'love_input',
      ucre_id: null,
      valuation_units: recoinOut.awardedAmount * 10 || baseReward * 5,
      valuation_method: 'ULVEES Verified Contribution Heuristic',
      evidence: [description.slice(0, 140)],
      attribution: actor.email,
      provenance_hash: crypto
        .createHash('sha256')
        .update(`${valId}:${title}:${actor.email}`)
        .digest('hex')
        .slice(0, 16),
      owner_approved: actor.role === 'owner' || recoinOut.awardedAmount > 0,
      external_market_claim: false,
      legal_review_status: 'internal_unit_only',
      created_at: now,
    };

    const userWallet = this.ensureWallet(
      `wallet-user-${actor.id}`,
      'user',
      actor.id,
      `${actor.display_name} (${actor.role})`,
      policy.generosity_allocation_per_user ?? 100000
    );

    const ulveesRecord: UlveesExchangeRecord = {
      id: ulveesId,
      source_type: `love_${input.love_category}`,
      source_id: contribId,
      love_input_id: contribId,
      value_registry_id: valId,
      from_wallet_id: 'wallet-treasury',
      to_wallet_id: userWallet.id,
      recoin_amount: recoinOut.awardedAmount,
      multiplier_note: `LOVE(${input.love_category}) · score=${valueScore}/100`,
      status: recoinOut.awardedAmount > 0 ? 'settled' : 'blocked_policy',
      created_at: now,
    };

    const contribution: LoveContributionRecord = {
      id: contribId,
      contributor_id: actor.id,
      contributor_email: actor.email,
      love_category: input.love_category,
      title,
      description,
      verified_value_score: valueScore,
      recoin_awarded: recoinOut.awardedAmount,
      ulvees_record_id: ulveesId,
      status: recoinOut.entry?.status === 'blocked_anti_gaming' ? 'rejected_spam' : 'verified',
      created_at: now,
    };

    if (!Array.isArray(this.state.value_registry)) this.state.value_registry = [];
    if (!Array.isArray(this.state.ulvees_exchanges)) this.state.ulvees_exchanges = [];
    if (!Array.isArray(this.state.love_contributions)) this.state.love_contributions = [];

    this.state.value_registry.unshift(valueItem);
    this.state.ulvees_exchanges.unshift(ulveesRecord);
    this.state.love_contributions.unshift(contribution);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'ULVEES_LOVE_VALUATION',
      severity: 'info',
      resource_type: 'ulvees',
      resource_id: ulveesId,
      outcome: recoinOut.awardedAmount > 0 ? 'allowed' : 'recorded',
      details: `ULVEES processed LOVE (${input.love_category}) "${title}" -> +${recoinOut.awardedAmount} RECOIN.`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'LOVE contribution was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, contribution, value_item: valueItem, ulvees_record: ulveesRecord };
  }

  public registerValueAsset(
    input: {
      title: string;
      asset_kind: UniversalValueRegistryItem['asset_kind'];
      valuation_units: number;
      valuation_method: string;
      evidence: string[];
      ucre_id?: string | null;
    },
    actor: EcosystemUser
  ): UniversalValueRegistryItem {
    if (!this.hasRecoinAccess(actor)) {
      throw new Error('RECOIN access requires explicit Owner-granted permission.');
    }
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const item: UniversalValueRegistryItem = {
      id,
      title: input.title.trim(),
      asset_kind: input.asset_kind || 'creation',
      ucre_id: input.ucre_id || null,
      valuation_units: Math.max(0, Number(input.valuation_units) || 0),
      valuation_method: input.valuation_method.trim() || 'Internal Ecosystem Unit Valuation',
      evidence: input.evidence.filter(Boolean),
      attribution: actor.email,
      provenance_hash: crypto
        .createHash('sha256')
        .update(`${id}:${input.title}:${actor.email}`)
        .digest('hex')
        .slice(0, 16),
      owner_approved: actor.role === 'owner',
      external_market_claim: false,
      legal_review_status: 'pending_legal_review',
      created_at: now,
    };
    if (!Array.isArray(this.state.value_registry)) this.state.value_registry = [];
    this.state.value_registry.unshift(item);
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      throw Object.assign(
        new Error(this.lastPersistError || 'Value asset was not committed to durable storage.'),
        { persistenceFailed: true }
      );
    }
    return item;
  }

  public transferRecoin(
    input: { to_wallet_id: string; amount: number; note: string },
    actor: EcosystemUser
  ): { ok: boolean; error?: string; persistenceFailed?: boolean } {
    if (!this.hasRecoinAccess(actor)) {
      return { ok: false, error: 'RECOIN access requires explicit Owner-granted permission.' };
    }
    const amount = Math.round(Number(input.amount) || 0);
    if (amount <= 0) return { ok: false, error: 'Transfer amount must be positive.' };

    // Wallet creation and transfer are one transaction: even validation rejection
    // must not leave an implicit wallet initialization behind.
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    const rejectTransfer = (error: string): { ok: false; error: string } => {
      this.state = previousState;
      return { ok: false, error };
    };
    const fromWallet = this.ensureWallet(
      `wallet-user-${actor.id}`,
      'user',
      actor.id,
      `${actor.display_name} (${actor.role})`,
      this.getRecoinState().policy.generosity_allocation_per_user ?? 100000
    );
    const toWallet = (this.state.recoin_wallets || []).find((w) => w.id === input.to_wallet_id);
    if (!toWallet) return rejectTransfer('Destination wallet not found.');
    if (toWallet.id === fromWallet.id) return rejectTransfer('Source and destination wallets cannot be the same.');
    if (toWallet.owner_type === 'user') {
      return rejectTransfer('Peer-to-peer RECOIN transfers are paused until Verified Loved Ones relationship verification, recipient consent, and Owner authorization are recorded.');
    }
    if (toWallet.owner_type === 'treasury') {
      if (toWallet.id !== 'wallet-treasury') {
        return rejectTransfer('Only the canonical ecosystem Treasury wallet accepts non-Owner transfers.');
      }
    } else if (actor.role !== 'owner') {
      return rejectTransfer('Only the Owner may transfer RECOIN into reserve, intelligence, or descendant wallets.');
    }
    if (fromWallet.frozen || toWallet.frozen) return rejectTransfer('Wallet is frozen by Owner governance.');

    // Earned RECOIN is transferable; 15-Year Generosity balance remains ring-fenced for ecosystem participation
    if (fromWallet.earned_balance < amount) {
      return rejectTransfer(
        `Insufficient transferable earned RECOIN (earned=${fromWallet.earned_balance}, generosity=${fromWallet.generosity_balance} non-transferable).`
      );
    }

    const now = new Date().toISOString();
    fromWallet.earned_balance -= amount;
    fromWallet.balance -= amount;
    fromWallet.updated_at = now;
    toWallet.earned_balance += amount;
    toWallet.balance += amount;
    toWallet.updated_at = now;

    if (!Array.isArray(this.state.recoin_ledger)) this.state.recoin_ledger = [];
    this.state.recoin_ledger.unshift({
      id: crypto.randomUUID(),
      wallet_id: toWallet.id,
      event_id: `xfer:${crypto.randomUUID()}`,
      issuance_category: 'transfer',
      recipient_id: toWallet.owner_id,
      recipient_email: toWallet.owner_label,
      amount,
      reason: `Earned RECOIN transfer from ${actor.email}: ${input.note.trim() || 'Ecosystem collaboration'}`,
      verified_source_type: 'wallet_transfer',
      verified_source_id: fromWallet.id,
      status: 'awarded',
      created_at: now,
    });
    const transferAudit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'RECOIN_WALLET_TRANSFER',
      severity: 'info',
      resource_type: 'recoin',
      resource_id: toWallet.id,
      outcome: 'allowed',
      details: `Transferred ${amount} earned RECOIN from ${fromWallet.id} to ${toWallet.id}.`,
    });
    if (!this.persistToDisk()) {
      const failureAudit = this.state.audit_logs.find((entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED');
      this.state = previousState;
      if (failureAudit && !this.state.audit_logs.some((entry) => entry.id === failureAudit.id)) {
        this.state.audit_logs.unshift(failureAudit);
        this.enforceAuditRetentionWithArchival(this.state);
      }
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'RECOIN transfer was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(transferAudit);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Atomic Earth, Universal Scale Layer, Machine Generation & Digital Twins
  // ---------------------------------------------------------------------------
  public hasAtomicEarthAccess(user: EcosystemUser): boolean {
    if (user.role === 'owner') return true;
    if (user.role === 'restricted' || user.role === 'suspended') return false;
    return user.permissions.can_access_atomic_earth === true;
  }

  public getAtomicEarthOverview(actor?: EcosystemUser) {
    const now = new Date().toISOString();
    const seed = createDefaultAtomicSeed(now, this.state.owner_email);
    if (!Array.isArray(this.state.atomic_projects) || this.state.atomic_projects.length === 0) {
      this.state.atomic_projects = seed.projects;
    }
    if (!Array.isArray(this.state.digital_twins) || this.state.digital_twins.length === 0) {
      this.state.digital_twins = seed.twins;
    }
    const denied = actor ? !this.hasAtomicEarthAccess(actor) : false;
    const isOwner = !actor || actor.role === 'owner';
    const visibleProjects = denied
      ? []
      : isOwner
        ? this.state.atomic_projects
        : this.state.atomic_projects.filter((project) => project.created_by === actor!.email);
    const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));
    return {
      projects: visibleProjects,
      digital_twins: denied
        ? []
        : isOwner
          ? this.state.digital_twins
          : this.state.digital_twins.filter((twin) => visibleProjectIds.has(twin.project_id)),
      reinvestments: denied
        ? []
        : isOwner
          ? this.state.reinvestments || []
          : (this.state.reinvestments || []).filter((record) => record.created_by === actor!.email),
      capability_notice:
        'Virtual Atomic Earth & Digital Twin telemetry are strictly simulated until Owner connects and authorizes verified physical lab/manufacturing hardware.',
    };
  }

  public createAtomicProject(
    input: {
      title: string;
      scale_level: EarthScaleLevel;
      epistemic_status: AtomicCreationProject['epistemic_status'];
      atomic_model_summary: string;
      materials_spec: string[];
      safety_constraints: string[];
      machine_name: string;
      bom_items: string[];
      manufacturing_plan: string;
      cnc_or_instruction_program: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; project: AtomicCreationProject; twin: DigitalTwinRecord; ucre: UcreCreationDna; error?: string; persistenceFailed?: boolean } {
    if (!this.hasAtomicEarthAccess(actor)) {
      throw new Error('ATOMIC-EARTH access requires explicit Owner-granted permission.');
    }
    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    const projId = crypto.randomUUID();
    const twinId = crypto.randomUUID();

    // Always create linked UCRE DNA first (non-owners & AI start strictly at 'designed')
    const ucre = this.createUcreRecord(
      {
        creation_title: input.title,
        creation_type: 'atomic_machine_creation',
        domain_classification: 'hybrid',
        purpose: input.atomic_model_summary,
        structure: `${input.scale_level} scale · ${input.machine_name}`,
        components: input.materials_spec,
        relationships: [`scale:${input.scale_level}`, `twin:${twinId}`],
        dependencies: input.bom_items,
        inputs: input.materials_spec,
        outputs: [input.machine_name, 'Digital Twin Simulation'],
        lifecycle_stage: 'designed',
        physical_validation_required: true,
      },
      actor,
      { skipPersist: true }
    );

    const project: AtomicCreationProject = {
      id: projId,
      title: input.title.trim(),
      scale_level: input.scale_level,
      epistemic_status: input.epistemic_status,
      lifecycle_stage: 'designed',
      physical_capability_status: 'simulation_only_no_physical_hardware',
      ucre_id: ucre.id,
      atomic_model_summary: input.atomic_model_summary.trim(),
      materials_spec: input.materials_spec.filter(Boolean),
      safety_constraints:
        input.safety_constraints.filter(Boolean).length > 0
          ? input.safety_constraints.filter(Boolean)
          : ['Simulation-only; physical manufacturing hardware not connected'],
      machine_design: {
        machine_name: input.machine_name.trim() || `${input.title.trim()} Fabrication Rig (Sim)`,
        cad_spec_ref: `CAD://recursive-earth/${input.scale_level}/${projId.slice(0, 8)}.step.sim`,
        bom_items: input.bom_items.filter(Boolean),
        manufacturing_plan:
          input.manufacturing_plan.trim() || 'Simulated multi-stage fabrication & QA inspection plan.',
        cnc_or_instruction_program:
          input.cnc_or_instruction_program.trim() || 'G21 G90 ; Simulated fabrication path\nG00 X0 Y0 Z5',
      },
      positive_notes: 'Constructive design created; ready for simulated validation.',
      negative_hazards: [
        'Unverified physical material tolerances (awaiting physical lab hardware)',
        'Requires thermal/stress simulation before Owner validation',
      ],
      balance_verdict: 'Pending simulation & Owner validation prior to production stage.',
      digital_twin_id: twinId,
      owner_validated: false,
      created_by: actor.email,
      created_at: now,
      updated_at: now,
    };

    const twin: DigitalTwinRecord = {
      id: twinId,
      project_id: projId,
      twin_name: `${input.title.trim()} Digital Twin`,
      data_source: 'simulated_telemetry',
      physical_hardware_connected: false,
      specifications: {
        scale: input.scale_level,
        epistemic_status: input.epistemic_status,
        hardware_link: 'NONE (Simulated Telemetry Only)',
      },
      operating_state: 'idle_sim',
      telemetry_metrics: {
        temperature_k: 295.0,
        stability_pct: 91.5,
        wear_index: 0.02,
      },
      maintenance_history: [`Twin initialized at ${now} (simulated)`],
      test_results: ['Awaiting simulation pass'],
      version: '1.0.0',
      provenance_hash: ucre.provenance_hash,
      updated_at: now,
    };

    if (!Array.isArray(this.state.atomic_projects)) this.state.atomic_projects = [];
    if (!Array.isArray(this.state.digital_twins)) this.state.digital_twins = [];
    this.state.atomic_projects.unshift(project);
    this.state.digital_twins.unshift(twin);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'ATOMIC_PROJECT_CREATED',
      severity: 'info',
      resource_type: 'atomic_earth',
      resource_id: projId,
      outcome: 'allowed',
      details: `Created Atomic Earth project "${project.title}" (scale=${project.scale_level}, stage=designed, physical_hardware=false).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, project, twin, ucre, persistenceFailed: true, error: this.lastPersistError || 'Atomic Earth project was not committed to durable storage.' };
    }
    const ucreAudit = this.state.audit_logs.find((entry) => entry.event_type === 'UCRE_DNA_REGISTERED' && entry.resource_id === ucre.id);
    if (ucreAudit) void syncAuditLogToSupabase(ucreAudit);
    void syncAuditLogToSupabase(audit);
    return { ok: true, project, twin, ucre };
  }

  public advanceAtomicLifecycle(
    projectId: string,
    nextStage: CreationLifecycleStage,
    actor: EcosystemUser
  ): { ok: boolean; project?: AtomicCreationProject; twin?: DigitalTwinRecord; error?: string; persistenceFailed?: boolean } {
    const order: CreationLifecycleStage[] = [
      'concept',
      'designed',
      'simulated',
      'tested',
      'validated',
      'production',
    ];
    const project = (this.state.atomic_projects || []).find((p) => p.id === projectId);
    if (!project) return { ok: false, error: 'Atomic Earth project not found.' };
    if (!this.hasAtomicEarthAccess(actor)) {
      return { ok: false, error: 'ATOMIC-EARTH access requires explicit Owner-granted permission.' };
    }
    if (actor.role !== 'owner' && project.created_by !== actor.email) {
      return { ok: false, error: 'Only the project creator or Original Owner may advance this Atomic Earth project.' };
    }

    const curIdx = order.indexOf(project.lifecycle_stage);
    const nextIdx = order.indexOf(nextStage);
    if (nextIdx === -1 || nextIdx > curIdx + 1) {
      return {
        ok: false,
        error: `Strict lifecycle sequence enforced: cannot jump from "${project.lifecycle_stage}" directly to "${nextStage}".`,
      };
    }
    if ((nextStage === 'validated' || nextStage === 'production') && actor.role !== 'owner') {
      return {
        ok: false,
        error: 'Only Verified Original Owner may validate or promote creations to production.',
      };
    }

    const previousState = structuredClone(this.state);
    const now = new Date().toISOString();
    project.lifecycle_stage = nextStage;
    if (nextStage === 'validated' || nextStage === 'production') {
      project.owner_validated = true;
      project.balance_verdict =
        nextStage === 'production'
          ? 'Owner-approved digital/simulated production readiness (physical fabrication still requires attached lab hardware).'
          : 'Owner validated simulation & hazard checks.';
    }
    project.updated_at = now;

    const ucre = (this.state.ucre_records || []).find((u) => u.id === project.ucre_id);
    if (ucre) {
      ucre.lifecycle_stage = nextStage;
      ucre.testing_status =
        nextStage === 'simulated'
          ? 'simulated_only'
          : nextStage === 'tested'
            ? 'tested'
            : nextStage === 'validated' || nextStage === 'production'
              ? 'validated'
              : 'untested';
      ucre.updated_at = now;
    }

    const twin = (this.state.digital_twins || []).find((t) => t.id === project.digital_twin_id);
    if (twin) {
      twin.operating_state = nextStage === 'simulated' || nextStage === 'tested' ? 'running_sim' : 'idle_sim';
      twin.telemetry_metrics = {
        temperature_k: 299.2,
        stability_pct: Math.min(99.5, twin.telemetry_metrics.stability_pct + 1.2),
        wear_index: Number((twin.telemetry_metrics.wear_index + 0.01).toFixed(3)),
      };
      twin.test_results.unshift(`Stage "${nextStage}" verified at ${now} (simulated telemetry)`);
      twin.updated_at = now;
    }

    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'ATOMIC_LIFECYCLE_ADVANCED',
      severity: nextStage === 'production' ? 'critical' : 'info',
      resource_type: 'atomic_earth',
      resource_id: project.id,
      outcome: 'allowed',
      details: `Advanced Atomic Earth project "${project.title}" to lifecycle stage "${nextStage}".`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Atomic lifecycle change was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, project, twin };
  }

  public recordReinvestment(
    input: {
      source_creation: string;
      income_units: number;
      reinvestment_target: string;
      allocation_pct: number;
      notes: string;
    },
    actor: EcosystemUser
  ): { ok: boolean; record?: ReinvestmentRecord; error?: string; persistenceFailed?: boolean } {
    if (!this.hasAtomicEarthAccess(actor)) {
      return { ok: false, error: 'ATOMIC-EARTH access requires explicit Owner-granted permission.' };
    }
    if (actor.role !== 'owner') {
      const ownProject = (this.state.atomic_projects || []).some(
        (project) =>
          project.created_by === actor.email &&
          (project.id === input.source_creation || project.title === input.source_creation.trim())
      );
      if (!ownProject) {
        return { ok: false, error: 'Reinvestment source must be a project created by your account.' };
      }
    }
    const units = Math.max(0, Number(input.income_units) || 0);
    const pct = Math.max(1, Math.min(100, Number(input.allocation_pct) || 50));
    if (!input.source_creation.trim() || !input.reinvestment_target.trim()) {
      return { ok: false, error: 'source_creation and reinvestment_target are required.' };
    }
    const previousState = structuredClone(this.state);
    const rec: ReinvestmentRecord = {
      id: crypto.randomUUID(),
      source_creation: input.source_creation.trim(),
      created_by: actor.email,
      income_units: units,
      reinvestment_target: input.reinvestment_target.trim(),
      allocation_pct: pct,
      owner_approved: actor.role === 'owner',
      approved_by: actor.role === 'owner' ? actor.email : null,
      notes: input.notes.trim() || 'Ecosystem reinvestment allocation',
      created_at: new Date().toISOString(),
    };
    if (!Array.isArray(this.state.reinvestments)) this.state.reinvestments = [];
    this.state.reinvestments.unshift(rec);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: actor.id,
      actor_email: actor.email,
      event_type: 'REINVESTMENT_RECORDED',
      severity: 'info',
      resource_type: 'reinvestment',
      resource_id: rec.id,
      outcome: 'allowed',
      details: `Recorded reinvestment (${units} units, ${pct}% -> ${rec.reinvestment_target}, owner_approved=${rec.owner_approved}).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return { ok: false, persistenceFailed: true, error: this.lastPersistError || 'Reinvestment record was not committed to durable storage.' };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, record: rec };
  }

  // ---------------------------------------------------------------------------
  // Owner Strong Identity / WebAuthn Face-ID Metadata (Device Enclave Only)
  // ---------------------------------------------------------------------------
  public listOwnerPasskeys(): WebAuthnCredentialMeta[] {
    return this.state.owner_passkeys || [];
  }

  public registerOwnerPasskeyMeta(
    input: { label: string; rp_id: string },
    owner: EcosystemUser
  ): { ok: boolean; passkey?: WebAuthnCredentialMeta; error?: string; persistenceFailed?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may register Owner passkey metadata.' };
    }
    const previousState = structuredClone(this.state);
    const passkey: WebAuthnCredentialMeta = {
      id: crypto.randomUUID(),
      label: input.label.trim() || 'Owner Face-ID / Hardware Passkey',
      rp_id: input.rp_id.trim() || 'recursive.earth',
      created_at: new Date().toISOString(),
      last_verified_at: null,
      biometric_storage: 'device_enclave_only_never_server',
    };
    if (!Array.isArray(this.state.owner_passkeys)) this.state.owner_passkeys = [];
    this.state.owner_passkeys.unshift(passkey);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OWNER_PASSKEY_META_REGISTERED',
      severity: 'warning',
      resource_type: 'owner_identity',
      resource_id: passkey.id,
      outcome: 'allowed',
      details: `Registered WebAuthn device-enclave passkey metadata "${passkey.label}" (zero raw biometric stored).`,
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        persistenceFailed: true,
        error: this.lastPersistError || 'Owner passkey metadata was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true, passkey };
  }

  public removeOwnerPasskeyMeta(
    id: string,
    owner: EcosystemUser
  ): { ok: boolean; error?: string; notFound?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only the Verified Original Owner may remove Owner passkey metadata.' };
    }
    const currentPasskeys = this.state.owner_passkeys || [];
    if (!currentPasskeys.length || !currentPasskeys.some((passkey) => passkey.id === id)) {
      return { ok: false, notFound: true, error: 'Owner passkey metadata not found.' };
    }
    const previousState = structuredClone(this.state);
    this.state.owner_passkeys = currentPasskeys.filter((passkey) => passkey.id !== id);
    const audit = this.pushAuditNoPersist(this.state, {
      actor_id: owner.id,
      actor_email: owner.email,
      event_type: 'OWNER_PASSKEY_META_REMOVED',
      severity: 'warning',
      resource_type: 'owner_identity',
      resource_id: id,
      outcome: 'allowed',
      details: 'Owner removed registered passkey metadata; device-enclave credential lifecycle remains external.',
    });
    if (!this.persistToDisk()) {
      this.restoreStateAfterFailedPersistence(previousState);
      return {
        ok: false,
        error: this.lastPersistError || 'Owner passkey metadata removal was not committed to durable storage.',
      };
    }
    void syncAuditLogToSupabase(audit);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // Stage 1A: Local Crash-Safety, Pre-Operation Backups & Restorability Verification
  // ---------------------------------------------------------------------------
  /**
   * Construct the inert Owner proof ledger over the exact retained store descriptor
   * and the same coordinator instance used for primary/.last-good persistence.
   * No secondary directory, pathname fallback, or new coordinator is permitted.
   */
  public getNativeOwnerProofLedger(signer: OwnerProofSigner): NativeOwnerProofLedger {
    if (this.lifecycleClosed || !this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('native_owner_proof_storage_unavailable');
    }
    return new NativeOwnerProofLedger(
      this.nativeStoreDirectory,
      signer,
      Date.now,
      this.nativeStoreTransactions,
    );
  }

  /**
   * Construct the v3 Owner-proof key registry and durable target-set ledger
   * over the exact retained store descriptor and the same coordinator used by
   * primary/.last-good persistence. No pathname fallback or second coordinator
   * is permitted. The caller must supply a separately configured secret-backed
   * signer; this factory never provisions or registers a key.
   */
  public getNativeOwnerProofTargetSetV3(signer: OwnerProofSigner): {
    keyRegistry: NativeOwnerProofKeyRegistry;
    ledger: NativeOwnerProofTargetSetV3Ledger;
  } {
    if (this.lifecycleClosed || !this.nativeStoreDirectory || !this.nativeStoreTransactions) {
      throw new Error('native_owner_proof_storage_unavailable');
    }
    const keyRegistry = new NativeOwnerProofKeyRegistry(
      this.nativeStoreDirectory,
      this.nativeStoreTransactions,
    );
    const ledger = new NativeOwnerProofTargetSetV3Ledger(
      this.nativeStoreDirectory,
      this.nativeStoreTransactions,
      signer,
      keyRegistry,
    );
    return { keyRegistry, ledger };
  }

  public getBackupStatusSnapshot(): BackupSystemStatus {
    const readSnapshot = (): BackupSystemStatus => {
      // In native mode, read both canonical state files through the retained
      // descriptor capability. The enclosing shared snapshot fence prevents
      // primary, backup, quarantine and audit writers from mixing generations.
      const nativePrimary = this.nativeStoreTransactions
        ? this.readNativeStoreFile(path.basename(this.dataFile))
        : null;
      const nativeLastGood = this.nativeStoreTransactions
        ? this.readNativeStoreFile(path.basename(this.lastGoodFile))
        : null;
      const dataFileExists = nativePrimary ? nativePrimary.existed : fs.existsSync(this.dataFile);
      const lastGoodExists = nativeLastGood ? nativeLastGood.existed : fs.existsSync(this.lastGoodFile);
      let dataFileBytes = nativePrimary?.bytes?.length ?? 0;
      let lastGoodBytes = nativeLastGood?.bytes?.length ?? 0;
      if (!nativePrimary || !nativeLastGood) {
        try {
          if (!nativePrimary && dataFileExists) dataFileBytes = fs.statSync(this.dataFile).size;
          if (!nativeLastGood && lastGoodExists) lastGoodBytes = fs.statSync(this.lastGoodFile).size;
        } catch {
          // Preserve the prior status contract: stat failures do not fail the status read.
        }
      }
      return {
        data_file_exists: dataFileExists,
        data_file_bytes: dataFileBytes,
        last_good_exists: lastGoodExists,
        last_good_bytes: lastGoodBytes,
        last_persist_at: this.lastPersistAt,
        last_persist_error: this.lastPersistError,
        persistence_blocked_on_corruption: this.persistenceBlockedOnCorruption,
        last_recovery_event: this.lastRecoveryEvent,
        backups: listBackupManifests(this.localBackupDir, this.nativeBackupDirectory ?? undefined, this.nativeBackupTransactions ?? undefined),
        quarantined_files: listQuarantinedFiles(this.quarantineDir, this.nativeQuarantineDirectory ?? undefined, this.nativeStoreTransactions ?? undefined),
        last_encrypted_export_at: this.lastEncryptedExportAt,
        last_encrypted_restore_at: this.lastEncryptedRestoreAt,
        active_staged_imports_count: this.stagedEncryptedImports.size,
        audit_archive_status: this.getAuditArchiveStatus(),
        sync_conflicts_unresolved_count: (this.state.sync_conflicts || []).filter((c) => !c.resolved).length,
      };
    };
    return this.nativeStoreTransactions
      ? this.runWithConsistentReadSnapshot(readSnapshot)
      : readSnapshot();
  }

  public createManualBackup(
    owner: EcosystemUser,
    note?: string
  ): { ok: boolean; backup?: BackupManifest; error?: string; audit_persisted?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may create manual backups.' };
    }
    try {
      const backup = createBackupBundle({
        state: this.state,
        trigger: 'manual_owner',
        actorEmail: owner.email,
        backupDir: this.localBackupDir,
        nativeDirectory: this.nativeBackupDirectory ?? undefined,
        nativeTransactions: this.nativeBackupTransactions ?? undefined,
        reason: 'Manual Owner-initiated verified local backup.',
        note: typeof note === 'string' ? note : null,
      });
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_CREATED',
        severity: 'info',
        resource_type: 'backup',
        resource_id: backup.id,
        outcome: 'allowed',
        details: `Owner created manual backup ${backup.id} (${backup.compressed_bytes}B gzip, ${backup.counts.descendants} descendants, ${backup.counts.version_history_total} versions).`,
      });
      return { ok: true, backup, audit_persisted: audit.persisted };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Manual backup creation failed.';
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_CREATE_FAILED',
        severity: 'critical',
        resource_type: 'backup',
        resource_id: null,
        outcome: 'denied',
        details: `Manual backup creation failed: ${msg}`,
      });
      return { ok: false, error: msg, audit_persisted: audit.persisted };
    }
  }

  public verifyBackupById(
    backupId: string,
    owner: EcosystemUser
  ): { ok: boolean; report?: BackupVerificationReport; error?: string; audit_persisted?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may verify backups.' };
    }
    const report = verifyBackupRestorability(backupId, this.localBackupDir, this.nativeBackupDirectory ?? undefined, this.nativeBackupTransactions ?? undefined);
    let auditPersisted = false;
    if (report.valid_and_recoverable) {
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_VERIFIED',
        severity: 'info',
        resource_type: 'backup',
        resource_id: backupId,
        outcome: 'allowed',
        details: `Verified backup ${backupId} restorability (SHA-256, gzip, isolated tmpdir round-trip, and structure invariants passed).`,
      });
      auditPersisted = audit.persisted;
    } else {
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_VERIFICATION_FAILED',
        severity: 'critical',
        resource_type: 'backup',
        resource_id: backupId,
        outcome: 'denied',
        details: `Backup verification failed for ${backupId}: ${report.errors.join(' | ') || 'unknown failure'}`,
      });
      auditPersisted = audit.persisted;
    }
    return {
      ok: report.valid_and_recoverable,
      report,
      error: report.valid_and_recoverable ? undefined : report.errors.join(' | '),
      audit_persisted: auditPersisted,
    };
  }

  // ---------------------------------------------------------------------------
  // Stage 1A-2: Encrypted Off-Host Backup Export & Safe Staged Import/Restore
  // ---------------------------------------------------------------------------
  private getNativeImportStagingDirectory(): NativeReceiptDirectoryCapability {
    if (!this.nativeStoreDirectory || !this.nativeImportStagingDirectory) {
      throw new Error('Native descriptor-relative import staging capability is unavailable; pathname fallback is prohibited.');
    }
    this.nativeImportStagingDirectory.assertPrivate();
    return this.nativeImportStagingDirectory;
  }

  private recoverNativeImportStagesAtStartup(): void {
    const root = this.getNativeImportStagingDirectory();
    const recovered = recoverNativeEncryptedImportStages<RecursiveEarthState>({
      root,
      validateState: isValidLoadedState,
    });
    for (const item of recovered.recovered) {
      const preview: StagedImportPreview = {
        stage_id: item.stageId,
        backup_id: item.backupId,
        created_at: item.createdAt,
        schema_version: item.schemaVersion,
        staged_at: item.verification.verified_at,
        expires_at: new Date(item.expiresAtMs).toISOString(),
        encrypted_bytes: item.encryptedBytes,
        payload_sha256: item.payloadSha256,
        verification: item.verification,
        diff: buildBackupImportDiff(this.state, item.state),
        required_confirmation_phrase: 'CONFIRM RESTORE LIVE STATE',
      };
      this.stagedEncryptedImports.set(item.stageId, {
        stageId: item.stageId,
        backupId: item.backupId,
        stagedDir: path.join(this.importStagingDir, item.stageName),
        stagedFilePath: path.join(this.importStagingDir, item.stageName, 'decrypted-state.json'),
        stageName: item.stageName,
        stageEntry: item.stageEntry,
        payloadSha256: item.payloadSha256,
        expiresAtMs: item.expiresAtMs,
        preview,
        preserveForRecovery: true,
      });
    }
    // Invalid or unauthenticated stage directories remain untouched as evidence.
    // They are deliberately not converted into trusted in-memory restore sessions.
    if (recovered.errors.length > 0) {
      this.lastPersistError = `One or more staged imports require Owner recovery review: ${recovered.errors.join(' | ')}`;
    }
  }

  private removeStagedImportDirectory(
    stagedDir: string,
    stageName?: string,
    stageEntry?: NativeReceiptEntryMetadata,
  ): void {
    if (!this.nativeStoreDirectory) {
      // Non-native development/test mode only. Production native mode never falls back to recursive pathname deletion.
      fs.rmSync(stagedDir, { recursive: true, force: true });
      return;
    }
    if (!stageName || !stageEntry) throw new Error('Native staged-import cleanup requires the exact retained directory identity.');
    removeNativeEncryptedImportStage(this.getNativeImportStagingDirectory(), stageName, stageEntry);
  }

  private pruneExpiredStagedImports(): void {
    const now = Date.now();
    for (const [stageId, entry] of this.stagedEncryptedImports.entries()) {
      if (entry.expiresAtMs <= now && !entry.preserveForRecovery) {
        try {
          this.removeStagedImportDirectory(entry.stagedDir, entry.stageName, entry.stageEntry);
          this.stagedEncryptedImports.delete(stageId);
        } catch {
          // Keep the entry and its path so a later reconciliation can retry by re-enumerating descriptors.
        }
      }
    }
    while (this.stagedEncryptedImports.size > 5) {
      // Recovery-held imports are evidence for an interrupted/failed restore.
      // Never evict them to enforce the ordinary preview-session count limit.
      const oldestRetirable = Array.from(this.stagedEncryptedImports.entries()).find(
        ([, entry]) => !entry.preserveForRecovery,
      );
      if (!oldestRetirable) break;
      const [oldestKey, oldest] = oldestRetirable;
      try {
        this.removeStagedImportDirectory(oldest.stagedDir, oldest.stageName, oldest.stageEntry);
        this.stagedEncryptedImports.delete(oldestKey);
      } catch {
        break;
      }
    }
  }

  public exportEncryptedBackup(
    owner: EcosystemUser,
    passphrase: string
  ): { ok: boolean; filename?: string; bundle?: EncryptedBackupBundle; error?: string; audit_persisted?: boolean } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may export encrypted backups.' };
    }
    try {
      const bundle = createEncryptedBackupBundle({
        state: this.state,
        passphrase,
      });
      this.lastEncryptedExportAt = bundle.created_at;
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_EXPORTED',
        severity: 'info',
        resource_type: 'encrypted_backup',
        resource_id: bundle.backup_id,
        outcome: 'allowed',
        details: `Owner exported AES-256-GCM encrypted backup ${bundle.backup_id} (${bundle.encrypted_bytes}B ciphertext, ${bundle.counts.descendants} descendants, ${bundle.counts.version_history_total} versions).`,
      });
      return {
        ok: true,
        filename: `${bundle.backup_id}.rebackup.json`,
        bundle,
        audit_persisted: audit.persisted,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Encrypted backup export failed.';
      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_EXPORT_FAILED',
        severity: 'critical',
        resource_type: 'encrypted_backup',
        resource_id: null,
        outcome: 'denied',
        details: `Encrypted backup export failed: ${msg}`,
      });
      return { ok: false, error: msg, audit_persisted: audit.persisted };
    }
  }

  public previewEncryptedBackupImport(
    owner: EcosystemUser,
    bundleInput: unknown,
    passphrase: string
  ): {
    ok: boolean;
    busy?: boolean;
    preview?: StagedImportPreview;
    verification?: BackupVerificationReport;
    error?: string;
    audit_persisted?: boolean;
  } {
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may import backups.' };
    }
    if (this.importPreviewInFlight) {
      return {
        ok: false,
        busy: true,
        error: 'Another encrypted backup import verification is currently running. Please wait and retry.',
      };
    }
    this.importPreviewInFlight = true;
    try {
      this.pruneExpiredStagedImports();

      let stagingDirectoryCapability: NativeReceiptDirectoryCapability | undefined;
      if (this.nativeStoreDirectory) {
        stagingDirectoryCapability = this.getNativeImportStagingDirectory();
      }
      const stagedAt = new Date().toISOString();
      const expiresAtMs = Date.now() + 15 * 60 * 1000;
      const isolated = decryptAndVerifyEncryptedBackupInIsolation<RecursiveEarthState>({
        bundleInput,
        passphrase,
        stagingRootDir: this.importStagingDir,
        stagingDirectoryCapability,
        stageExpiresAt: new Date(expiresAtMs).toISOString(),
        validateState: isValidLoadedState,
      });

      if (
        !isolated.ok ||
        !isolated.bundle ||
        !isolated.state ||
        !isolated.stagedDir ||
        !isolated.stagedFilePath ||
        !isolated.payloadSha256
      ) {
        const msg = isolated.error || 'Encrypted backup decryption/validation failed.';
        const audit = this.recordAuditDurably({
          actor_id: owner.id,
          actor_email: owner.email,
          event_type: 'BACKUP_IMPORT_FAILED',
          severity: 'critical',
          resource_type: 'encrypted_backup',
          resource_id: isolated.verification?.backup_id || null,
          outcome: 'denied',
          details: `Encrypted backup import verification failed: ${msg}`,
        });
        return { ok: false, verification: isolated.verification, error: msg, audit_persisted: audit.persisted };
      }

      const diff = buildBackupImportDiff(this.state, isolated.state);
      const stageId = isolated.stageId || `stg_${crypto.randomUUID()}`;
      const preview: StagedImportPreview = {
        stage_id: stageId,
        backup_id: isolated.bundle.backup_id,
        created_at: isolated.bundle.created_at,
        schema_version: isolated.bundle.schema_version,
        staged_at: stagedAt,
        expires_at: new Date(expiresAtMs).toISOString(),
        encrypted_bytes: isolated.bundle.encrypted_bytes,
        payload_sha256: isolated.payloadSha256,
        verification: isolated.verification,
        diff,
        required_confirmation_phrase: 'CONFIRM RESTORE LIVE STATE',
      };

      this.stagedEncryptedImports.set(stageId, {
        stageId,
        backupId: isolated.bundle.backup_id,
        stagedDir: isolated.stagedDir,
        stagedFilePath: isolated.stagedFilePath,
        stageName: isolated.stageName,
        stageEntry: isolated.stageEntry,
        payloadSha256: isolated.payloadSha256,
        expiresAtMs,
        preview,
      });
      this.pruneExpiredStagedImports();

      const audit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_IMPORT_VERIFIED',
        severity: 'info',
        resource_type: 'encrypted_backup',
        resource_id: isolated.bundle.backup_id,
        outcome: 'allowed',
        details: `Decrypted and verified encrypted backup ${isolated.bundle.backup_id} in isolated staging (${stageId}); awaiting explicit Owner confirmation before live state changes.`,
      });

      return { ok: true, preview, audit_persisted: audit.persisted };
    } finally {
      this.importPreviewInFlight = false;
    }
  }

  public cancelStagedEncryptedImport(stageId: string, owner: EcosystemUser): boolean {
    if (owner.role !== 'owner') return false;
    const entry = this.stagedEncryptedImports.get(stageId);
    if (!entry) return false;
    try {
      this.removeStagedImportDirectory(entry.stagedDir, entry.stageName, entry.stageEntry);
      this.stagedEncryptedImports.delete(stageId);
      return true;
    } catch {
      // Preserve the staged-import record when cleanup is uncertain.
      return false;
    }
  }

  public confirmEncryptedBackupRestore(params: {
    stageId: string;
    confirmPhrase: string;
    expectedBackupId?: string;
    owner: EcosystemUser;
  }): { ok: boolean; result?: EncryptedRestoreResult; error?: string; persistenceFailed?: boolean } {
    const { stageId, confirmPhrase, expectedBackupId, owner } = params;
    if (owner.role !== 'owner') {
      return { ok: false, error: 'Only Verified Original Owner may approve backup restoration.' };
    }
    this.pruneExpiredStagedImports();
    const staged = this.stagedEncryptedImports.get(stageId);
    if (!staged) {
      const missingStageAudit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_RESTORE_FAILED',
        severity: 'critical',
        resource_type: 'encrypted_backup',
        resource_id: stageId,
        outcome: 'denied',
        details: 'Encrypted restore rejected: staged import not found or expired.',
      });
      return {
        ok: false,
        persistenceFailed: !missingStageAudit.persisted,
        error: 'Staged import session not found or expired. Re-verify the backup file.',
      };
    }
    if (expectedBackupId && expectedBackupId !== staged.backupId) {
      return { ok: false, error: 'Expected backup ID does not match staged backup.' };
    }
    if (confirmPhrase !== 'CONFIRM RESTORE LIVE STATE') {
      return {
        ok: false,
        error: 'Explicit confirmation phrase "CONFIRM RESTORE LIVE STATE" is required.',
      };
    }

    // Snapshot exact on-disk bytes before any audit or restore write. Rollback must
    // restore these bytes, not serialize an in-memory candidate or promote it to last-good.
    const previousState = JSON.parse(JSON.stringify(this.state)) as RecursiveEarthState;
    const previousBlockedFlag = this.persistenceBlockedOnCorruption;
    const previousPersistError = this.lastPersistError;
    const previousPersistAt = this.lastPersistAt;
    const previousPrimaryNative = this.nativeStoreDirectory
      ? this.readNativeStoreFile(path.basename(this.dataFile))
      : null;
    const previousLastGoodNative = this.nativeStoreDirectory
      ? this.readNativeStoreFile(path.basename(this.lastGoodFile))
      : null;
    const previousPrimaryExists = previousPrimaryNative
      ? previousPrimaryNative.existed
      : fs.existsSync(this.dataFile);
    const previousPrimaryRaw = previousPrimaryNative
      ? previousPrimaryNative.bytes?.toString('utf-8') ?? null
      : previousPrimaryExists ? fs.readFileSync(this.dataFile, 'utf-8') : null;
    const previousLastGoodExists = previousLastGoodNative
      ? previousLastGoodNative.existed
      : fs.existsSync(this.lastGoodFile);
    const previousLastGoodRaw = previousLastGoodNative
      ? previousLastGoodNative.bytes?.toString('utf-8') ?? null
      : previousLastGoodExists ? fs.readFileSync(this.lastGoodFile, 'utf-8') : null;
    const previousPrimarySha256 = previousPrimaryRaw === null ? null : sha256Hex(previousPrimaryRaw);
    const previousLastGoodSha256 = previousLastGoodRaw === null ? null : sha256Hex(previousLastGoodRaw);
    let persistenceFailure = false;
    let attemptedRestoreSha256: string | null = null;
    let restoreAuditHistory: AuditLogEntry[] = [];
    let restoreSucceeded = false;

    try {
      const approvalAudit = this.recordAuditDurably({
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_RESTORE_APPROVED',
        severity: 'critical',
        resource_type: 'encrypted_backup',
        resource_id: staged.backupId,
        outcome: 'allowed',
        details: `Owner explicitly approved live state restoration from verified encrypted backup ${staged.backupId}.`,
      });
      if (!approvalAudit.persisted) {
        persistenceFailure = true;
        return {
          ok: false,
          persistenceFailed: true,
          error: 'Aborted restoration because the Owner approval audit could not be committed to durable storage.',
        };
      }

      const preRestoreBackup = this.createPreOperationBackup(
        'pre_encrypted_import_restore',
        owner.email,
        `confirmEncryptedBackupRestore(${staged.backupId})`
      );
      if (!preRestoreBackup) {
        persistenceFailure = true;
        this.recordAuditDurably({
          actor_id: owner.id,
          actor_email: owner.email,
          event_type: 'BACKUP_RESTORE_FAILED',
          severity: 'critical',
          resource_type: 'encrypted_backup',
          resource_id: staged.backupId,
          outcome: 'denied',
          details: `Aborted restore of ${staged.backupId} because mandatory pre-restore backup could not be created.`,
        });
        return {
          ok: false,
          persistenceFailed: true,
          error: 'Aborted restoration because mandatory pre-restore local backup failed.',
        };
      }

      // Preserve the approval and mandatory pre-operation backup audit events
      // in the restore candidate without mutating the exact rollback snapshot.
      restoreAuditHistory = JSON.parse(JSON.stringify(this.state.audit_logs || [])) as AuditLogEntry[];

      let stagedBytes: Buffer;
      if (this.nativeStoreDirectory) {
        if (!staged.stageName || !staged.stageEntry) {
          throw new Error('Native staged import lacks its retained directory identity.');
        }
        stagedBytes = readNativeEncryptedImportStagePayload({
          root: this.getNativeImportStagingDirectory(),
          stageName: staged.stageName,
          expectedEntry: staged.stageEntry,
          expectedSha256: staged.payloadSha256,
        });
      } else {
        if (!fs.existsSync(staged.stagedFilePath) ||
            hashFileSha256Sync(staged.stagedFilePath) !== staged.payloadSha256) {
          throw new Error('Staged payload is missing or its SHA-256 verification failed before restoration.');
        }
        stagedBytes = fs.readFileSync(staged.stagedFilePath);
      }
      if (sha256Hex(stagedBytes) !== staged.payloadSha256) {
        throw new Error('Staged payload SHA-256 verification failed before restoration.');
      }
      const stagedRaw = stagedBytes.toString('utf8');
      const restoredCandidate = JSON.parse(stagedRaw) as unknown;
      const structCheck = hasValidBackupStructure(restoredCandidate);
      if (!structCheck.ok || !isValidLoadedState(restoredCandidate)) {
        throw new Error(`Staged payload structure validation failed: ${structCheck.errors.join(' | ')}`);
      }

      const restoredAt = new Date().toISOString();
      const mergedAuditMap = new Map<string, AuditLogEntry>();
      for (const entry of restoredCandidate.audit_logs || []) {
        mergedAuditMap.set(entry.id, entry);
      }
      for (const entry of restoreAuditHistory) {
        if (!mergedAuditMap.has(entry.id)) {
          mergedAuditMap.set(entry.id, entry);
        }
      }
      restoredCandidate.audit_logs = Array.from(mergedAuditMap.values()).sort((a, b) =>
        a.created_at < b.created_at ? 1 : -1
      );
      this.enforceAuditRetentionWithArchival(restoredCandidate);

      const completedAuditEntry = this.pushAuditNoPersist(restoredCandidate, {
        actor_id: owner.id,
        actor_email: owner.email,
        event_type: 'BACKUP_RESTORE_COMPLETED',
        severity: 'critical',
        resource_type: 'encrypted_backup',
        resource_id: staged.backupId,
        outcome: 'allowed',
        details: `Restored live state from ${staged.backupId} (pre-restore backup ${preRestoreBackup.id}); post-restore disk integrity verified.`,
      });

      const candidateExpectedCounts = hasValidBackupStructure(restoredCandidate).counts!;
      const expectedDiskSha256 = sha256Hex(JSON.stringify(restoredCandidate, null, 2));
      attemptedRestoreSha256 = expectedDiskSha256;

      // Phase 1: Native mode publishes primary + .last-good in one shared journal.
      // Legacy non-native mode retains its historical two-phase write sequence.
      persistenceFailure = true;
      const primaryCommitted = this.persistToDisk(
        restoredCandidate,
        this.nativeStoreDirectory
          ? { allowRestoreCommit: true }
          : { skipLastGood: true, allowRestoreCommit: true },
      );
      const primaryReadback = this.nativeStoreDirectory
        ? this.readNativeStoreFile(path.basename(this.dataFile))
        : null;
      if (!primaryCommitted || (primaryReadback ? !primaryReadback.existed : !fs.existsSync(this.dataFile))) {
        throw new Error(this.lastPersistError || 'Primary state file missing after restoration persist.');
      }

      // Phase 2: Independently read back the primary from the retained descriptor.
      const diskRaw = primaryReadback
        ? primaryReadback.bytes!.toString('utf-8')
        : fs.readFileSync(this.dataFile, 'utf-8');
      const actualDiskSha256 = sha256Hex(diskRaw);
      if (actualDiskSha256 !== expectedDiskSha256) {
        throw new Error('Post-restore disk SHA-256 verification failed.');
      }
      const diskParsed = JSON.parse(diskRaw) as unknown;
      const postStruct = hasValidBackupStructure(diskParsed);
      if (!postStruct.ok || !isValidLoadedState(diskParsed) || !postStruct.counts) {
        throw new Error(`Post-restore disk verification failed: ${postStruct.errors.join(' | ')}`);
      }
      if (
        postStruct.counts.users !== candidateExpectedCounts.users ||
        postStruct.counts.sectors !== candidateExpectedCounts.sectors ||
        postStruct.counts.descendants !== candidateExpectedCounts.descendants ||
        postStruct.counts.version_history_total !== candidateExpectedCounts.version_history_total ||
        postStruct.counts.ucre_records !== candidateExpectedCounts.ucre_records ||
        postStruct.counts.recoin_wallets !== candidateExpectedCounts.recoin_wallets ||
        postStruct.counts.recoin_ledger !== candidateExpectedCounts.recoin_ledger ||
        postStruct.counts.ecosystem_checkpoints !== candidateExpectedCounts.ecosystem_checkpoints ||
        postStruct.counts.audit_logs !== candidateExpectedCounts.audit_logs
      ) {
        throw new Error('Post-restore disk verification count mismatch.');
      }

      // Phase 3: Native mode already published the verified primary and shadow
      // as one transaction. Confirm the shadow from its retained descriptor.
      // Non-native mode preserves the legacy post-verification promotion.
      if (this.nativeStoreDirectory) {
        const lastGoodReadback = this.readNativeStoreFile(path.basename(this.lastGoodFile));
        if (!lastGoodReadback.existed || !lastGoodReadback.bytes ||
            sha256Hex(lastGoodReadback.bytes) !== expectedDiskSha256) {
          throw new Error('Post-restore .last-good descriptor verification failed.');
        }
      } else {
        atomicWriteFile(this.lastGoodFile, diskRaw);
      }
      this.state = restoredCandidate;
      this.persistenceBlockedOnCorruption = false;
      this.descendantSeals.clear();
      for (const d of this.state.descendants) {
        this.descendantSeals.set(d.id, signDescendantManifest(d));
      }
      this.lastEncryptedRestoreAt = restoredAt;
      void syncAuditLogToSupabase(completedAuditEntry);
      restoreSucceeded = true;

      return {
        ok: true,
        result: {
          ok: true,
          restored_backup_id: staged.backupId,
          pre_restore_backup_id: preRestoreBackup.id,
          verified_post_restore: true,
          post_restore_counts: postStruct.counts,
          post_restore_file_sha256: actualDiskSha256,
          restored_at: restoredAt,
        },
      };
    } catch (err) {
      // Phase 4: Roll back primary disk file (if modified) and in-memory state while protecting .last-good
      const persistenceDiagnostics = (this.state.audit_logs || []).filter(
        (entry) => entry.event_type === 'PERSISTENCE_WRITE_FAILED'
      );
      this.state = structuredClone(previousState);
      this.persistenceBlockedOnCorruption = previousBlockedFlag;
      this.descendantSeals.clear();
      for (const d of this.state.descendants) {
        this.descendantSeals.set(d.id, signDescendantManifest(d));
      }
      const msg = err instanceof Error ? err.message : 'Encrypted backup restoration failed.';
      // Native rollback restores both exact original generations in one shared
      // journal. No pathname write/removal fallback is permitted in native mode.
      let rollbackVerified = true;
      if (this.nativeStoreDirectory) {
        try {
          if (!this.nativeStoreTransactions) throw new Error('Native store transaction coordinator is unavailable for restore rollback.');
          const rollbackEntries: Array<{ name: string; bytes: Buffer; expectedCurrentSha256: string | null }> = [];
          const rollbackRemovals: Array<{ name: string; expected: NativeReceiptEntryMetadata }> = [];
          const primaryName = path.basename(this.dataFile);
          const lastGoodName = path.basename(this.lastGoodFile);
          if (previousPrimaryExists && previousPrimaryRaw !== null) {
            rollbackEntries.push({
              name: primaryName,
              bytes: Buffer.from(previousPrimaryRaw, 'utf-8'),
              expectedCurrentSha256: attemptedRestoreSha256 ?? previousPrimarySha256,
            });
          } else {
            const current = this.readNativeStoreFile(primaryName);
            if (current.existed) {
              if (!current.bytes || !attemptedRestoreSha256 || sha256Hex(current.bytes) !== attemptedRestoreSha256) {
                throw new Error('Native primary rollback refuses to remove an unexpected generation.');
              }
              const identity = this.nativeStoreDirectory!.listEntries().find(entry => entry.name === primaryName);
              if (!identity || identity.type !== 'file') throw new Error('Native primary rollback identity is unavailable.');
              rollbackRemovals.push({ name: primaryName, expected: identity });
            }
          }
          if (previousLastGoodExists && previousLastGoodRaw !== null) {
            rollbackEntries.push({
              name: lastGoodName,
              bytes: Buffer.from(previousLastGoodRaw, 'utf-8'),
              expectedCurrentSha256: attemptedRestoreSha256 ?? previousLastGoodSha256,
            });
          } else {
            const current = this.readNativeStoreFile(lastGoodName);
            if (current.existed) {
              if (!current.bytes || !attemptedRestoreSha256 || sha256Hex(current.bytes) !== attemptedRestoreSha256) {
                throw new Error('Native .last-good rollback refuses to remove an unexpected generation.');
              }
              const identity = this.nativeStoreDirectory!.listEntries().find(entry => entry.name === lastGoodName);
              if (!identity || identity.type !== 'file') throw new Error('Native .last-good rollback identity is unavailable.');
              rollbackRemovals.push({ name: lastGoodName, expected: identity });
            }
          }
          if (rollbackEntries.length + rollbackRemovals.length > 0) {
            this.nativeStoreTransactions.commitWithRemovals(rollbackEntries, rollbackRemovals);
          }
          const restoredPrimary = this.readNativeStoreFile(primaryName);
          const restoredLastGood = this.readNativeStoreFile(lastGoodName);
          const primaryMatches = previousPrimaryExists
            ? restoredPrimary.existed && !!restoredPrimary.bytes && sha256Hex(restoredPrimary.bytes) === previousPrimarySha256
            : !restoredPrimary.existed;
          const lastGoodMatches = previousLastGoodExists
            ? restoredLastGood.existed && !!restoredLastGood.bytes && sha256Hex(restoredLastGood.bytes) === previousLastGoodSha256
            : !restoredLastGood.existed;
          if (!primaryMatches || !lastGoodMatches) {
            throw new Error('Native paired restore rollback exact identity/absence verification failed.');
          }
        } catch (rollbackError) {
          rollbackVerified = false;
          this.lastPersistError = `Native paired restore rollback failed: ${rollbackError instanceof Error ? rollbackError.message : 'unknown error'}`;
        }
      } else {
        // Legacy non-native development mode retains exact pathname rollback.
        try {
          if (previousPrimaryExists && previousPrimaryRaw !== null) {
            atomicWriteFile(this.dataFile, previousPrimaryRaw);
            const restoredPrimary = fs.readFileSync(this.dataFile, 'utf-8');
            if (sha256Hex(restoredPrimary) !== previousPrimarySha256) throw new Error('Primary state rollback SHA-256 mismatch.');
          } else {
            fs.rmSync(this.dataFile, { force: true });
            if (fs.existsSync(this.dataFile)) throw new Error('Primary state rollback could not restore original absence.');
          }
        } catch (rollbackError) {
          rollbackVerified = false;
          this.lastPersistError = `Primary state rollback failed: ${rollbackError instanceof Error ? rollbackError.message : 'unknown error'}`;
        }
        try {
          if (previousLastGoodExists && previousLastGoodRaw !== null) {
            atomicWriteFile(this.lastGoodFile, previousLastGoodRaw);
            const restoredLastGood = fs.readFileSync(this.lastGoodFile, 'utf-8');
            if (sha256Hex(restoredLastGood) !== previousLastGoodSha256) throw new Error('.last-good rollback SHA-256 mismatch.');
          } else {
            fs.rmSync(this.lastGoodFile, { force: true });
            if (fs.existsSync(this.lastGoodFile)) throw new Error('.last-good rollback could not restore original absence.');
          }
        } catch (rollbackError) {
          rollbackVerified = false;
          this.lastPersistError = `.last-good rollback failed: ${rollbackError instanceof Error ? rollbackError.message : 'unknown error'}`;
        }
      }
      if (rollbackVerified) {
        this.persistenceBlockedOnCorruption = previousBlockedFlag;
        this.lastPersistError = previousPersistError;
        this.lastPersistAt = previousPersistAt;
        // Exact pre-operation bytes are the recovery contract. Retain the failed
        // write diagnostic in memory, but do not create or remotely publish an
        // audit event that cannot be committed without changing those bytes.
        for (const entry of persistenceDiagnostics) {
          if (!this.state.audit_logs.some((existing) => existing.id === entry.id)) {
            this.state.audit_logs.unshift(entry);
          }
        }
      } else {
        // Fail closed. Keep the verified last-good copy untouched wherever possible.
        this.persistenceBlockedOnCorruption = true;
        persistenceFailure = true;
        // Disk state is uncertain: retain local diagnostics only and never publish
        // an uncommitted restore-failure audit to the remote audit sink.
        for (const entry of persistenceDiagnostics) {
          if (!this.state.audit_logs.some((existing) => existing.id === entry.id)) {
            this.state.audit_logs.unshift(entry);
          }
        }
      }
      return { ok: false, persistenceFailed: persistenceFailure, error: msg };
    } finally {
      if (!restoreSucceeded) {
        // A failed or uncertain restore must retain both the staged bytes and
        // the in-memory pointer needed for later Owner reconciliation.
        staged.preserveForRecovery = true;
      } else {
        try {
          this.removeStagedImportDirectory(staged.stagedDir, staged.stageName, staged.stageEntry);
          this.stagedEncryptedImports.delete(stageId);
        } catch (cleanupError) {
          // Commit succeeded but cleanup did not: retain a recovery hold so
          // expiry/count pruning cannot discard the remaining evidence.
          staged.preserveForRecovery = true;
          this.lastPersistError = `Staged import cleanup is uncertain: ${cleanupError instanceof Error ? cleanupError.message : 'unknown error'}`;
        }
      }
    }
  }
}

export const store = new RecursiveEarthStore();


