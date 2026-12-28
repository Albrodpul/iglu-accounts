"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { getAuthUser } from "@/lib/db/auth";
import { getSelectedAccountId, hasInvestmentsEnabled } from "./accounts";
import { getAvailablePeriods } from "./expenses";
import { getCategories, getDebtCategoryId, getTransferCategoryId } from "./categories";
import { getInvestmentSummary } from "./investments";
import { getRecurringExpenses } from "./recurring";
import { askGeminiJson, AiQueryError, isAiConfigured } from "@/lib/ai/gemini";
import { MODELS, storedOrDefault, type ModelChoice } from "@/lib/ai/models";
import { getServiceDb } from "@/lib/db/service";
import {
  buildAnswerSystemPrompt,
  buildPlannerSystemPrompt,
  queryPlanSchema,
  type FinanceAnswer,
  type QueryPlan,
} from "@/lib/ai/query-plan";
import { calculateFinancialTotals } from "@/lib/expense-metrics";
import { spentByCategory } from "@/lib/aggregations";
import { formatCurrency, MONTHS } from "@/lib/format";
import { toLocalISODate } from "@/lib/dates";
import { isReservedCategoryName } from "@/lib/reserved-categories";
import type { Category, ExpenseWithCategory } from "@/types";

const MAX_QUESTION_LENGTH = 280;

const summaryResponseSchema = z.object({
  summary: z.string().trim().min(1).max(400),
});

export async function isAiEnabled(): Promise<boolean> {
  return isAiConfigured();
}

