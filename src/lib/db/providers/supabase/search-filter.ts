import { parseAmountQuery } from "@/lib/amount-search";
import { recurringMarker } from "@/lib/recurring";

/** Escapes what LIKE treats as wildcards, so "50%" is searched literally. */
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** Double-quoted PostgREST value: inside it only `\` and `"` are special. */
const quoted = (value: string) => `"${value.replace(/[\\"]/g, "\\$&")}"`;

/**
 * PostgREST `or` filter behind the movement search boxes; the server-side twin
 * of `matchesSearch`. A number matches the concept or the absolute amount, any
 * other text matches the concept or the notes.
 */
export function movementSearchFilter(search: string): string {
  const text = search.trim();
  const pattern = likeLiteral(text);
  const concept = `concept.ilike.${quoted(`%${pattern}%`)}`;

  const range = parseAmountQuery(text);
  if (range) {
    const { min, max } = range;
    return [concept, `and(amount.gte.${min},amount.lt.${max})`, `and(amount.lte.${-min},amount.gt.${-max})`].join(",");
  }

  // Movements charged from a fixed one carry an internal tag on the first line of
  // their notes. It isn't something the user wrote, so only what follows counts.
  const tag = recurringMarker("");
  return [
    concept,
    `and(notes.ilike.${quoted(`%${pattern}%`)},notes.not.like.${quoted(`${tag}%`)})`,
    `notes.ilike.${quoted(`${tag}%\n%${pattern}%`)}`,
  ].join(",");
}
