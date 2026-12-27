import { createHash } from 'node:crypto';
import type { NativeStoreTransactionCoordinator } from '../nativeStoreTransactionCoordinator.ts';
import type { NativeReceiptDirectoryCapability } from './nativeCapability.ts';
import { authorizeOwnerArchiveSession, type OwnerArchiveScope, type OwnerSessionAdapterDependencies, type TrustedOwnerSessionContext } from './ownerSessionAdapter.ts';
import type { OwnerProofSecretProvider } from './ownerProofSecretSigner.ts';
import type { NativeOwnerProofKeyRegistry, OwnerProofKeyStateRecord } from './ownerProofKeyRegistry.ts';

const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

/**
 * Explicit Owner-authorized key lifecycle. Secret provisioning is external;
 * enrollment only succeeds after private/public material is readable and
 * cryptographically paired. Every transition has a durable intent and outcome.
 *
 * A crash between intent and outcome deliberately leaves a pending audit fence;
 * this service refuses further transitions until an operator reconciles it.
 */
export class OwnerAuthorizedProofKeyLifecycle {
  constructor(
    private readonly directory: NativeReceiptDirectoryCapability,
    private readonly coordinator: NativeStoreTransactionCoordinator,
    private readonly registry: NativeOwnerProofKeyRegistry,
    private readonly secrets: OwnerProofSecretProvider,
    private readonly now: () => number = Date.now,
  ) {
    directory.assertPrivate();
    coordinator.recover();
  }

