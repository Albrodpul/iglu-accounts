import { describe, expect, it } from "vitest";
import { candidates, choice, MODELS, parsePricing, rankModels, storedOrDefault, type Exam } from "@/lib/ai/models";
import { EXAM_QUESTIONS, isRightPlan } from "@/lib/ai/exam-questions";

const table = (input: string, output: string) =>
  `<tr><th>\n\nInput price\n\n</th><th>\n\n${input}\n\n</th><th>\n\n$1.00\n\n</th></tr><tr><td>\n\nOutput price (including thinking tokens)\n\n</td><td>\n\n${output}\n\n</td><td>\n\n$2.00\n\n</td></tr>`;
const PAGE = [
  "# Pricing",
  `## A {#a}\n\n*[\`gemini-free\`](/docs/a)*\n\nStandard\n\n${table("Free of charge", "Free of charge")}\n\nBatch\n\n${table("Not available", "Not available")}`,
  `## B {#b}\n\n*[\`gemini-paid\`](/docs/b)*\n\n${table("Not available", "Not available")}`,
  `## C {#c}\n\n*[\`gemini-half\`](/docs/c)*\n\n${table("Free of charge", "Not available")}`,
  `## Tools\n\nNothing with prices per model`,
].join("\n\n");

const exam = (model: string, result: Exam["result"], seconds = 2): Exam => ({ model, question: "q", result, seconds });
const times = (n: number, e: Exam) => Array.from({ length: n }, () => e);
const names = (l: { name: string }[]) => l.map((m) => m.name);

describe("free Gemini models", () => {
  it("only trusts models whose input and output are free on Google's page", () => {
    expect([...parsePricing(PAGE)]).toEqual([["gemini-free", true], ["gemini-paid", false], ["gemini-half", false]]);
  });

  it("examines only free, general-use models: no aliases, none missing from the page", () => {
    const listed = ["gemini-free", "gemini-paid", "gemini-flash-latest", "gemini-free-tts"].map((n) => ({
      name: `models/${n}`,
      supportedGenerationMethods: ["generateContent"],
    }));
    const pricing = parsePricing(PAGE).set("gemini-free-tts", true);
    expect(candidates(listed, pricing)).toEqual(["gemini-free"]);
    expect(names(MODELS).some((n) => n.includes("latest"))).toBe(false);
  });

  it("falls back to the built-in list when there is nothing stored", () => {
    expect(storedOrDefault(null)).toBe(MODELS);
    expect(storedOrDefault([])).toBe(MODELS);
    expect(storedOrDefault(["gemini-x"])).toEqual([choice("gemini-x")]);
  });

  it("puts first the ones that are right and answer in time", () => {
    const exams = [
      ...times(4, exam("slow", "right", 9)),
      ...times(4, exam("quick", "right", 1)),
      ...times(3, exam("clumsy", "right", 1)),
      exam("clumsy", "wrong", 1),
      ...times(4, exam("full", "busy", 30)),
    ];
    expect(names(rankModels([choice("clumsy"), choice("full")], exams, ["slow", "quick", "clumsy", "full"]))).toEqual([
      "quick",
      "slow",
      "full", // no reason to drop it: it just wasn't available
    ]);
  });

  it("drops a model as soon as it stops being free, even if nothing passes", () => {
    expect(names(rankModels([choice("was-free")], [], ["a", "b"]))).toEqual(["a", "b"]);
    expect(names(rankModels([choice("a")], [exam("a", "wrong")], ["a"]))).toEqual(["a"]);
  });
});

describe("exam questions", () => {
  it("every expected plan is a valid one", () => {
    const filler = { year: 2026, yearA: 2026, yearB: 2025, reason: "x" };
    for (const { question, accept } of EXAM_QUESTIONS) {
      for (const expected of accept) expect(isRightPlan({ ...filler, ...expected }, accept), question).toBe(true);
    }
  });

  it("marks wrong a plan with another date, or that isn't a plan", () => {
    const { accept } = EXAM_QUESTIONS[0];
    const plan = { intent: "search_movements", query: "mercadona", fromDate: "2026-06-01", toDate: "2026-08-31" };
    expect(isRightPlan(plan, accept)).toBe(true);
    expect(isRightPlan({ ...plan, fromDate: "2026-07-01" }, accept)).toBe(false);
    expect(isRightPlan({ hola: 1 }, accept)).toBe(false);
  });
});
