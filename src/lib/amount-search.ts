import { splitRecurringNotes } from "@/lib/recurring";

/**
 * Lets the movement search box find amounts as well as concepts and notes.
 *
 * A query that looks like a number ("80", "80,1", "80.19", "-99") becomes a
 * range over the absolute amount, as precise as what was typed:
 *   "80"    → [80, 81)        "80,1" → [80.10, 80.20)        "80,19" → [80.19, 80.20)
 * so typing more digits narrows the result. The sign is ignored: "99" finds a
 * 99 € expense (stored as -99) and a 99 € income alike.
 */
export type AmountRange = { min: number; max: number };

const AMOUNT_QUERY = /^[-+−]?\s*(\d+)(?:[.,](\d{1,2}))?\s*€?$/;

export function parseAmountQuery(query: string): AmountRange | null {
  const match = AMOUNT_QUERY.exec(query.trim());
  if (!match) return null;
  const [, whole, decimals = ""] = match;
  const min = Number(`${whole}.${decimals || "0"}`);
  const step = decimals.length === 0 ? 1 : decimals.length === 1 ? 0.1 : 0.01;
  // Rounded to cents so 80.1 + 0.1 doesn't become 80.19999999999999.
  return { min, max: Math.round((min + step) * 100) / 100 };
}

export function amountInRange(amount: number, range: AmountRange): boolean {
  const abs = Math.round(Math.abs(amount) * 100) / 100;
  return abs >= range.min && abs < range.max;
}

type Searchable = { concept: string | null; amount: number; notes?: string | null };

/** Client-side match used by lists that already hold their movements. */
export function matchesSearch(expense: Searchable, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (expense.concept?.toLowerCase().includes(q)) return true;
  // A number doesn't look into the notes: pasted reports are full of figures,
  // so "80" would bring up nearly all of them.
  const range = parseAmountQuery(q);
  if (range) return amountInRange(expense.amount, range);
  return splitRecurringNotes(expense.notes).text.toLowerCase().includes(q);
}

const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 70;

/**
 * The bit of the note around the match, to explain why a movement was found.
 * `null` when the concept already explains it (or the query is a number).
 */
export function noteSnippet(
  expense: Pick<Searchable, "concept" | "notes">,
  query: string,
): { before: string; match: string; after: string } | null {
  const q = query.trim().toLowerCase();
  if (!q || parseAmountQuery(q) || expense.concept?.toLowerCase().includes(q)) return null;
  const { text } = splitRecurringNotes(expense.notes);
  const at = text.toLowerCase().indexOf(q);
  if (at < 0) return null;
  const end = at + q.length;
  const from = Math.max(0, at - SNIPPET_BEFORE);
  const to = Math.min(text.length, end + SNIPPET_AFTER);
  const oneLine = (s: string) => s.replace(/\s+/g, " ");
  return {
    before: (from > 0 ? "…" : "") + oneLine(text.slice(from, at)),
    match: oneLine(text.slice(at, end)),
    after: oneLine(text.slice(end, to)) + (to < text.length ? "…" : ""),
  };
}
