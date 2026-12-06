export type UserRole = 'owner' | 'steward' | 'love' | 'restricted' | 'suspended';

export interface UserPermissions {
  can_create_descendant: boolean;
  can_use_reverse_engineering: boolean;
  can_run_quantum_sim: boolean;
  can_connect_quantum_hardware: boolean;
  can_export_protected: boolean;
  can_share_external: boolean;
  can_modify_sectors: boolean;
  can_use_will?: boolean;
  can_access_game_sector?: boolean;
  can_manage_sponsorship?: boolean;
  can_use_os_intelligence?: boolean;
  can_access_recoin?: boolean;
  can_access_atomic_earth?: boolean;
}

export interface EcosystemUser {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  clearance_tier: number;
  permissions: UserPermissions;
  created_at: string;
  updated_at: string;
}

export interface PlatformPolicies {
  id: string;
  allow_new_descendants: boolean;
  allow_external_integrations: boolean;
  allow_commercialization: boolean;
  allow_protected_exports: boolean;
  allow_cross_user_sharing: boolean;
  allow_quantum_hardware_connectors: boolean;
  require_owner_approval_for_re: boolean;
  allow_afekaye_collective_answer?: boolean;
  allow_will_assistant?: boolean;
  allow_social_external_bridges?: boolean;
  allow_sponsorship_intelligence?: boolean;
  allow_os_interoperability?: boolean;
  architecture_release_channel: string;
  updated_at: string;
}

export type SectorStatus = 'active' | 'locked_owner_only' | 'maintenance' | 'archived';
export type SectorAccessPolicy = 'owner_only' | 'authorized_loves' | 'public_read';

export interface EcosystemSector {
  id: string;
  code: string;
  name: string;
  description: string;
  status: SectorStatus;
  access_policy: SectorAccessPolicy;
  architecture_version: string;
  allowed_user_ids: string[];
  governance_notes: string;
  updated_at: string;
}

export type DescendantAccessPolicy = 'owner_only' | 'authorized_loves' | 'sector_scoped';

export interface DescendantPermissions {
  allow_fork: boolean;
  allow_export: boolean;
  allow_reverse_engineering: boolean;
  allow_commercialization: boolean;
  allow_external_share: boolean;
}

export interface DescendantVersionEntry {
  version: string;
  changelog: string;
  released_at: string;
  released_by: string;
}

export type PrimaryEcosystemId = 'positive' | 'negative';
export type EcosystemFace = 'positive' | 'negative' | 'balance';

export interface DescendantApp {
  id: string;
  slug: string;
  name: string;
  purpose: string;
  ecosystem_face?: PrimaryEcosystemId;
  owner_id: string;
  owner_name: string;
  sector_id: string;
  parent_descendant_id: string | null;
  lineage_path: string[];
  generation_number: number;
  version: string;
  version_history: DescendantVersionEntry[];
  access_policy: DescendantAccessPolicy;
  permissions: DescendantPermissions;
  protected_resources: string[];
  export_locked: boolean;
  blueprint_spec: {
    runtime: string;
    modules: string[];
    security_invariants: string[];
  };
  created_at: string;
  updated_at: string;
}

export type ReverseEngineeringType =
  | 'architecture'
  | 'code'
  | 'screenshot'
  | 'concept'
  | 'prototyping'
  | 'comparative';

export type AuthorizationScope =
  | 'self_owned'
  | 'licensed_partner'
  | 'open_source_audited'
  | 'owner_authorized_internal';

export interface ReverseEngineeringReport {
  executive_summary: string;
  authorization_assessment: string;
  system_decomposition: {
    layers: { name: string; responsibility: string; interfaces: string[] }[];
    dependencies: string[];
  };
  comparative_evaluation: {
    strengths: string[];
    weaknesses: string[];
    alternative_architectures: string[];
  };
  authorized_prototype_plan: {
    clean_room_approach: string;
    recommended_modules: string[];
    verification_steps: string[];
  };
  documentation_markdown: string;
}

export interface ReverseEngineeringCase {
  id: string;
  title: string;
  ecosystem_face?: PrimaryEcosystemId;
  analysis_type: ReverseEngineeringType;
  authorization_scope: AuthorizationScope;
  authorization_reference: string;
  owner_verified: boolean;
  created_by: string;
  created_by_name: string;
  target_descendant_id: string | null;
  input_summary: string;
  decomposition_report: ReverseEngineeringReport;
  status: 'authorized' | 'completed' | 'blocked';
  created_at: string;
}

export type ComputationParadigm =
  | 'classical'
  | 'quantum_simulation'
  | 'hybrid'
  | 'quantum_hardware';

export type QuantumGateType =
  | 'H'
  | 'X'
  | 'Y'
  | 'Z'
  | 'S'
  | 'T'
  | 'RX'
  | 'RY'
  | 'RZ'
  | 'CNOT'
  | 'CZ'
  | 'SWAP';

export interface QuantumGateInstruction {
  id: string;
  gate: QuantumGateType;
  target: number;
  control?: number;
  angle?: number;
  step: number;
}

