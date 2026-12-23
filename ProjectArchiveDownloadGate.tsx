import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, CheckCircle2, AlertTriangle, ArrowLeft, LogOut, ShieldCheck } from 'lucide-react';
import { getAuthToken } from '../lib/api';
import type { EcosystemUser } from '../types/recursiveEarth';

interface ProjectArchiveDownloadGateProps {
  user: EcosystemUser;
  onEnterDesktop: () => void;
  onSignOut: () => Promise<void>;
}

export const ProjectArchiveDownloadGate: React.FC<ProjectArchiveDownloadGateProps> = ({
  user,
  onEnterDesktop,
  onSignOut,
}) => {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadMeta, setDownloadMeta] = useState<{
    filename: string;
    bytes: number;
    fileCount: string | null;
    sha256: string | null;
  } | null>(null);
  const startedRef = useRef(false);

  const triggerDownload = useCallback(async () => {
    if (user.role !== 'owner') return;
    setDownloading(true);
    setError(null);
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
        throw new Error(errData.error || `Download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const filenameMatch = /filename="([^"]+)"/.exec(disposition);
      const filename =
        filenameMatch?.[1] ||
        `recursive-earth-project-${new Date().toISOString().slice(0, 10)}.zip`;
      const fileCount = res.headers.get('X-Archive-File-Count');
      const sha256 = res.headers.get('X-Archive-Sha256')?.toLowerCase() || null;
      const authorizationId = res.headers.get('X-Owner-Proof-Authorization-Id');
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || !authorizationId) {
        throw new Error('The archive response is missing its digest-bound Owner acknowledgement metadata.');
      }

      const digestBuffer = await window.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      const actualDigest = Array.from(new Uint8Array(digestBuffer))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      if (actualDigest !== sha256) {
        throw new Error('The downloaded archive failed SHA-256 verification; no delivery acknowledgement was sent.');
      }

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);

      const acknowledgement = await fetch('/api/owner/project-archive/acknowledge', {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authorization_id: authorizationId,
          archive_id: filename,
          sha256,
          bytes: blob.size,
        }),
      });
      if (!acknowledgement.ok) {
        const ackError = (await acknowledgement.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          ackError.error ||
          'Archive bytes were received and verified, but the durable Owner acknowledgement remains pending_unknown.',
        );
      }
      const acknowledgementResult = (await acknowledgement.json()) as { state?: string };
      if (acknowledgementResult.state !== 'completed') {
        throw new Error('Archive bytes were verified, but the durable Owner proof is not yet completed.');
      }

      setDownloadMeta({
        filename,
        bytes: blob.size,
        fileCount,
        sha256,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download full project ZIP.');
    } finally {
      setDownloading(false);
    }
  }, [user.role]);

  useEffect(() => {
    if (user.role === 'owner' && !startedRef.current) {
      startedRef.current = true;
      void triggerDownload();
    }
  }, [user.role, triggerDownload]);

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-100 flex flex-col">
      <header className="flex items-center justify-between gap-4 px-8 py-5 border-b border-slate-800/80">
        <span className="font-display text-lg font-bold tracking-tight text-slate-100">
          Recursive Earth · Project Archive Download
        </span>
        <div className="flex items-center gap-3">
          <span className="text-xs font-mono text-slate-400">{user.email}</span>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="px-3 py-1.5 text-xs bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 rounded-lg flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-xl bg-[#0D111A] border border-slate-800 rounded-2xl p-8 space-y-6">
          {user.role !== 'owner' ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-rose-400">
                <AlertTriangle className="w-5 h-5" />
                <h1 className="font-display text-xl font-semibold">Owner Authority Required</h1>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                Signed in as <span className="font-mono text-slate-100">{user.email}</span> (
                {user.role}). Only the verified Original Owner account is permitted to download the
                full Recursive Earth project ZIP archive.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={onEnterDesktop}
                  className="px-4 py-2 text-xs font-medium bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg flex items-center gap-2"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Open Recursive Earth Desktop</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center gap-2.5 text-cyan-300">
                <ShieldCheck className="w-5 h-5" />
                <h1 className="font-display text-xl font-semibold text-slate-50">
                  Recursive Earth Full Project ZIP
                </h1>
              </div>

              <p className="text-sm text-slate-400 leading-relaxed">
                Your Owner session is verified. The full project ZIP includes application source
                code and configuration templates while excluding environment secrets, runtime state,
                and local backup vaults.
              </p>

              {error && (
                <div className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {downloadMeta && (
                <div className="p-4 rounded-xl bg-emerald-950/20 border border-emerald-500/40 space-y-1.5 text-xs">
                  <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Archive received, SHA-256 verified and acknowledged</span>
                  </div>
                  <p className="font-mono text-slate-200 break-all">{downloadMeta.filename}</p>
                  <p className="font-mono text-slate-400">
                    Size: {downloadMeta.bytes.toLocaleString()} bytes
                    {downloadMeta.fileCount ? ` · Files: ${downloadMeta.fileCount}` : ''}
                  </p>
                  {downloadMeta.sha256 && (
                    <p className="font-mono text-[11px] text-slate-400 break-all">
                      SHA-256: {downloadMeta.sha256}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void triggerDownload()}
                  disabled={downloading}
                  className="px-4 py-2.5 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {downloading
                      ? 'Building Project ZIP...'
                      : downloadMeta
                        ? 'Download Project ZIP Again'
                        : 'Download Project ZIP'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onEnterDesktop}
                  className="px-4 py-2.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg flex items-center gap-2"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Enter Recursive Earth Desktop</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
