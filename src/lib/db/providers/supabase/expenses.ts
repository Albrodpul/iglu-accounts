import type { SupabaseClient } from "@supabase/supabase-js";
import { parseAmountQuery } from "@/lib/amount-search";
import { fetchAllRows } from "./fetch-all";

type ExpenseInsert = {
  excluded?: boolean;
  user_id: string;
  account_id?: string | null;
  category_id?: string | null;
  amount: number;
  concept?: string | null;
  expense_date: string;
  notes?: string | null;
  payment_method?: string;
  transfer_pair_id?: string;
};

/**
 * PostgREST `or` filter matching the concept or, when the query is a number,
 * the absolute amount. Returns null for plain-text queries (concept only).
 * Safe to interpolate: `parseAmountQuery` only accepts digits, a sign, one
 * decimal separator and "€", and the concept pattern is double-quoted.
 */
function conceptOrAmountFilter(search: string): string | null {
  const range = parseAmountQuery(search);
  if (!range) return null;
  const { min, max } = range;
  return [
    `concept.ilike."%${search.trim()}%"`,
    `and(amount.gte.${min},amount.lt.${max})`,
    `and(amount.lte.${-min},amount.gt.${-max})`,
  ].join(",");
}

/** Ids per request in an `in` filter: they travel in the URL, which has a size cap. */
const IN_CHUNK = 100;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IN_CHUNK) out.push(items.slice(i, i + IN_CHUNK));
  return out;
}