export type ErrorMitigationMethod =
  | 'none'
  | 'zne_linear'
  | 'measurement_m3'
  | 'pauli_twirling'
  | 'dynamical_decoupling';

export interface ClassicalCouplingEdge {
  i: number;
  j: number;
  weight: number;
}

export interface ClassicalProblemSpec {
  problem_type: 'ising_maxcut' | 'qubo_linear' | 'exact_ground_state';
  variable_count: number;
  edges: ClassicalCouplingEdge[];
  biases?: number[];
  annealing_steps?: number;
}

export interface ClassicalSolverResult {
  problem_type: 'ising_maxcut' | 'qubo_linear' | 'exact_ground_state';
  algorithm_name: string;
  variable_count: number;
  edges: ClassicalCouplingEdge[];
  biases: number[];
  best_assignment: string;
  best_energy: number;
  maxcut_value: number;
  exact_optimum_energy: number | null;
  exact_optimum_assignment: string | null;
  optimality_verified: boolean;
  iterations_executed: number;
  trace: {
    iteration: number;
    temperature: number;
    energy: number;
    best_energy: number;
  }[];
  classical_script: string;
}

export interface HybridVariationalResult {
  ansatz_name: string;
  optimizer_name: string;
  cost_hamiltonian: string;
  iterations: number;
  initial_energy: number;
  final_energy: number;
  classical_exact_energy: number;
  approximation_ratio: number;
  optimized_angles: {
    gate_id: string;
    gate: QuantumGateType;
    target: number;
    initial_angle: number;
    optimized_angle: number;
  }[];
  convergence_history: {
    iteration: number;
    energy: number;
    gradient_norm: number;
  }[];
}

export interface QuantumSimulationResult {
  paradigm: ComputationParadigm;
  is_physical_hardware: false | true;
  methodology_disclosure: string;
  qubit_count: number;
  shots: number;
  seed: number;
  error_mitigation: ErrorMitigationMethod;
  probabilities: { bitstring: string; ideal_probability: number; mitigated_probability: number; counts: number }[];
  qubit_expectations_z: number[];
  entanglement_entropy: number;
  classical_baseline_ms: number;
  simulated_quantum_ms: number;
  reproducibility_hash: string;
  qiskit_code: string;
  classical_report?: ClassicalSolverResult;
  hybrid_report?: HybridVariationalResult;
  benchmark_comparison?: {
    classical_solve_ms: number;
    classical_objective: number;
    simulated_quantum_ms: number;
    quantum_objective: number;
    recommendation: string;
  };
}

export interface QuantumExperimentRecord {
  id: string;
  title: string;
  ecosystem_face?: PrimaryEcosystemId;
  paradigm: ComputationParadigm;
  hardware_verified: boolean;
  qubit_count: number;
  shots: number;
  seed: number;
  error_mitigation: ErrorMitigationMethod;
  gates: QuantumGateInstruction[];
  result_summary: QuantumSimulationResult;
  reproducibility_hash: string;
  created_by: string;
  created_at: string;
}

export interface QuantumHardwareProfile {
  id: string;
  provider: string;
  backend_name: string;
  qubit_capacity: number;
  connectivity: string;
  status: 'disconnected' | 'policy_blocked' | 'authorized_ready';
  requires_owner_approval: boolean;
  notes: string;
}

export interface AfekayeStructuredAnalysis {
  sector_impact_summary: string;
  answer_1_independent?: string;
  answer_2_collective?: {
    enabled: boolean;
    content: string;
    contributors: string[];
  };
  voice_language?: string;
  computation_recommendation: {
    recommended_paradigm: ComputationParadigm;
    rationale: string;
    simulation_vs_hardware_note: string;
    qiskit_guidance: string;
  };
  comparative_solutions: {
    name: string;
    approach: string;
    strengths: string[];
    weaknesses: string[];
    verdict: string;
  }[];
  identified_weaknesses: string[];
  verification_checks: string[];
  assumptions_and_limitations: string[];
  implementation_plan: {
    step: number;
    title: string;
    action: string;
    verification_criterion: string;
  }[];
}

export interface AfekayeSession {
  id: string;
  query: string;
  sector_focus: string;
  voice_language?: string;
  collective_enabled?: boolean;
  structured_analysis: AfekayeStructuredAnalysis;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  actor_email: string;
  event_type: string;
  severity: 'info' | 'warning' | 'critical';
  resource_type: string;
  resource_id: string | null;
  outcome: 'allowed' | 'denied' | 'recorded';
  details: string;
  created_at: string;
}

export type SyncStatusState =
  | 'offline'
  | 'saved_locally'
  | 'online'
  | 'pending'
  | 'synchronizing'
  | 'last_successful_sync'
  | 'sign_in_required'
  | 'retry_required'
  | 'conflict_review';

export interface OfflineMutation {
  id: string;
  transaction_id?: string;
  base_revision?: number;
  retry_count?: number;
  last_error?: string | null;
  status?: 'pending' | 'retry_required' | 'conflict_review';
  endpoint: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  payload: Record<string, unknown>;
  created_at: string;
  label: string;
}

