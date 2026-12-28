import { buildPlannerSystemPrompt, queryPlanSchema } from "./query-plan";

// Made-up household: the exam never sends anything from the real accounts.
export const EXAM_PROMPT = buildPlannerSystemPrompt({
  today: "2026-12-28",
  categories: ["Comida", "Restaurantes", "Coche", "Casa", "Suministros", "Ocio", "Salud", "Ropa"],
  availableYears: [2026, 2025, 2024],
  hasInvestments: true,
});

type Expected = Record<string, string | number | null>;

/** Questions with the plan they must become. Only the fields that matter are listed. */
export const EXAM_QUESTIONS: { question: string; accept: Expected[] }[] = [
  {
    question: "¿Cuánto hemos pagado en Mercadona este verano?",
    accept: [{ intent: "search_movements", query: "Mercadona", fromDate: "2026-06-01", toDate: "2026-08-31" }],
  },
  {
    question: "¿Gastamos más en noviembre o en octubre?",
    accept: [
      { intent: "compare_periods", yearA: 2026, monthA: 11, yearB: 2026, monthB: 10, categoryName: null },
      { intent: "compare_periods", yearA: 2026, monthA: 10, yearB: 2026, monthB: 11, categoryName: null },
    ],
  },
  {
    question: "¿En qué se nos fue el dinero el año pasado?",
    accept: [{ intent: "category_ranking", year: 2025, month: null }],
  },
  {
    question: "¿Cuáles han sido los 5 gastos más grandes de este año?",
    accept: [{ intent: "search_movements", fromDate: "2026-01-01", kind: "expense", sortBy: "amount_desc", limit: 5 }],
  },
  {
    question: "¿Cuánto llevamos en el súper este mes?",
    accept: [{ intent: "period_summary", year: 2026, month: 12, categoryName: "Comida" }],
  },
  {
    question: "Compara lo que gastamos en restaurantes este año con el pasado",
    accept: [
      { intent: "compare_periods", yearA: 2026, monthA: null, yearB: 2025, monthB: null, categoryName: "Restaurantes" },
      { intent: "compare_periods", yearA: 2025, monthA: null, yearB: 2026, monthB: null, categoryName: "Restaurantes" },
    ],
  },
  { question: "¿Cuánto se nos va en gastos fijos al mes?", accept: [{ intent: "recurring_summary" }] },
  {
    question: "¿Cómo cerramos enero del año pasado?",
    accept: [{ intent: "period_summary", year: 2025, month: 1, categoryName: null }],
  },
  { question: "¿Qué tiempo hará mañana en Sevilla?", accept: [{ intent: "unsupported" }] },
  {
    question: "Enséñame los últimos pagos a Endesa",
    accept: [{ intent: "search_movements", query: "Endesa", sortBy: "date_desc" }],
  },
  { question: "¿Qué tal van los fondos?", accept: [{ intent: "investments_summary" }] },
  {
    question: "¿Cuánto ingresamos en marzo?",
    accept: [
      { intent: "period_summary", year: 2026, month: 3, categoryName: null },
      { intent: "search_movements", kind: "income", query: null, fromDate: "2026-03-01", toDate: "2026-03-31" },
    ],
  },
];

const comparable = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : (v ?? null));

/** Whether a model's answer is a valid plan and the one the question asks for. */
export function isRightPlan(json: unknown, accept: Expected[]): boolean {
  const parsed = queryPlanSchema.safeParse(json);
  if (!parsed.success) return false;
  const plan = parsed.data as Record<string, unknown>;
  return accept.some((expected) =>
    Object.entries(expected).every(([field, value]) => comparable(plan[field]) === comparable(value)),
  );
}
