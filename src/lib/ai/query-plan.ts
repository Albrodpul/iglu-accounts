import { z } from "zod";
import type { ExpenseWithCategory } from "@/types";

const monthSchema = z.number().int().min(1).max(12).nullable().optional();
const yearSchema = z.number().int().min(2000).max(2100);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();

export const queryPlanSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("period_summary"),
    year: yearSchema,
    month: monthSchema,
    categoryName: z.string().trim().min(1).max(60).nullable().optional(),
  }),
  z.object({
    intent: z.literal("compare_periods"),
    yearA: yearSchema,
    monthA: monthSchema,
    yearB: yearSchema,
    monthB: monthSchema,
    categoryName: z.string().trim().min(1).max(60).nullable().optional(),
  }),
  z.object({
    intent: z.literal("search_movements"),
    query: z.string().trim().max(80).nullable().optional(),
    categoryName: z.string().trim().max(60).nullable().optional(),
    fromDate: isoDateSchema,
    toDate: isoDateSchema,
    kind: z.enum(["expense", "income", "all"]).default("expense"),
    sortBy: z.enum(["date_desc", "amount_desc"]).default("date_desc"),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  z.object({
    intent: z.literal("category_ranking"),
    year: yearSchema,
    month: monthSchema,
    limit: z.number().int().min(1).max(15).default(6),
  }),
  z.object({
    intent: z.literal("investments_summary"),
  }),
  z.object({
    intent: z.literal("recurring_summary"),
  }),
  z.object({
    intent: z.literal("unsupported"),
    reason: z.string().trim().min(1).max(200),
  }),
]);

export type QueryPlan = z.infer<typeof queryPlanSchema>;

export type FinanceAnswer = {
  summary: string;
  headline?: {
    label: string;
    amount?: number;
    percent?: number;
    tone?: "income" | "expense" | "neutral";
  };
  rows?: Array<{
    label: string;
    icon?: string;
    amount: number;
    secondary?: string;
  }>;
  movements?: ExpenseWithCategory[];
  movementCount?: number;
  link?: { label: string; href: string };
  model?: string;
};

export function buildPlannerSystemPrompt(ctx: {
  today: string;
  categories: string[];
  availableYears: number[];
  hasInvestments: boolean;
}): string {
  return [
    "Eres el planificador de consultas de Iglú, una app de finanzas domésticas.",
    "Tu trabajo es traducir una pregunta en español a un único JSON con el plan de consulta exacto.",
    "NUNCA inventes datos ni hagas cálculos: solo elige el intent y los filtros.",
    "",
    `Fecha de hoy: ${ctx.today}`,
    `Años disponibles: ${ctx.availableYears.join(", ") || ctx.today.slice(0, 4)}`,
    `Categorías de la cuenta: ${ctx.categories.join(", ") || "(ninguna)"}`,
    `Módulo de inversiones activo: ${ctx.hasInvestments ? "sí" : "no"}`,
    "",
    "Esquemas válidos (devuelve SOLO el JSON de uno de estos):",
    `1) {"intent":"period_summary","year":2026,"month":12|null,"categoryName":"Comida"|null}`,
    `   Para totales de un mes o año (ingresos, gastos, neto, o total de una categoría).`,
    `2) {"intent":"compare_periods","yearA":2026,"monthA":12|null,"yearB":2026,"monthB":11|null,"categoryName":"Comida"|null}`,
    `   Para comparar dos meses o dos años (period A suele ser el actual/más reciente, period B el anterior).`,
    `3) {"intent":"search_movements","query":"Mercadona"|null,"categoryName":"Comida"|null,"fromDate":"YYYY-MM-DD"|null,"toDate":"YYYY-MM-DD"|null,"kind":"expense"|"income"|"all","sortBy":"date_desc"|"amount_desc","limit":10}`,
    `   Para buscar gastos concretos, comercios, top gastos más altos ("sortBy":"amount_desc"), o rangos de fechas ("verano pasado" = junio-agosto).`,
    `4) {"intent":"category_ranking","year":2026,"month":12|null,"limit":6}`,
    `   Para saber en qué categorías se gasta más en un mes o año.`,
    `5) {"intent":"investments_summary"}`,
    `   Para preguntas sobre cartera, fondos, ETFs, acciones o rentabilidad de inversiones.`,
    `6) {"intent":"recurring_summary"}`,
    `   Para preguntas sobre gastos o ingresos fijos/recurrentes mensuales.`,
    `7) {"intent":"unsupported","reason":"Explicación breve en español"}`,
    `   Si la pregunta no es sobre las cuentas personales del usuario.`,
    "",
    "Reglas:",
    "- Si el usuario menciona una categoría aproximada ('súper', 'restaurantes', 'coche'), usa el nombre exacto de la lista de categorías si encaja claramente; si no, usa search_movements con query.",
    "- Responde únicamente con JSON válido.",
  ].join("\n");
}

export function buildAnswerSystemPrompt(): string {
  return [
    "Eres el asistente financiero de Iglú. Redacta una respuesta muy breve y clara en español (máximo 2 frases).",
    "Usa EXCLUSIVAMENTE los datos proporcionados en el JSON; nunca inventes cifras ni fechas.",
    "No repitas listas largas porque la interfaz ya muestra el desglose debajo.",
    'Devuelve SOLO JSON con formato: {"summary": "texto en 1 o 2 frases"}',
  ].join("\n");
}