export type DesktopThemeId =
  | 'sovereign-obsidian'
  | 'quantum-cryostat'
  | 'afekaye-amber'
  | 'lunar-slate';

export interface DesktopUserPreferences {
  theme: DesktopThemeId;
  pinned_app_ids: string[];
  desktop_shortcut_ids: string[];
  recent_app_ids: string[];
  favorite_app_ids: string[];
  compact_dock: boolean;
  show_desktop_clock_widget: boolean;
  updated_at: string;
}

export type ConnectionDirection =
  | 'internal_to_internal'
  | 'positive_to_negative'
  | 'negative_to_positive'
  | 'internal_to_external'
  | 'external_to_internal'
  | 'external_to_external';

export type ConnectionChannelStatus =
  | 'approved'
  | 'owner_review_required'
  | 'suspended'
  | 'blocked'
  | 'revoked';

export type ExternalAuthMechanism = 'oauth2' | 'api_key_secret' | 'webhook_hmac' | 'internal_bus';

export interface ExternalConnectorCatalogItem {
  connector_key: string;
  name: string;
  category:
    | 'Google'
    | 'Microsoft'
    | 'Messaging'
    | 'Cloud Storage'
    | 'Payments'
    | 'Developer & Research'
    | 'AI Services';
  auth_mechanism: ExternalAuthMechanism;
  supported_methods: string;
  secret_env_var: string;
  credential_configured: boolean;
  minimum_scopes: string;
  notes: string;
}

export interface ConnectionGovernanceChannel {
  id: string;
  name: string;
  direction: ConnectionDirection;
  boundary_type?: 'internal_contained' | 'external_gateway';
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
  usage_count?: number;
  data_sharing_restriction?: string;
  last_connected_at?: string | null;
  last_error?: string | null;
  revoked_at?: string | null;
  status: ConnectionChannelStatus;
  owner_approved: boolean;
  isolation_enforced: boolean;
  last_evaluated_at: string;
  notes: string;
}

export interface ConnectionEvaluationResult {
  allowed: boolean;
  decision:
    | 'allowed'
    | 'blocked_by_owner_policy'
    | 'blocked_by_descendant_isolation'
    | 'blocked_by_user_permission'
    | 'blocked_by_ssrf_guard'
    | 'blocked_by_channel_revocation'
    | 'blocked_by_expiration_or_quota';
  reasons: string[];
  enforced_controls: string[];
  evaluated_at: string;
}

export interface DescendantRuntimeLaunch {
  contained: true;
  external_hosting_permitted: false;
  launched_at: string;
  descendant: DescendantApp;
  sector: EcosystemSector | null;
  allowed_actions: {
    can_evolve: boolean;
    can_fork: boolean;
    can_export: boolean;
    can_edit_policy: boolean;
    can_request_external_bridge: boolean;
  };
  connected_channels: ConnectionGovernanceChannel[];
}

export interface SystemTelemetryReport {
  server_time: string;
  uptime_seconds: number;
  node_version: string;
  memory_mb: {
    rss: number;
    heap_used: number;
    heap_total: number;
  };
  counts: {
    users: number;
    sectors: number;
    descendants: number;
    quantum_experiments: number;
    re_cases: number;
    audit_logs: number;
    connection_channels: number;
  };
  supabase_configured: boolean;
  gemini_configured: boolean;
  revoked_sessions_count: number;
}

export interface AntiReverseEngineeringPolicy {
  lock_native_language_internals: boolean;
  block_non_owner_source_access: boolean;
  require_signed_descendants: boolean;
  enable_anomaly_rate_limiting: boolean;
  enable_temporary_isolation: boolean;
  block_external_ai_extraction: boolean;
  enumeration_threshold_rpm: number;
  isolation_cooldown_seconds: number;
  updated_at: string;
}

export type SecurityIncidentCategory =
  | 'api_enumeration'
  | 'source_extraction_attempt'
  | 'signature_tamper_detected'
  | 'permission_bypass_attempt'
  | 'external_clone_attempt'
  | 'ai_ip_extraction_attempt'
  | 'client_instrumentation_signal'
  | 'inter_descendant_leak_blocked'
  | 'authentication_failure';

export interface SecurityIncidentRecord {
  id: string;
  category: SecurityIncidentCategory;
  severity: 'warning' | 'critical';
  actor_id: string | null;
  actor_email: string;
  source_ip: string;
  endpoint: string;
  details: string;
  action_taken: 'logged' | 'rate_limited_429' | 'temporary_isolation' | 'blocked_403' | 'quarantined_manifest';
  created_at: string;
}

export interface ActorIsolationState {
  actor_key: string;
  actor_email: string;
  reason: string;
  isolated_until: string;
  strike_count: number;
  active: boolean;
}

