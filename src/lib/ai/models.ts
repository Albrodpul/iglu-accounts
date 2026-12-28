// Which Gemini models answer "Preguntar". Pure (no HTTP) so it can be unit-tested.
//
// The list keeps itself up to date: every day the free models Google offers sit an
// exam (see exam.ts). Newer isn't always better, so a model gets in by passing, and
// one that isn't marked free on Google's pricing page is never called. Same approach
// as the photo reader in `herrero`.

export interface ModelChoice {
  name: string;
  thinking?: Record<string, string>;
}

/** Low reasoning keeps answers quick; the "lite" models go without. */
export const choice = (name: string): ModelChoice =>
  name.includes("lite") ? { name } : { name, thinking: { thinkingLevel: "low" } };

/**
 * Used until there is a stored list. All free. No rolling aliases such as
 * `gemini-flash-latest`: they can point to a paid model from one day to the next.
 */
export const MODELS: ModelChoice[] = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.6-flash"].map(choice);
const LIST_SIZE = 3;

/** The stored list if it is valid; otherwise ours. */
export function storedOrDefault(stored: unknown): ModelChoice[] {
  if (!Array.isArray(stored)) return MODELS;
  const names = stored.filter((n): n is string => typeof n === "string" && n.startsWith("gemini-"));
  return names.length ? names.map(choice) : MODELS;
}

/**
 * Google's pricing page (markdown): model → whether its standard use is free. Only
 * those whose input AND output say "Free of charge" are; models missing from the
 * page are missing from the map.
 */
export function parsePricing(md: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const section of md.split(/^## /m).slice(1)) {
    const lines = section
      .replace(/<[^>]+>/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    // The first table is the standard one; the cell after the row title is the free tier.
    const freeCell = (title: string) => {
      const row = lines.findIndex((l) => l.startsWith(title));
      return row < 0 ? null : (lines[row + 1] ?? "");
    };
    const cells = [freeCell("Input price"), freeCell("Output price")];
    if (cells.includes(null)) continue;
    const free = cells.every((c) => /^free of charge/i.test(c!));
    for (const [, name] of section.matchAll(/^\*?\[`(gemini-[\w.-]+)`\]/gm)) out.set(name, free);
  }
  return out;
}

export interface ListedModel {
  name: string;
  supportedGenerationMethods?: string[];
}

/** Made for something else (voice, image, video, robots…) or not final. */
const OTHER_USE = /tts|image|banana|live|transcribe|omni|robotics|embedding|computer|audio|video|preview|exp/;

/** Models to examine: free for sure, available to this key and of general use. */
export function candidates(listed: ListedModel[], pricing: Map<string, boolean>): string[] {
  return listed
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => pricing.get(n) === true && !OTHER_USE.test(n));
}

/** One attempt. "busy": Google didn't answer in time; "wrong": it misunderstood the question. */
export interface Exam {
  model: string;
  question: string;
  seconds: number;
  result: "right" | "wrong" | "busy";
}

/** Right answers needed to be trusted, and attempts remembered per model. */
const MIN_RIGHT = 4;
export const KEEP = 12;
/** One slip in ten or more is forgiven; a newcomer can't have any. */
const MAX_WRONG = 0.1;
/** The next model joins in after this long (gemini.ts), so slower counts as not being there. */
export const STAGGER_MS = 6_000;

/**
 * The list to use, always out of `free`. First the models that passed: those that
 * answer in time more often, then the fastest. Any place left goes to the current
 * ones, then to those doing well so far. If all fail, the ones that fail least.
 */
export function rankModels(current: ModelChoice[], exams: Exam[], free: string[]): ModelChoice[] {
  const stats = free.map((name) => {
    const all = exams.filter((e) => e.model === name);
    const right = all.filter((e) => e.result === "right");
    const wrong = all.filter((e) => e.result === "wrong").length;
    const times = right.map((e) => e.seconds).sort((a, b) => a - b);
    return {
      name,
      right: right.length,
      wrongShare: wrong ? wrong / (wrong + right.length) : 0,
      inTime: all.length ? right.filter((e) => e.seconds * 1000 <= STAGGER_MS).length / all.length : 0,
      median: times[Math.floor(times.length / 2)] ?? Infinity,
    };
  });
  const byAvailability = (a: (typeof stats)[number], b: (typeof stats)[number]) =>
    b.inTime - a.inTime || a.median - b.median;

  const fine = stats.filter((s) => s.wrongShare <= MAX_WRONG);
  const passed = fine.filter((s) => s.right >= MIN_RIGHT).sort(byAvailability);
  const kept = current.flatMap((m) => fine.filter((s) => s.name === m.name));
  const promising = fine.filter((s) => s.right > 0).sort(byAvailability);
  const names = [...new Set([...passed, ...kept, ...promising].map((s) => s.name))].slice(0, LIST_SIZE);
  if (names.length) return names.map(choice);
  return [...stats]
    .sort((a, b) => a.wrongShare - b.wrongShare || byAvailability(a, b))
    .slice(0, LIST_SIZE)
    .map((s) => choice(s.name));
}
