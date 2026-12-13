'use strict';

/*
 * Linux-only, test/development archive broker. Health and v2 describe/verify
 * IPC are enabled only after archive recovery and the durable v2 nonce ledger
 * have been validated. This is not a production caller or Owner-session adapter.
 * The socket is either created by the native acceptor for CI or inherited
 * from a systemd .socket unit (LISTEN_PID/LISTEN_FDS); no Node-private fields.
 */
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { NativeReceiptArchive, withNativeWriterLock, withNativeReadLease } = require('./nativeReceiptArchive.cjs');
const { replay, recover } = require('./nativeArchiveQuarantineJournal.cjs');
const { createArchiveSnapshotV2, parseJsonStrict } = require('./nativeArchiveSnapshotV2.cjs');
const { createArchiveOwnerCapabilityV2 } = require('./nativeArchiveOwnerCapabilityV2.cjs');
const { readOutcomeLedgerV2, appendOutcomeV2, resolveStatusV2 } = require('./nativeArchiveOutcomeV2.cjs');
const fs = require('node:fs');

const MAX_REQUEST_BYTES = 4096;
const MAX_CONNECTIONS = 32;

async function prepareArchive({ native, rootPath, enableOwnerV2 = false }) {
  const archive = await NativeReceiptArchive.open(native, rootPath);
  let quarantine, journal, capabilityJournal, outcomeDirectory;
  try {
    const rootNames = await archive.root.listAsync();
    const requiredDirectories = ['quarantine', 'journal'];
    if (enableOwnerV2) requiredDirectories.push('capability-journal-v2', 'capability-outcome-v2');
    for (const name of requiredDirectories) {
      if (!rootNames.includes(name)) await archive.root.mkdirAsync(name, 0o700);
    }
    await archive.root.syncAsync();
    quarantine = await archive.root.openChildAsync('quarantine');
    journal = await archive.root.openChildAsync('journal');
    if (enableOwnerV2) {
      capabilityJournal = await archive.root.openChildAsync('capability-journal-v2');
      outcomeDirectory = await archive.root.openChildAsync('capability-outcome-v2');
    }
    await archive.root.assertPrivate();
    await quarantine.assertPrivate();
    await journal.assertPrivate();
    if (capabilityJournal) await capabilityJournal.assertPrivate();
    if (outcomeDirectory) await outcomeDirectory.assertPrivate();
    if (outcomeDirectory) {
      const outcomes = await readOutcomeLedgerV2(outcomeDirectory);
      if (outcomes.status !== 'clean') throw new Error('outcome_journal_' + outcomes.status);
    }
    const layout = { archive: archive.root, quarantine, journal };

    // Take the native writer fence first. It safely reclaims a prior
    // process's abandoned writer marker and drains/reaps stale reader leases.
    // Verify through the unlocked primitive only while this fence is held;
    // calling verify() here would attempt to acquire a reader lease behind
    // our own writer marker and deadlock.
    const state = await withNativeWriterLock(archive.root, async () => {
      const verified = await archive.verifyUnlocked();
      let observed = await replay(layout);
      if (observed.status === 'moved_uncommitted') {
        const expectedGeneration = observed.records[0].manifestGeneration;
        if (verified.generation !== expectedGeneration) {
          return { ...observed, status: 'manifest_generation_mismatch', cleanupEnabled: false };
        }
        observed = await recover(layout);
      }
      if (observed.status === 'moved' || observed.status === 'empty') {
        if (observed.records?.length &&
            verified.generation !== observed.records[0].manifestGeneration) {
          return { ...observed, status: 'manifest_generation_mismatch', cleanupEnabled: false };
        }
        return { status: observed.status, manifestGeneration: verified.generation, cleanupEnabled: false };
      }
      return { status: observed.status, cleanupEnabled: false };
    }, { recoverStaleReaders: true });
    return { archive, quarantine, journal, capabilityJournal, outcomeDirectory, state,
      readOnly: state.status !== 'empty' && state.status !== 'moved' };
  } catch (error) {
    try { await outcomeDirectory?.closeAsync(); } catch {}
    try { await capabilityJournal?.closeAsync(); } catch {}
    try { await journal?.closeAsync(); } catch {}
    try { await quarantine?.closeAsync(); } catch {}
    try { await archive.root.closeAsync(); } catch {}
    throw error;
  }
}


function safeResponse(socket, response) {
  if (!socket.destroyed) socket.end(JSON.stringify(response) + '\n');
}