export interface IpResearchException {
  id: string;
  user_id: string;
  user_email: string;
  scope: 'descendant_manifest' | 'clean_room_re_research' | 'quantum_kernel_audit';
  target_descendant_id: string | null;
  justification: string;
  expires_at: string;
  granted_by: string;
  granted_at: string;
  revoked: boolean;
}

export interface ProtectedIpArtifactSummary {
  id: string;
  title: string;
  category:
    | 'native_language_spec'
    | 'compiler_pipeline'
    | 'proprietary_algorithm'
    | 'quantum_kernel'
    | 'internal_protocol';
  storage_mode: 'server_aes256_gcm_vault';
  client_exposure: 'never_exposed';
  digest_sha256: string;
  signature_hmac: string;
  version: string;
}

export interface DescendantIntegrityCheck {
  descendant_id: string;
  descendant_name: string;
  signed: boolean;
  signature_valid: boolean;
  content_sha256: string;
  tampered: boolean;
  verified_at: string;
  message: string;
}

export interface AntiReVerificationTestResult {
  test_id: string;
  attack_vector: string;
  expected_defense: string;
  blocked_as_expected: boolean;
  observed_status: string;
  evidence: string;
}

export interface EcosystemFaceConfig {
  id: PrimaryEcosystemId;
  name: string;
  mandate: string;
  status: 'active' | 'paused' | 'isolated';
  cpu_quota_pct: number;
  memory_quota_mb: number;
  storage_quota_mb: number;
  allow_autonomous_experiments: boolean;
  allow_destructive_sandbox: boolean;
  policy_notes: string;
  updated_at: string;
}

export interface SandboxSimulationRun {
  id: string;
  ecosystem_face: 'negative';
  scenario_type:
    | 'failure_cascade'
    | 'resource_exhaustion'
    | 'corruption_recovery'
    | 'adversarial_stress'
    | 'permission_probe';
  title: string;
  target_model: string;
  isolated_sandbox: true;
  production_data_touched: false;
  resilience_score: number;
  findings: string[];
  recovery_steps: string[];
  rollback_verified: boolean;
  created_by: string;
  created_at: string;
}

export type BalanceEvaluationScope = 'individual' | 'sector' | 'ecosystem';

export interface BalanceComparisonReport {
  id: string;
  title: string;
  topic: string;
  evaluation_scope?: BalanceEvaluationScope;
  target_ref?: string;
  positive_evidence: string[];
  negative_evidence: string[];
  positive_metrics: {
    reliability_score: number;
    security_score: number;
    resource_cost: number;
  };
  negative_metrics: {
    reliability_score: number;
    security_score: number;
    resource_cost: number;
  };
  conflicts_identified: string[];
  recommendation: string;
  recoin_awarded?: number;
  neutral_observer_enforced: true;
  created_by: string;
  created_at: string;
}

export interface EcosystemCheckpoint {
  id: string;
  ecosystem_face: PrimaryEcosystemId;
  label: string;
  created_by: string;
  created_at: string;
  sync_revision?: number;
  snapshot_summary: {
    descendants_count: number;
    experiments_count: number;
    channels_count: number;
  };
  descendant_snapshots: DescendantApp[];
}

export interface CheckpointConflictDetail {
  descendant_id: string;
  descendant_name: string;
  reason:
    | 'post_checkpoint_descendant_would_be_deleted'
    | 'newer_version_history_would_be_downgraded'
    | 'newer_timestamp_would_be_regressed'
    | 'lineage_or_generation_mismatch';
  live_version?: string;
  checkpoint_version?: string;
  live_updated_at?: string;
  checkpoint_updated_at?: string;
  detail: string;
}

export interface CheckpointConflictReport {
  checkpoint_id: string;
  checkpoint_label: string;
  ecosystem_face: PrimaryEcosystemId;
  checkpoint_created_at: string;
  checkpoint_sync_revision: number | null;
  live_sync_revision: number;
  post_checkpoint_descendant_ids: string[];
  downgraded_descendant_ids: string[];
  lineage_mismatch_ids: string[];
  linked_ucre_ids: string[];
  linked_override_keys: string[];
  linked_wallet_ids: string[];
  conflicts: CheckpointConflictDetail[];
  requires_explicit_force: boolean;
  required_confirmation_phrase: 'CONFIRM FORCE CHECKPOINT RESTORE';
}

export interface DisplacedCheckpointArchiveMeta {
  id: string;
  checkpoint_id: string;
  ecosystem_face: PrimaryEcosystemId;
  created_at: string;
  actor_email: string;
  archive_filename: string;
  manifest_filename: string;
  displaced_descendants_count: number;
  preserved_ucre_count: number;
  preserved_override_count: number;
  archive_sha256: string;
}

export interface HydrationConflictRecord {
  id: string;
  entity_type: 'descendant' | 'sector' | 'user' | 'policy';
  entity_id: string;
  entity_label: string;
  conflict_kind: 'stale_remote_rejected' | 'divergent_branch_preserved';
  reason: string;
  detected_at: string;
  resolved: boolean;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_choice: 'kept_local' | 'accepted_remote' | 'merged_manual' | null;
  local_summary: Record<string, unknown>;
  remote_summary: Record<string, unknown>;
  local_snapshot: unknown;
  remote_snapshot: unknown;
}

