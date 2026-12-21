import { describe, expect, it } from "vitest";
import { pickReplacements } from "@/lib/ai/models";
import { queryPlanSchema } from "@/lib/ai/query-plan";

describe("ai models & query plan", () => {
  it("picks newest flash replacements excluding already tried models", () => {
    const listed = [
      { name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.9-flash-lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.9-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-5.0-flash-tts", supportedGenerationMethods: ["generateContent"] },
    ];
    const picked = pickReplacements(listed, ["gemini-3.6-flash"]);
    expect(picked.map((m) => m.name)).toEqual(["gemini-3.9-flash", "gemini-3.9-flash-lite"]);
    expect(picked[0].thinking).toEqual({ thinkingLevel: "low" });
    expect(picked[1].thinking).toBeUndefined();
  });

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
