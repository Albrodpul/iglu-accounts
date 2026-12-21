import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "./fetch-all";

/** Price metadata columns added by later migrations; writes retry without them if missing. */
const OPTIONAL_PRICE_COLUMNS = ["price_date", "price_updated_at"];

export function createInvestmentsRepo(client: SupabaseClient) {
  return {
    // ─── Types ───

    async findTypes(accountId: string) {
      const { data, error } = await client
        .from("investment_types")
        .select("*")
        .eq("account_id", accountId)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },

    async findTypesForBackup(accountId: string) {
      const { data, error } = await client
        .from("investment_types")
        .select("id, name, sort_order")
        .eq("account_id", accountId)
        .order("sort_order", { ascending: true });
      if (error) return null;
      return data;
    },

    async findTypesByName(accountId: string) {
      const { data } = await client
        .from("investment_types")
        .select("id, name")
        .eq("account_id", accountId);
      return data ?? [];
    },

    async hasFundsForType(typeId: string, accountId: string) {
      const { data } = await client
        .from("investment_funds")
        .select("id")
        .eq("type_id", typeId)
        .eq("account_id", accountId)
        .limit(1);
      return !!(data && data.length > 0);
    },

    async createType(data: { name: string; account_id: string; sort_order?: number }) {
      const { error } = await client.from("investment_types").insert(data);
      return { error: error?.message ?? null };
    },

    async updateType(id: string, accountId: string, data: Record<string, unknown>) {
      const { error } = await client
        .from("investment_types")
        .update(data)
        .eq("id", id)
        .eq("account_id", accountId);
      return { error: error?.message ?? null };
    },

    async deleteType(id: string, accountId: string) {
      const { error } = await client
        .from("investment_types")
        .delete()
        .eq("id", id)
        .eq("account_id", accountId);
      return { error: error?.message ?? null };
    },

    // ─── Funds ───

    async findFunds(accountId: string) {
      const { data, error } = await client
        .from("investment_funds")
        .select("*, investment_type:investment_types(*)")
        .eq("account_id", accountId)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },

    async findFundAmounts(fundId: string, accountId: string) {
      const { data } = await client
        .from("investment_funds")
        .select("invested_amount, current_value")
        .eq("id", fundId)
        .eq("account_id", accountId)
        .single();
      return data ?? null;
    },

    async findFundsByName(accountId: string) {
      const { data } = await client
        .from("investment_funds")
        .select("id, name")
        .eq("account_id", accountId);
      return data ?? [];
    },

    async findFundsForBackup(accountId: string) {
      const { data, error } = await client
        .from("investment_funds")
        .select("id, type_id, name, isin, ticker, show_negative_returns, invested_amount, current_value, sort_order")
        .eq("account_id", accountId)
        .order("sort_order", { ascending: true });
      if (error) return null;
      return data;
    },

    // Returns funds with ISIN or ticker for a specific account, with contributions.
    // Used by the manual refresh server action.
    async findFundsForNavByAccount(accountId: string) {
      const { data, error } = await client
        .from("investment_funds")
        .select(`
          id,
          account_id,
          isin,
          ticker,
          invested_amount,
          show_negative_returns,
          price_date,
          investment_contributions(id, amount, purchase_price, units)
        `)
        .eq("account_id", accountId)
        .or("isin.not.is.null,ticker.not.is.null");
      if (error) throw error;
      return (data ?? []) as Array<{
        id: string;
        account_id: string;
        isin: string | null;
        ticker: string | null;
        invested_amount: number;
        show_negative_returns: boolean;
        price_date: string | null;
        investment_contributions: Array<{
          id: string;
          amount: number;
          purchase_price: number | null;
          units: number | null;
        }>;
      }>;
    },

    // Returns all funds that have an ISIN or ticker set, across ALL accounts, with their contributions.
    // Used by the NAV cron (service role required).
    async findFundsForNav() {
      const { data, error } = await client
        .from("investment_funds")
        .select(`
          id,
          name,
          account_id,
          isin,
          ticker,
          invested_amount,
          show_negative_returns,
          price_date,
          investment_contributions(id, amount, purchase_price, units)
        `)
        .or("isin.not.is.null,ticker.not.is.null");
      if (error) throw error;
      return (data ?? []) as Array<{
        id: string;
        name: string;
        account_id: string;
        isin: string | null;
        ticker: string | null;
        invested_amount: number;
        show_negative_returns: boolean;
        price_date: string | null;
        investment_contributions: Array<{
          id: string;
          amount: number;
          purchase_price: number | null;
          units: number | null;
        }>;
      }>;
    },

    async createFund(data: {
      name: string;
      type_id: string;
      isin?: string | null;
      ticker?: string | null;
      show_negative_returns?: boolean;
      invested_amount: number;
      current_value: number;
      account_id: string;
      sort_order?: number;
    }) {
      const { data: created, error } = await client
        .from("investment_funds")
        .insert(data)
        .select("id")
        .single();
      return { data: created, error: error?.message ?? null };
    },

    async updateFund(id: string, accountId: string, data: Record<string, unknown>) {
      const run = (values: Record<string, unknown>) =>
        client.from("investment_funds").update(values).eq("id", id).eq("account_id", accountId);
      let { error } = await run(data);
      // Before migrations 0023/0024 run these columns don't exist: the price
      // itself must still be saved.
      if (error && OPTIONAL_PRICE_COLUMNS.some((column) => column in data && error!.message.includes(column))) {
        const rest = { ...data };
        for (const column of OPTIONAL_PRICE_COLUMNS) delete rest[column];
        ({ error } = await run(rest));
      }
      return { error: error?.message ?? null };
    },

    async deleteFund(id: string, accountId: string) {
      const { error } = await client
        .from("investment_funds")
        .delete()
        .eq("id", id)
        .eq("account_id", accountId);
      return { error: error?.message ?? null };
    },

    // ─── Contributions ───

    async findContributions(fundId: string, accountId: string) {
      const { data, error } = await client
        .from("investment_contributions")
        .select("*")
        .eq("fund_id", fundId)
        .eq("account_id", accountId)
        .order("contribution_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },

    async findContributionsForBackup(fundIds: string[]) {
      const { data, error } = await fetchAllRows((from, to) =>
        client
          .from("investment_contributions")
          .select("id, fund_id, amount, purchase_price, units, contribution_date, notes")
          .in("fund_id", fundIds)
          .order("contribution_date", { ascending: true })
          .order("id")
          .range(from, to),
      );
      if (error) return null;
      return data;
    },

    async findContributionsForDedup(fundIds: string[]) {
      const { data } = await fetchAllRows<{ fund_id: string; amount: number; contribution_date: string }>(
        (from, to) =>
          client
            .from("investment_contributions")
            .select("fund_id, amount, contribution_date")
            .in("fund_id", fundIds)
            .order("id")
            .range(from, to),
      );
      return data;
    },

    async findContributionById(id: string, accountId: string) {
      const { data } = await client
        .from("investment_contributions")
        .select("amount, fund_id, purchase_price, units")
        .eq("id", id)
        .eq("account_id", accountId)
        .single();
      return data ?? null;
    },

    async createContribution(data: {
      fund_id: string;
      account_id: string;
      amount: number;
      purchase_price?: number | null;
      units?: number | null;
      contribution_date: string;
      notes?: string | null;
    }) {
      const { error } = await client.from("investment_contributions").insert(data);
      return { error: error?.message ?? null };
    },

    async createContributions(
      data: Array<{
        fund_id: string;
        account_id: string;
        amount: number;
        purchase_price?: number | null;
        units?: number | null;
        contribution_date: string;
        notes?: string | null;
      }>,
    ) {
      const { error } = await client.from("investment_contributions").insert(data);
      return { error: error?.message ?? null };
    },

    async updateContribution(id: string, accountId: string, data: Record<string, unknown>) {
      const { error } = await client
        .from("investment_contributions")
        .update(data)
        .eq("id", id)
        .eq("account_id", accountId);
      return { error: error?.message ?? null };
    },

    async deleteContribution(id: string, accountId: string) {
      const { error } = await client
        .from("investment_contributions")
        .delete()
        .eq("id", id)
        .eq("account_id", accountId);
      return { error: error?.message ?? null };
    },

    // ─── Monthly Returns ───

    async findMonthlyReturns(accountId: string) {
      const { data, error } = await client
        .from("investment_monthly_returns")
        .select("year, month, total_invested, current_value, return_amount, return_pct")
        .eq("account_id", accountId)
        .order("year", { ascending: true })
        .order("month", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Array<{
        year: number;
        month: number;
        total_invested: number;
        current_value: number;
        return_amount: number;
        return_pct: number;
      }>;
    },

    async upsertMonthlyReturn(data: {
      account_id: string;
      year: number;
      month: number;
      total_invested: number;
      current_value: number;
      return_amount: number;
      return_pct: number;
    }) {
      const { error } = await client
        .from("investment_monthly_returns")
        .upsert(data, { onConflict: "account_id,year,month" });
      return { error: error?.message ?? null };
    },
  };
}

export type InvestmentsRepo = ReturnType<typeof createInvestmentsRepo>;