export interface AuditArchiveStatus {
  archive_dir: string;
  active_log_count: number;
  retention_ceiling: number;
  archived_chunks_count: number;
  archived_entries_total: number;
  last_archived_at: string | null;
  last_archive_error: string | null;
}

export type CreationSourceType =
  | 'descendant_app'
  | 'game_module'
  | 'quantum_experiment'
  | 'reverse_engineering_case'
  | 'afekaye_output'
  | 'will_output'
  | 'negative_sandbox'
  | 'balance_report'
  | 'os_profile';

export interface CreationRegistryEntry {
  id: string;
  source_id: string;
  creation_type: CreationSourceType;
  title: string;
  purpose: string;
  creator_id: string;
  creator_name: string;
  creator_type: 'owner' | 'steward' | 'love' | 'internal_intelligence' | 'automated_process';
  ecosystem_face: EcosystemFace;
  sector_code: string;
  parent_creation_id: string | null;
  lineage_path: string[];
  provenance_hash: string;
  version: string;
  status: 'active' | 'paused' | 'retired' | 'quarantined';
  lifecycle_state: 'draft' | 'operational' | 'under_review' | 'retired' | 'restored';
  security_state: 'verified_signed' | 'contained' | 'owner_only' | 'restricted';
  permissions_summary: string;
  dependencies: string[];
  descendant_count: number;
  modifications_count: number;
  access_history: { actor: string; action: string; at: string }[];
  governance_decisions: string[];
  created_at: string;
  updated_at: string;
}

export interface RecoinPolicy {
  enabled: boolean;
  reward_per_verified_balance_eval: number;
  reward_per_verified_game_module: number;
  reward_per_verified_sandbox_fix: number;
  login_coin_reward?: number;
  login_cooldown_minutes?: number;
  positive_reward_amount?: number;
  negative_challenge_reward?: number;
  balance_judgment_reward?: number;
  love_contribution_base_reward?: number;
  generosity_years_total?: number;
  generosity_program_start?: string;
  generosity_program_end?: string;
  generosity_allocation_per_user?: number;
  billing_enabled?: boolean;
  treasury_reserve_ratio_pct?: number;
  launch_day_project_valuation_units?: number;
  launch_day_valuation_basis?: string;
  daily_user_cap: number;
  reject_manufactured_disputes: boolean;
  reject_spam_and_duplicates: boolean;
  require_owner_approval_above: number;
  updated_at: string;
}

export type RecoinIssuanceCategory =
  | 'generosity_allocation'
  | 'login_reward'
  | 'positive_intelligence'
  | 'negative_intelligence'
  | 'balance_intelligence'
  | 'love_contribution'
  | 'reserve_allocation'
  | 'reinvestment'
  | 'earned_coin'
  | 'transfer'
  | 'loan_disbursement'
  | 'loan_repayment'
  | 'competition_prize'
  | 'opening_balance';

export interface RecoinLedgerEntry {
  id: string;
  wallet_id?: string;
  event_id?: string;
  issuance_category?: RecoinIssuanceCategory;
  recipient_id: string;
  recipient_email: string;
  amount: number;
  requested_amount?: number;
  direction?: 'credit' | 'debit' | 'opening';
  transaction_id?: string;
  counterparty_wallet_id?: string;
  relationship_id?: string;
  source_wallet_id?: string;
  approved_by?: string;
  approved_at?: string;
  reason: string;
  verified_source_type: string;
  verified_source_id: string;
  status: 'awarded' | 'blocked_anti_gaming' | 'pending_owner_approval' | 'blocked_insufficient_funds' | 'rejected_owner';
  created_at: string;
}

export interface WillSession {
  id: string;
  user_id: string;
  user_email: string;
  query: string;
  context_scope: string;
  response_summary: string;
  guidance_steps: string[];
  safety_boundaries_applied: string[];
  created_at: string;
}

export interface GameSectorModule {
  id: string;
  slug: string;
  name: string;
  genre: 'quantum_puzzle' | 'ecosystem_sim' | 'strategy_governance' | 'sandbox_challenge';
  description: string;
  ecosystem_face: EcosystemFace;
  sector_id: string;
  creator_id: string;
  creator_name: string;
  version: string;
  lineage_path: string[];
  parent_module_id: string | null;
  access_policy: 'owner_only' | 'authorized_loves' | 'sector_scoped';
  status: 'active' | 'paused' | 'locked_owner_only';
  contained_only: true;
  plays_count: number;
  high_score: number;
  rules_manifest: {
    max_entities: number;
    allow_multiplayer_internal: boolean;
    external_network_blocked: true;
  };
  created_at: string;
  updated_at: string;
}

export interface GameSessionRecord {
  id: string;
  module_id: string;
  module_name: string;
  player_id: string;
  player_email: string;
  score: number;
  turns_completed: number;
  outcome: 'completed' | 'aborted' | 'verified_win';
  created_at: string;
}

