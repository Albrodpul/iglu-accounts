"use client";

import { useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { deleteExpense, searchExpenses } from "@/actions/expenses";
import { askFinanceQuestion } from "@/actions/ai";
import { MovementDialog } from "./movement-dialog";
import { NoteMatch } from "./note-match";
import { formatDate } from "@/lib/format";
import { Amount } from "@/components/ui/amount";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowRight, ChevronDown, Loader2, Search, Send, Sparkles } from "lucide-react";
import type { FinanceAnswer } from "@/lib/ai/query-plan";
import type { Category, ExpenseWithCategory } from "@/types";

type Mode = "search" | "ask";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Needed to edit a result in place. */
  categories?: Category[];
  hasInvestments?: boolean;
  debtCategoryId?: string | null;
  transferCategoryId?: string | null;
  /** True when GEMINI_API_KEY is configured on the server. */
  aiEnabled?: boolean;
};

export function GlobalSearch({
  open,
  onOpenChange,
  categories = [],
  hasInvestments = false,
  debtCategoryId = null,
  transferCategoryId = null,
  aiEnabled = false,
}: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("search");
  const [editing, setEditing] = useState<ExpenseWithCategory | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ExpenseWithCategory[]>([]);
  const [searched, setSearched] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Each search gets a number; only the latest one may write its results, so a
  // slow answer to an older query never replaces what matches the box now.
  const requestRef = useRef(0);

  // AI Q&A state
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<FinanceAnswer | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);
  const askRequestRef = useRef(0);

  async function runSearch(value: string) {
    const id = ++requestRef.current;
    setIsPending(true);
    try {
      const data = await searchExpenses(value);
      if (id !== requestRef.current) return;
      setResults(data);
      setSearched(true);
    } catch {
      if (id === requestRef.current) toast.error("No se pudo buscar. Inténtalo de nuevo.");
    } finally {
      if (id === requestRef.current) setIsPending(false);
    }
  }

  function handleChange(value: string) {
    setQuery(value);

    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!value.trim()) {
      requestRef.current++;
      setIsPending(false);
      setResults([]);
      setSearched(false);
      return;
    }

    debounceRef.current = setTimeout(() => runSearch(value), 300);
  }

  async function runAsk(rawQuestion: string) {
    const q = rawQuestion.trim();
    if (!q || asking) return;
    const id = ++askRequestRef.current;
    setQuestion(q);
    setAsking(true);
    setAskError(null);
    setShowSources(false);
    try {
      const res = await askFinanceQuestion(q);
      if (id !== askRequestRef.current) return;
      if (res.error) {
        setAskError(res.error);
        setAnswer(null);
      } else if (res.data) {
        setAnswer(res.data);
      }
    } catch {
      if (id === askRequestRef.current) {
        setAskError("No se pudo consultar al asistente. Inténtalo de nuevo.");
      }
    } finally {
      if (id === askRequestRef.current) setAsking(false);
    }
  }

  /** After editing or deleting a result: reflect it here and on the page behind. */
  function refreshAfterChange() {
    setEditing(null);
    router.refresh();
    if (mode === "search") {
      const current = query;
      if (!current.trim()) return;
      runSearch(current);
    } else if (question.trim()) {
      runAsk(question);
    }
  }

  async function handleDelete(expense: ExpenseWithCategory) {
    setEditing(null);
    const result = await deleteExpense(expense.id);
    if (result?.error) toast.error(result.error);
    else toast.success("Movimiento eliminado");
    refreshAfterChange();
  }

  function handleClose(v: boolean) {
    if (!v) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      requestRef.current++;
      askRequestRef.current++;
      setIsPending(false);
      setQuery("");
      setResults([]);
      setSearched(false);
      setAsking(false);
      setQuestion("");
      setAnswer(null);
      setAskError(null);
      setShowSources(false);
      setMode("search");
    }
    onOpenChange(v);
  }

  function amountColor(expense: ExpenseWithCategory) {
    if (transferCategoryId && expense.category_id === transferCategoryId) return "text-transfer";
    if (debtCategoryId && expense.category_id === debtCategoryId) return "text-debt";
    return expense.amount >= 0 ? "text-income" : "text-foreground";
  }

  const quickQuestions = [
    "¿Cómo voy este mes vs el pasado?",
    "Top categorías de gasto este año",
    "¿Cuáles son nuestros gastos fijos?",
    ...(hasInvestments ? ["¿Cómo van las inversiones?"] : []),
  ];

  const headlineToneClass =
    answer?.headline?.tone === "income"
      ? "text-income"
      : answer?.headline?.tone === "expense"
        ? "text-expense"
        : "text-foreground";

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent variant="sheet" className="sm:max-w-lg">
        <DialogHeader variant="bar">
          <DialogTitle>{mode === "ask" ? "Preguntar a Iglú" : "Buscar movimientos"}</DialogTitle>
        </DialogHeader>

        <div className="shrink-0 space-y-3 px-5 pt-4 pb-2">
          {aiEnabled && (
            <SegmentedControl
              aria-label="Modo de búsqueda"
              value={mode}
              onChange={(next) => setMode(next)}
              options={[
                { value: "search", label: "Buscar", icon: Search },
                { value: "ask", label: "Preguntar", icon: Sparkles },
              ]}
            />
          )}

          {mode === "search" ? (
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder="Concepto, nota o importe"
                value={query}
                onChange={(e) => handleChange(e.target.value)}
                autoFocus
                className="h-12 w-full rounded-lg border border-border/70 bg-transparent pl-10 pr-3 text-base outline-none transition-colors placeholder:text-muted-foreground focus:ring-2 focus:ring-ring md:h-10 md:text-sm"
              />
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAsk(question);
              }}
              className="flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Sparkles className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
                <input
                  type="text"
                  placeholder="Ej: ¿Cuánto gastamos en comida este año?"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  maxLength={280}
                  autoFocus
                  className="h-12 w-full rounded-lg border border-border/70 bg-transparent pl-10 pr-3 text-base outline-none transition-colors placeholder:text-muted-foreground focus:ring-2 focus:ring-ring md:h-10 md:text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={asking || !question.trim()}
                aria-label="Enviar pregunta"
                className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 md:h-10 md:w-10"
              >
                {asking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </form>
          )}
        </div>

        <DialogBody className="px-5 pt-0 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {mode === "search" ? (
            <>
              {isPending && results.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">Buscando...</p>
              )}

              {!isPending && searched && results.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No se encontraron resultados para &quot;{query}&quot;
                </p>
              )}

              {results.length > 0 && (
                <div aria-busy={isPending} className={`space-y-1 transition-opacity ${isPending ? "opacity-60" : ""}`}>
                  {results.map((expense) => (
                    <button
                      key={expense.id}
                      type="button"
                      onClick={() => setEditing(expense)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-muted/35"
                    >
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center text-sm shrink-0"
                        style={{ backgroundColor: (expense.category?.color || "#64748b") + "15" }}
                      >
                        {expense.category?.icon || "📦"}
                      </div>

                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground break-words">
                          {expense.concept}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {expense.category?.name} · {formatDate(expense.expense_date)}
                        </p>
                        <NoteMatch expense={expense} query={query} />
                      </div>

                      <span className={`text-sm font-semibold tabular-nums shrink-0 ${amountColor(expense)}`}>
                        <Amount value={expense.amount} />
                      </span>
                    </button>
                  ))}

                  {results.length === 50 && (
                    <p className="pt-2 text-center text-xs text-muted-foreground">
                      Mostrando los 50 resultados más recientes
                    </p>
                  )}
                </div>
              )}

              {!isPending && !searched && results.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Busca en todo el historial por concepto, nota o importe. Toca un resultado para editarlo.
                </p>
              )}
            </>
          ) : (
            <div className="space-y-4 pt-2">
              {asking && (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  <span>Consultando tus cuentas...</span>
                </div>
              )}

              {!asking && askError && (
                <p className="rounded-lg border border-expense/30 bg-expense/5 px-3.5 py-3 text-sm text-expense">
                  {askError}
                </p>
              )}

              {!asking && answer && (
                <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4">
                  {answer.headline && (
                    <div className="flex items-baseline justify-between gap-3 border-b border-border/60 pb-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-muted-foreground">
                          {answer.headline.label}
                        </p>
                        {answer.headline.amount !== undefined && (
                          <p className={`mt-0.5 text-2xl font-extrabold tabular-nums ${headlineToneClass}`}>
                            <Amount value={answer.headline.amount} />
                          </p>
                        )}
                      </div>
                      {answer.headline.percent !== undefined && (
                        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums bg-muted ${headlineToneClass}`}>
                          {answer.headline.percent >= 0 ? "+" : ""}
                          {answer.headline.percent.toFixed(1)} %
                        </span>
                      )}
                    </div>
                  )}

                  <p className="text-sm leading-relaxed text-foreground">{answer.summary}</p>

                  {answer.rows && answer.rows.length > 0 && (
                    <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/60">
                      {answer.rows.map((row) => (
                        <div key={row.label} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                          <div className="flex min-w-0 items-center gap-2">
                            {row.icon && <span aria-hidden>{row.icon}</span>}
                            <span className="truncate font-medium">{row.label}</span>
                            {row.secondary && (
                              <span className="shrink-0 text-xs text-muted-foreground">{row.secondary}</span>
                            )}
                          </div>
                          <span className={`shrink-0 font-semibold tabular-nums ${row.amount >= 0 ? "text-income" : "text-foreground"}`}>
                            <Amount value={row.amount} />
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {answer.movements && answer.movements.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowSources((v) => !v)}
                        className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showSources ? "rotate-180" : ""}`} />
                        <span>
                          Basado en {answer.movementCount ?? answer.movements.length} movimiento
                          {(answer.movementCount ?? answer.movements.length) === 1 ? "" : "s"}
                        </span>
                      </button>
                      {showSources && (
                        <div className="mt-2 space-y-1">
                          {answer.movements.map((expense) => (
                            <button
                              key={expense.id}
                              type="button"
                              onClick={() => setEditing(expense)}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/40"
                            >
                              <span className="text-sm" aria-hidden>{expense.category?.icon || "📦"}</span>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-foreground">{expense.concept}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  {expense.category?.name} · {formatDate(expense.expense_date)}
                                </p>
                              </div>
                              <span className={`shrink-0 text-xs font-semibold tabular-nums ${amountColor(expense)}`}>
                                <Amount value={expense.amount} />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {answer.link && (
                    <div className="pt-1">
                      <Link
                        href={answer.link.href}
                        onClick={() => handleClose(false)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                      >
                        {answer.link.label}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  )}
                </div>
              )}

              {!asking && !answer && !askError && (
                <div className="space-y-2.5 py-2">
                  <p className="text-xs font-medium text-muted-foreground">Prueba a preguntar:</p>
                  <div className="flex flex-wrap gap-1.5">
                    {quickQuestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => runAsk(q)}
                        className="cursor-pointer rounded-full border border-border/80 px-3 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-primary/5"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </DialogBody>
      </DialogContent>

      {editing && (
        <MovementDialog
          open
          onOpenChange={() => setEditing(null)}
          categories={categories}
          expense={editing}
          hasInvestments={hasInvestments}
          onSuccess={refreshAfterChange}
          onDelete={() => handleDelete(editing)}
        />
      )}
    </Dialog>
  );
}