function createArchiveService({ native, acceptor, rootPath, socketPath, allowedUid, allowedGid, ownerV2 }) {
  if (process.platform !== 'linux') throw new Error('archive_service_linux_only');
  if (!Number.isSafeInteger(allowedUid) || allowedUid < 1 || allowedUid === process.getuid()) {
    throw new Error('archive_service_client_uid_must_be_distinct_nonroot');
  }
  if (!Number.isSafeInteger(allowedGid) || allowedGid < 0) throw new Error('archive_service_client_gid_required');
  if (typeof rootPath !== 'string' || !rootPath.startsWith('/')) throw new Error('archive_service_absolute_root_required');
  if (socketPath && !socketPath.startsWith('/')) throw new Error('archive_service_absolute_socket_required');

  let resources;
  let ownerCapability;
  let ownerV2Keys;
  let listenerFd = -1;
  let acceptTask;
  let stopping = false;
  let activeConnections = 0;
  const seenRequestIds = new Set();

  function handleConnection(accepted) {
    if (activeConnections >= MAX_CONNECTIONS) {
      try { acceptor.close(accepted.fd); } catch {}
      return;
    }
    activeConnections++;
    const socket = new net.Socket({ fd: accepted.fd, readable: true, writable: true, allowHalfOpen: true });
    let requestHandled = false;
    socket.once('close', () => { activeConnections--; });
    socket.once('error', () => {});
    socket.setTimeout(3000, () => socket.destroy());

    // Credentials were captured by SO_PEERCRED in the native accept worker,
    // before the accepted descriptor was exposed to JavaScript.
    if (accepted.uid !== allowedUid || accepted.gid !== allowedGid ||
        accepted.uid === process.getuid() || accepted.pid <= 0) {
      safeResponse(socket, { ok: false, error: 'peer_not_authorized' });
      return;
    }

    let bytes = Buffer.alloc(0);
    socket.on('data', chunk => {
      if (requestHandled) return;
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > MAX_REQUEST_BYTES) {
        requestHandled = true;
        safeResponse(socket, { ok: false, error: 'request_too_large' });
        return;
      }
      const newline = bytes.indexOf(0x0a);
      if (newline < 0) return;
      requestHandled = true;
      if (newline !== bytes.length - 1) {
        safeResponse(socket, { ok: false, error: 'trailing_request_data' });
        return;
      }
      const raw = bytes.subarray(0, newline).toString('utf8');
      let request;
      try { request = parseJsonStrict(raw, 'invalid_request_shape'); }
      catch { safeResponse(socket, { ok: false, error: 'invalid_request_shape' }); return; }
      if (!request || typeof request !== 'object' || Array.isArray(request) || JSON.stringify(request) !== raw) {
        safeResponse(socket, { ok: false, error: 'invalid_request_shape' }); return;
      }
      const requestId = request.id;
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      const v1Health = Object.keys(request).join(',') === 'version,id,op' && request.version === 1 && uuid.test(requestId || '') && request.op === 'health';
      const v2Describe = Object.keys(request).join(',') === 'version,id,op' && request.version === 2 && uuid.test(requestId || '') && request.op === 'describe';
      const v2Verify = Object.keys(request).join(',') === 'version,id,op,snapshotId,capability' && request.version === 2 && uuid.test(requestId || '') && request.op === 'verify' && uuid.test(request.snapshotId || '') && request.capability && typeof request.capability === 'object' && !Array.isArray(request.capability);
      const v2Status = Object.keys(request).join(',') === 'version,id,op,authorization' && request.version === 2 && uuid.test(requestId || '') && request.op === 'status' && request.authorization && typeof request.authorization === 'object' && !Array.isArray(request.authorization);
      if (!v1Health && !v2Describe && !v2Verify && !v2Status) {
        safeResponse(socket, { ok: false, error: 'invalid_request_shape' }); return;
      }
      if (seenRequestIds.has(requestId)) {
        safeResponse(socket, { ok: false, error: 'replayed_request_id' }); return;
      }
      if (seenRequestIds.size >= 8192) {
        safeResponse(socket, { ok: false, error: 'request_id_window_full' }); return;
      }
      seenRequestIds.add(requestId);
      if (v1Health) {
        safeResponse(socket, { ok: true, id: requestId, ready: true,
          mode: resources.readOnly ? 'read_only_unresolved' : 'read_only',
          recovery: resources.state.status, cleanupEnabled: false });
        return;
      }
      if (resources.readOnly || !ownerCapability || !ownerV2Keys) {
        safeResponse(socket, { ok: false, id: requestId, error: resources.readOnly ? 'archive_service_read_only' : 'owner_v2_not_configured' });
        return;
      }
      Promise.resolve().then(async () => {
        if (v2Describe) return ownerCapability.describe();
        if (v2Status) return withNativeReadLease(resources.archive.root, () => resolveStatusV2({
          authorization: request.authorization, publicKeys: ownerV2Keys,
          expected: { issuer: ownerV2.issuer, audience: ownerV2.audience,
            ownerSubject: ownerV2.ownerSubject, archiveId: ownerV2.archiveId },
          nonceLedger: ownerCapability, outcomeDirectory: resources.outcomeDirectory
        }));
        try {
          const result = await ownerCapability.verify({ version: 2, operation: 'archive.verify', snapshotId: request.snapshotId, capability: request.capability });
          const consumedState = await ownerCapability.readLedger();
          const consumed = consumedState.records.find(r => r.authorizationId === result.capabilityReceipt.authorizationId);
          if (!consumed) throw new Error('outcome_consumed_record_missing');
          const terminal = await appendOutcomeV2({ directory: resources.outcomeDirectory, lockRoot: resources.archive.root,
            nonceLedger: ownerCapability, consumed, outcome: 'verified',
            verificationReceiptSha256: require('node:crypto').createHash('sha256').update(JSON.stringify(result)).digest('hex'),
            fault: async stage => {
              if (ownerV2.outcomeFaultStage === stage && ownerV2.outcomeFaultMarker) {
                fs.writeFileSync(ownerV2.outcomeFaultMarker, stage + '\\n', { flag: 'wx', mode: 0o600 });
                process.kill(process.pid, 'SIGKILL');
              }
            } });
          return { ...result, outcomeReceipt: terminal };
        } catch (error) {
          const payload = request.capability?.payload;
          const failureCode = String(error.code || error.message || '');
          const deterministicVerificationFailure = /^(snapshot_(entry_identity_changed|manifest_changed|segment_set_changed)|segment_(digest_mismatch|invalid_json|incomplete_trailing_record|record_invalid|record_too_large|size_exceeded)|duplicate_transaction_id)$/.test(failureCode);
          if (deterministicVerificationFailure && payload && typeof payload.authorizationId === 'string') {
            const consumedState = await ownerCapability.readLedger();
            const consumed = consumedState.status === 'clean' && consumedState.records.find(r => r.authorizationId === payload.authorizationId);
            if (consumed) {
              const crypto = require('node:crypto');
              const evidence = crypto.createHash('sha256').update(failureCode).digest('hex');
              await appendOutcomeV2({ directory: resources.outcomeDirectory, lockRoot: resources.archive.root,
                nonceLedger: ownerCapability, consumed, outcome: 'failed',
                failureCode: failureCode.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0,96) || 'verification_failed',
                failureEvidenceSha256: evidence });
            }
          }
          throw error;
        }
      }).then(result => safeResponse(socket, { ok: true, id: requestId, result }))
        .catch(error => safeResponse(socket, { ok: false, id: requestId, error: String(error.code || error.message || 'archive_operation_failed') }));
    });
  }

  async function acceptLoop() {
    while (!stopping) {
      let accepted;
      try { accepted = await acceptor.acceptOnce(listenerFd, 200); }
      catch (error) {
        if (stopping) break;
        throw error;
      }
      if (accepted) handleConnection(accepted);
    }
  }

  return {
    async start() {
      if (process.getuid() === 0 || process.geteuid() === 0) throw new Error('archive_service_must_not_run_as_root');
      resources = await prepareArchive({ native, rootPath, enableOwnerV2: Boolean(ownerV2) });
      if (ownerV2 && !resources.readOnly) {
        const snapshotManager = createArchiveSnapshotV2({ native, rootPath, archiveId: ownerV2.archiveId });
        ownerV2Keys = ownerV2.publicKeys;
        ownerCapability = createArchiveOwnerCapabilityV2({
          snapshotManager, journalDirectory: resources.capabilityJournal,
          publicKeys: ownerV2.publicKeys, archiveId: ownerV2.archiveId,
          issuer: ownerV2.issuer, audience: ownerV2.audience, ownerSubject: ownerV2.ownerSubject,
          fault: async (stage, context) => {
            if (stage === 'v2_capability_consumed_durable_before_verify' && ownerV2.faultMarker && ownerV2.faultAuthorizationId && context?.payload?.authorizationId === ownerV2.faultAuthorizationId) {
              try { fs.writeFileSync(ownerV2.faultMarker, 'consumed\\n', { flag: 'wx', mode: 0o600 }); process.kill(process.pid, 'SIGKILL'); }
              catch (error) { if (error.code !== 'EEXIST') throw error; }
            }
          }
        });
        await ownerCapability.start();
      }
      if (process.env.LISTEN_FDS !== undefined || process.env.LISTEN_PID !== undefined) {
        if (Number(process.env.LISTEN_PID) !== process.pid || Number(process.env.LISTEN_FDS) !== 1) {
          throw new Error('systemd_socket_activation_environment_invalid');
        }
        listenerFd = acceptor.adoptListener(3);
      } else {
        if (!socketPath) throw new Error('archive_service_socket_path_required_without_activation');
        listenerFd = acceptor.listen(socketPath, 0o660, allowedGid);
      }
      acceptTask = acceptLoop();
      if (process.env.NOTIFY_SOCKET) {
        const notify = spawnSync('/usr/bin/systemd-notify', ['--ready', '--status=archive recovery: ' + resources.state.status], { encoding: 'utf8' });
        if (notify.error || notify.status !== 0) throw new Error('systemd_readiness_notification_failed');
      }
      return resources.state;
    },
    async stop() {
      stopping = true;
      if (process.env.NOTIFY_SOCKET) {
        const notify = spawnSync('/usr/bin/systemd-notify', ['--stopping'], { encoding: 'utf8' });
        if (notify.error || notify.status !== 0) process.stderr.write('archive_service_stopping_notification_failed\n');
      }
      try { await acceptTask; } catch {}
      if (listenerFd >= 0) {
        acceptor.close(listenerFd);
        listenerFd = -1;
      }
      try { await ownerCapability?.stop(); } catch {}
      for (const key of ['outcomeDirectory', 'capabilityJournal', 'journal', 'quarantine']) {
        try { await resources?.[key].closeAsync(); } catch {}
      }
      try { await resources?.archive.root.closeAsync(); } catch {}
    }
  };
}

