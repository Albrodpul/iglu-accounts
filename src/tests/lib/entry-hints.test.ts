import { describe, expect, it } from "vitest";
import {
  buildEntryHints,
  filterConceptHints,
  matchConceptCategory,
  scoreCategoriesForAmount,
  type HintSourceRow,
} from "@/lib/entry-hints";

const row = (concept: string | null, category_id: string, amount: number, categoryName = "Comida"): HintSourceRow => ({
  concept,
  category_id,
  amount,
  categoryName,
});

describe("buildEntryHints", () => {
  it("ranks repeated concepts, case-insensitively, keeping the newest spelling and category", () => {
    const { concepts } = buildEntryHints([
      row("Mercadona", "cat-super", -40), // newest first
      row("mercadona", "cat-food", -35),
      row("MERCADONA", "cat-food", -20),
      row("Repsol", "cat-fuel", -60),
      row("Repsol", "cat-fuel", -55),
      row("Cine", "cat-ocio", -9), // one-off: no chip
    ]);

    expect(concepts.map((c) => [c.concept, c.count])).toEqual([
      ["Mercadona", 3],
      ["Repsol", 2],
    ]);
    expect(concepts[0].category_id).toBe("cat-super");
  });

  it("separates expense and income concepts", () => {
    const { concepts } = buildEntryHints([
      row("Bizum", "c", -10),
      row("Bizum", "c", -12),
      row("Bizum", "i", 50, "Ingreso"),
      row("Bizum", "i", 30, "Ingreso"),
    ]);
    expect(concepts.map((c) => c.kind).sort()).toEqual(["expense", "income"]);
  });

  it("ignores debts and transfers, and counts category usage", () => {
    const { concepts, categoryUsage } = buildEntryHints([
      row("Préstamo", "debt", 100, "Deuda"),
      row("Préstamo", "debt", 100, "Deuda"),
      row("Cajero", "tr", -50, "Traspaso"),
      row("Pan", "food", -1),
      row(null, "food", -2),
    ]);
    expect(concepts).toEqual([]);
    expect(categoryUsage).toEqual({ food: 2 });
  });

  it("skips cron-generated recurring expenses so fixed bills don't crowd quick picks", () => {
    const { concepts, categoryUsage } = buildEntryHints([
      { ...row("Hipoteca", "mortgage", -800, "Hipoteca"), notes: "auto:recurring:r1" },
      { ...row("Hipoteca", "mortgage", -800, "Hipoteca"), notes: "auto:recurring:r1" },
      { ...row("Mercadona", "food", -40), payment_method: "bank" },
      { ...row("Mercadona", "food", -35), payment_method: "bank" },
    ]);
    expect(concepts.map((c) => c.concept)).toEqual(["Mercadona"]);
    expect(concepts[0].payment_method).toBe("bank");
    expect(categoryUsage.mortgage).toBeUndefined();
  });

  it("weights recent movements higher than old ones", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    const { categoryUsage } = buildEntryHints(
      [
        { ...row("Café", "cafe", -2), expense_date: "2026-12-20" },
        { ...row("Café", "cafe", -2), expense_date: "2026-12-19" },
        { ...row("Vuelo", "travel", -200), expense_date: "2026-06-01" },
        { ...row("Vuelo", "travel", -200), expense_date: "2026-06-02" },
        { ...row("Vuelo", "travel", -200), expense_date: "2026-06-03" },
      ],
      12,
      now,
    );
    expect(categoryUsage.cafe).toBeGreaterThan(categoryUsage.travel);
  });

  it("boosts categories whose historical median matches the typed amount", () => {
    const { categoryUsage, categoryAmountProfiles } = buildEntryHints([
      row("Café", "cafe", -2.2),
      row("Café", "cafe", -2.5),
      row("Mercadona", "super", -60),
      row("Mercadona", "super", -65),
      row("Mercadona", "super", -70),
    ]);
    const scored = scoreCategoriesForAmount(categoryUsage, categoryAmountProfiles, 2.4)!;
    expect(scored.cafe).toBeGreaterThan(scored.super);
  });

  it("filters concept chips by selected category or typed query and matches category live", () => {
    const concepts = [
      { concept: "Mercadona", category_id: "food", kind: "expense" as const, count: 5 },
      { concept: "Repsol", category_id: "car", kind: "expense" as const, count: 3 },
      { concept: "Parking", category_id: "car", kind: "expense" as const, count: 2 },
    ];
    expect(filterConceptHints(concepts, { kind: "expense", categoryId: "car" }).map((c) => c.concept)).toEqual([
      "Repsol",
      "Parking",
    ]);
    expect(filterConceptHints(concepts, { kind: "expense", query: "mer" }).map((c) => c.concept)).toEqual([
      "Mercadona",
    ]);
    expect(matchConceptCategory(concepts, "rep")?.category_id).toBe("car");
  });
});
