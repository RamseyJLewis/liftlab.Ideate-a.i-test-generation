// Product-local access boundary. No browser role or request body field may supply this policy.
// The trusted runtime loads an identity-bound, active, security-enabled entitlement from its store.
// The callback is deliberately mandatory and accepts only the named capability. This is not an identity
// provider, entitlement database, or atomic revocation/dispatch protocol.
export const AI_FEATURE = 'liftharrier.ai-drafts' as const;
export type Authorize = (principal: string, feature: typeof AI_FEATURE) => boolean | Promise<boolean>;
export const validPrincipal = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export async function authorized(check: Authorize, principal: unknown): Promise<boolean> {
  if (!validPrincipal(principal)) return false;
  try { return await check(principal, AI_FEATURE) === true; } catch { return false; }
}
