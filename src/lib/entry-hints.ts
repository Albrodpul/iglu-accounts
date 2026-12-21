import { splitRecurringNotes } from "@/lib/recurring";

/**
 * Quick-entry hints for the movement form, derived from recent history:
 * frequent concepts (one tap fills concept + category + payment method),
 * recency-weighted per-category usage, and per-category amount profiles so
 * typing an amount first surfaces matching categories.
 */

export type HintSourceRow = {
  concept: string | null;
  category_id: string;
  amount: number;
  categoryName: string | null;
  expense_date?: string | null;
  payment_method?: "bank" | "cash" | null;
  notes?: string | null;
  is_recurring?: boolean;
};

export type ConceptHint = {
  concept: string;
  category_id: string;
  kind: "expense" | "income";
  count: number;
  /** Recency-weighted frequency used for ranking. */
  score?: number;
  /** Most common payment method for this concept. */
  payment_method?: "bank" | "cash";
};

export type CategoryAmountProfile = {
  median: number;
  count: number;
};

export type EntryHints = {
  concepts: ConceptHint[];
  categoryUsage: Record<string, number>;
  categoryAmountProfiles?: Record<string, CategoryAmountProfile>;
};

/** Bookkeeping categories never offered as quick picks. */
const RESERVED = new Set(["deuda", "traspaso"]);

/** Recency half-life in days: movements from the last ~6 weeks weigh ~2x older ones. */
const HALF_LIFE_DAYS = 45;
const MS_PER_DAY = 86_400_000;

