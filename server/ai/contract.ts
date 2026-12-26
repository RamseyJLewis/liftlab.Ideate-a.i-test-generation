// Provider-neutral contract. No vendor SDK, endpoint, model name or credential belongs in this file.
export type Brief = { context: string; goal: string; friction: string; evidence: string; elements?: Record<string, string> };

export type ModelRequest = Readonly<{
  promptVersion: string;
  system: string;
  user: string;
  outputSchema: object;
  maxOutputTokens: number;
}>;

export type ModelResult = {
  status: 'completed' | 'truncated' | 'refused';
  text: string;
  usage: { inputTokens: number; outputTokens: number };
};

// Prices are whole micro-dollars per million tokens, so cost arithmetic stays in integers.
export type Price = Readonly<{ inputMicrosPerMillion: number; outputMicrosPerMillion: number }>;

export type Provider = Readonly<{
  id: string;
  kind: 'mock' | 'paid';
  price: Price;
  // Makes at most one upstream attempt, honors the signal, and never retries by itself.
  generate: (request: ModelRequest, signal: AbortSignal) => Promise<ModelResult>;
}>;

export const GATEWAY_CODES = ['DISABLED', 'FORBIDDEN', 'BUDGET_EXCEEDED', 'TIMEOUT', 'PROVIDER_FAILED', 'PROVIDER_REFUSED', 'INVALID_OUTPUT'] as const;
export type GatewayCode = typeof GATEWAY_CODES[number];

// Carries a fixed code only. Provider messages may hold secrets or content, so they are dropped.
export class GatewayError extends Error {
  readonly code: GatewayCode;
  constructor(code: GatewayCode) { super(code); this.name = 'GatewayError'; this.code = code; }
}

export function boundedInt(value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('INVALID_SERVICE_CONFIG');
  return value;
}
