import { MODELS, STAGGER_MS, type ModelChoice } from "./models";

/**
 * Lightweight Gemini client (Google AI Studio free tier) using plain `fetch`
 * and staggered racing across models, mirroring the pattern in `herrero`:
 * - Starts the first model immediately; if it fails or takes > STAGGER_MS,
 *   starts the next one in parallel and cancels the rest once one succeeds.
 * - The list of models comes from the daily exam (exam.ts), which also drops the
 *   ones Google retires: no replacement is ever picked here without checking its price.
 */
const GIVE_UP_MS = 30_000;
export const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";

export class AiQueryError extends Error {}
/** The model answered, but not with something usable. */
export class BadAnswerError extends Error {}

type Answer = { json: unknown; model: string };

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export async function callModel(
  m: ModelChoice,
  key: string,
  prompt: string,
  systemInstruction: string | undefined,
  signal: AbortSignal,
): Promise<Answer> {
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      temperature: 0.1,
      ...(m.thinking ? { thinkingConfig: m.thinking } : {}),
    },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  const res = await fetch(`${MODELS_URL}/${m.name}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) throw new Error(`${m.name}: ${res.status}`);

  const out = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    modelVersion?: string;
  };
  const text = out.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  try {
    return { json: JSON.parse(text), model: out.modelVersion ?? m.name };
  } catch {
    throw new BadAnswerError(`${m.name}: respuesta JSON no válida`);
  }
}

async function race(
  models: ModelChoice[],
  key: string,
  prompt: string,
  systemInstruction: string | undefined,
  failures: string[],
): Promise<Answer | null> {
  const stop = new AbortController();
  const giveUp = setTimeout(() => stop.abort(), GIVE_UP_MS);
  try {
    return await new Promise<Answer | null>((resolve) => {
      let started = 0;
      let pending = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finishIfIdle = () => {
        if (!pending && (started >= models.length || stop.signal.aborted)) resolve(null);
      };

      const startNext = () => {
        clearTimeout(timer);
        if (started >= models.length || stop.signal.aborted) return finishIfIdle();
        const m = models[started++];
        pending++;
        callModel(m, key, prompt, systemInstruction, stop.signal).then(
          (r) => {
            stop.abort();
            resolve(r);
          },
          (e) => {
            pending--;
            failures.push(
              stop.signal.aborted ? `${m.name}: sin respuesta` : String((e as Error).message ?? e),
            );
            startNext();
          },
        );
        if (started < models.length) timer = setTimeout(startNext, STAGGER_MS);
      };

      stop.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        finishIfIdle();
      });
      startNext();
    });
  } finally {
    clearTimeout(giveUp);
    stop.abort();
  }
}

export async function askGeminiJson(
  prompt: string,
  options?: { systemInstruction?: string; models?: ModelChoice[] },
): Promise<Answer> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new AiQueryError("Falta configurar GEMINI_API_KEY en el servidor.");

  const failures: string[] = [];
  const answer = await race(options?.models ?? MODELS, key, prompt, options?.systemInstruction, failures);
  if (answer) return answer;

  throw new AiQueryError("El asistente está saturado ahora mismo. Prueba otra vez en unos segundos.", {
    cause: { failures },
  });
}
