// What a Claude call costs, from its reported token usage.

export interface CallUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** USD per million tokens. Cache writes use the 5-minute rate (1.25× input). */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};

/** Null when we don't know the model's price. */
export function costUsd(usage: CallUsage, model: string): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (
    (usage.input * p.input + usage.cacheWrite * p.input * 1.25 + usage.cacheRead * p.cacheRead + usage.output * p.output) /
    1_000_000
  );
}

/** For enforcing a cap: an unknown model is charged at a deliberately high rate, never as free. */
export function chargeUsd(usage: CallUsage, model: string): number {
  return (
    costUsd(usage, model) ??
    ((usage.input + usage.cacheWrite * 1.25) * 10 + usage.cacheRead * 1 + usage.output * 50) / 1_000_000
  );
}