export type OsArchitectureKind =
  | 'desktop'
  | 'mobile'
  | 'server'
  | 'cloud'
  | 'embedded'
  | 'virtualized'
  | 'hardware';

export interface OsInteroperabilityProfile {
  id: string;
  name: string;
  architecture_kind: OsArchitectureKind;
  os_family: string;
  sandbox_mode: 'strict_container' | 'least_privilege_bridge' | 'read_only_telemetry';
  capabilities: string[];
  status: 'authorized' | 'owner_review_required' | 'revoked';
  owner_approved: boolean;
  created_by: string;
  last_verified_at: string;
  notes: string;
}

export interface SocialCommunity {
  id: string;
  name: string;
  description: string;
  visibility: 'internal_loves' | 'stewards_and_owner' | 'owner_only';
  ecosystem_face: EcosystemFace;
  member_ids: string[];
  external_bridge_enabled: boolean;
  status: 'active' | 'paused' | 'archived';
  created_by: string;
  created_at: string;
}

export interface SocialMessage {
  id: string;
  community_id: string;
  sender_id: string;
  sender_name: string;
  sender_role: UserRole;
  scope: 'internal_network' | 'governed_external_notice';
  content: string;
  moderated: boolean;
  created_at: string;
}

export type EcosystemLaunchStatus =
  | 'pre_launch'
  | 'prototype'
  | 'beta'
  | 'partial_rollout'
  | 'full_launch_operational';

export interface LaunchGovernanceState {
  status: EcosystemLaunchStatus;
  declared_by: string | null;
  declared_at: string | null;
  sunset_triggered: boolean;
  sunset_triggered_at: string | null;
  notes: string;
}

export type CompetitionKind = 'currency_artwork' | 'monthly_advertiser' | 'video_ambassador' | 'farmer_of_the_year';

export interface CompetitionEntry {
  id: string; participant_id: string; participant_email: string; participant_name: string;
  title: string; description: string; submission_url: string; evidence_refs: string[];
  performance_metrics?: Record<string, number>; metrics_verified?: boolean; allow_public_promotion?: boolean;
  score: number | null; rank: number | null; proposed_prize: number;
  status: 'submitted' | 'under_review' | 'approved_for_payout' | 'paid' | 'rejected';
  payout_ledger_id: string | null; created_at: string; judged_at: string | null;
}

export interface CompetitionProgram {
  id: string; kind: CompetitionKind; title: string; period_key: string; artwork_sequence?: number | null; description: string;
  start_at: string; end_at: string; prize_pool: number; paid_total: number;
  status: 'draft' | 'active' | 'closed' | 'archived'; results_published?: boolean; entries: CompetitionEntry[];
  created_by: string; created_at: string; updated_at: string;
}

