'use strict';

/*
 * Linux-only, test/development archive broker. It is intentionally limited to
 * health + read-only verify. Quarantine/cleanup and restore-commit are absent.
 * The archive root is configuration owned by the service manager, never IPC.
 */
const fs = require('node:fs');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { NativeReceiptArchive, withNativeWriterLock } = require('./nativeReceiptArchive.cjs');
const { replay, recover } = require('./nativeArchiveQuarantineJournal.cjs');

const MAX_REQUEST_BYTES = 4096;
const MAX_CONNECTIONS = 32;

function peerFd(socket) {
  const fd = socket && socket._handle && socket._handle.fd;
  if (!Number.isInteger(fd) || fd < 0) throw new Error('peer_socket_fd_unavailable_fail_closed');
  return fd;
}

async function prepareArchive({ native, rootPath }) {
  const archive = await NativeReceiptArchive.open(native, rootPath);
  let quarantine, journal;
  try {
    const rootNames = await archive.root.listAsync();
    for (const name of ['quarantine', 'journal']) {
      if (!rootNames.includes(name)) await archive.root.mkdirAsync(name, 0o700);
    }
    await archive.root.syncAsync();
    quarantine = await archive.root.openChildAsync('quarantine');
    journal = await archive.root.openChildAsync('journal');
    await archive.root.assertPrivate();
    await quarantine.assertPrivate();
    await journal.assertPrivate();
    const layout = { archive: archive.root, quarantine, journal };

    // Validate the authoritative archive before taking the writer marker.
    // verify() obtains a reader lease, so it must not run inside the writer
    // critical section. No IPC listener exists yet and the service UID is
    // the only untrusted-process-excluded archive principal.
    const verified = await archive.verify();
    const state = await withNativeWriterLock(archive.root, async () => {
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
    });
    return { archive, quarantine, journal, state,
      readOnly: state.status !== 'empty' && state.status !== 'moved' };
  } catch (error) {
    try { await journal?.closeAsync(); } catch {}
    try { await quarantine?.closeAsync(); } catch {}
    try { await archive.root.closeAsync(); } catch {}
    throw error;
  }
}

function safeResponse(socket, response) {
  if (socket.destroyed) return;
  // pauseOnConnect is used so credentials are checked before request bytes;
  // resume before writing a denial or response to flush the half-duplex close.
  process.stderr.write('archive_ipc_response:' + (response.error || 'ok') + '\n');
  socket.resume();
  socket.end(JSON.stringify(response) + '\n');
}

