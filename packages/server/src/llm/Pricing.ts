/** USD per million tokens (Anthropic first-party list prices, Dec 2026). */
export const pricing: Record<string, { readonly input: number; readonly output: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  // OpenRouter comparison model (strategy D); approximate list price.
  "google/gemini-3-flash": { input: 0.3, output: 2.5 }
}

export const costUsd = (model: string, inputTokens: number, outputTokens: number): number => {
  const p = pricing[model] ?? { input: 0, output: 0 }
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000
}

/** EUR per USD used for the "cost per document" headline (NF4 target is in EUR). */
export const eurPerUsd = 0.92
