import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseWithCategory } from "@/types";

const mocks = vi.hoisted(() => ({
  searchExpenses: vi.fn(),
  askFinanceQuestion: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/actions/expenses", () => ({ searchExpenses: mocks.searchExpenses, deleteExpense: vi.fn() }));
vi.mock("@/actions/ai", () => ({ askFinanceQuestion: mocks.askFinanceQuestion }));
vi.mock("@/components/expenses/movement-dialog", () => ({ MovementDialog: () => null }));

import { GlobalSearch } from "@/components/expenses/global-search";

const movement = (id: string, concept: string): ExpenseWithCategory =>
  ({
    id,
    concept,
    amount: -10,
    expense_date: "2026-12-01",
    category_id: "c",
    category: { id: "c", name: "Comida", icon: "🛒", color: "#64748b" },
  }) as unknown as ExpenseWithCategory;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("global search", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.searchExpenses.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  const type = (value: string) => {
    fireEvent.change(screen.getByPlaceholderText("Concepto, nota o importe"), { target: { value } });
    act(() => void vi.advanceTimersByTime(300));
  };

  it("ignores a slow answer to an older query", async () => {
    const old = deferred<ExpenseWithCategory[]>();
    const latest = deferred<ExpenseWithCategory[]>();
    mocks.searchExpenses.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    render(<GlobalSearch open onOpenChange={() => {}} />);

    type("mer");
    type("mercadona");
    await act(async () => latest.resolve([movement("2", "Mercadona")]));
    await act(async () => old.resolve([movement("1", "Mercería")]));

    expect(screen.getByText("Mercadona")).toBeInTheDocument();
    expect(screen.queryByText("Mercería")).not.toBeInTheDocument();
  });

  it("keeps the previous results on screen while the next search runs", async () => {
    const next = deferred<ExpenseWithCategory[]>();
    mocks.searchExpenses.mockResolvedValueOnce([movement("1", "Mercadona")]).mockReturnValueOnce(next.promise);
    render(<GlobalSearch open onOpenChange={() => {}} />);

    type("merc");
    await act(async () => {});
    type("mercad");

    expect(screen.getByText("Mercadona")).toBeInTheDocument();
    expect(screen.queryByText("Buscando...")).not.toBeInTheDocument();
    await act(async () => next.resolve([]));
  });

  it("shows the piece of the note that matched", async () => {
    mocks.searchExpenses.mockResolvedValueOnce([
      { ...movement("1", "Seguro"), notes: "auto:recurring:r1\nPóliza nueva de Mapfre" },
    ]);
    render(<GlobalSearch open onOpenChange={() => {}} />);

    type("mapfre");
    await act(async () => {});

    expect(screen.getByLabelText("Coincide en las notas")).toBeInTheDocument();
    expect(screen.getByText("Mapfre").tagName).toBe("MARK");
    expect(screen.queryByText(/auto:recurring/)).not.toBeInTheDocument();
  });

  it("shows the Preguntar tab when AI is enabled and renders structured answers", async () => {
    mocks.askFinanceQuestion.mockResolvedValueOnce({
      data: {
        summary: "Este mes llevas 320 € en Comida.",
        headline: { label: "Comida · diciembre 2026", amount: -320, tone: "expense" },
      },
    });
    render(<GlobalSearch open onOpenChange={() => {}} aiEnabled />);

    fireEvent.click(screen.getByRole("button", { name: /Preguntar/i }));
    fireEvent.change(screen.getByPlaceholderText(/Cuánto gastamos/i), {
      target: { value: "¿Cuánto llevo en Comida?" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enviar pregunta" }));
    });

    expect(mocks.askFinanceQuestion).toHaveBeenCalledWith("¿Cuánto llevo en Comida?");
    expect(screen.getByText("Este mes llevas 320 € en Comida.")).toBeInTheDocument();
  });
});