async function main() {
  const addonPath = process.env.RE_ARCHIVE_DIRFD_ADDON;
  const acceptorPath = process.env.RE_ARCHIVE_ACCEPTOR_ADDON;
  const rootPath = process.env.RE_ARCHIVE_ROOT;
  const socketPath = process.env.RE_ARCHIVE_SOCKET;
  const allowedUid = Number(process.env.RE_ARCHIVE_ALLOWED_UID);
  const allowedGid = Number(process.env.RE_ARCHIVE_ALLOWED_GID);
  let ownerV2;
  if (process.env.RE_ARCHIVE_OWNER_V2_ENABLED === '1') {
    const keyId = process.env.RE_ARCHIVE_OWNER_KEY_ID;
    const publicKeyPath = process.env.RE_ARCHIVE_OWNER_PUBLIC_KEY;
    if (!keyId || !publicKeyPath) throw new Error('archive_owner_v2_key_configuration_missing');
    ownerV2 = { publicKeys: { [keyId]: fs.readFileSync(publicKeyPath, 'utf8') },
      archiveId: process.env.RE_ARCHIVE_ID, issuer: process.env.RE_ARCHIVE_OWNER_ISSUER,
      audience: process.env.RE_ARCHIVE_OWNER_AUDIENCE, ownerSubject: process.env.RE_ARCHIVE_OWNER_SUBJECT,
      faultMarker: process.env.RE_ARCHIVE_FAULT_MARKER || null,
      faultAuthorizationId: process.env.RE_ARCHIVE_FAULT_AUTHORIZATION_ID || null,
      outcomeFaultStage: process.env.RE_ARCHIVE_OUTCOME_FAULT_STAGE || null,
      outcomeFaultMarker: process.env.RE_ARCHIVE_OUTCOME_FAULT_MARKER || null };
  }
  if (!addonPath || !acceptorPath || !rootPath) throw new Error('archive_service_configuration_missing');
  const service = createArchiveService({
    native: require(addonPath),
    acceptor: require(acceptorPath),
    rootPath, socketPath, allowedUid, allowedGid, ownerV2
  });
  const state = await service.start();
  process.stdout.write(JSON.stringify({ event: 'archive_service_ready', recovery: state.status, cleanupEnabled: false }) + '\n');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await service.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (require.main === module) main().catch(error => {
  process.stderr.write('archive_service_start_failed: ' + String(error.message || error) + '\n');
  process.exit(1);
});

module.exports = { createArchiveService, prepareArchive };
