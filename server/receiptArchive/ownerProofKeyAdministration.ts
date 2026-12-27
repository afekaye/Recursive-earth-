import { createHash, randomUUID } from 'node:crypto';
import type { NativeOwnerProofKeyRegistry, OwnerProofKeyStateRecord } from './ownerProofKeyRegistry.ts';
import {
  authorizeOwnerArchiveSession,
  type OwnerSessionAdapterDependencies,
  type TrustedOwnerSessionContext,
} from './ownerSessionAdapter.ts';
import type { OwnerProofSigner } from './ownerProofLifecycle.ts';

const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface OwnerProofKeyAdminRequest {
  readonly expiresAtMs?: number;
}

/**
 * The only production-facing Owner-proof key administration facade.
 *
 * It revalidates a trusted Owner session for a narrowly scoped operation and
 * hands the resulting runtime-provenance authorization to the registry. Key
 * material is never accepted here: provisioning/rotation require a separately
 * configured secret-backed signer whose key pair is checked before metadata
 * can be activated.
 */
export class OwnerProofKeyAdministration {
  constructor(
    private readonly registry: NativeOwnerProofKeyRegistry,
    private readonly ownerSession: OwnerSessionAdapterDependencies,
    private readonly now: () => number = Date.now,
  ) {}

  private async authorize(
    context: TrustedOwnerSessionContext,
    action: 'provision' | 'rotate' | 'revoke',
    keyId: string,
    expectedGeneration: number,
    nextKeyId: string | undefined,
    expectedActiveHeadSha256: string | null,
    request: OwnerProofKeyAdminRequest,
  ) {
    if (!SAFE_ID.test(keyId) || (nextKeyId !== undefined && !SAFE_ID.test(nextKeyId))) {
      throw new Error('owner_proof_key_admin_key_id_invalid');
    }
    const now = this.now();
    const expiresAtMs = request.expiresAtMs ?? now + 30_000;
    const authorizationId = randomUUID();
    const nonce = randomUUID();
    const operation = `owner_proof_key_${action}`;
    const targetIdentity = `owner-proof-key-${action}-${keyId}`;
    const manifestSha256 = sha256(JSON.stringify({
      action, keyId, nextKeyId: nextKeyId ?? null, expectedGeneration,
      expectedActiveHeadSha256,
    }));
    const expectedPredecessorSha256 = expectedGeneration > 0
      ? this.registry.transactionPrecondition(keyId).expectedSha256
      : null;
    const result = await authorizeOwnerArchiveSession(context, {
      operation,
      archiveId: `owner-proof-key-${keyId}`,
      generation: expectedGeneration,
      manifestSha256,
      targetIdentity,
      expectedPredecessorSha256,
      expiresAtMs,
      nonce,
      authorizationId,
    }, this.ownerSession);
    if (result.ok !== true) throw new Error(`owner_proof_key_admin_denied:${result.reason}`);
    return result;
  }

  private async assertProvisioningSigner(signer: OwnerProofSigner, expectedKeyId: string): Promise<void> {
    if (signer.keyId !== expectedKeyId ||
        typeof (signer as OwnerProofSigner & { assertActiveKeyPairMatches?: () => Promise<void> }).assertActiveKeyPairMatches !== 'function') {
      throw new Error('owner_proof_key_admin_requires_secret_backed_signer');
    }
    await (signer as OwnerProofSigner & { assertActiveKeyPairMatches: () => Promise<void> }).assertActiveKeyPairMatches();
  }

  async provision(
    context: TrustedOwnerSessionContext,
    keyId: string,
    signer: OwnerProofSigner,
    request: OwnerProofKeyAdminRequest = {},
  ): Promise<OwnerProofKeyStateRecord> {
    await this.assertProvisioningSigner(signer, keyId);
    const activeHeadSha = this.registry.activeKeyHeadSha256();
    if (this.registry.activeKeyId() !== null) throw new Error('owner_proof_key_provision_requires_no_active_key');
    const authorization = await this.authorize(context, 'provision', keyId, 0, undefined, activeHeadSha, request);
    return this.registry.commitAuthorizedLifecycle({
      action: 'provision', keyId, expectedGeneration: 0,
      expectedActiveHeadSha256: activeHeadSha, authorization,
    });
  }

  async rotate(
    context: TrustedOwnerSessionContext,
    previousKeyId: string,
    expectedPreviousGeneration: number,
    replacementSigner: OwnerProofSigner,
    request: OwnerProofKeyAdminRequest = {},
  ): Promise<OwnerProofKeyStateRecord> {
    const nextKeyId = replacementSigner.keyId;
    await this.assertProvisioningSigner(replacementSigner, nextKeyId);
    const activeHeadSha = this.registry.activeKeyHeadSha256();
    if (activeHeadSha === null) throw new Error('owner_proof_key_rotation_requires_active_head');
    const authorization = await this.authorize(
      context, 'rotate', previousKeyId, expectedPreviousGeneration, nextKeyId, activeHeadSha, request,
    );
    return this.registry.commitAuthorizedLifecycle({
      action: 'rotate', keyId: previousKeyId, expectedGeneration: expectedPreviousGeneration,
      nextKeyId, expectedActiveHeadSha256: activeHeadSha, authorization,
    });
  }

  async revoke(
    context: TrustedOwnerSessionContext,
    keyId: string,
    expectedGeneration: number,
    request: OwnerProofKeyAdminRequest = {},
  ): Promise<OwnerProofKeyStateRecord> {
    const activeHeadSha = this.registry.activeKeyHeadSha256();
    const authorization = await this.authorize(
      context, 'revoke', keyId, expectedGeneration, undefined, activeHeadSha, request,
    );
    return this.registry.commitAuthorizedLifecycle({
      action: 'revoke', keyId, expectedGeneration,
      expectedActiveHeadSha256: activeHeadSha, authorization,
    });
  }
}
