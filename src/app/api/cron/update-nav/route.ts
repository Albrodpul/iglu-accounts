import { NextResponse } from "next/server";
import { getServiceDb } from "@/lib/db/service";
import { fetchNavByIsin, fetchPriceByTicker, calculateCurrentValue, priceFields } from "@/lib/nav";
import { mapWithConcurrency, notifyCronFailure } from "@/lib/cron-alerts";

/** Called hourly by Supabase pg_cron (see supabase/cron/update-nav.sql); a few funds take seconds each. */
export const maxDuration = 120;

const NAV_CONCURRENCY = 4;

type FundUpdateResult = {
  id: string;
  symbol: string;
  source: "isin" | "ticker";
  nav: number | null;
  updated: boolean;
  reason?: string;
};

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json(
      { error: "SUPABASE_SERVICE_ROLE_KEY is not configured" },
      { status: 500 },
    );
  }

  const db = getServiceDb();

  try {
    const funds = await db.investments.findFundsForNav();

    const results = await mapWithConcurrency(funds, NAV_CONCURRENCY, async (fund): Promise<FundUpdateResult> => {
      const usesTicker = !!fund.ticker;
      const symbol = fund.ticker ?? fund.isin ?? "unknown";
      const source = usesTicker ? "ticker" : "isin";

      try {
        const quote = usesTicker
          ? await fetchPriceByTicker(fund.ticker!)
          : await fetchNavByIsin(fund.isin!);
        const nav = quote?.price ?? null;

        if (quote === null || nav === null) {
          return { id: fund.id, symbol, source, nav: null, updated: false, reason: "price_not_found" };
        }

        const newCurrentValue = calculateCurrentValue(fund.investment_contributions, nav);

        if (newCurrentValue === null) {
          return { id: fund.id, symbol, source, nav, updated: false, reason: "no_priced_contributions" };
        }

        // Same rule as the manual refresh: a fund that hides losses never shows below cost.
        const effectiveValue = newCurrentValue < fund.invested_amount && !fund.show_negative_returns
          ? fund.invested_amount
          : newCurrentValue;

        const value = Math.round(effectiveValue * 100) / 100;
        const { error } = await db.investments.updateFund(fund.id, fund.account_id, {
          current_value: value,
          updated_at: new Date().toISOString(),
          ...priceFields(quote, fund.price_date),
        });

        return {
          id: fund.id,
          symbol,
          source,
          nav,
          updated: !error,
          reason: error ?? undefined,
        };
      } catch (err) {
        return {
          id: fund.id,
          symbol,
          source,
          nav: null,
          updated: false,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    });

    const updated = results.filter((r) => r.updated).length;
    const skipped = results.filter((r) => !r.updated).length;

    if (funds.length > 0 && updated === 0) {
      await notifyCronFailure(
        db,
        "update-nav",
        `Ninguno de los ${funds.length} fondos se pudo actualizar.`,
      );
    }

    return NextResponse.json({ updated, skipped, funds: results });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await notifyCronFailure(db, "update-nav", message);
    return NextResponse.json(
      { error: `Unexpected: ${message}` },
      { status: 500 },
    );
  }
}
