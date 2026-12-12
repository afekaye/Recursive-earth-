import type { Response } from 'express';
import type { EcosystemUser, OfflineMutation } from '../src/types/recursiveEarth.ts';
import type { RecursiveEarthStore } from './store.ts';

/**
 * Shared route adapter for offline reconciliation. A 409 is used only when
 * persistence failed; callers still receive the complete per-item result set.
 */
export function sendOfflineSyncReconcileResponse(
  store: Pick<RecursiveEarthStore, 'reconcileOfflineMutations'>,
  mutations: OfflineMutation[],
  actor: EcosystemUser,
  response: Pick<Response, 'status' | 'json'>
): void {
  const result = store.reconcileOfflineMutations(mutations, actor);
  response.status(result.persistence_failed ? 409 : 200).json(result);
}
