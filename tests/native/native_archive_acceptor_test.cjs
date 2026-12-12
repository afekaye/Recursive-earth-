'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const acceptor = require('/tmp/native_archive_acceptor.node');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-native-acceptor-'));
  const socketPath = path.join(dir, 'broker.sock');
  let listener = -1, acceptedFd = -1;
  let client;
  try {
    listener = acceptor.listen(socketPath, 0o600, process.getgid());
    assert.equal((fs.statSync(socketPath).mode & 0o777), 0o600);
    assert.equal(fs.statSync(socketPath).gid, process.getgid());
    assert.throws(() => acceptor.adoptListener(-1));
    listener = acceptor.adoptListener(listener); // exercise the same validation used for systemd FD 3
    const timeout = await acceptor.acceptOnce(listener, 25);
    assert.equal(timeout, undefined, 'accept timeout should resolve without a connection');

    client = net.createConnection(socketPath);
    await new Promise((resolve, reject) => { client.once('connect', resolve); client.once('error', reject); });
    const peer = await acceptor.acceptOnce(listener, 500);
    assert.ok(peer && Number.isInteger(peer.fd));
    acceptedFd = peer.fd;
    assert.equal(peer.pid, process.pid);
    assert.equal(peer.uid, process.getuid());
    assert.equal(peer.gid, process.getgid());

    const wrapped = new net.Socket({ fd: acceptedFd, readable: true, writable: true });
    acceptedFd = -1;
    const response = new Promise((resolve, reject) => {
      wrapped.once('data', chunk => resolve(chunk.toString()));
      wrapped.once('error', reject);
    });
    client.write('probe');
    assert.equal(await response, 'probe');
    wrapped.destroy();
    process.stdout.write('PASS: native acceptor, SO_PEERCRED capture, timeout, socket ownership and public net.Socket fd wrapping.\\n');
  } finally {
    if (acceptedFd >= 0) acceptor.close(acceptedFd);
    if (client) client.destroy();
    if (listener >= 0) acceptor.close(listener);
    try { fs.unlinkSync(socketPath); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
