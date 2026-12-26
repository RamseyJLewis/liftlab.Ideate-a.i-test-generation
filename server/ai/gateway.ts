// One controlled path from a validated brief to checked proposals. Only mock providers can run.
import { authorized } from '../access.ts';
import type { Authorize } from '../access.ts';
import { validateBrief, validateProposals } from '../../demo/core.mjs';
import { costMicros } from './budget.ts';
import type { BudgetLedger } from './budget.ts';
import { GatewayError, boundedInt } from './contract.ts';
import type { Brief, GatewayCode, ModelRequest, ModelResult, Provider } from './contract.ts';
import { buildRequest } from './prompt.ts';
import { createMemoryStop } from './stop.ts';
import type { StopReason, StopSwitch } from './stop.ts';

const MAX_OUTPUT_BYTES = 12_288;
const REQUEST_OVERHEAD_TOKENS = 512;
// A larger forward jump could open the next day's or month's budget early.
const MAX_CLOCK_JUMP_MS = 300_000;

// Metadata only: no brief, prompt, output, principal or provider message.
export type GatewayEvent = Readonly<{ provider: string; promptVersion: string; outcome: 'OK' | GatewayCode; reservedMicros: number; chargedMicros: number }>;

export type GatewayConfig = Readonly<{
  provider: Provider;
  ledger: BudgetLedger;
  authorize: Authorize; // Trusted product feature permission, checked again after reservation.
  // Emergency stop, read before every call. Anything except true stops new calls.
  isEnabled: () => boolean;
  // Tripped by the gateway itself. Share it so that a restart or second process stays stopped.
  stop?: StopSwitch;
  now?: () => number;
  // Milliseconds from a clock that nobody can set. Compared with now() to notice a jump.
  elapsed?: () => number;
  maxOutputTokens?: number;
  maxCallMicros?: number;
  onEvent?: (event: GatewayEvent) => void;
}>;

// A token covers at least one byte in the tokenizers this is meant for, so bytes give an upper
// estimate without a vendor tokenizer. Confirm this for any real provider before enabling it.
export function inputTokenCeiling(request: ModelRequest): number {
  return new TextEncoder().encode(request.system + request.user + JSON.stringify(request.outputSchema)).byteLength + REQUEST_OVERHEAD_TOKENS;
}

const tokenCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 10_000_000;

function parseProposals(text: unknown): unknown {
  if (typeof text !== 'string' || text.length > MAX_OUTPUT_BYTES || new TextEncoder().encode(text).byteLength > MAX_OUTPUT_BYTES) throw new GatewayError('INVALID_OUTPUT');
  try {
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'proposals') throw Error();
    const proposals = validateProposals((body as { proposals: unknown }).proposals);
    // The request asks for exactly three, so fewer means the provider did not follow it.
    if (proposals.length !== 3) throw Error();
    return proposals;
  } catch { throw new GatewayError('INVALID_OUTPUT'); }
}

