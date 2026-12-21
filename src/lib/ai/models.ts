// Gemini free-tier models in preference order. Pure (no HTTP) so it can be unit-tested.

export interface ModelChoice {
  name: string;
  thinking?: Record<string, string>;
}

/** Best fast model first, then lighter fallback and rolling alias. */
export const MODELS: ModelChoice[] = [
  { name: "gemini-3.6-flash", thinking: { thinkingLevel: "low" } },
  { name: "gemini-3.1-flash-lite" },
  { name: "gemini-flash-latest", thinking: { thinkingLevel: "low" } },
];

export interface ListedModel {
  name: string;
  supportedGenerationMethods?: string[];
}

/**
 * Fallback discovery when Google retires a model (404): picks the newest
 * `gemini-*-flash(-lite)` models available to this API key that weren't tried yet.
 */
export function pickReplacements(listed: ListedModel[], tried: string[]): ModelChoice[] {
  const version = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  return listed
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /^gemini-\d+(\.\d+)?-flash(-lite)?$/.test(n) && !tried.includes(n))
    .sort((a, b) => version(b) - version(a) || Number(a.includes("lite")) - Number(b.includes("lite")))
    .slice(0, 2)
    .map((name) => ({
      name,
      thinking: !name.includes("lite") && version(name) >= 3 ? { thinkingLevel: "low" } : undefined,
    }));
}
