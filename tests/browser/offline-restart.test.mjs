import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.RE_OFFLINE_TEST_ORIGIN || 'http://127.0.0.1:4173';
const profileDir = await mkdtemp(join(tmpdir(), 'recursive-earth-offline-browser-'));
let context;

async function openHarness(mode) {
  const page = context.pages()[0] || await context.newPage();
  await page.goto(origin + '/tests/browser/offline-restart.html?mode=' + encodeURIComponent(mode));
  await page.waitForFunction(() =>
    window.__offlineTestResult !== undefined || window.__offlineTestError !== undefined,
  );
  const outcome = await page.evaluate(() => ({
    result: window.__offlineTestResult,
    error: window.__offlineTestError,
  }));
  if (outcome.error) throw new Error(outcome.error);
  return { page, result: outcome.result };
}

try {
  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ['--no-sandbox'],
  });

  const seeded = await openHarness('seed');
  assert.deepEqual(seeded.result, { mode: 'seed', saved: true });

  // Close the actual Chromium profile, then relaunch against the same on-disk profile.
  // The queue remains pending because the simulated server commit response was lost.
  await context.close();
  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ['--no-sandbox'],
  });

  const recovered = await openHarness('read');
  assert.equal(recovered.result.queueCount, 1);
  assert.equal(recovered.result.transactionId, 'browser-restart-transaction');
  assert.equal(recovered.result.snapshotStatus, 'found');
  assert.deepEqual(recovered.result.snapshotData, { revision: 7, marker: 'durable' });
  assert.equal(recovered.result.simulatedCommitMarker, 'true');

  await openHarness('ack');
  await context.close();
  context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ['--no-sandbox'],
  });

  const afterAcknowledgement = await openHarness('read');
  assert.equal(afterAcknowledgement.result.queueCount, 0, 'acknowledged queue entry must stay removed after browser restart');

  const abortedWrite = await afterAcknowledgement.page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('recursive_earth_offline_v1', 1);
    request.onerror = () => reject(request.error || new Error('indexeddb_open_failed'));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('mutation_queue', 'readwrite');
      tx.objectStore('mutation_queue').put({
        id: 'browser-aborted-entry',
        owner_user_id: 'browser-restart-owner',
        transaction_id: 'browser-aborted-transaction',
        endpoint: '/api/descendants',
        method: 'POST',
        payload: { name: 'must not persist' },
        created_at: '2026-12-17T16:31:00.000Z',
        label: 'aborted write',
      });
      tx.onabort = () => { db.close(); resolve('aborted'); };
      tx.oncomplete = () => { db.close(); reject(new Error('indexeddb_transaction_unexpectedly_committed')); };
      // A request error may bubble from an intentionally aborted transaction; the
      // transaction's onabort event is the authoritative completion signal here.
      tx.abort();
    };
  }));
  assert.equal(abortedWrite, 'aborted');

  const afterAbort = await openHarness('read');
  assert.equal(afterAbort.result.queueCount, 0, 'aborted native IndexedDB transaction must not create a queue row');
  process.stdout.write('PASS: Chromium browser restart, lost-ack queue retention, snapshot recovery, durable acknowledgement, and native IndexedDB abort.\n');
} finally {
  if (context) await context.close();
  await rm(profileDir, { recursive: true, force: true });
}
