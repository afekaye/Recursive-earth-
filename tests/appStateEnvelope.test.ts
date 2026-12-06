import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  decryptAppState,
  encryptAppState,
  hashAppStateEnvelope,
  loadAppStateEncryptionConfig,
  MAX_APP_STATE_PLAINTEXT_BYTES,
} from '../server/appStateEnvelope.ts';

test('application-state envelope encrypts and decrypts with AES-256-GCM', () => {
  const key = crypto.randomBytes(32);
  const plaintext = Buffer.from(JSON.stringify({ schema_version: 1, sectors: [{ id: 'sector-1' }] }));
  const encrypted = encryptAppState(plaintext, key, 'key-v1');
  assert.equal(encrypted.envelope.algorithm, 'A256GCM');
  assert.equal(encrypted.envelope.version, 1);
  assert.equal(encrypted.sha256, hashAppStateEnvelope(encrypted.envelope));
  assert.deepEqual(decryptAppState(encrypted.envelope, key, encrypted.sha256), plaintext);
});

test('application-state encryption uses a fresh nonce for every envelope', () => {
  const key = crypto.randomBytes(32);
  const plaintext = Buffer.from('same application state');
  const first = encryptAppState(plaintext, key, 'key-v1');
  const second = encryptAppState(plaintext, key, 'key-v1');
  assert.notEqual(first.envelope.nonce, second.envelope.nonce);
  assert.notEqual(first.envelope.ciphertext, second.envelope.ciphertext);
});

test('application-state envelope rejects a changed digest or modified ciphertext', () => {
  const key = crypto.randomBytes(32);
  const encrypted = encryptAppState(Buffer.from('owner-governed state'), key, 'key-v1');
  assert.throws(
    () => decryptAppState(encrypted.envelope, key, '0'.repeat(64)),
    /integrity check failed/
  );
  const changedFirstCharacter = encrypted.envelope.ciphertext[0] === 'A' ? 'B' : 'A';
  const tampered = {
    ...encrypted.envelope,
    ciphertext: changedFirstCharacter + encrypted.envelope.ciphertext.slice(1),
  };
  assert.throws(() => decryptAppState(tampered, key, encrypted.sha256));
});

test('application-state envelope rejects wrong keys and malformed metadata', () => {
  const key = crypto.randomBytes(32);
  const encrypted = encryptAppState(Buffer.from('protected state'), key, 'key-v1');
  assert.throws(() => decryptAppState(encrypted.envelope, crypto.randomBytes(32), encrypted.sha256));
  assert.throws(() => encryptAppState(Buffer.from('state'), Buffer.alloc(16), 'key-v1'), /32 bytes/);
  assert.throws(() => encryptAppState(Buffer.from('state'), key, '../bad-key-id'), /key ID/);
  assert.throws(() => decryptAppState({ ...encrypted.envelope, version: 2 }, key, encrypted.sha256), /metadata/);
});

test('application-state envelope enforces plaintext and digest bounds', () => {
  const key = crypto.randomBytes(32);
  assert.throws(
    () => encryptAppState(Buffer.alloc(MAX_APP_STATE_PLAINTEXT_BYTES + 1, 1), key, 'key-v1'),
    /size/
  );
  const encrypted = encryptAppState(Buffer.from('bounded'), key, 'key-v1');
  assert.throws(() => decryptAppState(encrypted.envelope, key, 'not-a-sha256'));
});

test('application-state key loader requires a private 256-bit key and explicit key ID', () => {
  const hexKey = 'ab'.repeat(32);
  const config = loadAppStateEncryptionConfig({
    APP_STATE_ENCRYPTION_KEY_HEX: hexKey,
    APP_STATE_ENCRYPTION_KEY_ID: 'primary-v1',
  });
  assert.equal(config.key.length, 32);
  assert.equal(config.keyId, 'primary-v1');
  assert.throws(() => loadAppStateEncryptionConfig({}), /are required/);
  assert.throws(
    () => loadAppStateEncryptionConfig({
      APP_STATE_ENCRYPTION_KEY_HEX: 'ab'.repeat(31),
      APP_STATE_ENCRYPTION_KEY_ID: 'primary-v1',
    }),
    /64 hexadecimal characters/
  );
  assert.throws(
    () => loadAppStateEncryptionConfig({
      APP_STATE_ENCRYPTION_KEY_HEX: hexKey,
      APP_STATE_ENCRYPTION_KEY_ID: '../invalid',
    }),
    /key ID/
  );
});