function recencyWeight(expenseDate: string | null | undefined, nowMs: number): number {
  if (!expenseDate) return 1;
  const parsed = Date.parse(`${expenseDate}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return 1;
  const ageDays = Math.max(0, (nowMs - parsed) / MS_PER_DAY);
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * `rows` must be ordered newest first: the newest spelling and category of a
 * concept win, so the hints follow how the user writes things *now*.
 *
 * Recurring movements created by the cron are skipped so fixed bills (hipoteca,
 * luz...) don't crowd out daily manual categories.
 */
export function buildEntryHints(
  rows: HintSourceRow[],
  maxConcepts = 24,
  now: Date = new Date(),
): EntryHints {
  const nowMs = now.getTime();
  const byConcept = new Map<
    string,
    ConceptHint & { score: number; bankCount: number; cashCount: number }
  >();
  const categoryUsage: Record<string, number> = {};
  const categoryAmounts = new Map<string, number[]>();

  for (const row of rows) {
    const name = row.categoryName?.toLowerCase() ?? "";
    if (RESERVED.has(name) || row.amount === 0) continue;
    if (row.is_recurring || splitRecurringNotes(row.notes).marker !== null) continue;

    const weight = recencyWeight(row.expense_date, nowMs);
    categoryUsage[row.category_id] = (categoryUsage[row.category_id] ?? 0) + weight;

    if (row.amount < 0) {
      const list = categoryAmounts.get(row.category_id);
      const abs = Math.abs(row.amount);
      if (list) list.push(abs);
      else categoryAmounts.set(row.category_id, [abs]);
    }

    const concept = row.concept?.trim();
    if (!concept) continue;
    const kind = row.amount < 0 ? "expense" : "income";
    const key = `${kind}:${concept.toLowerCase()}`;
    const existing = byConcept.get(key);
    if (existing) {
      existing.count += 1;
      existing.score += weight;
      if (row.payment_method === "cash") existing.cashCount += 1;
      else if (row.payment_method === "bank") existing.bankCount += 1;
    } else {
      byConcept.set(key, {
        concept,
        category_id: row.category_id,
        kind,
        count: 1,
        score: weight,
        bankCount: row.payment_method === "bank" ? 1 : 0,
        cashCount: row.payment_method === "cash" ? 1 : 0,
      });
    }
  }

  const concepts: ConceptHint[] = [...byConcept.values()]
    .filter((c) => c.count >= 2) // one-offs aren't worth a chip
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, maxConcepts)
    .map((c) => ({
      concept: c.concept,
      category_id: c.category_id,
      kind: c.kind,
      count: c.count,
      score: Math.round(c.score * 100) / 100,
      ...(c.cashCount > 0 || c.bankCount > 0
        ? { payment_method: c.cashCount > c.bankCount ? "cash" : "bank" }
        : {}),
    }));

  const categoryAmountProfiles: Record<string, CategoryAmountProfile> = {};
  for (const [catId, amounts] of categoryAmounts) {
    if (amounts.length >= 2) {
      categoryAmountProfiles[catId] = {
        median: Math.round(median(amounts) * 100) / 100,
        count: amounts.length,
      };
    }
  }

  return { concepts, categoryUsage, categoryAmountProfiles };
}

/**
 * Re-scores category usage given the amount currently typed by the user.
 * Categories whose historical median is close (in log-scale) to `amount` get
 * boosted, surfacing e.g. Café for 2 € or Supermercado/Gasolina for 60 €.
 */
export function scoreCategoriesForAmount(
  categoryUsage: Record<string, number> | undefined,
  profiles: Record<string, CategoryAmountProfile> | undefined,
  amount: number | null,
): Record<string, number> | undefined {
  if (!categoryUsage) return undefined;
  if (!profiles || amount === null || !Number.isFinite(amount) || amount <= 0) {
    return categoryUsage;
  }

  const scored: Record<string, number> = {};
  for (const [catId, base] of Object.entries(categoryUsage)) {
    const profile = profiles[catId];
    if (!profile || profile.median <= 0) {
      scored[catId] = base;
      continue;
    }
    const logDist = Math.abs(Math.log(amount / profile.median));
    // Gaussian affinity in log-space: ~2.8x at exact median, ~1.7x at 2x away, ~1x at 10x away.
    const boost = 1 + 1.8 * Math.exp(-(logDist * logDist) / 0.5);
    scored[catId] = base * boost;
  }
  return scored;
}

/**
 * Picks up to `limit` concept chips tailored to the current form state:
 * - While typing a concept: prefix matches first, then substring matches.
 * - When a category is already picked (and concept is empty): concepts from
 *   that category first, falling back to global frequent concepts.
 */
export function filterConceptHints(
  concepts: ConceptHint[],
  opts: {
    kind: "expense" | "income";
    categoryId?: string;
    query?: string;
    limit?: number;
  },
): ConceptHint[] {
  const limit = opts.limit ?? 5;
  const byKind = concepts.filter((c) => c.kind === opts.kind);
  const q = opts.query?.trim().toLowerCase() ?? "";

  if (q) {
    const starts = byKind.filter((c) => c.concept.toLowerCase().startsWith(q));
    const contains = byKind.filter(
      (c) => !c.concept.toLowerCase().startsWith(q) && c.concept.toLowerCase().includes(q),
    );
    return [...starts, ...contains].slice(0, limit);
  }

  if (opts.categoryId && opts.kind === "expense") {
    const inCategory = byKind.filter((c) => c.category_id === opts.categoryId);
    if (inCategory.length > 0) {
      return inCategory.slice(0, limit);
    }
  }

  return byKind.slice(0, limit);
}

/**
 * Instant client-side category suggestion from known concepts while typing,
 * avoiding a server round-trip for frequent concepts.
 */
export function matchConceptCategory(
  concepts: ConceptHint[],
  query: string,
): ConceptHint | null {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return null;

  const expenseConcepts = concepts.filter((c) => c.kind === "expense");
  const exact = expenseConcepts.find((c) => c.concept.toLowerCase() === q);
  if (exact) return exact;

  if (q.length >= 3) {
    const prefixMatches = expenseConcepts.filter((c) => c.concept.toLowerCase().startsWith(q));
    if (prefixMatches.length > 0) {
      const uniqueCategories = new Set(prefixMatches.map((c) => c.category_id));
      if (uniqueCategories.size === 1) return prefixMatches[0];
    }
  }

  return null;
}
