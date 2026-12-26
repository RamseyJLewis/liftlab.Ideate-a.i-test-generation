// Mock-only request boundary; not a running server or a production auth system.
// The trusted runtime supplies authentication and enforces its own ingress/request limits.
import { MAX_REQUEST_BYTES, validateApprovedBrief, assembleProposals, templateProposals, measurementContract, DRAFT_SCHEMA } from '../demo/core.mjs';
import { authorized, validPrincipal } from './access.ts';
import type { Authorize } from './access.ts';
import { GatewayError, boundedInt } from './ai/contract.ts';
import type { Brief } from './ai/contract.ts';
import { createMemoryQuota } from './ai/quota.ts';
import type { QuotaStore } from './ai/quota.ts';

type Config = {
  authenticate: (request: Request) => string | null;
  authorize: Authorize; // Separate, trusted capability check, never inferred from sign-in alone.
  // Pass createGateway(...) here to use a mock provider with budget and output checks.
  mock?: (brief: Brief, signal: AbortSignal, principal: string) => unknown | Promise<unknown>;
  quota?: QuotaStore;
  now?: () => number;
  timeoutMs?: number;
  userLimit?: number;
  globalLimit?: number;
  concurrentLimit?: number;
  principalLimit?: number;
};
const errors = {
  METHOD_NOT_ALLOWED: 405, UNAUTHORIZED: 401, FORBIDDEN: 403, UNSUPPORTED_MEDIA: 415,
  BODY_TOO_LARGE: 413, INVALID_REQUEST: 400, RATE_LIMITED: 429,
  BUSY: 503, TIMEOUT: 504, MOCK_FAILED: 502, INVALID_MOCK_OUTPUT: 502,
  DISABLED: 503, BUDGET_EXCEEDED: 429
} as const;
type ErrorCode = keyof typeof errors;
class Failure extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode) { super(code); this.code = code; }
}
function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  } });
}
function invalid(code: ErrorCode): Response { return response({error:code}, errors[code]); }
async function readJson(request: Request, signal: AbortSignal): Promise<unknown> {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) throw new Failure('BODY_TOO_LARGE');
  if (!request.body) throw new Failure('INVALID_REQUEST');
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_REQUEST_BYTES);
  let used = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once:true});
  try {
    if (signal.aborted) throw new Failure('TIMEOUT');
    while (true) {
      const part = await reader.read();
      if (signal.aborted) throw new Failure('TIMEOUT');
      if (part.done) break;
      if (part.value.byteLength + used > MAX_REQUEST_BYTES) throw new Failure('BODY_TOO_LARGE');
      bytes.set(part.value, used); used += part.value.byteLength;
    }
    try { return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0,used))); }
    catch { throw new Failure('INVALID_REQUEST'); }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
const gatewayErrors: Record<GatewayError['code'], ErrorCode> = {
  DISABLED: 'DISABLED', FORBIDDEN: 'FORBIDDEN', BUDGET_EXCEEDED: 'BUDGET_EXCEEDED', TIMEOUT: 'TIMEOUT',
  PROVIDER_FAILED: 'MOCK_FAILED', PROVIDER_REFUSED: 'MOCK_FAILED', INVALID_OUTPUT: 'INVALID_MOCK_OUTPUT'
};
export function createMockService({authenticate,authorize,mock=templateProposals,now=Date.now,timeoutMs=2000,userLimit=5,globalLimit=30,concurrentLimit=2,principalLimit=100,quota=createMemoryQuota({userLimit,globalLimit,principalLimit})}: Config) {
  if (typeof authenticate !== 'function' || typeof authorize !== 'function' || typeof mock !== 'function' || typeof now !== 'function' || typeof quota?.take !== 'function') throw Error('INVALID_SERVICE_CONFIG');
  boundedInt(timeoutMs, 1, 10000); boundedInt(concurrentLimit, 1, 10);
  let active = 0;
  return async function handle(request: Request): Promise<Response> {
    if (request.method !== 'POST') return invalid('METHOD_NOT_ALLOWED');
    let principal: string | null;
    try { principal = authenticate(request); } catch { return invalid('UNAUTHORIZED'); }
    if (!validPrincipal(principal)) return invalid('UNAUTHORIZED');
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return invalid('UNSUPPORTED_MEDIA');
    let timestamp: number;
    try { timestamp = now(); } catch { return invalid('BUSY'); }
    if (!Number.isFinite(timestamp)) return invalid('BUSY');
    // Take the concurrency slot first and synchronously, because a shared quota store is asynchronous.
    if (active>=concurrentLimit) return invalid('BUSY');
    active++;
    const controller=new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const work = (async () => {
      if (!(await authorized(authorize, principal))) return invalid('FORBIDDEN');
      if (controller.signal.aborted) return invalid('TIMEOUT');
      try { if (await quota.take(principal,timestamp) !== true) return invalid('RATE_LIMITED'); }
      catch { return invalid('BUSY'); }
      if (controller.signal.aborted) return invalid('TIMEOUT');
      let input;
      try { input=validateApprovedBrief(await readJson(request,controller.signal)); }
      catch (error) { return invalid(error instanceof Failure ? error.code : 'INVALID_REQUEST'); }
      if (controller.signal.aborted) return invalid('TIMEOUT');
      // The account may have been revoked while the request body or quota store was pending.
      if (!(await authorized(authorize, principal))) return invalid('FORBIDDEN');
      if (controller.signal.aborted) return invalid('TIMEOUT');
      let raw: unknown;
      try { raw=await mock(input.brief,controller.signal,principal); }
      catch (error) { return invalid(error instanceof GatewayError ? gatewayErrors[error.code] : 'MOCK_FAILED'); }
      if (controller.signal.aborted) return invalid('TIMEOUT');
      try { return response({schema:DRAFT_SCHEMA,mode:'server-mock',brief:input.brief,measurement:measurementContract(input.brief),ideas:assembleProposals(raw,input.brief)}); }
      catch { return invalid('INVALID_MOCK_OUTPUT'); }
    })();
    // A timed-out mock that ignores cancellation holds its slot until it truly settles.
    // The host still needs isolation/quotas to handle synchronous or non-cooperative tasks.
    const settled = work.then(result=>{active--;return result;},()=>{active--;return invalid('MOCK_FAILED');});
    const deadline = new Promise<Response>(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(invalid('TIMEOUT'));},timeoutMs);
    });
    try { return await Promise.race([settled,deadline]); } finally { clearTimeout(timer!); }
  };
}