export function createGateway({ provider, ledger, authorize, isEnabled, stop = createMemoryStop(), now = Date.now, elapsed = () => performance.now(), maxOutputTokens = 1500, maxCallMicros = 50_000, onEvent }: GatewayConfig) {
  // There is deliberately no option that allows a paid provider. Enabling one needs a reviewed
  // code change, founder approval and a budget.
  if (provider.kind !== 'mock') throw Error('PAID_PROVIDER_NOT_AUTHORIZED');
  if (!/^[a-z0-9-]{1,64}$/.test(provider.id) || typeof provider.generate !== 'function' || typeof authorize !== 'function' || typeof isEnabled !== 'function') throw Error('INVALID_SERVICE_CONFIG');
  boundedInt(provider.price.inputMicrosPerMillion, 0, 1_000_000_000);
  boundedInt(provider.price.outputMicrosPerMillion, 0, 1_000_000_000);
  boundedInt(maxOutputTokens, 1, 8000); boundedInt(maxCallMicros, 0, 10_000_000);
  // Kept as well as the switch, so this gateway stops even if the switch cannot be written.
  // It stays stopped until it is started again, also after a person clears the shared stop.
  let halted = false;
  const unsaved: StopReason[] = [];
  const save = () => { try { while (unsaved.length) { stop.trip(unsaved[0]!); unsaved.shift(); } } catch { /* stopped here, and tried again at the next request */ } };
  const halt = (reason: StopReason) => { halted = true; unsaved.push(reason); save(); };
  const startedAt = now(), startedElapsed = elapsed();
  const readClock = () => {
    const at = now(), ahead = (at - startedAt) - (elapsed() - startedElapsed);
    if (!(ahead <= MAX_CLOCK_JUMP_MS)) { halt('CLOCK_JUMPED'); throw new GatewayError('DISABLED'); }
    return at;
  };

  return async function generate(input: Brief, signal: AbortSignal, principal: string): Promise<unknown> {
    const brief = validateBrief(input), request = buildRequest(brief, maxOutputTokens);
    const inputCeiling = inputTokenCeiling(request), reserved = costMicros(provider.price, inputCeiling, maxOutputTokens);
    let charged = 0;
    const report = (outcome: GatewayEvent['outcome']) => {
      try { onEvent?.({ provider: provider.id, promptVersion: request.promptVersion, outcome, reservedMicros: reserved, chargedMicros: charged }); } catch { /* reporting must not change the result */ }
    };
    const stopReason = (): 'DISABLED' | 'TIMEOUT' | null => {
      let enabled = false;
      try { enabled = isEnabled() === true && stop.isTripped() === false; } catch { /* stays stopped */ }
      return halted || !enabled ? 'DISABLED' : signal.aborted ? 'TIMEOUT' : null;
    };
    const run = async () => {
      save();
      const blocked = stopReason();
      if (blocked) throw new GatewayError(blocked);
      if (!(await authorized(authorize, principal))) throw new GatewayError('FORBIDDEN');
      const afterAccess = stopReason();
      if (afterAccess) throw new GatewayError(afterAccess);
      if (reserved > maxCallMicros) throw new GatewayError('BUDGET_EXCEEDED');
      let reservation: string | null;
      try { reservation = await ledger.reserve({ principal, micros: reserved, at: readClock() }); } catch { throw new GatewayError('DISABLED'); }
      if (reservation === null) throw new GatewayError('BUDGET_EXCEEDED');
      charged = reserved;
      // Things can change while the ledger answers, so check again right before the call. The permit
      // comes last, because it settles the order against a stop from any other process.
      // There is no await between here and the provider call.
      // An entitlement can be revoked while an atomic reservation is pending. Recheck before
      // the final stop permit. A future durable adapter must order revocation and dispatch across
      // processes; this callback alone cannot make a distributed authorization check atomic.
      const permitted = await authorized(authorize, principal);
      let stopped: 'DISABLED' | 'TIMEOUT' | 'FORBIDDEN' | null = stopReason() ?? (permitted ? null : 'FORBIDDEN');
      if (!stopped) try { if (stop.permit(reservation) !== true) stopped = 'DISABLED'; } catch { stopped = 'DISABLED'; }
      if (stopped) {
        // No call was made, so release the reservation. If that fails, it stays charged.
        try { await ledger.settle(reservation, 0); charged = 0; } catch { halt('COST_NOT_RECORDED'); }
        throw new GatewayError(stopped);
      }
      // From here the full reservation stays charged unless the provider reports valid usage.
      let result: ModelResult;
      // Exactly one attempt. A retry could charge twice for one request.
      try { result = await provider.generate(request, signal); } catch { throw new GatewayError(signal.aborted ? 'TIMEOUT' : 'PROVIDER_FAILED'); }
      const usage = result?.usage;
      if (!usage || !tokenCount(usage.inputTokens) || !tokenCount(usage.outputTokens)) throw new GatewayError('PROVIDER_FAILED');
      const actual = costMicros(provider.price, usage.inputTokens, usage.outputTokens);
      // Usage above the ceiling means the cost estimate is wrong, so stop before the next call.
      if (usage.inputTokens > inputCeiling || usage.outputTokens > maxOutputTokens) halt('USAGE_ABOVE_ESTIMATE');
      try { await ledger.settle(reservation, actual); charged = actual; } catch { halt('COST_NOT_RECORDED'); }
      if (signal.aborted) throw new GatewayError('TIMEOUT');
      if (result.status === 'refused') throw new GatewayError('PROVIDER_REFUSED');
      if (result.status !== 'completed') throw new GatewayError('INVALID_OUTPUT');
      return parseProposals(result.text);
    };
    try { const proposals = await run(); report('OK'); return proposals; }
    catch (error) { const known = error instanceof GatewayError ? error : new GatewayError('PROVIDER_FAILED'); report(known.code); throw known; }
  };
}
