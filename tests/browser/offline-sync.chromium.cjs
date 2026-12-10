const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

const origin = 'http://127.0.0.1:4173';
const dbName = 'recursive_earth_offline_v1';

async function waitForServer(child) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error('Vite exited before browser tests started.');
    try {
      const response = await fetch(origin + '/tests/browser/offline-sync.html');
      if (response.ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error('Timed out waiting for the browser test server.');
}

async function main() {
  const server = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'test' },
  });
  let browser;
  try {
    await waitForServer(server);
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(origin + '/tests/browser/offline-sync.html');
    await page.waitForFunction(() => window.offlineSyncBrowserHarness !== undefined);

    // Seed the actual v1 layout, then let the production module perform its v1 -> v2 upgrade.
    const legacy = await page.evaluate(async () => {
      const name = 'recursive_earth_offline_v1';
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          database.createObjectStore('snapshots', { keyPath: 'key' });
          database.createObjectStore('mutation_queue', { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const record = {
        id: 'legacy-unscoped-browser-record',
        endpoint: '/api/descendants',
        method: 'POST',
        payload: { preserve: true },
        created_at: '2026-12-10T00:00:00.000Z',
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction('mutation_queue', 'readwrite');
        tx.objectStore('mutation_queue').put(record);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return record;
    });

    const api = () => page.evaluate(() => window.offlineSyncBrowserHarness);
    const legacyCount = await page.evaluate(() => window.offlineSyncBrowserHarness.countLegacyOfflineMutations());
    assert.equal(legacyCount, 1, 'v1 legacy queue record survives the production DB upgrade');

    await page.evaluate(async () => {
      const h = window.offlineSyncBrowserHarness;
      const make = (account_id) => ({
        account_id,
        id: 'same-id',
        endpoint: '/api/descendants',
        method: 'POST',
        payload: { account_id },
        created_at: new Date().toISOString(),
        label: account_id,
        status: 'pending',
      });
      await h.enqueueOfflineMutation(make('browser-account-A'));
      await h.enqueueOfflineMutation(make('browser-account-B'));
    });

    const isolated = await page.evaluate(async () => {
      const h = window.offlineSyncBrowserHarness;
      return {
        a: await h.listOfflineMutations('browser-account-A'),
        b: await h.listOfflineMutations('browser-account-B'),
      };
    });
    assert.equal(isolated.a.length, 1);
    assert.equal(isolated.a[0].account_id, 'browser-account-A');
    assert.equal(isolated.b.length, 1);
    assert.equal(isolated.b[0].account_id, 'browser-account-B');

    await page.evaluate(async () => {
      const h = window.offlineSyncBrowserHarness;
      await h.updateOfflineMutation('browser-account-A', {
        ...((await h.listOfflineMutations('browser-account-A'))[0]),
        status: 'retry_required',
      });
      await h.clearOfflineMutation('browser-account-A', 'same-id');
    });
    const afterScopedMutation = await page.evaluate(async () => {
      const h = window.offlineSyncBrowserHarness;
      return {
        a: await h.listOfflineMutations('browser-account-A'),
        b: await h.listOfflineMutations('browser-account-B'),
        legacyCount: await h.countLegacyOfflineMutations(),
      };
    });
    assert.equal(afterScopedMutation.a.length, 0, 'A can clear its own record');
    assert.equal(afterScopedMutation.b.length, 1, 'A cannot clear B record with the same ID');
    assert.equal(afterScopedMutation.legacyCount, 1, 'legacy record remains held');

    // A real page reload must not lose account B's IndexedDB record.
    await page.reload();
    await page.waitForFunction(() => window.offlineSyncBrowserHarness !== undefined);
    const afterReload = await page.evaluate(async () => {
      const h = window.offlineSyncBrowserHarness;
      return {
        b: await h.listOfflineMutations('browser-account-B'),
        legacyCount: await h.countLegacyOfflineMutations(),
      };
    });
    assert.equal(afterReload.b.length, 1, 'account B record survives a Chromium page reload');
    assert.equal(afterReload.b[0].id, 'same-id');
    assert.equal(afterReload.legacyCount, 1);

    // Exercise the production account-session guard in Chromium's JS runtime.
    const guards = await page.evaluate(() => {
      const h = window.offlineSyncBrowserHarness;
      const guard = new h.AccountScopedSyncGuard();
      const first = guard.acquire('browser-account-A');
      const duplicate = guard.acquire('browser-account-A');
      const other = guard.acquire('browser-account-B');
      guard.release('browser-account-A');
      return {
        first, duplicate, other,
        staleSessionRejected: !h.isCurrentAccountSession('browser-account-B', 'browser-account-A'),
        otherLockStillHeld: !guard.acquire('browser-account-B'),
      };
    });
    assert.deepEqual(guards, {
      first: true,
      duplicate: false,
      other: true,
      staleSessionRejected: true,
      otherLockStillHeld: true,
    });

    // Confirm legacy bytes/shape are unchanged, not just that the count remains one.
    const legacyAfter = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('recursive_earth_offline_v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const value = await new Promise((resolve, reject) => {
        const tx = db.transaction('mutation_queue', 'readonly');
        const request = tx.objectStore('mutation_queue').get('legacy-unscoped-browser-record');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return value;
    });
    assert.deepEqual(legacyAfter, legacy);
    console.log('PASS: Chromium IndexedDB upgrade, legacy preservation, account isolation, scoped mutations, reload durability, and account guard.');
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