/** The models picked by the daily exam; the built-in ones if they can't be read. */
async function currentModels(): Promise<ModelChoice[]> {
  try {
    return storedOrDefault((await getServiceDb().aiModels.find())?.models);
  } catch {
    return MODELS;
  }
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function matchCategory(categories: Category[], name: string | null | undefined): Category | null {
  if (!name) return null;
  const target = normalize(name);
  return (
    categories.find((c) => normalize(c.name) === target) ??
    categories.find((c) => normalize(c.name).includes(target) || target.includes(normalize(c.name))) ??
    null
  );
}

function periodLabel(year: number, month?: number | null): string {
  return month ? `${MONTHS[month - 1].toLowerCase()} ${year}` : `${year}`;
}

function periodHref(year: number, month?: number | null): string {
  return month ? `/expenses?month=${month}&year=${year}` : `/summary?year=${year}`;
}

async function fetchPeriodExpenses(
  accountId: string | null,
  year: number,
  month?: number | null,
): Promise<ExpenseWithCategory[]> {
  const db = await getDb();
  const rows = month
    ? await db.expenses.findWithCategoryByMonth(accountId, month, year)
    : await db.expenses.findWithCategoryByYear(accountId, year);
  return (rows as ExpenseWithCategory[]).filter((e) => !e.excluded);
}

async function executePlan(
  plan: QueryPlan,
  ctx: {
    accountId: string | null;
    categories: Category[];
    debtCategoryId: string | null;
    transferCategoryId: string | null;
    hasInvestments: boolean;
  },
): Promise<{ answer: FinanceAnswer; facts: Record<string, unknown> }> {
  const { accountId, categories, debtCategoryId, transferCategoryId, hasInvestments } = ctx;

  if (plan.intent === "unsupported") {
    return {
      answer: { summary: plan.reason },
      facts: { unsupported: true },
    };
  }

  if (plan.intent === "period_summary") {
    const expenses = await fetchPeriodExpenses(accountId, plan.year, plan.month);
    const label = periodLabel(plan.year, plan.month);
    const cat = matchCategory(categories, plan.categoryName);

    if (cat) {
      const matched = expenses.filter((e) => e.category_id === cat.id && e.amount < 0);
      const total = matched.reduce((s, e) => s + Math.abs(e.amount), 0);
      const sorted = [...matched].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
      return {
        answer: {
          summary: `En ${label} gastaste ${formatCurrency(total)} en ${cat.name} (${matched.length} movimientos).`,
          headline: { label: `${cat.icon || "📦"} ${cat.name} · ${label}`, amount: -total, tone: "expense" },
          movements: sorted.slice(0, 10),
          movementCount: matched.length,
          link: { label: `Ver ${label}`, href: periodHref(plan.year, plan.month) },
        },
        facts: { period: label, category: cat.name, totalSpent: Math.round(total * 100) / 100, count: matched.length },
      };
    }

    const totals = calculateFinancialTotals(expenses, debtCategoryId, transferCategoryId);
    const spent = spentByCategory(expenses);
    const topCats = categories
      .filter((c) => !isReservedCategoryName(c.name) && (spent.get(c.id) ?? 0) > 0)
      .map((c) => ({ label: c.name, icon: c.icon || "📦", amount: -(spent.get(c.id) ?? 0) }))
      .sort((a, b) => a.amount - b.amount)
      .slice(0, 4);

    return {
      answer: {
        summary: `En ${label}: ingresos de ${formatCurrency(totals.totalIncome)}, gastos de ${formatCurrency(Math.abs(totals.totalExpenses))} y neto de ${formatCurrency(totals.net)}.`,
        headline: {
          label: `Neto ${label}`,
          amount: totals.net,
          tone: totals.net >= 0 ? "income" : "expense",
        },
        rows: [
          { label: "Ingresos", icon: "💰", amount: totals.totalIncome },
          { label: "Gastos", icon: "💸", amount: totals.totalExpenses },
          ...topCats,
        ],
        link: { label: `Ver ${label}`, href: periodHref(plan.year, plan.month) },
      },
      facts: {
        period: label,
        income: Math.round(totals.totalIncome * 100) / 100,
        expenses: Math.round(Math.abs(totals.totalExpenses) * 100) / 100,
        net: Math.round(totals.net * 100) / 100,
        topCategories: topCats.map((c) => ({ name: c.label, spent: Math.round(Math.abs(c.amount) * 100) / 100 })),
      },
    };
  }

  if (plan.intent === "compare_periods") {
    const [expA, expB] = await Promise.all([
      fetchPeriodExpenses(accountId, plan.yearA, plan.monthA),
      fetchPeriodExpenses(accountId, plan.yearB, plan.monthB),
    ]);
    const labelA = periodLabel(plan.yearA, plan.monthA);
    const labelB = periodLabel(plan.yearB, plan.monthB);
    const cat = matchCategory(categories, plan.categoryName);

    if (cat) {
      const valA = expA.filter((e) => e.category_id === cat.id && e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
      const valB = expB.filter((e) => e.category_id === cat.id && e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
      const diff = valA - valB;
      const pct = valB > 0 ? ((diff / valB) * 100) : undefined;
      return {
        answer: {
          summary: `En ${cat.name}: ${formatCurrency(valA)} en ${labelA} frente a ${formatCurrency(valB)} en ${labelB} (${diff >= 0 ? "+" : ""}${formatCurrency(diff)}).`,
          headline: {
            label: `${cat.name}: ${labelA} vs ${labelB}`,
            amount: -valA,
            percent: pct !== undefined ? Math.round(pct * 10) / 10 : undefined,
            tone: diff <= 0 ? "income" : "expense",
          },
          rows: [
            { label: labelA, icon: cat.icon || "📦", amount: -valA },
            { label: labelB, icon: cat.icon || "📦", amount: -valB },
          ],
          link: { label: "Comparar en Resumen", href: `/summary?year=${plan.yearA}` },
        },
        facts: {
          category: cat.name,
          periodA: { label: labelA, spent: Math.round(valA * 100) / 100 },
          periodB: { label: labelB, spent: Math.round(valB * 100) / 100 },
          diff: Math.round(diff * 100) / 100,
          diffPct: pct !== undefined ? Math.round(pct * 10) / 10 : null,
        },
      };
    }

    const totA = calculateFinancialTotals(expA, debtCategoryId, transferCategoryId);
    const totB = calculateFinancialTotals(expB, debtCategoryId, transferCategoryId);
    const spentA = Math.abs(totA.totalExpenses);
    const spentB = Math.abs(totB.totalExpenses);
    const diff = spentA - spentB;
    const pct = spentB > 0 ? (diff / spentB) * 100 : undefined;

    return {
      answer: {
        summary: `Gastos en ${labelA}: ${formatCurrency(spentA)} frente a ${formatCurrency(spentB)} en ${labelB} (neto ${formatCurrency(totA.net)} vs ${formatCurrency(totB.net)}).`,
        headline: {
          label: `Gastos ${labelA} vs ${labelB}`,
          amount: -spentA,
          percent: pct !== undefined ? Math.round(pct * 10) / 10 : undefined,
          tone: diff <= 0 ? "income" : "expense",
        },
        rows: [
          { label: `Gastos ${labelA}`, amount: -spentA, secondary: `Neto ${formatCurrency(totA.net)}` },
          { label: `Gastos ${labelB}`, amount: -spentB, secondary: `Neto ${formatCurrency(totB.net)}` },
        ],
        link: { label: "Comparar en Resumen", href: `/summary?year=${plan.yearA}` },
      },
      facts: {
        periodA: { label: labelA, spent: Math.round(spentA * 100) / 100, income: Math.round(totA.totalIncome * 100) / 100, net: Math.round(totA.net * 100) / 100 },
        periodB: { label: labelB, spent: Math.round(spentB * 100) / 100, income: Math.round(totB.totalIncome * 100) / 100, net: Math.round(totB.net * 100) / 100 },
        spentDiffPct: pct !== undefined ? Math.round(pct * 10) / 10 : null,
      },
    };
  }

  if (plan.intent === "category_ranking") {
    const expenses = await fetchPeriodExpenses(accountId, plan.year, plan.month);
    const label = periodLabel(plan.year, plan.month);
    const spent = spentByCategory(expenses);
    const ranking = categories
      .filter((c) => !isReservedCategoryName(c.name) && (spent.get(c.id) ?? 0) > 0)
      .map((c) => ({ label: c.name, icon: c.icon || "📦", amount: -(spent.get(c.id) ?? 0) }))
      .sort((a, b) => a.amount - b.amount);
    const totalSpent = ranking.reduce((s, r) => s + Math.abs(r.amount), 0);
    const top = ranking.slice(0, plan.limit);

    return {
      answer: {
        summary: top.length > 0
          ? `En ${label} la categoría con más gasto fue ${top[0].label} (${formatCurrency(Math.abs(top[0].amount))}) de un total de ${formatCurrency(totalSpent)}.`
          : `No hay gastos registrados en ${label}.`,
        headline: top.length > 0
          ? { label: `Top gasto · ${label}`, amount: top[0].amount, tone: "expense" }
          : undefined,
        rows: top.map((r) => ({
          ...r,
          secondary: totalSpent > 0 ? `${Math.round((Math.abs(r.amount) / totalSpent) * 100)} %` : undefined,
        })),
        link: { label: `Ver resumen ${plan.year}`, href: `/summary?year=${plan.year}` },
      },
      facts: {
        period: label,
        totalSpent: Math.round(totalSpent * 100) / 100,
        ranking: top.map((r) => ({ name: r.label, spent: Math.round(Math.abs(r.amount) * 100) / 100 })),
      },
    };
  }

  if (plan.intent === "investments_summary") {
    if (!hasInvestments) {
      return {
        answer: { summary: "El módulo de inversiones no está activado en esta cuenta." },
        facts: { hasInvestments: false },
      };
    }
    const summary = await getInvestmentSummary();
    if (!summary || summary.types.length === 0) {
      return {
        answer: { summary: "Todavía no hay posiciones de inversión registradas en esta cuenta." },
        facts: { positions: 0 },
      };
    }
    const totalReturnPct =
      summary.totalInvested > 0 ? (summary.totalReturn / summary.totalInvested) * 100 : 0;
    const typeReturnPct = (t: { totalInvested: number; totalValue: number }) =>
      t.totalInvested > 0 ? ((t.totalValue - t.totalInvested) / t.totalInvested) * 100 : 0;

    return {
      answer: {
        summary: `Tienes ${formatCurrency(summary.totalValue)} en inversiones (${formatCurrency(summary.totalInvested)} aportados, rentabilidad de ${formatCurrency(summary.totalReturn)} / ${totalReturnPct.toFixed(1)} %).`,
        headline: {
          label: "Valor actual cartera",
          amount: summary.totalValue,
          percent: Math.round(totalReturnPct * 10) / 10,
          tone: summary.totalReturn >= 0 ? "income" : "expense",
        },
        rows: summary.types.map((t) => {
          const pct = typeReturnPct(t);
          return {
            label: t.name,
            icon: "📈",
            amount: t.totalValue,
            secondary: `${pct >= 0 ? "+" : ""}${pct.toFixed(1)} %`,
          };
        }),
        link: { label: "Abrir Inversiones", href: "/investments" },
      },
      facts: {
        totalInvested: summary.totalInvested,
        totalValue: summary.totalValue,
        totalReturn: summary.totalReturn,
        returnPct: Math.round(totalReturnPct * 10) / 10,
        types: summary.types.map((t) => ({
          name: t.name,
          value: t.totalValue,
          returnPct: Math.round(typeReturnPct(t) * 10) / 10,
        })),
      },
    };
  }

  if (plan.intent === "recurring_summary") {
    const recurring = await getRecurringExpenses();
    const active = recurring.filter((r) => r.is_active);
    const fixedOut = active.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0);
    const fixedIn = active.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
    const top = [...active]
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
      .slice(0, 6);

    return {
      answer: {
        summary: `Tienes ${active.length} movimientos fijos activos: ${formatCurrency(Math.abs(fixedOut))} en gastos fijos${fixedIn > 0 ? ` y ${formatCurrency(fixedIn)} en ingresos fijos` : ""} al mes.`,
        headline: { label: "Gastos fijos mensuales", amount: fixedOut, tone: "expense" },
        rows: top.map((r) => ({
          label: r.concept || r.category?.name || "Fijo",
          icon: r.category?.icon || "🔁",
          amount: r.amount,
        })),
        link: { label: "Ver Fijos", href: "/recurring" },
      },
      facts: {
        activeCount: active.length,
        monthlyFixedExpenses: Math.round(Math.abs(fixedOut) * 100) / 100,
        monthlyFixedIncome: Math.round(fixedIn * 100) / 100,
      },
    };
  }

  // intent === "search_movements"
  const currentYear = new Date().getFullYear();
  const fromYear = plan.fromDate ? Number(plan.fromDate.slice(0, 4)) : currentYear;
  const toYear = plan.toDate ? Number(plan.toDate.slice(0, 4)) : fromYear;
  const yearsToLoad: number[] = [];
  for (let y = Math.max(2000, fromYear); y <= Math.min(2100, toYear); y++) {
    yearsToLoad.push(y);
  }
  // Cap to at most 3 years per question to stay fast.
  const boundedYears = yearsToLoad.slice(-3);
  const yearBatches = await Promise.all(
    boundedYears.map((y) => fetchPeriodExpenses(accountId, y)),
  );
  let matches = yearBatches.flat();

  // Exclude debt/transfer unless explicitly matched by category
  const cat = matchCategory(categories, plan.categoryName);
  if (cat) {
    matches = matches.filter((e) => e.category_id === cat.id);
  } else {
    matches = matches.filter(
      (e) => e.category_id !== debtCategoryId && e.category_id !== transferCategoryId,
    );
  }

  if (plan.fromDate) matches = matches.filter((e) => e.expense_date >= plan.fromDate!);
  if (plan.toDate) matches = matches.filter((e) => e.expense_date <= plan.toDate!);

  if (plan.kind === "expense") matches = matches.filter((e) => e.amount < 0);
  else if (plan.kind === "income") matches = matches.filter((e) => e.amount > 0);

  if (plan.query) {
    const q = normalize(plan.query);
    matches = matches.filter(
      (e) =>
        normalize(e.concept || "").includes(q) ||
        normalize(e.notes || "").includes(q) ||
        normalize(e.category?.name || "").includes(q),
    );
  }

  if (plan.sortBy === "amount_desc") {
    matches.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  } else {
    matches.sort((a, b) => b.expense_date.localeCompare(a.expense_date));
  }

  const total = matches.reduce((s, e) => s + e.amount, 0);
  const tone = total > 0 ? "income" : total < 0 ? "expense" : "neutral";
  const labelParts = [plan.query, cat?.name].filter(Boolean);
  const headlineLabel = labelParts.length > 0 ? labelParts.join(" · ") : "Total encontrado";

  return {
    answer: {
      summary:
        matches.length > 0
          ? `Encontré ${matches.length} movimiento${matches.length === 1 ? "" : "s"} por un total de ${formatCurrency(total)}.`
          : "No encontré movimientos que coincidan con tu pregunta.",
      headline: matches.length > 0 ? { label: headlineLabel, amount: total, tone } : undefined,
      movements: matches.slice(0, plan.limit),
      movementCount: matches.length,
      link: plan.query
        ? { label: "Abrir en Movimientos", href: `/expenses?search=${encodeURIComponent(plan.query)}` }
        : { label: "Abrir Movimientos", href: "/expenses" },
    },
    facts: {
      query: plan.query ?? null,
      category: cat?.name ?? null,
      fromDate: plan.fromDate ?? null,
      toDate: plan.toDate ?? null,
      count: matches.length,
      total: Math.round(total * 100) / 100,
    },
  };
}

export async function askFinanceQuestion(
  question: string,
): Promise<{ data?: FinanceAnswer; error?: string }> {
  const user = await getAuthUser();
  if (!user) return { error: "Sesión no iniciada" };

  const trimmed = question.trim();
  if (!trimmed) return { error: "Escribe una pregunta" };
  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return { error: `La pregunta es demasiado larga (máximo ${MAX_QUESTION_LENGTH} caracteres)` };
  }
  if (!isAiConfigured()) {
    return { error: "El asistente de IA no está configurado (falta GEMINI_API_KEY)." };
  }

  try {
    const [accountId, categories, periods, debtCategoryId, transferCategoryId, hasInvestments, models] =
      await Promise.all([
        getSelectedAccountId(),
        getCategories(),
        getAvailablePeriods(),
        getDebtCategoryId(),
        getTransferCategoryId(),
        hasInvestmentsEnabled(),
        currentModels(),
      ]);

    const plannerPrompt = buildPlannerSystemPrompt({
      today: toLocalISODate(),
      categories: categories.filter((c) => !isReservedCategoryName(c.name)).map((c) => c.name),
      availableYears: periods.map((p) => p.year),
      hasInvestments,
    });

    const planned = await askGeminiJson(trimmed, { systemInstruction: plannerPrompt, models });
    const parsedPlan = queryPlanSchema.safeParse(planned.json);
    if (!parsedPlan.success) {
      return { error: "No entendí bien la pregunta. Prueba a formularla de otra forma." };
    }

    const { answer, facts } = await executePlan(parsedPlan.data, {
      accountId,
      categories,
      debtCategoryId,
      transferCategoryId,
      hasInvestments,
    });

    // Optional polish step: turn the verified facts into a natural 1-2 sentence reply.
    // If Gemini is slow or fails here, keep the deterministic fallback summary.
    if (parsedPlan.data.intent !== "unsupported") {
      try {
        const phrasing = await askGeminiJson(
          `Pregunta del usuario: ${trimmed}\nDatos exactos calculados: ${JSON.stringify(facts)}`,
          { systemInstruction: buildAnswerSystemPrompt(), models },
        );
        const parsedSummary = summaryResponseSchema.safeParse(phrasing.json);
        if (parsedSummary.success) {
          answer.summary = parsedSummary.data.summary;
        }
      } catch {
        // Keep deterministic summary
      }
    }

    answer.model = planned.model;
    return { data: answer };
  } catch (err) {
    if (err instanceof AiQueryError) {
      return { error: err.message };
    }
    return { error: "No se pudo consultar al asistente. Inténtalo de nuevo." };
  }
}
