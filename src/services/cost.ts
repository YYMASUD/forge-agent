import { getPreset } from "../providers/presets";
import type { Usage } from "../providers/types";

/** Estimated USD at the preset's uncached text rates; unpriced models return zero. */
export function estimateCost(provider: string, model: string, usage: Usage): number {
  const prices = getPreset(provider)?.prices;
  if (!prices || !Object.hasOwn(prices, model)) return 0;
  const tokens = (n: number) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
  const rate = prices[model];
  return (tokens(usage.inputTokens) * rate.input + tokens(usage.outputTokens) * rate.output) / 1e6;
}
