import { describe, expect, it } from "vitest";
import { businessDaysSince, findStaleFunds, mapWithConcurrency } from "@/lib/cron-alerts";

describe("cron-alerts", () => {
  it("counts business days skipping weekends", () => {
    // 2026-12-18 is Friday, 2026-12-21 is Monday -> 1 business day
    expect(businessDaysSince("2026-12-18", new Date("2026-12-21T10:00:00Z"))).toBe(1);
    // 2026-12-14 is Monday, 2026-12-21 is Monday -> 5 business days
    expect(businessDaysSince("2026-12-14", new Date("2026-12-21T10:00:00Z"))).toBe(5);
    // Same day or future -> 0
    expect(businessDaysSince("2026-12-21", new Date("2026-12-21T10:00:00Z"))).toBe(0);
  });

  it("flags only funds older than maxBusinessDays", () => {
    const now = new Date("2026-12-21T10:00:00Z"); // Monday
    const stale = findStaleFunds(
      [
        { id: "1", name: "Fresh", price_date: "2026-12-18" }, // 1 bd
        { id: "2", name: "NoDate", price_date: null },
        { id: "3", name: "Old", price_date: "2026-12-11" }, // 6 bd
      ],
      now,
      4,
    );
    expect(stale.map((f) => [f.id, f.businessDaysOld])).toEqual([["3", 6]]);
  });

  it("runs tasks with bounded concurrency and preserves order", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});
