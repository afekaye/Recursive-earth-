import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { NativeStoreTransactionCoordinator } from '../server/nativeStoreTransactionCoordinator.ts';
import { loadNativeReceiptDescriptorAddon, openNativeReceiptStoreDirectory } from '../server/receiptArchive/nativeAddonLoader.ts';
import { SecretBackedOwnerProofSigner, type OwnerProofSecretProvider } from '../server/receiptArchive/secretBackedOwnerProofSigner.ts';
import { NativeOwnerProofKeyRegistry } from '../server/receiptArchive/ownerProofKeyRegistry.ts';
import { OwnerProofKeyAdministration } from '../server/receiptArchive/ownerProofKeyAdministration.ts';
import type { TrustedOwnerSessionContext } from '../server/receiptArchive/ownerSessionAdapter.ts';

test('Owner key provision, rotation and revocation are Owner-authorized, append-only and atomic', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-key-admin-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const now = Date.now();
    const coordinator = new NativeStoreTransactionCoordinator(directory);
    const registry = new NativeOwnerProofKeyRegistry(directory, coordinator, () => now);
    const secrets = new Map<string, string>();
    const provider: OwnerProofSecretProvider = { getSecret: ref => secrets.get(ref) ?? null };
    const makeSigner = (keyId: string) => {
      const pair = generateKeyPairSync('ed25519');
      const privateRef = `OWNER_${keyId.toUpperCase().replace(/-/g, '_')}_PRIVATE`;
      const publicRef = `OWNER_${keyId.toUpperCase().replace(/-/g, '_')}_PUBLIC`;
      secrets.set(privateRef, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
      secrets.set(publicRef, pair.publicKey.export({ type: 'spki', format: 'pem' }).toString());
      return new SecretBackedOwnerProofSigner(keyId, [{
        keyId, privateKeySecretRef: privateRef, publicKeySecretRef: publicRef,
      }], provider);
    };
    const context: TrustedOwnerSessionContext = {
      provider: 'local_hmac_session',
      internalUserId: 'owner-admin-test',
      sessionId: 'owner-admin-session',
    };
    const dependencies = {
      getCurrentUser: (id: string) => ({ id, role: 'owner' }),
      isSessionRevoked: () => false,
      now: () => now,
    };
    const admin = new OwnerProofKeyAdministration(registry, dependencies, () => now);
    const first = makeSigner('owner-key-admin-v1');
    const provisioned = await admin.provision(context, first.keyId, first, { expiresAtMs: now + 30_000 });
    assert.equal(provisioned.state, 'active');
    assert.equal(registry.activeKeyId(), first.keyId);

    const second = makeSigner('owner-key-admin-v2');
    const rotated = await admin.rotate(context, first.keyId, 1, second, { expiresAtMs: now + 30_000 });
    assert.equal(rotated.state, 'active');
    assert.equal(registry.state(first.keyId), 'retired');
    assert.equal(registry.activeKeyId(), second.keyId);

    const revoked = await admin.revoke(context, second.keyId, 1, { expiresAtMs: now + 30_000 });
    assert.equal(revoked.state, 'revoked');
    assert.equal(registry.activeKeyId(), null);
    assert.equal(registry.state(second.keyId), 'revoked');

    const third = makeSigner('owner-key-admin-v3');
    const reprovisioned = await admin.provision(context, third.keyId, third, { expiresAtMs: now + 30_000 });
    assert.equal(reprovisioned.state, 'active');
    assert.equal(registry.activeKeyId(), third.keyId);

    const names = fs.readdirSync(root);
    assert.equal(names.filter(name => name.startsWith('.owner-proof-key-admin-') && name.endsWith('.receipt')).length, 4);
    assert.equal(names.filter(name => name.startsWith('.owner-proof-key-admin-nonce-') && name.endsWith('.used')).length, 4);
    for (const name of names) {
      const bytes = fs.readFileSync(path.join(root, name));
      assert.equal(bytes.includes(Buffer.from('BEGIN PRIVATE KEY')), false, 'private key material must never enter the store');
    }
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('key registry rejects structurally forged Owner authorization', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-owner-key-forged-auth-'));
  const addon = loadNativeReceiptDescriptorAddon();
  const directory = openNativeReceiptStoreDirectory(addon, root);
  try {
    const registry = new NativeOwnerProofKeyRegistry(directory, new NativeStoreTransactionCoordinator(directory));
    assert.throws(() => registry.commitAuthorizedLifecycle({
      action: 'provision',
      keyId: 'forged-key',
      expectedGeneration: 0,
      expectedActiveHeadSha256: null,
      authorization: {
        ok: true,
        authorizationId: 'forged-auth',
        nonce: 'forged-nonce',
        principalId: 'owner',
        provider: 'local_hmac_session',
        sessionBindingSha256: 'a'.repeat(64),
        operation: 'owner_proof_key_provision',
        archiveId: 'owner-proof-key:forged-key',
        generation: 0,
        manifestSha256: 'b'.repeat(64),
        targetIdentity: 'owner-proof-key-provision-forged-key',
        expectedPredecessorSha256: null,
        issuedAtMs: Date.now(),
        expiresAtMs: Date.now() + 30_000,
      },
    }), /owner_proof_key_admin_authorization_invalid/);
    assert.equal(directory.list().some(name => name.includes('forged-key')), false);
  } finally {
    directory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
