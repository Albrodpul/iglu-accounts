import type { Db } from "@/lib/db";
import { sendPushToMany } from "@/lib/web-push";

export type StaleFundCandidate = {
  id: string;
  name?: string | null;
  isin?: string | null;
  ticker?: string | null;
  price_date?: string | null;
};

/**
 * Counts Mon–Fri days strictly between `fromDate` (YYYY-MM-DD) and `now`.
 * Used to spot funds/tickers whose price source stopped updating without
 * flagging normal weekends.
 */
export function businessDaysSince(fromDate: string, now: Date = new Date()): number {
  const parts = fromDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  const start = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (end <= start) return 0;

  let days = 0;
  const cursor = new Date(start);
  cursor.setUTCDate(cursor.getUTCDate() + 1);
  while (cursor <= end) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) days++;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

/**
 * Returns funds whose last known `price_date` is older than `maxBusinessDays`
 * working days. Funds with no `price_date` yet are ignored (not yet priced).
 */
export function findStaleFunds<T extends StaleFundCandidate>(
  funds: T[],
  now: Date = new Date(),
  maxBusinessDays = 4,
): Array<T & { businessDaysOld: number }> {
  const stale: Array<T & { businessDaysOld: number }> = [];
  for (const fund of funds) {
    if (!fund.price_date) continue;
    const age = businessDaysSince(fund.price_date, now);
    if (age > maxBusinessDays) {
      stale.push({ ...fund, businessDaysOld: age });
    }
  }
  return stale;
}

/**
 * Runs `fn` over `items` with bounded concurrency, preserving input order.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

async function sendOwnerAlert(db: Db, payload: { title: string; body: string; url?: string }) {
  try {
    const ownerIds = await db.accounts.getOwnerUserIds();
    if (ownerIds.length === 0) return 0;
    const subscriptions = await db.notifications.findByUsers(ownerIds);
    if (subscriptions.length === 0) return 0;
    const result = await sendPushToMany(subscriptions, payload);
    if (result.expired.length > 0) {
      await db.notifications.deleteByEndpoints(result.expired);
    }
    return result.sent;
  } catch {
    // Alerts must never crash or mask the original cron response.
    return 0;
  }
}

/** Best-effort Web Push to account owners when a scheduled job fails. */
export async function notifyCronFailure(db: Db, jobName: string, details: string): Promise<number> {
  const snippet = details.length > 180 ? `${details.slice(0, 177)}...` : details;
  return sendOwnerAlert(db, {
    title: `Iglú · Error en cron (${jobName})`,
    body: snippet,
    url: "/dashboard",
  });
}

/** Best-effort daily Web Push when any fund/ticker stops receiving fresh prices. */
export async function notifyStalePrices(
  db: Db,
  staleFunds: Array<StaleFundCandidate & { businessDaysOld: number }>,
): Promise<number> {
  if (staleFunds.length === 0) return 0;
  const lines = staleFunds.slice(0, 4).map((f) => {
    const label = f.name || f.ticker || f.isin || "Fondo";
    return `• ${label} (${f.businessDaysOld} días hábiles)`;
  });
  if (staleFunds.length > 4) {
    lines.push(`…y ${staleFunds.length - 4} más`);
  }
  return sendOwnerAlert(db, {
    title: "Iglú · Precios sin actualizar",
    body: lines.join("\n"),
    url: "/investments",
  });
}
