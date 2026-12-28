import type { ServiceDb } from "@/lib/db/service";
import { EXAM_PROMPT, EXAM_QUESTIONS, isRightPlan } from "./exam-questions";
import { BadAnswerError, callModel, MODELS_URL } from "./gemini";
import { candidates, choice, KEEP, parsePricing, rankModels, storedOrDefault, type Exam, type ListedModel } from "./models";

/** Google publishes its prices as text; that page says which models are free. */
const PRICING_URL = "https://ai.google.dev/gemini-api/docs/pricing.md.txt";
const ANSWER_MS = 30_000;
/** Unable to check the prices for this long, someone should have a look. */
const STALE_DAYS = 7;

export type ExamReport = { models: string[]; changed: boolean; results: Exam[]; warning?: string };

/**
 * Daily exam of the free Gemini models with one question whose answer is known,
 * and the list "Preguntar" uses renewed with the result. A single request per
 * model and run: the free tier has a daily cap, shared with other apps of the key.
 */
export async function examModels(db: ServiceDb, key: string): Promise<ExamReport> {
  const row = await db.aiModels.find();
  const current = storedOrDefault(row?.models);
  const currentNames = current.map((m) => m.name);

  const get = (url: string, headers?: Record<string, string>) =>
    fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const [listRes, priceRes] = await Promise.all([
    get(`${MODELS_URL}?pageSize=200`, { "x-goog-api-key": key }),
    get(PRICING_URL),
  ]);
  const listed = listRes?.ok ? (((await listRes.json()) as { models?: ListedModel[] }).models ?? []) : [];
  const free = candidates(listed, priceRes?.ok ? parsePricing(await priceRes.text()) : new Map());

  if (free.length === 0) {
    // Without knowing what is free nothing is called and nothing changes.
    const days = row ? (Date.now() - Date.parse(row.prices_checked_at)) / 86_400_000 : 0;
    return {
      models: currentNames,
      changed: false,
      results: [],
      warning:
        days > STALE_DAYS
          ? `Hace ${Math.floor(days)} días que no se puede comprobar qué modelos de Google son gratuitos. «Preguntar» sigue con los que tenía.`
          : undefined,
    };
  }

  const runs = row?.runs ?? 0;
  const { question, accept } = EXAM_QUESTIONS[runs % EXAM_QUESTIONS.length];
  const results = await Promise.all(
    free.map(async (model): Promise<Exam> => {
      const started = Date.now();
      let result: Exam["result"];
      try {
        const { json } = await callModel(choice(model), key, question, EXAM_PROMPT, AbortSignal.timeout(ANSWER_MS));
        result = isRightPlan(json, accept) ? "right" : "wrong";
      } catch (e) {
        result = e instanceof BadAnswerError ? "wrong" : "busy";
      }
      return { model, question, result, seconds: Math.round((Date.now() - started) / 100) / 10 };
    }),
  );

  const past = Array.isArray(row?.exams) ? (row.exams as Exam[]) : [];
  const exams = free.flatMap((n) => [...past, ...results].filter((e) => e.model === n).slice(-KEEP));
  const models = rankModels(current, exams, free).map((m) => m.name);
  await db.aiModels.save({ models, exams, runs: runs + 1, prices_checked_at: new Date().toISOString() });
  return { models, changed: models.join() !== currentNames.join(), results };
}
