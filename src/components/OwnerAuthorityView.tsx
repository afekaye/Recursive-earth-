import React, { useEffect, useState } from 'react';
import {
  Database,
  RefreshCw,
  UserPlus,
  Sliders,
  Layers,
  FileCheck2,
  Eye,
  EyeOff,
  Fingerprint,
  Trash2,
  HardDrive,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Download,
  Upload,
  Lock,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api';
import type {
  AuditLogEntry,
  BackupSystemStatus,
  BackupVerificationReport,
  EcosystemSector,
  EcosystemUser,
  EncryptedBackupBundle,
  EncryptedRestoreResult,
  PlatformPolicies,
  RecoinPolicy,
  StagedImportPreview,
  UserPermissions,
  WebAuthnCredentialMeta,
} from '../types/recursiveEarth';

interface SupabaseStatusView {
  configured: boolean;
  connected: boolean;
  tablesReady: boolean;
  missingTables: string[];
  lastSyncAt: string | null;
  lastError: string | null;
}

interface RecoinSyncStatusView {
  enabled: boolean;
  available?: boolean;
  initialized: boolean;
  error?: string;
  cloud_revision?: number;
  local_revision: number;
  local_counts?: { wallets: number; ledger_entries: number; relationships: number; loans: number };
  updated_at?: string | null;
  note?: string;
}

interface OwnerAuthorityViewProps {
  onGlobalRefresh: () => Promise<void>;
}

export const OwnerAuthorityView: React.FC<OwnerAuthorityViewProps> = ({ onGlobalRefresh }) => {
  const [users, setUsers] = useState<EcosystemUser[]>([]);
  const [policies, setPolicies] = useState<PlatformPolicies | null>(null);
  const [sectors, setSectors] = useState<EcosystemSector[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [sbStatus, setSbStatus] = useState<SupabaseStatusView | null>(null);
  const [recoinPolicy, setRecoinPolicy] = useState<RecoinPolicy | null>(null);
  const [recoinSyncStatus, setRecoinSyncStatus] = useState<RecoinSyncStatusView | null>(null);
  const [seedingRecoinSync, setSeedingRecoinSync] = useState(false);
  const [passkeys, setPasskeys] = useState<WebAuthnCredentialMeta[]>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('Owner Device Enclave / Face-ID');
  const [backupStatus, setBackupStatus] = useState<BackupSystemStatus | null>(null);
  const [backupNote, setBackupNote] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [verifyingBackupId, setVerifyingBackupId] = useState<string | null>(null);
  const [activeVerificationReport, setActiveVerificationReport] =
    useState<BackupVerificationReport | null>(null);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportConfirmPassphrase, setExportConfirmPassphrase] = useState('');
  const [showExportSecret, setShowExportSecret] = useState(false);
  const [exportingEncrypted, setExportingEncrypted] = useState(false);
  const [lastExportMeta, setLastExportMeta] = useState<{
    backup_id: string;
    filename: string;
    encrypted_bytes: number;
    created_at: string;
  } | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importBundleText, setImportBundleText] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [showImportSecret, setShowImportSecret] = useState(false);
  const [previewingImport, setPreviewingImport] = useState(false);
  const [stagedPreview, setStagedPreview] = useState<StagedImportPreview | null>(null);
  const [confirmRestorePhrase, setConfirmRestorePhrase] = useState('');
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [lastRestoreResult, setLastRestoreResult] = useState<EncryptedRestoreResult | null>(null);
  const [syncingSb, setSyncingSb] = useState(false);
  const [verifyingSb, setVerifyingSb] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloadingProjectZip, setDownloadingProjectZip] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Provision new Love form
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<'love' | 'steward' | 'restricted'>('love');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newCanRe, setNewCanRe] = useState(false);

  // New Sector form
  const [secCode, setSecCode] = useState('');
  const [secName, setSecName] = useState('');
  const [secDesc, setSecDesc] = useState('');
  const [secPolicy, setSecPolicy] = useState<'authorized_loves' | 'owner_only'>('authorized_loves');

  const loadGovernance = async () => {
    setLoading(true);
    try {
      const [data, sbRes, recoinRes, pkRes, bkRes, recoinSyncRes] = await Promise.all([
        apiRequest<{
          users: EcosystemUser[];
          policies: PlatformPolicies;
          sectors: EcosystemSector[];
          audit_logs: AuditLogEntry[];
        }>('/api/owner/governance'),
        apiRequest<{ status: SupabaseStatusView }>('/api/owner/supabase-status'),
        apiRequest<{ policy: RecoinPolicy }>('/api/recoin/status'),
        apiRequest<{ passkeys: WebAuthnCredentialMeta[] }>('/api/owner/passkeys'),
        apiRequest<BackupSystemStatus>('/api/owner/backups'),
        apiRequest<RecoinSyncStatusView>('/api/owner/recoin/sync/status').catch(() => null),
      ]);
      setUsers(data.users);
      setPolicies(data.policies);
      setSectors(data.sectors);
      setAuditLogs(data.audit_logs);
      setSbStatus(sbRes.status);
      setRecoinPolicy(recoinRes.policy);
      if (recoinSyncRes) setRecoinSyncStatus(recoinSyncRes);
      setPasskeys(pkRes.passkeys || []);
      setBackupStatus(bkRes);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to load governance panel.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGovernance();
  }, []);

  const handleInitializeRecoinCloudSync = async () => {
    if (!recoinSyncStatus?.enabled || recoinSyncStatus.initialized || seedingRecoinSync) return;
    const confirmed = window.confirm(
      'Initialize the empty Supabase RECOIN snapshot from this application’s current local wallets, complete ledger, Loved Ones relationships, loans and related records? This is a one-time seed and will not overwrite an existing cloud snapshot.'
    );
    if (!confirmed) return;
    setSeedingRecoinSync(true);
    setStatusMsg(null);
    try {
      const result = await apiRequest<{
        initialized: boolean;
        revision: number;
        counts: { wallets: number; ledger_entries: number; relationships: number; loans: number };
      }>('/api/owner/recoin/sync/initialize', { method: 'POST', body: { confirm: true } });
      setStatusMsg(
        `RECOIN cloud snapshot initialized at revision ${result.revision}: ${result.counts.wallets} wallets, ${result.counts.ledger_entries} ledger entries, ${result.counts.relationships} relationships and ${result.counts.loans} loans.`
      );
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'RECOIN cloud initialization failed.');
    } finally {
      setSeedingRecoinSync(false);
    }
  };

  const handleSupabaseSync = async () => {
    setSyncingSb(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        status: SupabaseStatusView;
        mergedCounts: Record<string, number>;
      }>('/api/owner/supabase-sync', { method: 'POST' });
      setSbStatus(res.status);
      setStatusMsg(
        res.status.tablesReady
          ? 'Non-destructive Supabase synchronization completed.'
          : res.status.configured
            ? `Supabase connected, awaiting schema tables: ${res.status.missingTables.join(', ')}`
            : 'Server Supabase credentials are not configured in Settings > Secrets yet.'
      );
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Supabase sync failed.');
    } finally {
      setSyncingSb(false);
    }
  };

  const handleSupabaseVerify = async () => {
    setVerifyingSb(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        verification: {
          ok: boolean;
          readOk: boolean;
          writeOk: boolean;
          readBackOk: boolean;
          cleanupOk?: boolean;
          latencyMs: number;
          details: string;
        };
        rls?: {
          ok: boolean;
          anonReadsBlocked: boolean;
          anonWritesBlocked: boolean;
          details: string;
        };
      }>('/api/owner/supabase-verify', { method: 'POST' });
      const v = res.verification;
      const rlsSummary = res.rls
        ? ` | RLS=${res.rls.ok ? 'OK' : 'FAIL'} (${res.rls.details})`
        : '';
      setStatusMsg(
        `Supabase Read/Write Check (${v.latencyMs}ms): read=${v.readOk ? 'OK' : 'FAIL'}, write=${
          v.writeOk ? 'OK' : 'FAIL'
        }, readBack=${v.readBackOk ? 'OK' : 'FAIL'}, cleanup=${
          v.cleanupOk ? 'OK' : 'PENDING'
        } — ${v.details}${rlsSummary}`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Supabase verification failed.');
    } finally {
      setVerifyingSb(false);
    }
  };

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingBackup(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        backup: { id: string; compressed_bytes: number };
        status: BackupSystemStatus;
      }>('/api/owner/backups/create', {
        method: 'POST',
        body: { note: backupNote.trim() || undefined },
      });
      setBackupStatus(res.status);
      setBackupNote('');
      setStatusMsg(
        `Created verified local backup archive ${res.backup.id} (${res.backup.compressed_bytes.toLocaleString()} bytes gzip).`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Manual backup creation failed.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleVerifyBackup = async (backupId: string) => {
    setVerifyingBackupId(backupId);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        report: BackupVerificationReport;
        status: BackupSystemStatus;
      }>(`/api/owner/backups/${encodeURIComponent(backupId)}/verify`, {
        method: 'POST',
      });
      setBackupStatus(res.status);
      setActiveVerificationReport(res.report);
      setStatusMsg(
        res.report.valid_and_recoverable
          ? `Backup ${backupId} verified valid and recoverable across SHA-256, gzip, isolated tmpdir round-trip, and state invariants.`
          : `Backup verification FAILED for ${backupId}: ${res.report.errors.join(' | ')}`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Backup verification failed.');
    } finally {
      setVerifyingBackupId(null);
    }
  };

  const handleExportEncryptedBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    if (exportPassphrase.trim().length < 12) {
      setStatusMsg('Recovery secret must be at least 12 non-whitespace characters.');
      return;
    }
    if (exportPassphrase !== exportConfirmPassphrase) {
      setStatusMsg('Recovery secret confirmation does not match.');
      return;
    }
    setExportingEncrypted(true);
    try {
      const res = await apiRequest<{
        filename: string;
        bundle: EncryptedBackupBundle;
        status: BackupSystemStatus;
      }>('/api/owner/backups/export', {
        method: 'POST',
        body: { passphrase: exportPassphrase },
      });
      setBackupStatus(res.status);
      setLastExportMeta({
        backup_id: res.bundle.backup_id,
        filename: res.filename,
        encrypted_bytes: res.bundle.encrypted_bytes,
        created_at: res.bundle.created_at,
      });

      const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = res.filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);

      setExportPassphrase('');
      setExportConfirmPassphrase('');
      setStatusMsg(
        `Exported AES-256-GCM encrypted backup ${res.filename} (${res.bundle.encrypted_bytes.toLocaleString()} B ciphertext). Store your recovery secret safely off-host.`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Encrypted backup export failed.');
    } finally {
      setExportingEncrypted(false);
    }
  };

  const handleDownloadProjectZip = async () => {
    setDownloadingProjectZip(true);
    setStatusMsg(null);
    try {
      const token = getAuthToken();
      const headers: Record<string, string> = {
        'X-Requested-With': 'RecursiveEarthClient',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch('/api/owner/project-archive', {
        method: 'GET',
        headers,
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Archive download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const filenameMatch = /filename="([^"]+)"/.exec(disposition);
      const filename =
        filenameMatch?.[1] ||
        `recursive-earth-project-${new Date().toISOString().slice(0, 10)}.zip`;
      const fileCount = res.headers.get('X-Archive-File-Count');

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);

      setStatusMsg(
        `Downloaded full project archive ${filename} (${blob.size.toLocaleString()} bytes${
          fileCount ? `, ${fileCount} files` : ''
        }; runtime state and secrets excluded).`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to download full project ZIP.');
    } finally {
      setDownloadingProjectZip(false);
    }
  };

  const handleImportFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    setStagedPreview(null);
    setLastRestoreResult(null);
    setConfirmRestorePhrase('');
    try {
      const text = await file.text();
      setImportBundleText(text);
    } catch {
      setStatusMsg('Unable to read selected backup file.');
    }
  };

  const handlePreviewEncryptedImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    if (!importBundleText.trim()) {
      setStatusMsg('Select an encrypted .rebackup.json file first.');
      return;
    }
    if (!importPassphrase) {
      setStatusMsg('Enter the recovery secret used to encrypt this backup.');
      return;
    }
    setPreviewingImport(true);
    setStagedPreview(null);
    setLastRestoreResult(null);
    try {
      const parsedBundle = JSON.parse(importBundleText) as unknown;
      const res = await apiRequest<{
        ok: boolean;
        preview: StagedImportPreview;
        status: BackupSystemStatus;
      }>('/api/owner/backups/import/preview', {
        method: 'POST',
        body: { bundle: parsedBundle, passphrase: importPassphrase },
      });
      setBackupStatus(res.status);
      setStagedPreview(res.preview);
      setImportPassphrase('');
      setStatusMsg(
        `Decrypted and verified ${res.preview.backup_id} in isolated staging. Live state has NOT been modified; review diff and confirm explicitly to restore.`
      );
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Encrypted backup verification failed.');
    } finally {
      setPreviewingImport(false);
    }
  };

  const handleCancelStagedImport = async () => {
    if (!stagedPreview) return;
    try {
      const res = await apiRequest<{ ok: boolean; status: BackupSystemStatus }>(
        `/api/owner/backups/import/${encodeURIComponent(stagedPreview.stage_id)}`,
        { method: 'DELETE' }
      );
      setBackupStatus(res.status);
      setStagedPreview(null);
      setConfirmRestorePhrase('');
      setStatusMsg('Cancelled staged import and cleaned temporary verification workspace.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to cancel staged import.');
    }
  };

  const handleConfirmEncryptedRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stagedPreview) return;
    if (confirmRestorePhrase.trim() !== stagedPreview.required_confirmation_phrase) {
      setStatusMsg(`Type "${stagedPreview.required_confirmation_phrase}" exactly to confirm live restore.`);
      return;
    }
    setRestoringBackup(true);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        result: EncryptedRestoreResult;
        status: BackupSystemStatus;
      }>(`/api/owner/backups/import/${encodeURIComponent(stagedPreview.stage_id)}/confirm`, {
        method: 'POST',
        body: {
          confirm_phrase: confirmRestorePhrase.trim(),
          expected_backup_id: stagedPreview.backup_id,
        },
      });
      setBackupStatus(res.status);
      setLastRestoreResult(res.result);
      setStagedPreview(null);
      setConfirmRestorePhrase('');
      setImportBundleText('');
      setImportFileName(null);
      setStatusMsg(
        `Live state restored and verified from ${res.result.restored_backup_id} (pre-restore backup: ${res.result.pre_restore_backup_id}).`
      );
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Encrypted restore failed.');
    } finally {
      setRestoringBackup(false);
    }
  };

  const handleTogglePolicy = async (key: keyof PlatformPolicies, value: boolean) => {
    try {
      const res = await apiRequest<{ policies: PlatformPolicies }>('/api/owner/policies', {
        method: 'PATCH',
        body: { [key]: value },
      });
      setPolicies(res.policies);
      setStatusMsg(`Updated global policy: ${key} = ${value}.`);
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Policy update failed.');
    }
  };

  const handleUpdateRecoinPolicy = async (patch: Partial<RecoinPolicy>) => {
    try {
      const res = await apiRequest<{ policy: RecoinPolicy }>('/api/owner/recoin/policy', {
        method: 'PATCH',
        body: patch,
      });
      setRecoinPolicy(res.policy);
      setStatusMsg('Updated RECOIN economic intelligence rules.');
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'RECOIN policy update failed.');
    }
  };

  const handleProvisionLove = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/owner/users', {
        method: 'POST',
        body: {
          email: newEmail,
          display_name: newName,
          role: newRole,
          clearance_tier: newRole === 'steward' ? 6 : 3,
          password: newPassword,
          permissions: {
            can_create_descendant: newRole !== 'restricted',
            can_use_reverse_engineering: newCanRe,
            can_run_quantum_sim: true,
            can_connect_quantum_hardware: false,
            can_export_protected: false,
            can_share_external: false,
            can_modify_sectors: false,
            can_access_recoin: newRole !== 'restricted',
            can_access_atomic_earth: newRole !== 'restricted',
          },
        },
      });
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewCanRe(false);
      setStatusMsg('Provisioned authorized Love account with server-hashed credentials.');
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Provisioning failed.');
    }
  };

  const handleToggleUserPermission = async (
    target: EcosystemUser,
    permKey: keyof UserPermissions
  ) => {
    try {
      await apiRequest(`/api/owner/users/${target.id}`, {
        method: 'PATCH',
        body: {
          permissions: {
            [permKey]: !target.permissions[permKey],
          },
        },
      });
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to update permission.');
    }
  };

  const handleToggleSuspend = async (target: EcosystemUser) => {
    const nextRole = target.role === 'suspended' ? 'love' : 'suspended';
    try {
      await apiRequest(`/api/owner/users/${target.id}`, {
        method: 'PATCH',
        body: { role: nextRole },
      });
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to update account status.');
    }
  };

  const handleCreateSector = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/owner/sectors', {
        method: 'POST',
        body: {
          code: secCode,
          name: secName,
          description: secDesc,
          access_policy: secPolicy,
          governance_notes: 'Created via Owner Authority governance console.',
        },
      });
      setSecCode('');
      setSecName('');
      setSecDesc('');
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to create sector.');
    }
  };

  const handleToggleSectorLock = async (sector: EcosystemSector) => {
    const nextStatus = sector.status === 'locked_owner_only' ? 'active' : 'locked_owner_only';
    const nextPolicy = nextStatus === 'locked_owner_only' ? 'owner_only' : 'authorized_loves';
    try {
      await apiRequest(`/api/owner/sectors/${sector.id}`, {
        method: 'PATCH',
        body: { status: nextStatus, access_policy: nextPolicy },
      });
      await loadGovernance();
      await onGlobalRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to update sector lock.');
    }
  };

  const handleRegisterPasskeyMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const rpId = typeof window !== 'undefined' ? window.location.hostname || 'recursive.earth' : 'recursive.earth';
      await apiRequest('/api/owner/passkeys', {
        method: 'POST',
        body: { label: passkeyLabel, rp_id: rpId },
      });
      setStatusMsg('Registered WebAuthn device-enclave passkey metadata (zero biometric data stored server-side).');
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to register passkey metadata.');
    }
  };

  const handleRemovePasskeyMeta = async (id: string) => {
    try {
      await apiRequest(`/api/owner/passkeys/${id}`, { method: 'DELETE' });
      await loadGovernance();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to remove passkey metadata.');
    }
  };

  if (loading) {
    return (
      <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-8 text-sm text-slate-400">
        Loading Owner Authority controls...
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-50">
            Owner Authority &amp; Sovereign Governance
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Ultimate server-enforced control over Loves, permissions, sectors, protected exports,
            commercialization, quantum hardware connectors, and security policies.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {policies && (
            <span className="text-xs font-mono text-amber-300">
              Release Channel: {policies.architecture_release_channel}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleDownloadProjectZip()}
            disabled={downloadingProjectZip}
            className="px-4 py-2 text-xs font-medium bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-50 text-cyan-200 border border-cyan-500/40 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {downloadingProjectZip ? 'Building Project ZIP...' : 'Download Full Project ZIP'}
            </span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3.5 rounded-lg bg-slate-900 border border-cyan-500/40 text-xs text-cyan-200">
          {statusMsg}
        </div>
      )}

      {/* Existing Supabase Integration Status */}
      {sbStatus && (
        <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Database className="w-4 h-4 text-cyan-400" />
              <span>Supabase Database &amp; RLS Synchronization</span>
            </div>
            <p className="text-xs text-slate-400 font-mono">
              Configured: {sbStatus.configured ? 'Yes' : 'No'} · Connected:{' '}
              {sbStatus.connected ? 'Yes' : 'No'} · RLS Tables Ready:{' '}
              {sbStatus.tablesReady ? 'Yes' : 'Pending'}
              {sbStatus.lastSyncAt ? ` · Last Sync: ${new Date(sbStatus.lastSyncAt).toLocaleTimeString()}` : ''}
            </p>
            {!sbStatus.configured && (
              <p className="text-xs text-amber-300">
                Add your Supabase URL, anon key, and server service-role key in Settings &gt; Secrets, and apply supabase/migrations/001_recursive_earth_rls.sql to your existing Supabase project.
              </p>
            )}
            {sbStatus.configured && !sbStatus.tablesReady && (
              <p className="text-xs text-amber-300">
                Missing tables in existing Supabase project: {sbStatus.missingTables.join(', ')}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSupabaseVerify}
              disabled={verifyingSb}
              className="px-4 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-cyan-300 border border-cyan-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {verifyingSb ? 'Verifying...' : 'Verify Read/Write'}
            </button>
            <button
              type="button"
              onClick={handleSupabaseSync}
              disabled={syncingSb}
              className="px-4 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-200 border border-slate-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingSb ? 'animate-spin' : ''}`} />
              <span>{syncingSb ? 'Syncing...' : 'Sync with Supabase'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Stage 1A: Local Crash-Safety, Pre-Operation Backups & Restorability Verification */}
      {backupStatus && (
        <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <HardDrive className="w-4 h-4 text-emerald-400" />
                <span>Local Crash-Safety, Pre-Operation Backups &amp; Recovery Verification</span>
              </div>
              <p className="text-xs text-slate-400 font-mono">
                Primary State: {backupStatus.data_file_exists ? `${backupStatus.data_file_bytes.toLocaleString()} B` : 'Missing'} ·{' '}
                Shadow Last-Good: {backupStatus.last_good_exists ? `${backupStatus.last_good_bytes.toLocaleString()} B` : 'Pending'} ·{' '}
                Archives: {backupStatus.backups.length} ·{' '}
                Quarantined: {backupStatus.quarantined_files.length}
                {backupStatus.last_persist_at
                  ? ` · Last Atomic Flush: ${new Date(backupStatus.last_persist_at).toLocaleTimeString()}`
                  : ''}
              </p>
            </div>
            <span
              className={`text-xs font-mono font-semibold ${
                backupStatus.persistence_blocked_on_corruption || backupStatus.last_persist_error
                  ? 'text-rose-400'
                  : 'text-emerald-400'
              }`}
            >
              {backupStatus.persistence_blocked_on_corruption
                ? 'WRITE LOCKED ON CORRUPTION'
                : backupStatus.last_persist_error
                  ? 'PERSISTENCE WARNING'
                  : 'ATOMIC FSYNC + LAST-GOOD ACTIVE'}
            </span>
          </div>

          {backupStatus.last_persist_error && (
            <div className="p-3.5 rounded-lg bg-rose-950/30 border border-rose-500/40 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{backupStatus.last_persist_error}</span>
            </div>
          )}

          {backupStatus.last_recovery_event && (
            <div className="p-3.5 rounded-lg bg-amber-950/30 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  Startup Recovery Executed ({new Date(backupStatus.last_recovery_event.recovered_at).toLocaleString()})
                </p>
                <p className="font-mono text-[11px] text-amber-300 mt-0.5">
                  {backupStatus.last_recovery_event.details}
                </p>
              </div>
            </div>
          )}

          <form onSubmit={handleCreateBackup} className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={backupNote}
              onChange={(e) => setBackupNote(e.target.value)}
              maxLength={200}
              placeholder="Optional Owner backup note (e.g. before governance audit)"
              className="flex-1 min-w-[240px] px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
            <button
              type="submit"
              disabled={creatingBackup}
              className="px-4 py-2 text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{creatingBackup ? 'Creating Snapshot...' : 'Create Verified Backup'}</span>
            </button>
          </form>

          {activeVerificationReport && (
            <div
              className={`p-4 rounded-lg border text-xs space-y-3 ${
                activeVerificationReport.valid_and_recoverable
                  ? 'bg-emerald-950/20 border-emerald-500/40'
                  : 'bg-rose-950/25 border-rose-500/40'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                <div className="flex items-center gap-2 font-semibold text-slate-100">
                  {activeVerificationReport.valid_and_recoverable ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400" />
                  )}
                  <span className="font-mono">{activeVerificationReport.backup_id}</span>
                </div>
                <span
                  className={`font-mono font-semibold ${
                    activeVerificationReport.valid_and_recoverable ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {activeVerificationReport.valid_and_recoverable
                    ? 'VALID & RECOVERABLE'
                    : 'CORRUPT / NOT RECOVERABLE'}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {activeVerificationReport.checks.map((chk) => (
                  <div
                    key={chk.name}
                    className="p-2.5 rounded bg-slate-900/70 border border-slate-800 flex items-start gap-2"
                  >
                    {chk.passed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] font-semibold text-slate-200">{chk.name}</p>
                      <p className="text-[11px] text-slate-400 break-words">{chk.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2 text-xs">
            {backupStatus.backups.map((bk) => {
              const verifiedOk = bk.last_verification?.valid_and_recoverable;
              return (
                <div
                  key={bk.id}
                  className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                      <span className="text-cyan-300 font-semibold">{bk.trigger}</span>
                      <span className="text-slate-500">·</span>
                      <span className="text-slate-200">{new Date(bk.created_at).toLocaleString()}</span>
                      <span className="text-slate-500">·</span>
                      <span className="text-slate-400">
                        {bk.compressed_bytes.toLocaleString()}B gz / {bk.raw_bytes.toLocaleString()}B raw
                      </span>
                      <span className="text-slate-500">·</span>
                      <span className="text-slate-400">SHA256:{bk.state_sha256.slice(0, 10)}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 font-mono">
                      Users: {bk.counts.users} · Sectors: {bk.counts.sectors} · Descendants: {bk.counts.descendants} · Versions:{' '}
                      {bk.counts.version_history_total} · UCRE: {bk.counts.ucre_records} · Wallets: {bk.counts.recoin_wallets} · Ledger:{' '}
                      {bk.counts.recoin_ledger} · Checkpoints: {bk.counts.ecosystem_checkpoints}
                    </p>
                    {(bk.note || bk.pre_operation_action) && (
                      <p className="text-[11px] text-slate-300">
                        {bk.note ? `Note: ${bk.note}` : `Pre-op Hook: ${bk.pre_operation_action}`}
                      </p>
                    )}
                    {bk.last_verified_at && (
                      <p
                        className={`text-[11px] font-mono ${
                          verifiedOk ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        Last Verified: {new Date(bk.last_verified_at).toLocaleString()} —{' '}
                        {verifiedOk ? 'PASS (Recoverable)' : 'FAIL'}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleVerifyBackup(bk.id)}
                    disabled={verifyingBackupId === bk.id}
                    className="px-3 py-1.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 border border-cyan-500/40 text-cyan-300 rounded-lg font-mono text-xs whitespace-nowrap shrink-0"
                  >
                    {verifyingBackupId === bk.id ? 'Verifying...' : 'Verify Recoverability'}
                  </button>
                </div>
              );
            })}
            {backupStatus.backups.length === 0 && (
              <p className="text-slate-500 font-mono">
                No local backup archives created yet. Create a manual snapshot above or trigger any guarded governance action.
              </p>
            )}
          </div>

          {backupStatus.quarantined_files.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-2 text-xs">
              <p className="font-mono font-semibold text-amber-300">
                Quarantined Corrupt State Artifacts ({backupStatus.quarantined_files.length})
              </p>
              {backupStatus.quarantined_files.map((qf) => (
                <div
                  key={qf.filename}
                  className="p-2.5 rounded bg-rose-950/20 border border-rose-500/30 font-mono text-[11px] text-slate-300"
                >
                  <span className="text-rose-300 font-semibold">{qf.filename}</span> · {qf.size_bytes.toLocaleString()}B · SHA256:{' '}
                  {qf.sha256.slice(0, 12)} · {new Date(qf.quarantined_at).toLocaleString()} — {qf.reason}
                </div>
              ))}
            </div>
          )}

          {/* Stage 1A-2: Encrypted Off-Host Backup Export & Safe Staged Import/Restore */}
          <div className="pt-5 border-t border-slate-800 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Lock className="w-4 h-4 text-cyan-400" />
                  <span>Encrypted Off-Host Backup Export &amp; Safe Import Recovery</span>
                </div>
                <p className="text-xs text-slate-400 font-mono">
                  AES-256-GCM + scrypt (N=32768, r=8, p=1) · Zero server/API secrets included ·{' '}
                  {backupStatus.last_encrypted_export_at
                    ? `Last Export: ${new Date(backupStatus.last_encrypted_export_at).toLocaleTimeString()}`
                    : 'No export yet'}
                  {backupStatus.last_encrypted_restore_at
                    ? ` · Last Restore: ${new Date(backupStatus.last_encrypted_restore_at).toLocaleTimeString()}`
                    : ''}
                  {typeof backupStatus.active_staged_imports_count === 'number' &&
                  backupStatus.active_staged_imports_count > 0
                    ? ` · Staged Dry-Runs: ${backupStatus.active_staged_imports_count}`
                    : ''}
                </p>
              </div>
              <span className="text-xs font-mono text-cyan-300">OWNER OFF-HOST RECOVERY</span>
            </div>

            <div className="p-3.5 rounded-lg bg-amber-950/25 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                The recovery secret is NEVER saved on the server, inside the backup manifest, in
                logs, or in any database. Losing your recovery secret makes the encrypted backup
                permanently unrecoverable.
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
              {/* Encrypted Export Form */}
              <form
                onSubmit={handleExportEncryptedBackup}
                className="p-4 rounded-lg bg-slate-900/60 border border-slate-800 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-100 flex items-center gap-1.5">
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Export Encrypted Full-State Archive</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowExportSecret((prev) => !prev)}
                    className="text-slate-400 hover:text-slate-200 flex items-center gap-1 font-mono"
                  >
                    {showExportSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showExportSecret ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
                <input
                  type={showExportSecret ? 'text' : 'password'}
                  required
                  minLength={12}
                  value={exportPassphrase}
                  onChange={(e) => setExportPassphrase(e.target.value)}
                  placeholder="Recovery secret (min 12 chars, never stored)"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                />
                <input
                  type={showExportSecret ? 'text' : 'password'}
                  required
                  minLength={12}
                  value={exportConfirmPassphrase}
                  onChange={(e) => setExportConfirmPassphrase(e.target.value)}
                  placeholder="Confirm recovery secret"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                />
                <button
                  type="submit"
                  disabled={exportingEncrypted}
                  className="w-full px-4 py-2 font-semibold bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {exportingEncrypted
                      ? 'Encrypting & Exporting...'
                      : 'Export Encrypted Backup (.rebackup.json)'}
                  </span>
                </button>
                {lastExportMeta && (
                  <p className="font-mono text-[11px] text-emerald-300">
                    Downloaded {lastExportMeta.filename} ({lastExportMeta.encrypted_bytes.toLocaleString()} B ciphertext).
                  </p>
                )}
              </form>

              {/* Safe Isolated Dry-Run Import Form */}
              <form
                onSubmit={handlePreviewEncryptedImport}
                className="p-4 rounded-lg bg-slate-900/60 border border-slate-800 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-100 flex items-center gap-1.5">
                    <Upload className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Import &amp; Verify in Isolated Sandbox</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowImportSecret((prev) => !prev)}
                    className="text-slate-400 hover:text-slate-200 flex items-center gap-1 font-mono"
                  >
                    {showImportSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showImportSecret ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
                <label className="block">
                  <span className="sr-only">Encrypted backup file</span>
                  <input
                    type="file"
                    accept=".rebackup,.rebackup.json,.json"
                    onChange={(e) => void handleImportFileSelected(e)}
                    className="block w-full text-xs text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-slate-700 file:bg-slate-950 file:text-cyan-300 file:font-mono hover:file:bg-slate-800"
                  />
                </label>
                {importFileName && (
                  <p className="font-mono text-[11px] text-slate-400">
                    Selected: {importFileName} ({importBundleText.length.toLocaleString()} chars)
                  </p>
                )}
                <input
                  type={showImportSecret ? 'text' : 'password'}
                  required
                  value={importPassphrase}
                  onChange={(e) => setImportPassphrase(e.target.value)}
                  placeholder="Enter recovery secret to decrypt & verify"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                />
                <button
                  type="submit"
                  disabled={previewingImport}
                  className="w-full px-4 py-2 font-semibold bg-slate-950 hover:bg-slate-800 disabled:opacity-50 text-cyan-300 border border-cyan-500/40 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {previewingImport
                      ? 'Decrypting & Verifying...'
                      : 'Decrypt & Dry-Run Verify (No Live Changes)'}
                  </span>
                </button>
              </form>
            </div>

            {lastRestoreResult && (
              <div className="p-4 rounded-lg bg-emerald-950/25 border border-emerald-500/40 text-xs text-emerald-200 space-y-1">
                <p className="font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Encrypted Backup Restored &amp; Post-Restore Disk Verified</span>
                </p>
                <p className="font-mono text-[11px] text-emerald-300">
                  Restored: {lastRestoreResult.restored_backup_id} · Pre-Restore Backup:{' '}
                  {lastRestoreResult.pre_restore_backup_id} · Disk SHA256:{' '}
                  {lastRestoreResult.post_restore_file_sha256.slice(0, 12)} · Descendants:{' '}
                  {lastRestoreResult.post_restore_counts.descendants} · Versions:{' '}
                  {lastRestoreResult.post_restore_counts.version_history_total}
                </p>
              </div>
            )}

            {stagedPreview && (
              <div className="p-5 rounded-lg bg-slate-900/80 border border-amber-500/50 text-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <p className="font-mono font-semibold text-amber-300">
                      STAGED DRY-RUN VERIFIED — LIVE STATE UNCHANGED
                    </p>
                    <p className="font-mono text-[11px] text-slate-400 mt-0.5">
                      Backup: {stagedPreview.backup_id} · Schema v{stagedPreview.schema_version} · Payload SHA256:{' '}
                      {stagedPreview.payload_sha256.slice(0, 12)} · Expires:{' '}
                      {new Date(stagedPreview.expires_at).toLocaleTimeString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCancelStagedImport()}
                    className="px-3 py-1.5 bg-slate-950 border border-slate-700 text-slate-300 hover:text-slate-100 rounded-lg font-mono"
                  >
                    Cancel Staged Import
                  </button>
                </div>

                {stagedPreview.diff.warnings.length > 0 && (
                  <div className="p-3 rounded bg-amber-950/30 border border-amber-500/40 text-amber-200 space-y-1">
                    {stagedPreview.diff.warnings.map((w, idx) => (
                      <p key={idx} className="font-mono text-[11px]">
                        • {w}
                      </p>
                    ))}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-1.5 pr-4">Record Domain</th>
                        <th className="py-1.5 pr-4">Live</th>
                        <th className="py-1.5 pr-4">Backup</th>
                        <th className="py-1.5">Delta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {stagedPreview.diff.rows.map((row) => (
                        <tr key={row.label}>
                          <td className="py-1.5 pr-4 text-slate-200">{row.label}</td>
                          <td className="py-1.5 pr-4 text-slate-400 tabular-nums">{row.live_count}</td>
                          <td className="py-1.5 pr-4 text-cyan-300 tabular-nums">{row.backup_count}</td>
                          <td
                            className={`py-1.5 tabular-nums ${
                              row.delta === 0
                                ? 'text-slate-500'
                                : row.delta > 0
                                  ? 'text-emerald-400'
                                  : 'text-amber-300'
                            }`}
                          >
                            {row.delta > 0 ? `+${row.delta}` : row.delta}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {(stagedPreview.diff.descendants_in_backup_only.length > 0 ||
                  stagedPreview.diff.descendants_in_live_only.length > 0 ||
                  stagedPreview.diff.descendants_modified.length > 0) && (
                  <div className="p-3 rounded bg-slate-950/80 border border-slate-800 font-mono text-[11px] space-y-1">
                    {stagedPreview.diff.descendants_in_backup_only.length > 0 && (
                      <p className="text-emerald-300">
                        Restored from backup: {stagedPreview.diff.descendants_in_backup_only.join(', ')}
                      </p>
                    )}
                    {stagedPreview.diff.descendants_modified.length > 0 && (
                      <p className="text-cyan-300">
                        Version changes: {stagedPreview.diff.descendants_modified.join(', ')}
                      </p>
                    )}
                    {stagedPreview.diff.descendants_in_live_only.length > 0 && (
                      <p className="text-amber-300">
                        Only in live state (archived in pre-restore backup):{' '}
                        {stagedPreview.diff.descendants_in_live_only.join(', ')}
                      </p>
                    )}
                  </div>
                )}

                <form onSubmit={handleConfirmEncryptedRestore} className="space-y-3 pt-2 border-t border-slate-800">
                  <p className="text-slate-200">
                    To approve replacing live state (after an automatic pre-restore backup is saved),
                    type{' '}
                    <span className="font-mono text-amber-300 font-semibold">
                      {stagedPreview.required_confirmation_phrase}
                    </span>
                    :
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <input
                      type="text"
                      required
                      value={confirmRestorePhrase}
                      onChange={(e) => setConfirmRestorePhrase(e.target.value)}
                      placeholder={stagedPreview.required_confirmation_phrase}
                      className="flex-1 min-w-[260px] px-3 py-2 font-mono bg-slate-950 border border-amber-500/40 rounded-lg text-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={
                        restoringBackup ||
                        confirmRestorePhrase.trim() !== stagedPreview.required_confirmation_phrase
                      }
                      className="px-4 py-2 font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      {restoringBackup
                        ? 'Backing Up & Restoring...'
                        : 'Confirm & Restore Verified Backup'}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Global Ecosystem Policy Switches */}
      {policies && (
        <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
            <Sliders className="w-4 h-4 text-amber-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Global Security &amp; Commercialization Policies
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            {(
              [
                ['allow_new_descendants', 'Allow New Descendants (Loves)'],
                ['allow_protected_exports', 'Allow Protected Resource Exports'],
                ['allow_cross_user_sharing', 'Allow Cross-User Sharing'],
                ['allow_commercialization', 'Allow Commercialization'],
                ['allow_external_integrations', 'Allow External Integrations'],
                ['allow_quantum_hardware_connectors', 'Allow Physical QPU Hardware'],
                ['require_owner_approval_for_re', 'Require Owner Gate for Internal RE'],
                ['allow_afekaye_collective_answer', 'Allow AFEKAYE Collective Answer 2'],
                ['allow_will_assistant', 'Allow WILL Intelligence Assistant'],
                ['allow_social_external_bridges', 'Allow Social External Bridges'],
                ['allow_sponsorship_intelligence', 'Allow Sponsorship Intelligence'],
                ['allow_os_interoperability', 'Allow Universal OS Interoperability'],
              ] as const
            ).map(([key, label]) => {
              const active = Boolean(policies[key]);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleTogglePolicy(key, !active)}
                  className={`p-4 rounded-lg border text-left transition-colors flex items-center justify-between gap-3 ${
                    active
                      ? 'bg-emerald-950/25 border-emerald-700/60 text-slate-100'
                      : 'bg-slate-900/60 border-slate-800 text-slate-400'
                  }`}
                >
                  <span className="font-medium">{label}</span>
                  <span
                    className={`font-mono font-semibold ${
                      active ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {active ? 'ENABLED' : 'LOCKED'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {recoinSyncStatus && (
        <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-slate-100">
              RECOIN Shared Supabase Synchronization
            </h2>
            <span className={`font-mono ${recoinSyncStatus.initialized ? 'text-emerald-300' : recoinSyncStatus.enabled ? 'text-amber-300' : 'text-slate-400'}`}>
              {recoinSyncStatus.error ? 'RPC UNAVAILABLE' : recoinSyncStatus.initialized ? 'INITIALIZED' : recoinSyncStatus.enabled ? 'AWAITING OWNER SEED' : 'DISABLED'}
            </span>
          </div>
          <p className="text-slate-400">
            {recoinSyncStatus.error
              ? recoinSyncStatus.error
              : recoinSyncStatus.enabled
              ? recoinSyncStatus.initialized
                ? 'Shared wallet, ledger, Loved Ones and loan state is stored in Supabase with transactional revision checks.'
                : 'The cloud feature gate is enabled, but no cloud snapshot exists. Existing local RECOIN data remains unchanged until you explicitly initialize it.'
              : 'No RECOIN data is being sent to Supabase. The draft migration and separate Owner go-live approval are still required.'}
          </p>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-slate-300 font-mono">
            <span>Local revision: {recoinSyncStatus.local_revision}</span>
            {recoinSyncStatus.initialized && <span>Cloud revision: {recoinSyncStatus.cloud_revision ?? '—'}</span>}
            {recoinSyncStatus.local_counts && (
              <span>
                {recoinSyncStatus.local_counts.wallets} wallets · {recoinSyncStatus.local_counts.ledger_entries} ledger entries · {recoinSyncStatus.local_counts.relationships} relationships · {recoinSyncStatus.local_counts.loans} loans
              </span>
            )}
          </div>
          {recoinSyncStatus.enabled && recoinSyncStatus.available !== false && !recoinSyncStatus.initialized && (
            <button
              type="button"
              disabled={seedingRecoinSync}
              onClick={() => void handleInitializeRecoinCloudSync()}
              className="px-3 py-2 rounded-lg border border-amber-500/40 bg-amber-950/20 text-amber-200 disabled:opacity-50"
            >
              {seedingRecoinSync ? 'Initializing…' : 'Initialize Supabase from existing local RECOIN state'}
            </button>
          )}
        </section>
      )}

      {/* RECOIN Economic Governance Rules */}
      {recoinPolicy && (
        <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              RECOIN Economic Intelligence Rules
            </h2>
            <span className="font-mono text-amber-300">
              Daily Cap: {recoinPolicy.daily_user_cap} RECOIN · Balance Reward:{' '}
              {recoinPolicy.reward_per_verified_balance_eval}
            </span>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void handleUpdateRecoinPolicy({ enabled: !recoinPolicy.enabled })}
              className={`px-3 py-1.5 rounded-lg border font-mono ${
                recoinPolicy.enabled
                  ? 'bg-emerald-950/30 border-emerald-600/50 text-emerald-300'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              RECOIN Minting: {recoinPolicy.enabled ? 'ENABLED' : 'PAUSED'}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleUpdateRecoinPolicy({
                  reject_manufactured_disputes: !recoinPolicy.reject_manufactured_disputes,
                })
              }
              className="px-3 py-1.5 rounded-lg border bg-slate-900 border-slate-700 text-cyan-300 font-mono"
            >
              Reject Manufactured Disputes:{' '}
              {recoinPolicy.reject_manufactured_disputes ? 'ACTIVE' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() =>
                void handleUpdateRecoinPolicy({
                  reject_spam_and_duplicates: !recoinPolicy.reject_spam_and_duplicates,
                })
              }
              className="px-3 py-1.5 rounded-lg border bg-slate-900 border-slate-700 text-cyan-300 font-mono"
            >
              Anti-Spam Dedupe: {recoinPolicy.reject_spam_and_duplicates ? 'ACTIVE' : 'OFF'}
            </button>
          </div>
        </section>
      )}

      {/* Users ("Loves") Provisioning & Granular Permissions */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-6">
        <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
          <UserPlus className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-base font-semibold text-slate-100">
            Authorized Loves &amp; Capability Matrix
          </h2>
        </div>

        <form onSubmit={handleProvisionLove} className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Email</label>
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="researcher@recursive.earth"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Display Name</label>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Dr. Lin"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Role</label>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as 'love' | 'steward' | 'restricted')}
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="love">Love</option>
              <option value="steward">Steward</option>
              <option value="restricted">Restricted</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Password (min 8)</label>
            <div className="relative">
              <input
                type={showNewPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pl-3 pr-9 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((prev) => !prev)}
                aria-label={showNewPassword ? 'Hide provisioned password' : 'Show provisioned password'}
                title={showNewPassword ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-100"
              >
                {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={newCanRe}
                onChange={(e) => setNewCanRe(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-cyan-500"
              />
              <span>RE</span>
            </label>
            <button
              type="submit"
              className="flex-1 px-3 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg whitespace-nowrap"
            >
              Provision
            </button>
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2.5 pr-4 font-medium">User</th>
                <th className="py-2.5 px-3 font-medium">Role</th>
                <th className="py-2.5 px-3 font-medium">Descendant</th>
                <th className="py-2.5 px-3 font-medium">Reverse Eng.</th>
                <th className="py-2.5 px-3 font-medium">Quantum Sim</th>
                <th className="py-2.5 px-3 font-medium">WILL</th>
                <th className="py-2.5 px-3 font-medium">GAME</th>
                <th className="py-2.5 px-3 font-medium">RECOIN</th>
                <th className="py-2.5 px-3 font-medium">ATOMIC</th>
                <th className="py-2.5 px-3 font-medium">External Share</th>
                <th className="py-2.5 px-3 font-medium">Export Protected</th>
                <th className="py-2.5 pl-3 font-medium text-right">Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 pr-4">
                    <div className="font-medium text-slate-100">{u.display_name}</div>
                    <div className="font-mono text-slate-500">{u.email}</div>
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-300">{u.role}</td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_create_descendant')}
                      className={`font-mono ${
                        u.permissions.can_create_descendant === true ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_create_descendant === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_use_reverse_engineering')}
                      className={`font-mono ${
                        u.permissions.can_use_reverse_engineering === true
                          ? 'text-emerald-400'
                          : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_use_reverse_engineering === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_run_quantum_sim')}
                      className={`font-mono ${
                        u.permissions.can_run_quantum_sim === true ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_run_quantum_sim === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_use_will')}
                      className={`font-mono ${
                        u.permissions.can_use_will === true ? 'text-teal-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_use_will === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_access_game_sector')}
                      className={`font-mono ${
                        u.permissions.can_access_game_sector === true ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_access_game_sector === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_access_recoin')}
                      className={`font-mono ${
                        u.permissions.can_access_recoin === true ? 'text-amber-300' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_access_recoin === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_access_atomic_earth')}
                      className={`font-mono ${
                        u.permissions.can_access_atomic_earth === true ? 'text-cyan-300' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_access_atomic_earth === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_share_external')}
                      className={`font-mono ${
                        u.permissions.can_share_external === true ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_share_external === true ? 'Allow' : 'Deny'}
                    </button>
                  </td>
                  <td className="py-3 px-3">
                    <button
                      type="button"
                      disabled={u.role === 'owner'}
                      onClick={() => handleToggleUserPermission(u, 'can_export_protected')}
                      className={`font-mono ${
                        u.permissions.can_export_protected === true ? 'text-amber-400' : 'text-slate-500'
                      }`}
                    >
                      {u.permissions.can_export_protected === true ? 'Allow' : 'Locked'}
                    </button>
                  </td>
                  <td className="py-3 pl-3 text-right">
                    {u.role === 'owner' ? (
                      <span className="font-mono text-amber-400">Original Owner</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleToggleSuspend(u)}
                        className="px-2.5 py-1 bg-slate-900 border border-slate-700 rounded text-slate-300 hover:border-rose-500"
                      >
                        {u.role === 'suspended' ? 'Restore' : 'Suspend'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Owner Strong Identity / WebAuthn Face-ID Metadata (Device Enclave Only) */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Fingerprint className="w-4 h-4 text-emerald-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Owner Strong Identity / WebAuthn Face-ID Passkeys
            </h2>
          </div>
          <span className="font-mono text-emerald-400">
            Biometric Storage: Device Enclave Only (Never Stored Server-Side)
          </span>
        </div>

        <form onSubmit={handleRegisterPasskeyMeta} className="flex flex-wrap gap-3">
          <input
            type="text"
            required
            value={passkeyLabel}
            onChange={(e) => setPasskeyLabel(e.target.value)}
            placeholder="Passkey / Face-ID device label"
            className="flex-1 min-w-[240px] px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold rounded-lg"
          >
            Register Device-Enclave Passkey Metadata
          </button>
        </form>

        <div className="space-y-2">
          {passkeys.map((pk) => (
            <div
              key={pk.id}
              className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3 font-mono"
            >
              <div>
                <p className="text-slate-100 font-semibold">{pk.label}</p>
                <p className="text-[11px] text-slate-400">
                  RP ID: {pk.rp_id} · Storage: {pk.biometric_storage} · Added:{' '}
                  {new Date(pk.created_at).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRemovePasskeyMeta(pk.id)}
                className="px-2.5 py-1 rounded bg-slate-950 border border-rose-500/40 text-rose-300 flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove</span>
              </button>
            </div>
          ))}
          {passkeys.length === 0 && (
            <p className="text-slate-500">
              No device-enclave WebAuthn passkeys registered yet. Password + HMAC session authority
              remains intact; optional device passkey metadata can be registered above.
            </p>
          )}
        </div>
      </section>

      {/* Sector Architecture Governance */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
          <Layers className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-base font-semibold text-slate-100">
            Sector Architecture &amp; Access Control
          </h2>
        </div>

        <form onSubmit={handleCreateSector} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Sector Code</label>
            <input
              type="text"
              required
              value={secCode}
              onChange={(e) => setSecCode(e.target.value)}
              placeholder="BIO-COMPUTE"
              className="w-full px-3 py-2 text-xs font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Sector Name</label>
            <input
              type="text"
              required
              value={secName}
              onChange={(e) => setSecName(e.target.value)}
              placeholder="Biocomputing Lab"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Mandate</label>
            <input
              type="text"
              required
              value={secDesc}
              onChange={(e) => setSecDesc(e.target.value)}
              placeholder="Sector scope and verification rules"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            />
          </div>
          <div className="flex gap-2">
            <select
              value={secPolicy}
              onChange={(e) => setSecPolicy(e.target.value as 'authorized_loves' | 'owner_only')}
              className="px-2 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="authorized_loves">Loves</option>
              <option value="owner_only">Owner Only</option>
            </select>
            <button
              type="submit"
              className="px-3 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg whitespace-nowrap"
            >
              Add Sector
            </button>
          </div>
        </form>

        <div className="divide-y divide-slate-800/70 text-xs">
          {sectors.map((s) => (
            <div key={s.id} className="py-3 flex flex-wrap items-center justify-between gap-4">
              <div>
                <span className="font-mono text-cyan-400">{s.code}</span>
                <span className="text-slate-200 font-semibold ml-2">{s.name}</span>
                <span className="text-slate-500 ml-2 font-mono">v{s.architecture_version}</span>
              </div>
              <button
                type="button"
                onClick={() => handleToggleSectorLock(s)}
                className="px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-300 hover:border-amber-500 font-mono"
              >
                {s.status === 'locked_owner_only' ? 'Unlock for Loves' : 'Lock Owner-Only'}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Complete Immutable Audit Trail */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
          <FileCheck2 className="w-4 h-4 text-cyan-400" />
          <h2 className="font-display text-base font-semibold text-slate-100">
            Full Security Audit Log ({auditLogs.length})
          </h2>
        </div>
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 text-xs">
          {auditLogs.map((log) => (
            <div key={log.id} className="py-2.5 flex flex-wrap items-baseline justify-between gap-3">
              <div className="space-x-2">
                <span className="font-mono text-slate-500 tabular-nums">
                  {new Date(log.created_at).toLocaleTimeString()}
                </span>
                <span
                  className={`font-mono font-semibold ${
                    log.outcome === 'denied' ? 'text-rose-400' : 'text-cyan-400'
                  }`}
                >
                  {log.event_type}
                </span>
                <span className="text-slate-300">{log.actor_email}</span>
                <span className="text-slate-400">— {log.details}</span>
              </div>
              <span className="font-mono text-slate-500">{log.outcome}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