function createArchiveService({ native, peercred, rootPath, socketPath, allowedUid, allowedGid }) {
  if (process.platform !== 'linux') throw new Error('archive_service_linux_only');
  if (!Number.isSafeInteger(allowedUid) || allowedUid < 1 || allowedUid === process.getuid()) {
    throw new Error('archive_service_client_uid_must_be_distinct_nonroot');
  }
  if (!Number.isSafeInteger(allowedGid) || allowedGid < 0) throw new Error('archive_service_client_gid_required');
  if (!pathIsAbsolute(rootPath) || !pathIsAbsolute(socketPath)) throw new Error('archive_service_absolute_paths_required');

  let resources;
  let activeConnections = 0;
  const seenRequestIds = new Set();
  const server = net.createServer({ pauseOnConnect: true }, socket => {
    activeConnections++;
    if (activeConnections > MAX_CONNECTIONS) {
      activeConnections--;
      socket.destroy();
      return;
    }
    let requestHandled = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeConnections--;
    };
    socket.once('close', release);
    socket.once('error', error => process.stderr.write('archive_ipc_socket_error:' + String(error.message || error) + '\n'));
    socket.setTimeout(3000, () => socket.destroy());
    try {
      const credentials = peercred.peerCredentials(peerFd(socket));
      process.stderr.write('archive_ipc_peer:uid=' + credentials.uid + ',gid=' + credentials.gid + ',pid=' + credentials.pid + ',allowed=' + allowedUid + '/' + allowedGid + '\n');
      if (credentials.uid !== allowedUid || credentials.gid !== allowedGid ||
          credentials.uid === process.getuid() || credentials.pid <= 0) {
        safeResponse(socket, { ok: false, error: 'peer_not_authorized' });
        return;
      }
    } catch (error) {
      process.stderr.write('archive_ipc_peer_error:' + String(error.message || error) + '\n');
      safeResponse(socket, { ok: false, error: 'peer_identity_unavailable' });
      return;
    }

    let bytes = Buffer.alloc(0);
    socket.on('data', async chunk => {
      if (requestHandled) return;
      bytes = Buffer.concat([bytes, chunk]);
      process.stderr.write('archive_ipc_request_bytes:' + bytes.length + '\n');
      if (bytes.length > MAX_REQUEST_BYTES) {
        safeResponse(socket, { ok: false, error: 'request_too_large' });
        requestHandled = true;
        socket.destroy();
        return;
      }
      const newline = bytes.indexOf(0x0a);
      if (newline < 0) return;
      if (newline !== bytes.length - 1) {
        requestHandled = true;
        safeResponse(socket, { ok: false, error: 'trailing_request_data' });
        return;
      }
      requestHandled = true;
      // Canonical fixed-field framing rejects duplicate JSON keys, unknown
      // fields, alternate encodings and trailing data before parsing.
      const match = bytes.subarray(0, newline).toString("utf8").match(/^\{"version":1,"id":"([a-f0-9-]{36})","op":"(health|verify)"\}$/);
      if (!match) {
        safeResponse(socket, { ok: false, error: 'invalid_request_shape' });
        return;
      }
      const request = { version: 1, id: match[1], op: match[2] };
      if (seenRequestIds.has(request.id)) {
        safeResponse(socket, { ok: false, error: 'replayed_request_id' });
        return;
      }
      if (seenRequestIds.size >= 8192) {
        safeResponse(socket, { ok: false, error: 'request_id_window_full' });
        return;
      }
      seenRequestIds.add(request.id);
      if (request.op === 'health') {
        safeResponse(socket, {
          ok: true, id: request.id, ready: true,
          mode: resources.readOnly ? 'read_only_unresolved' : 'read_only',
          recovery: resources.state.status,
          cleanupEnabled: false
        });
        return;
      }
      if (request.op === 'verify' && !resources.readOnly) {
        try {
          const verified = await resources.archive.verify();
          safeResponse(socket, {
            ok: true, id: request.id, generation: verified.generation,
            segmentCount: verified.segments.length, cleanupEnabled: false
          });
        } catch {
          safeResponse(socket, { ok: false, id: request.id, error: 'archive_verification_failed' });
        }
        return;
      }
      safeResponse(socket, { ok: false, id: request.id, error: 'operation_not_available' });
    });
    socket.resume();
  });

  return {
    async start() {
      if (process.getuid() === 0 || process.geteuid() === 0) throw new Error('archive_service_must_not_run_as_root');
      resources = await prepareArchive({ native, rootPath });
      // Never unlink a stale socket pathname. A pre-existing entry is an
      // operator-visible startup failure, not something this process owns.
      if (fs.existsSync(socketPath)) throw new Error('archive_service_socket_path_exists_fail_closed');
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      fs.chmodSync(socketPath, 0o666);
      if (process.env.NOTIFY_SOCKET) {
        const notify = spawnSync('/usr/bin/systemd-notify', ['--ready', '--status=archive recovery: ' + resources.state.status], { encoding: 'utf8' });
        if (notify.error || notify.status !== 0) throw new Error('systemd_readiness_notification_failed');
      }
      return resources.state;
    },
    async stop() {
      if (process.env.NOTIFY_SOCKET) {
        const notify = spawnSync('/usr/bin/systemd-notify', ['--stopping'], { encoding: 'utf8' });
        if (notify.error || notify.status !== 0) process.stderr.write('archive_service_stopping_notification_failed\\n');
      }
      await new Promise(resolve => server.close(() => resolve()));
      for (const key of ['journal', 'quarantine']) {
        try { await resources?.[key].closeAsync(); } catch {}
      }
      try { await resources?.archive.root.closeAsync(); } catch {}
      // systemd owns RuntimeDirectory lifecycle; never unlink socket by name.
    }
  };
}

function pathIsAbsolute(value) { return typeof value === 'string' && value.startsWith('/'); }

async function main() {
  const addonPath = process.env.RE_ARCHIVE_DIRFD_ADDON;
  const peercredPath = process.env.RE_ARCHIVE_PEERCRED_ADDON;
  const rootPath = process.env.RE_ARCHIVE_ROOT;
  const socketPath = process.env.RE_ARCHIVE_SOCKET;
  const allowedUid = Number(process.env.RE_ARCHIVE_ALLOWED_UID);
  const allowedGid = Number(process.env.RE_ARCHIVE_ALLOWED_GID);
  if (!addonPath || !peercredPath || !rootPath || !socketPath) throw new Error('archive_service_configuration_missing');
  const service = createArchiveService({
    native: require(addonPath),
    peercred: require(peercredPath),
    rootPath, socketPath, allowedUid, allowedGid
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
