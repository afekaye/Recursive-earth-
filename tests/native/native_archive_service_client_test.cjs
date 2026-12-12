'use strict';
const assert = require('node:assert/strict');
const net = require('node:net');

const socketPath = process.env.RE_ARCHIVE_SOCKET;
let lastRequest = '';
function request(raw) {
  lastRequest = raw;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => { data += chunk; });
    socket.once('error', reject);
    socket.once('connect', () => socket.end(raw + '\n'));
    socket.once('end', () => {
      try { resolve(JSON.parse(data)); } catch { reject(new Error('invalid broker response for ' + lastRequest + ': ' + JSON.stringify(data))); }
    });
  });
}
function frame(id, op = 'health') {
  return JSON.stringify({ version: 1, id, op });
}
async function main() {
  const mode = process.argv[2];
  if (mode === 'unauthorized') {
    const denied = await request(frame('10000000-0000-4000-8000-000000000001'));
    assert.equal(denied.ok, false);
    assert.equal(denied.error, 'peer_not_authorized');
  } else if (mode === 'authorized') {
    const healthId = '20000000-0000-4000-8000-000000000001';
    const health = await request(frame(healthId));
    assert.equal(health.ok, true);
    assert.equal(health.ready, true);
    assert.equal(health.recovery, 'empty');
    assert.equal(health.cleanupEnabled, false);

    const verified = await request(frame('20000000-0000-4000-8000-000000000002', 'verify'));
    assert.equal(verified.ok, true);
    assert.equal(verified.generation, 0);
    assert.equal(verified.cleanupEnabled, false);

    const duplicateFields = await request('{"version":1,"version":1,"id":"20000000-0000-4000-8000-000000000003","op":"health"}');
    assert.equal(duplicateFields.error, 'invalid_request_shape');
    const extraFields = await request('{"version":1,"id":"20000000-0000-4000-8000-000000000004","op":"health","path":"/tmp"}');
    assert.equal(extraFields.error, 'invalid_request_shape');
    const repeated = await request(frame(healthId));
    assert.equal(repeated.error, 'replayed_request_id');
    const cleanup = await request(frame('20000000-0000-4000-8000-000000000005', 'cleanup'));
    assert.equal(cleanup.error, 'invalid_request_shape');
  } else {
    throw new Error('expected authorized or unauthorized mode');
  }
  process.stdout.write('PASS: archive broker IPC authorization and bounded read-only protocol (' + mode + ').\n');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
