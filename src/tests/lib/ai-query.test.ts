import { describe, expect, it } from "vitest";
import { queryPlanSchema } from "@/lib/ai/query-plan";

describe("query plan", () => {
  it("validates structured query plans with Zod", () => {
    const ok = queryPlanSchema.safeParse({
      intent: "compare_periods",
      yearA: 2026,
      monthA: 12,
      yearB: 2026,
      monthB: 11,
      categoryName: "Comida",
    });
    expect(ok.success).toBe(true);

    const bad = queryPlanSchema.safeParse({
      intent: "period_summary",
      year: 2026,
      month: 15,
    });
    expect(bad.success).toBe(false);
  });
});
