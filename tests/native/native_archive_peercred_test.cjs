'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const addonPath = process.env.NATIVE_ARCHIVE_PEERCRED_ADDON;
  if (!addonPath) throw new Error('NATIVE_ARCHIVE_PEERCRED_ADDON is required');
  const peercred = require(addonPath);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 're-archive-peercred-'));
  fs.chmodSync(directory, 0o700);
  const socketPath = path.join(directory, 'peer.sock');
  const server = net.createServer(socket => {
    try {
      const fd = socket._handle?.fd;
      const credentials = peercred.peerCredentials(fd);
      assert.equal(credentials.uid, process.getuid());
      assert.equal(credentials.gid, process.getgid());
      assert.equal(credentials.pid, process.pid);
      socket.end('PASS');
    } catch (error) {
      socket.destroy(error);
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
    const response = await new Promise((resolve, reject) => {
      const client = net.createConnection(socketPath);
      let value = '';
      client.setEncoding('utf8');
      client.on('data', chunk => { value += chunk; });
      client.once('end', () => resolve(value));
      client.once('error', reject);
    });
    assert.equal(response, 'PASS');
    assert.throws(() => peercred.peerCredentials(-1));
    process.stdout.write('PASS: SO_PEERCRED reports kernel-authenticated pid/uid/gid for connected Unix stream peers.\n');
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
