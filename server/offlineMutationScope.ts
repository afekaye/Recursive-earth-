export type OfflineMutationScopeValidation =
  | { ok: true }
  | { ok: false; status: 400 | 403; error: string };

export function validateOfflineMutationAccountScope(
  mutations: unknown,
  authenticatedAccountId: string
): OfflineMutationScopeValidation {
  if (!Array.isArray(mutations)) {
    return { ok: false, status: 400, error: 'mutations array is required.' };
  }
  for (const mutation of mutations) {
    if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation)) {
      return { ok: false, status: 400, error: 'Every mutation must be an object.' };
    }
    const accountId = (mutation as { account_id?: unknown }).account_id;
    if (typeof accountId !== 'string' || !accountId.trim()) {
      return { ok: false, status: 400, error: 'Every mutation must include its originating account_id.' };
    }
    if (accountId !== authenticatedAccountId) {
      return {
        ok: false,
        status: 403,
        error: 'Offline mutation account does not match the authenticated account. No mutations were applied.',
      };
    }
  }
  return { ok: true };
}
