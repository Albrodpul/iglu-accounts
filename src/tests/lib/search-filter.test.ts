import { describe, expect, it } from "vitest";
import { movementSearchFilter } from "@/lib/db/providers/supabase/search-filter";

describe("movementSearchFilter", () => {
  it("looks for text in the concept and the notes", () => {
    expect(movementSearchFilter(" luz ")).toBe(
      'concept.ilike."%luz%",and(notes.ilike."%luz%",notes.not.like."auto:recurring:%"),notes.ilike."auto:recurring:%\n%luz%"',
    );
  });

  it("looks for numbers in the concept and the amount only", () => {
    expect(movementSearchFilter("80")).toBe(
      'concept.ilike."%80%",and(amount.gte.80,amount.lt.81),and(amount.lte.-80,amount.gt.-81)',
    );
  });

  it("escapes quotes, backslashes and wildcards", () => {
    expect(movementSearchFilter('a",b')).toContain('concept.ilike."%a\\",b%"');
    expect(movementSearchFilter("50% x")).toContain('concept.ilike."%50\\\\% x%"');
  });
});
