'use strict';

/*
 * Linux-only, test/development archive broker. Health-only IPC. Archive
 * verification and durable journal replay finish before the listener accepts.
 * The socket is either created by the native acceptor for CI or inherited
 * from a systemd .socket unit (LISTEN_PID/LISTEN_FDS); no Node-private fields.
 */
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { NativeReceiptArchive, withNativeWriterLock } = require('./nativeReceiptArchive.cjs');
const { replay, recover } = require('./nativeArchiveQuarantineJournal.cjs');

const MAX_REQUEST_BYTES = 4096;
const MAX_CONNECTIONS = 32;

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
  if (!socket.destroyed) socket.end(JSON.stringify(response) + '\\n');
}

function createArchiveService({ native, acceptor, rootPath, socketPath, allowedUid, allowedGid }) {
  if (process.platform !== 'linux') throw new Error('archive_service_linux_only');
  if (!Number.isSafeInteger(allowedUid) || allowedUid < 1 || allowedUid === process.getuid()) {
    throw new Error('archive_service_client_uid_must_be_distinct_nonroot');
  }
  if (!Number.isSafeInteger(allowedGid) || allowedGid < 0) throw new Error('archive_service_client_gid_required');
  if (typeof rootPath !== 'string' || !rootPath.startsWith('/')) throw new Error('archive_service_absolute_root_required');
  if (socketPath && !socketPath.startsWith('/')) throw new Error('archive_service_absolute_socket_required');

  let resources;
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
    const socket = new net.Socket({ fd: accepted.fd, readable: true, writable: true });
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
      const match = bytes.subarray(0, newline).toString('utf8')
        .match(/^\{"version":1,"id":"([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})","op":"(health)"\}$/);
      if (!match) {
        safeResponse(socket, { ok: false, error: 'invalid_request_shape' });
        return;
      }
      const requestId = match[1];
      if (seenRequestIds.has(requestId)) {
        safeResponse(socket, { ok: false, error: 'replayed_request_id' });
        return;
      }
      if (seenRequestIds.size >= 8192) {
        safeResponse(socket, { ok: false, error: 'request_id_window_full' });
        return;
      }
      seenRequestIds.add(requestId);
      safeResponse(socket, {
        ok: true, id: requestId, ready: true,
        mode: resources.readOnly ? 'read_only_unresolved' : 'read_only',
        recovery: resources.state.status, cleanupEnabled: false
      });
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
      resources = await prepareArchive({ native, rootPath });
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
        if (notify.error || notify.status !== 0) process.stderr.write('archive_service_stopping_notification_failed\\n');
      }
      try { await acceptTask; } catch {}
      if (listenerFd >= 0) {
        acceptor.close(listenerFd);
        listenerFd = -1;
      }
      for (const key of ['journal', 'quarantine']) {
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
  if (!addonPath || !acceptorPath || !rootPath) throw new Error('archive_service_configuration_missing');
  const service = createArchiveService({
    native: require(addonPath),
    acceptor: require(acceptorPath),
    rootPath, socketPath, allowedUid, allowedGid
  });
  const state = await service.start();
  process.stdout.write(JSON.stringify({ event: 'archive_service_ready', recovery: state.status, cleanupEnabled: false }) + '\\n');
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
  process.stderr.write('archive_service_start_failed: ' + String(error.message || error) + '\\n');
  process.exit(1);
});

module.exports = { createArchiveService, prepareArchive };