  private read(name: string): Buffer | null {
    const entry = this.directory.listEntries().find((item) => item.name === name);
    if (!entry) return null;
    if (entry.type !== 'file') throw new Error('owner_proof_key_audit_artifact_type_conflict');
    const file = this.directory.openReadArchive(name, entry);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for (;;) {
        const chunk = file.read(Math.min(4096, 16 * 1024 + 1 - size));
        if (!chunk.length) break;
        size += chunk.length;
        if (size > 16 * 1024) throw new Error('owner_proof_key_audit_record_too_large');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, size);
      this.directory.assertArchiveEntryIdentity(name, file);
      file.assertUnchanged();
      return bytes;
    } finally { file.close(); }
  }

  private assertNoPendingTransition(): void {
    const names = new Set(this.directory.listEntries().map((entry) => entry.name));
    const pending = [...names].some((name) => {
      if (!name.startsWith('.owner-proof-key-audit-') || !name.endsWith('.intent')) return false;
      const id = name.slice('.owner-proof-key-audit-'.length, -'.intent'.length);
      return !names.has(`.owner-proof-key-audit-${id}.outcome`);
    });
    if (pending) throw new Error('owner_proof_key_lifecycle_pending_audit_reconciliation');
  }

  private async authorize(
    context: TrustedOwnerSessionContext,
    scope: OwnerArchiveScope,
    dependencies: OwnerSessionAdapterDependencies,
    operation: 'owner_proof_key_enroll' | 'owner_proof_key_retire' | 'owner_proof_key_revoke',
  ): Promise<{ authorizationId: string; principalId: string; sessionBindingSha256: string }> {
    if (scope.operation !== operation) throw new Error('owner_proof_key_lifecycle_scope_mismatch');
    const result = await authorizeOwnerArchiveSession(context, scope, dependencies);
    if (!result.ok) throw new Error(`owner_proof_key_lifecycle_denied:${result.reason}`);
    return {
      authorizationId: result.authorizationId,
      principalId: result.principalId,
      sessionBindingSha256: result.sessionBindingSha256,
    };
  }

  private async auditTransition(
    action: string,
    keyId: string,
    expectedGeneration: number,
    authorization: { authorizationId: string; principalId: string; sessionBindingSha256: string },
    transition: () => OwnerProofKeyStateRecord,
  ): Promise<OwnerProofKeyStateRecord> {
    if (!SAFE_ID.test(keyId) || !SAFE_ID.test(authorization.authorizationId)) {
      throw new Error('owner_proof_key_lifecycle_identity_invalid');
    }
    this.assertNoPendingTransition();
    const id = sha256(`${action}\0${keyId}\0${authorization.authorizationId}`);
    const intentName = `.owner-proof-key-audit-${id}.intent`;
    const outcomeName = `.owner-proof-key-audit-${id}.outcome`;
    const intent = Buffer.from(JSON.stringify({
      formatVersion: 1, action, keyId, expectedGeneration,
      authorizationId: authorization.authorizationId,
      principalId: authorization.principalId,
      sessionBindingSha256: authorization.sessionBindingSha256,
      recordedAtMs: this.now(),
    }), 'utf8');
    const prior = this.read(intentName);
    if (prior && !prior.equals(intent)) throw new Error('owner_proof_key_lifecycle_intent_conflict');
    if (!prior) this.coordinator.commit([{ name: intentName, bytes: intent, expectedCurrentSha256: null }]);
    const record = transition();
    const outcome = Buffer.from(JSON.stringify({
      formatVersion: 1, action, keyId, generation: record.generation,
      state: record.state, recordSha256: sha256(Buffer.from(JSON.stringify(record))),
      authorizationId: authorization.authorizationId, completedAtMs: this.now(),
    }), 'utf8');
    this.coordinator.commit([{ name: outcomeName, bytes: outcome, expectedCurrentSha256: null }]);
    return record;
  }

  async enroll(
    keyId: string,
    context: TrustedOwnerSessionContext,
    scope: OwnerArchiveScope,
    dependencies: OwnerSessionAdapterDependencies,
  ): Promise<OwnerProofKeyStateRecord> {
    const auth = await this.authorize(context, scope, dependencies, 'owner_proof_key_enroll');
    if (await this.secrets.getActiveKeyId() !== keyId) throw new Error('owner_proof_key_not_configured_as_active');
    const privatePem = await this.secrets.getPrivateKeyPem(keyId);
    const publicPem = await this.secrets.getPublicKeyPem(keyId);
    if (!privatePem || !publicPem) throw new Error('owner_proof_key_material_unavailable');
    // Verify the provisioned pair without returning or logging either secret.
    const { createPrivateKey, createPublicKey, sign, verify } = await import('node:crypto');
    const privateKey = createPrivateKey(privatePem);
    const publicKey = createPublicKey(publicPem);
    if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519') {
      throw new Error('owner_proof_key_algorithm_invalid');
    }
    const challenge = Buffer.from(`recursive-earth-owner-proof-enrollment:${keyId}`, 'utf8');
    if (!verify(null, challenge, publicKey, sign(null, challenge, privateKey))) {
      throw new Error('owner_proof_key_pair_mismatch');
    }
    return this.auditTransition('enroll', keyId, 0, auth, () => this.registry.registerActive(keyId));
  }

  async retire(
    keyId: string,
    expectedGeneration: number,
    context: TrustedOwnerSessionContext,
    scope: OwnerArchiveScope,
    dependencies: OwnerSessionAdapterDependencies,
  ): Promise<OwnerProofKeyStateRecord> {
    const auth = await this.authorize(context, scope, dependencies, 'owner_proof_key_retire');
    return this.auditTransition('retire', keyId, expectedGeneration, auth,
      () => this.registry.retire(keyId, expectedGeneration));
  }

  async revoke(
    keyId: string,
    expectedGeneration: number,
    context: TrustedOwnerSessionContext,
    scope: OwnerArchiveScope,
    dependencies: OwnerSessionAdapterDependencies,
  ): Promise<OwnerProofKeyStateRecord> {
    const auth = await this.authorize(context, scope, dependencies, 'owner_proof_key_revoke');
    return this.auditTransition('revoke', keyId, expectedGeneration, auth,
      () => this.registry.revoke(keyId, expectedGeneration));
  }

  /** Reconcile a durable intent only when the registry head proves its exact transition. */
  reconcilePending(): number {
    const entries = this.directory.listEntries().filter((entry) =>
      entry.name.startsWith('.owner-proof-key-audit-') && entry.name.endsWith('.intent'));
    let reconciled = 0;
    for (const entry of entries) {
      const intentBytes = this.read(entry.name);
      if (!intentBytes) continue;
      const intent = JSON.parse(intentBytes.toString('utf8')) as {
        action?: string; keyId?: string; expectedGeneration?: number; authorizationId?: string;
      };
      if (!intent.keyId || !intent.authorizationId || !Number.isSafeInteger(intent.expectedGeneration)) {
        throw new Error('owner_proof_key_lifecycle_intent_corrupt');
      }
      const id = entry.name.slice('.owner-proof-key-audit-'.length, -'.intent'.length);
      const outcomeName = `.owner-proof-key-audit-${id}.outcome`;
      if (this.read(outcomeName)) continue;
      const head = this.registry.get(intent.keyId);
      const expectedState = intent.action === 'enroll' ? 'active' :
        intent.action === 'retire' ? 'retired' : intent.action === 'revoke' ? 'revoked' : null;
      if (!head || head.generation !== (intent.expectedGeneration as number) + 1 ||
          head.state !== expectedState) {
        throw new Error('owner_proof_key_lifecycle_pending_transition_unresolved');
      }
      const outcome = Buffer.from(JSON.stringify({
        formatVersion: 1, action: intent.action, keyId: intent.keyId,
        generation: head.generation, state: head.state,
        recordSha256: sha256(Buffer.from(JSON.stringify(head))),
        authorizationId: intent.authorizationId, recovered: true, completedAtMs: this.now(),
      }), 'utf8');
      this.coordinator.commit([{ name: outcomeName, bytes: outcome, expectedCurrentSha256: null }]);
      reconciled += 1;
    }
    return reconciled;
  }
}