export function createExpensesRepo(client: SupabaseClient) {
  return {
    async findWithCategoryByMonth(accountId: string | null, month: number, year: number) {
      const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
      const endDate =
        month === 12
          ? `${year + 1}-01-01`
          : `${year}-${String(month + 1).padStart(2, "0")}-01`;

      const { data, error } = await fetchAllRows((from, to) => {
        let q = client
          .from("expenses")
          .select("*, category:categories(*)")
          .gte("expense_date", startDate)
          .lt("expense_date", endDate)
          .order("expense_date", { ascending: true })
          .order("id")
          .range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        return q;
      });
      if (error) throw error;
      return data;
    },

    async findWithCategoryByYear(accountId: string | null, year: number) {
      const { data, error } = await fetchAllRows((from, to) => {
        let q = client
          .from("expenses")
          .select("*, category:categories(*)")
          .gte("expense_date", `${year}-01-01`)
          .lt("expense_date", `${year + 1}-01-01`)
          .order("expense_date", { ascending: true })
          .order("id")
          .range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        return q;
      });
      if (error) throw error;
      return data;
    },

    async findAllDates(accountId: string | null) {
      const { data, error } = await fetchAllRows<{ expense_date: string }>((from, to) => {
        let q = client.from("expenses").select("expense_date").order("id").range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        return q;
      });
      if (error) throw error;
      return data;
    },

    /**
     * Distinct (year, month) pairs via Postgres RPC. Falls back to `null` if
     * migration 0026 hasn't been applied yet so callers can use `findAllDates`.
     */
    async findAvailablePeriodsRpc(accountId: string | null): Promise<{ year: number; month: number }[] | null> {
      if (typeof client.rpc !== "function") return null;
      const { data, error } = await client.rpc("get_available_periods", {
        p_account_id: accountId,
      });
      if (error) {
        // PGRST202 / 42883 = RPC not yet created in Supabase
        const code = (error as { code?: string }).code;
        if (code === "PGRST202" || code === "42883") return null;
        throw error;
      }
      return (data ?? []).map((r: { year: number; month: number }) => ({
        year: Number(r.year),
        month: Number(r.month),
      }));
    },

    async findAllAmounts(accountId: string | null) {
      const { data, error } = await fetchAllRows<{
        expense_date: string;
        amount: number;
        category_id: string;
        payment_method: string;
      }>((from, to) => {
        let q = client
          .from("expenses")
          .select("expense_date, amount, category_id, payment_method")
          .eq("excluded", false)
          .order("id")
          .range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        return q;
      });
      if (error) throw error;
      return data;
    },

    /**
     * Per-year balance totals via Postgres RPC. Falls back to `null` if
     * migration 0026 hasn't been applied yet so callers can use `findAllAmounts`.
     */
    async findBalanceSummaryRpc(
      accountId: string | null,
      debtCategoryId?: string | null,
    ): Promise<{ year: number; neto: number; bank_total: number; cash_total: number }[] | null> {
      if (typeof client.rpc !== "function") return null;
      const { data, error } = await client.rpc("get_account_balance_summary", {
        p_account_id: accountId,
        p_debt_category_id: debtCategoryId ?? null,
      });
      if (error) {
        const code = (error as { code?: string }).code;
        if (code === "PGRST202" || code === "42883") return null;
        throw error;
      }
      return (data ?? []).map(
        (r: { year: number; neto: number; bank_total: number; cash_total: number }) => ({
          year: Number(r.year),
          neto: Number(r.neto),
          bank_total: Number(r.bank_total),
          cash_total: Number(r.cash_total),
        }),
      );
    },

    async findAmountsByDateRange(accountId: string | null, start: string, end: string) {
      const { data } = await fetchAllRows<{ amount: number; category_id: string }>((from, to) => {
        let q = client
          .from("expenses")
          .select("amount, category_id")
          .eq("excluded", false)
          .gte("expense_date", start)
          .lt("expense_date", end)
          .order("id")
          .range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        return q;
      });
      return data;
    },

    async findRecurringNotesInRange(accountId: string | null, start: string, end: string) {
      let q = client
        .from("expenses")
        .select("notes")
        .like("notes", "auto:recurring:%")
        .gte("expense_date", start)
        .lt("expense_date", end);
      if (accountId) q = q.eq("account_id", accountId);
      const { data } = await q;
      return data ?? [];
    },

    async searchWithCategory(accountId: string | null, query: string) {
      let q = client
        .from("expenses")
        .select("*, category:categories(*)")
        .order("expense_date", { ascending: false })
        .limit(50);
      const amountFilter = conceptOrAmountFilter(query);
      q = amountFilter ? q.or(amountFilter) : q.ilike("concept", `%${query}%`);
      if (accountId) q = q.eq("account_id", accountId);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },

    async findLatestByConceptIlike(accountId: string | null, concept: string) {
      let q = client
        .from("expenses")
        .select("category_id, category:categories(id, name)")
        .ilike("concept", concept)
        .order("expense_date", { ascending: false })
        .limit(1);
      if (accountId) q = q.eq("account_id", accountId);
      const { data } = await q;
      return data && data.length > 0 ? data[0] : null;
    },

    /** Latest movements (concept, category, amount) to derive quick-entry hints. */
    async findRecentForHints(accountId: string | null, limit: number) {
      let q = client
        .from("expenses")
        .select("concept, category_id, amount, expense_date, payment_method, notes, category:categories(name)")
        .order("expense_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limit);
      if (accountId) q = q.eq("account_id", accountId);
      const { data } = await q;
      return (data ?? []) as unknown as {
        concept: string | null;
        category_id: string;
        amount: number;
        expense_date: string | null;
        payment_method: "bank" | "cash" | null;
        notes: string | null;
        category: { name: string } | null;
      }[];
    },

    async findDuplicate(
      accountId: string | null,
      params: {
        amount: number;
        category_id: string;
        expense_date: string;
        excludeId?: string;
      },
    ) {
      let q = client
        .from("expenses")
        .select("id, concept")
        .eq("amount", params.amount)
        .eq("category_id", params.category_id)
        .eq("expense_date", params.expense_date)
        .limit(1);
      if (accountId) q = q.eq("account_id", accountId);
      if (params.excludeId) q = q.neq("id", params.excludeId);
      const { data } = await q;
      return data && data.length > 0 ? data[0] : null;
    },

    async findTransferPair(id: string, userId: string) {
      const { data } = await client
        .from("expenses")
        .select("transfer_pair_id")
        .eq("id", id)
        .eq("user_id", userId)
        .single();
      return data ?? null;
    },

    async findByTransferPair(pairId: string, userId: string) {
      const { data } = await client
        .from("expenses")
        .select("id, amount, payment_method")
        .eq("transfer_pair_id", pairId)
        .eq("user_id", userId);
      return data ?? [];
    },

    async findForBackup(accountId: string) {
      // A truncated backup would look complete: read every page.
      const { data, error } = await fetchAllRows((from, to) =>
        client
          .from("expenses")
          .select("id, category_id, amount, concept, expense_date, notes, payment_method, transfer_pair_id, excluded")
          .eq("account_id", accountId)
          .order("expense_date", { ascending: true })
          .order("id")
          .range(from, to),
      );
      if (error) return null;
      return data;
    },

    async findPaginated(
      accountId: string | null,
      opts: {
        page: number;
        limit: number;
        ascending: boolean;
        search?: string;
        categoryId?: string;
        /** Latest `expense_date` to include (YYYY-MM-DD). */
        until?: string;
      },
    ) {
      const { page, limit, ascending, search, categoryId, until } = opts;
      const from = page * limit;
      const to = from + limit - 1;

      let q = client
        .from("expenses")
        .select("*, category:categories(*)")
        .order("expense_date", { ascending })
        .range(from, to);
      if (accountId) q = q.eq("account_id", accountId);
      if (search) {
        const amountFilter = conceptOrAmountFilter(search);
        q = amountFilter ? q.or(amountFilter) : q.ilike("concept", `%${search}%`);
      }
      if (categoryId) q = q.eq("category_id", categoryId);
      if (until) q = q.lte("expense_date", until);

      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },

    /** Amounts of every movement matching the list filters (not just one page). */
    async findAmountsFiltered(accountId: string | null, opts: { search?: string }) {
      // Rows marked "no contar" come too: the count matches the list, and the
      // total leaves them out (see summarizeMovements).
      const { data, error } = await fetchAllRows<{ amount: number; category_id: string | null; excluded: boolean }>((from, to) => {
        let q = client.from("expenses").select("amount, category_id, excluded").order("id").range(from, to);
        if (accountId) q = q.eq("account_id", accountId);
        if (opts.search) {
          const amountFilter = conceptOrAmountFilter(opts.search);
          q = amountFilter ? q.or(amountFilter) : q.ilike("concept", `%${opts.search}%`);
        }
        return q;
      });
      if (error) throw error;
      return data;
    },

    async findForDedup(accountId: string) {
      const { data } = await fetchAllRows<{ expense_date: string; amount: number; concept: string | null }>(
        (from, to) =>
          client
            .from("expenses")
            .select("expense_date, amount, concept")
            .eq("account_id", accountId)
            .order("id")
            .range(from, to),
      );
      return data;
    },

    async create(data: ExpenseInsert) {
      const { error } = await client.from("expenses").insert(data);
      return { error: error?.message ?? null };
    },

    async createMany(data: ExpenseInsert[]) {
      const { error } = await client.from("expenses").insert(data);
      return { error: error?.message ?? null };
    },

    async update(id: string, userId: string, data: Record<string, unknown>) {
      const { error } = await client
        .from("expenses")
        .update(data)
        .eq("id", id)
        .eq("user_id", userId);
      return { error: error?.message ?? null };
    },

    async delete(id: string, userId: string) {
      const { error } = await client
        .from("expenses")
        .delete()
        .eq("id", id)
        .eq("user_id", userId);
      return { error: error?.message ?? null };
    },

    /** What a bulk action needs to know about each selected movement. */
    async findByIds(ids: string[], userId: string) {
      const rows: { id: string; category_id: string | null; transfer_pair_id: string | null }[] = [];
      for (const part of chunks(ids)) {
        const { data, error } = await client
          .from("expenses")
          .select("id, category_id, transfer_pair_id")
          .eq("user_id", userId)
          .in("id", part);
        if (error) return { rows: [], error: error.message };
        rows.push(...(data ?? []));
      }
      return { rows, error: null };
    },

    /** Returns how many rows really changed, so the UI never reports more than happened. */
    async updateCategoryMany(ids: string[], userId: string, categoryId: string) {
      let updated = 0;
      for (const part of chunks(ids)) {
        const { data, error } = await client
          .from("expenses")
          .update({ category_id: categoryId, updated_at: new Date().toISOString() })
          .eq("user_id", userId)
          .in("id", part)
          .select("id");
        if (error) return { updated, error: error.message };
        updated += data?.length ?? 0;
      }
      return { updated, error: null };
    },

    /** Marks movements (by id or, with `column: "transfer_pair_id"`, whole transfers) as counting or not. */
    async setExcludedMany(values: string[], userId: string, excluded: boolean, column: "id" | "transfer_pair_id" = "id") {
      let updated = 0;
      for (const part of chunks(values)) {
        const { data, error } = await client
          .from("expenses")
          .update({ excluded, updated_at: new Date().toISOString() })
          .eq("user_id", userId)
          .in(column, part)
          .select("id");
        if (error) return { updated, error: error.message };
        updated += data?.length ?? 0;
      }
      return { updated, error: null };
    },

    /** Deletes by id or, with `column: "transfer_pair_id"`, both legs of each transfer. */
    async deleteMany(values: string[], userId: string, column: "id" | "transfer_pair_id" = "id") {
      let deleted = 0;
      for (const part of chunks(values)) {
        const { data, error } = await client
          .from("expenses")
          .delete()
          .eq("user_id", userId)
          .in(column, part)
          .select("id");
        if (error) return { deleted, error: error.message };
        deleted += data?.length ?? 0;
      }
      return { deleted, error: null };
    },

    async deleteByTransferPair(pairId: string, userId: string) {
      const { error } = await client
        .from("expenses")
        .delete()
        .eq("transfer_pair_id", pairId)
        .eq("user_id", userId);
      return { error: error?.message ?? null };
    },
  };
}

export type ExpensesRepo = ReturnType<typeof createExpensesRepo>;
