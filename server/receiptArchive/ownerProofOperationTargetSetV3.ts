import type { NativeReceiptDirectoryCapability } from './nativeCapability.ts';
import {
  canonicalizeOwnerProofTargetSet,
  type CanonicalOwnerProofTargetSet,
  type OwnerProofTargetInput,
} from './ownerProofTargetSet.ts';

export type OwnerProofProtectedOperationV3 =
  | 'backup_create' | 'backup_verify' | 'backup_export' | 'backup_import_preview'
  | 'backup_import_cancel' | 'checkpoint_create' | 'checkpoint_restore';

export type OwnerProofTargetRoleV3 =
  | 'backup_archive' | 'backup_manifest' | 'encrypted_export' | 'staged_import'
  | 'checkpoint_state' | 'displaced_archive' | 'displaced_manifest' | 'proof_effect_receipt';

export interface OwnerProofOperationTargetV3 extends OwnerProofTargetInput {
  readonly directory: NativeReceiptDirectoryCapability;
  readonly role: OwnerProofTargetRoleV3;
}

const REQUIRED_ROLES: Record<OwnerProofProtectedOperationV3, readonly OwnerProofTargetRoleV3[]> = {
  backup_create: ['backup_archive', 'backup_manifest'],
  backup_verify: ['proof_effect_receipt'],
  backup_export: ['proof_effect_receipt'],
  backup_import_preview: ['staged_import', 'proof_effect_receipt'],
  backup_import_cancel: ['staged_import', 'proof_effect_receipt'],
  checkpoint_create: ['checkpoint_state', 'proof_effect_receipt'],
  checkpoint_restore: ['checkpoint_state', 'displaced_archive', 'displaced_manifest', 'proof_effect_receipt'],
};

/**
 * The existing transaction coordinator is single-directory. Refuse to flatten
 * targets from separate retained directories into one apparently atomic set.
 * This is a fail-closed boundary, not a multi-directory commit implementation.
 */
export function canonicalizeOwnerProofOperationTargetSetV3(
  operation: OwnerProofProtectedOperationV3,
  targets: readonly OwnerProofOperationTargetV3[],
): CanonicalOwnerProofTargetSet {
  if (!Object.prototype.hasOwnProperty.call(REQUIRED_ROLES, operation) ||
      !Array.isArray(targets) || targets.length < 1 || targets.length > 7) {
    throw new Error('owner_proof_v3_operation_target_set_invalid');
  }
  const directory = targets[0]?.directory;
  if (!directory || targets.some((target) => !target || target.directory !== directory)) {
    throw new Error('owner_proof_v3_cross_directory_recovery_required');
  }
  const roles = targets.map((target) => target.role);
  const expected = REQUIRED_ROLES[operation];
  if (roles.length !== expected.length ||
      expected.some((role) => roles.filter((actual) => actual === role).length !== 1)) {
    throw new Error('owner_proof_v3_operation_target_roles_invalid');
  }
  const inputs: OwnerProofTargetInput[] = targets.map(({ name, expectedCurrentSha256, bytes }) => ({
    name, expectedCurrentSha256, bytes,
  }));
  return canonicalizeOwnerProofTargetSet(inputs);
}

export function isSingleDirectoryOwnerProofOperationV3(
  targets: readonly OwnerProofOperationTargetV3[],
): boolean {
  return Array.isArray(targets) && targets.length > 0 &&
    targets.every((target) => target?.directory === targets[0]?.directory);
}