export interface SponsorshipRecord {
  id: string;
  sponsor_name: string;
  category: 'research_grant' | 'compute_credits' | 'ecosystem_partner' | 'infrastructure';
  target_scope: string;
  requested_support: string;
  fit_score: number;
  status: 'draft' | 'pending_outbound' | 'approved' | 'paused_by_sunset' | 'closed' | 'rejected';
  created_by: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

/* ============================================================================
 * UCRE / CREATION DNA, NEGATIVE REBELLIOUS CHALLENGER, UNIVERSAL RECOIN /
 * ULVEES / LOVE / 15-YEAR GENEROSITY, ATOMIC EARTH & DIGITAL TWINS
 * ========================================================================== */

export type CreationDomainKind = 'digital' | 'physical' | 'hybrid';

export type CreationLifecycleStage =
  | 'concept'
  | 'designed'
  | 'simulated'
  | 'tested'
  | 'validated'
  | 'production';

export interface UcreCreationDna {
  id: string;
  creation_id: string;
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
  creator_id: string;
  creator_name: string;
  parent_ucre_id: string | null;
  lineage_path: string[];
  version: string;
  permissions_summary: string;
  lifecycle_stage: CreationLifecycleStage;
  provenance_hash: string;
  testing_status: 'untested' | 'simulated_only' | 'tested' | 'validated' | 'blocked';
  physical_validation_required: boolean;
  created_at: string;
  updated_at: string;
}

export interface NegativeChallengeRecord {
  id: string;
  target_scope: string;
  target_title: string;
  challenge_thesis: string;
  hidden_weaknesses: string[];
  contradictions: string[];
  alternative_proposal: string;
  manufactured_risk_check: 'verified_genuine' | 'rejected_manufactured';
  severity: 'medium' | 'high' | 'critical';
  recoin_awarded: number;
  challenged_by: string;
  created_at: string;
}

export interface RecoinWallet {
  id: string;
  owner_type: 'user' | 'descendant' | 'intelligence' | 'treasury' | 'reserve';
  owner_id: string;
  owner_label: string;
  balance: number;
  generosity_balance: number;
  earned_balance: number;
  login_rewards_balance: number;
  intelligence_balance: number;
  frozen: boolean;
  created_at: string;
  updated_at: string;
}

export type LoveCategory =
  | 'question'
  | 'problem'
  | 'idea'
  | 'information'
  | 'invention'
  | 'discovery'
  | 'knowledge'
  | 'creation'
  | 'solution'
  | 'cooperation';

export interface LoveContributionRecord {
  id: string;
  contributor_id: string;
  contributor_email: string;
  love_category: LoveCategory;
  title: string;
  description: string;
  verified_value_score: number;
  recoin_awarded: number;
  ulvees_record_id: string | null;
  status: 'verified' | 'pending_review' | 'rejected_spam';
  created_at: string;
}

export interface UniversalValueRegistryItem {
  id: string;
  title: string;
  asset_kind: 'creation' | 'love_input' | 'exchange_rule' | 'project_valuation' | 'reinvestment_pool';
  ucre_id: string | null;
  valuation_units: number;
  valuation_method: string;
  evidence: string[];
  attribution: string;
  provenance_hash: string;
  owner_approved: boolean;
  external_market_claim: false;
  legal_review_status: 'internal_unit_only' | 'pending_legal_review';
  created_at: string;
}

export interface UlveesExchangeRecord {
  id: string;
  source_type: string;
  source_id: string;
  love_input_id: string | null;
  value_registry_id: string;
  from_wallet_id: string;
  to_wallet_id: string;
  recoin_amount: number;
  multiplier_note: string;
  status: 'settled' | 'blocked_policy' | 'pending_review' | 'rejected';
  created_at: string;
}

export type RecoinVerificationTier = 'Basic' | 'Standard' | 'Enhanced';

export interface RecoinLovedOnesRelationship {
  id: string;
  participant_a_id: string;
  participant_a_email: string;
  participant_b_id: string;
  participant_b_email: string;
  status: 'pending_consent' | 'pending_owner_verification' | 'active' | 'rejected' | 'revoked';
  verification_tier: RecoinVerificationTier | null;
  verification_reference_hash: string | null;
  verification_method: 'owner_reviewed_attestation' | null;
  consent_a_at: string | null;
  consent_b_at: string | null;
  owner_authorized: boolean;
  owner_authorized_by: string | null;
  transfer_limit_per_transaction: number;
  transfer_daily_limit: number;
  loan_limit: number;
  created_at: string;
  updated_at: string;
}

export interface RecoinLoanRecord {
  id: string;
  relationship_id: string;
  lender_id: string;
  lender_email: string;
  borrower_id: string;
  borrower_email: string;
  principal: number;
  outstanding_balance: number;
  interest_rate_bps: 0;
  purpose: string;
  due_at: string | null;
  status: 'requested' | 'pending_owner_approval' | 'active' | 'repaid' | 'rejected' | 'cancelled';
  borrower_consent_at: string;
  lender_consent_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EconomicIntelligenceSnapshot {
  total_circulating: number;
  generosity_issued: number;
  treasury_reserve: number;
  login_coins_issued: number;
  positive_earnings: number;
  negative_earnings: number;
  balance_earnings: number;
  love_earnings: number;
  launch_day_unit_reference: number;
  billing_status: string;
  sustainability_index: number;
  fraud_flags_count: number;
  recommendations: string[];
}

export type EarthScaleLevel = 'atomic' | 'human' | 'planetary';

export interface AtomicCreationProject {
  id: string;
  title: string;
  scale_level: EarthScaleLevel;
  epistemic_status:
    | 'established_science'
    | 'validated_data'
    | 'simulation'
    | 'hypothesis'
    | 'proposed_design';
  lifecycle_stage: CreationLifecycleStage;
  physical_capability_status:
    | 'simulation_only_no_physical_hardware'
    | 'awaiting_lab_facility_credentials';
  ucre_id: string;
  atomic_model_summary: string;
  materials_spec: string[];
  safety_constraints: string[];
  machine_design: {
    machine_name: string;
    cad_spec_ref: string;
    bom_items: string[];
    manufacturing_plan: string;
    cnc_or_instruction_program: string;
  };
  positive_notes: string;
  negative_hazards: string[];
  balance_verdict: string;
  digital_twin_id: string | null;
  owner_validated: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface DigitalTwinRecord {
  id: string;
  project_id: string;
  twin_name: string;
  data_source: 'simulated_telemetry' | 'awaiting_physical_sensors';
  physical_hardware_connected: false;
  specifications: Record<string, string>;
  operating_state: 'idle_sim' | 'running_sim' | 'maintenance_review';
  telemetry_metrics: {
    temperature_k: number;
    stability_pct: number;
    wear_index: number;
  };
  maintenance_history: string[];
  test_results: string[];
  version: string;
  provenance_hash: string;
  updated_at: string;
}

export interface ReinvestmentRecord {
  id: string;
  source_creation: string;
  created_by?: string;
  income_units: number;
  reinvestment_target: string;
  allocation_pct: number;
  owner_approved: boolean;
  approved_by: string | null;
  notes: string;
  created_at: string;
}

export interface WebAuthnCredentialMeta {
  id: string;
  label: string;
  rp_id: string;
  created_at: string;
  last_verified_at: string | null;
  biometric_storage: 'device_enclave_only_never_server';
}

export type BackupTriggerKind =
  | 'manual_owner'
  | 'pre_checkpoint_restore'
  | 'pre_supabase_sync'
  | 'pre_creation_lifecycle'
  | 'pre_policy_update'
  | 'pre_user_governance'
  | 'pre_sector_update'
  | 'pre_owner_claim'
  | 'pre_recoin_policy'
  | 'pre_startup_migration'
  | 'pre_encrypted_import_restore';

export interface BackupRecordCounts {
  users: number;
  sectors: number;
  descendants: number;
  version_history_total: number;
  ucre_records: number;
  recoin_wallets: number;
  recoin_ledger: number;
  ecosystem_checkpoints: number;
  audit_logs: number;
  quantum_experiments: number;
  afekaye_sessions: number;
}

export interface BackupVerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface BackupVerificationReport {
  backup_id: string;
  verified_at: string;
  valid_and_recoverable: boolean;
  manifest_ok: boolean;
  archive_exists: boolean;
  archive_checksum_ok: boolean;
  decompress_ok: boolean;
  state_checksum_ok: boolean;
  json_parse_ok: boolean;
  tmpdir_roundtrip_ok: boolean;
  structure_invariants_ok: boolean;
  counts_match_manifest: boolean;
  reconstructed_counts: BackupRecordCounts | null;
  checks: BackupVerificationCheck[];
  errors: string[];
}

export interface BackupManifest {
  id: string;
  created_at: string;
  trigger: BackupTriggerKind;
  actor_email: string;
  reason: string;
  note: string | null;
  pre_operation_action: string | null;
  archive_filename: string;
  raw_bytes: number;
  compressed_bytes: number;
  state_sha256: string;
  archive_sha256: string;
  counts: BackupRecordCounts;
  last_verified_at: string | null;
  last_verification: BackupVerificationReport | null;
}

export interface QuarantinedFileInfo {
  filename: string;
  quarantined_at: string;
  reason: string;
  size_bytes: number;
  sha256: string;
}

export interface BackupSystemStatus {
  data_file_exists: boolean;
  data_file_bytes: number;
  last_good_exists: boolean;
  last_good_bytes: number;
  last_persist_at: string | null;
  last_persist_error: string | null;
  persistence_blocked_on_corruption: boolean;
  last_recovery_event: {
    recovered_at: string;
    source: string;
    backup_id: string | null;
    quarantined_file: string | null;
    details: string;
  } | null;
  backups: BackupManifest[];
  quarantined_files: QuarantinedFileInfo[];
  last_encrypted_export_at?: string | null;
  last_encrypted_restore_at?: string | null;
  active_staged_imports_count?: number;
  audit_archive_status?: AuditArchiveStatus;
  sync_conflicts_unresolved_count?: number;
}

export interface EncryptedBackupCryptoParams {
  kdf: 'scrypt';
  kdf_params: {
    N: number;
    r: number;
    p: number;
    key_len: number;
  };
  salt_hex: string;
  cipher: 'aes-256-gcm';
  iv_hex: string;
  auth_tag_hex: string;
  aad_bound: boolean;
}

export interface EncryptedBackupIntegrityMeta {
  plaintext_sha256: string;
  compressed_sha256: string;
  ciphertext_sha256: string;
}

export interface EncryptedBackupBundle {
  format: 'recursive-earth-encrypted-backup-v1';
  schema_version: '1.0.0';
  backup_id: string;
  created_at: string;
  raw_bytes: number;
  compressed_bytes: number;
  encrypted_bytes: number;
  counts: BackupRecordCounts;
  crypto: EncryptedBackupCryptoParams;
  integrity: EncryptedBackupIntegrityMeta;
  ciphertext_base64: string;
}

export interface BackupImportDiffRow {
  label: string;
  live_count: number;
  backup_count: number;
  delta: number;
}

export interface BackupImportDiff {
  rows: BackupImportDiffRow[];
  descendants_in_backup_only: string[];
  descendants_in_live_only: string[];
  descendants_modified: string[];
  backup_owner_email: string;
  live_owner_email: string;
  owner_email_match: boolean;
  warnings: string[];
}

export interface StagedImportPreview {
  stage_id: string;
  backup_id: string;
  created_at: string;
  schema_version: string;
  staged_at: string;
  expires_at: string;
  encrypted_bytes: number;
  payload_sha256: string;
  verification: BackupVerificationReport;
  diff: BackupImportDiff;
  required_confirmation_phrase: 'CONFIRM RESTORE LIVE STATE';
}

export interface EncryptedRestoreResult {
  ok: boolean;
  restored_backup_id: string;
  pre_restore_backup_id: string;
  verified_post_restore: boolean;
  post_restore_counts: BackupRecordCounts;
  post_restore_file_sha256: string;
  restored_at: string;
}


