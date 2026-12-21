"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createExpense, updateExpense, createTransfer, updateTransfer, checkDuplicate, suggestCategory, getEntryHints } from "@/actions/expenses";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AmountInput } from "@/components/ui/amount-input";
import { SegmentedControl, type SegmentOption } from "@/components/ui/segmented-control";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CategoryPicker } from "@/components/expenses/category-picker";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { isReservedCategoryName } from "@/lib/reserved-categories";
import { QuickCategoryButton } from "@/components/expenses/quick-category";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SAVE_FAILED_MESSAGE } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { daysAgo, toLocalISODate } from "@/lib/dates";
import { haptic } from "@/lib/haptics";
import {
  filterConceptHints,
  matchConceptCategory,
  scoreCategoriesForAmount,
  type ConceptHint,
  type EntryHints,
} from "@/lib/entry-hints";
import Link from "next/link";
import { Banknote, Copy, Landmark, Loader2, Plus, Repeat, Trash2 } from "lucide-react";
import { NOTES_MAX_LENGTH } from "@/lib/validators/expense";
import { joinRecurringNotes, splitRecurringNotes } from "@/lib/recurring";
import type { Category, Expense } from "@/types";

type ExpenseType = "expense" | "income" | "debt" | "transfer";

const CONCEPT_EXAMPLES: Record<ExpenseType, string> = {
  expense: "Ej: Compra supermercado",
  income: "Ej: Nómina",
  debt: "Ej: Pedro me debe cena",
  transfer: "Ej: Retirada del cajero",
};

type Props = {
  categories: Category[];
  expense?: Expense;
  onSuccess?: () => void;
  /** Edit mode only: offers a delete action (the only one on mobile besides swipe). */
  onDelete?: () => void;
  /** Edit mode only: start a new movement copied from this one. */
  onDuplicate?: () => void;
  /** Create mode: start from a copy of this movement, dated today. */
  prefill?: Expense;
  /** Lets the dialog send the initial focus to the amount field. */
  amountInputRef?: React.RefObject<HTMLInputElement | null>;
  hasInvestments?: boolean;
};

function detectExpenseType(expense: Expense | undefined, categories: Category[]): ExpenseType {
  if (!expense) return "expense";
  const cat = categories.find((c) => c.id === expense.category_id);
  if (cat?.name.toLowerCase() === "traspaso") return "transfer";
  if (expense.amount <= 0) return "expense";
  if (cat?.name.toLowerCase() === "deuda") return "debt";
  return "income";
}

/** Categories reserved for income/debt/transfer bookkeeping are not user-pickable. */
function isSelectableCategory(cat: Category) {
  return !isReservedCategoryName(cat.name);
}

function detectTransferDirection(expense: Expense | undefined): "bank_to_cash" | "cash_to_bank" {
  if (!expense) return "bank_to_cash";
  if (expense.amount < 0) return expense.payment_method === "bank" ? "bank_to_cash" : "cash_to_bank";
  return expense.payment_method === "bank" ? "cash_to_bank" : "bank_to_cash";
}

/**
 * Short-lived client cache for entry hints so opening the movement dialog shows
 * quick chips immediately without layout shift. Keyed by the account's category
 * list so switching accounts never shows stale hints.
 */
const HINTS_CACHE_TTL_MS = 60_000;
let hintsCache: { key: string; data: EntryHints; at: number } | null = null;

function hintsCacheKey(categories: Category[]): string {
  return categories.map((c) => c.id).sort().join(",");
}

export function ExpenseForm({ categories, expense, onSuccess, onDelete, onDuplicate, prefill, amountInputRef, hasInvestments = false }: Props) {
  // Initial values come from the edited movement or, when duplicating, its source.
  const source = expense ?? prefill;
  const cacheKey = hintsCacheKey(categories);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [type, setType] = useState<ExpenseType>(() => detectExpenseType(source, categories));
  const [paymentMethod, setPaymentMethod] = useState<"bank" | "cash">(source?.payment_method || "bank");
  const paymentMethodManual = useRef(Boolean(source?.payment_method));
  const [transferDirection, setTransferDirection] = useState<"bank_to_cash" | "cash_to_bank">(() => detectTransferDirection(source));
  const [formKey, setFormKey] = useState(0);
  const [suggestedCat, setSuggestedCat] = useState<string | null>(null);
  const [typedAmount, setTypedAmount] = useState<number | null>(() =>
    source ? Math.abs(source.amount) : null
  );
  // The fixed-movement tag stays out of sight: kept when editing, never copied to a duplicate.
  const storedNotes = splitRecurringNotes(source?.notes);
  const recurringTag = expense ? storedNotes.marker : null;
  const [notes, setNotes] = useState(storedNotes.text);
  // Most movements have no note: the box stays folded until asked for.
  const [notesOpen, setNotesOpen] = useState(Boolean(storedNotes.text));
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const [concept, setConcept] = useState(source?.concept || "");
  // Only an edit keeps it: a duplicate is a new movement, and new ones count.
  const [excluded, setExcluded] = useState(Boolean(expense?.excluded));
  const [date, setDate] = useState(() => expense?.expense_date || toLocalISODate());
  const [hints, setHints] = useState<EntryHints | null>(() =>
    !expense && process.env.NODE_ENV !== "test" && hintsCache && hintsCache.key === cacheKey
      ? hintsCache.data
      : null
  );
  const [categoryId, setCategoryId] = useState(() => {
    if (source?.category_id) return source.category_id;
    const pickable = categories.filter(isSelectableCategory);
    return pickable.length === 1 ? pickable[0].id : "";
  });
  // A duplicated category was chosen by the user once already: don't auto-suggest over it.
  const categoryManual = useRef(Boolean(prefill));
  const formRef = useRef<HTMLFormElement>(null);
  const keepOpenRef = useRef(false);
  const { confirm, ConfirmDialog } = useConfirm();
  const router = useRouter();

  const today = toLocalISODate();
  const yesterday = toLocalISODate(daysAgo(1));
  const ownAmountRef = useRef<HTMLInputElement>(null);
  const amountRef = amountInputRef ?? ownAmountRef;

  // Quick-entry hints (frequent concepts, category usage) — new movements only.
  useEffect(() => {
    if (expense) return;
    if (
      process.env.NODE_ENV !== "test" &&
      hintsCache &&
      hintsCache.key === cacheKey &&
      Date.now() - hintsCache.at < HINTS_CACHE_TTL_MS
    ) {
      return;
    }
    let cancelled = false;
    getEntryHints()
      .then((h) => {
        if (!cancelled) {
          hintsCache = { key: cacheKey, data: h, at: Date.now() };
          setHints(h);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [expense, cacheKey]);
  const isTransfer = type === "transfer";
  const showCategory = type === "expense";
  const showPaymentMethod = hasInvestments && (type === "income" || type === "expense");
  const selectableCategories = categories.filter(isSelectableCategory);

  async function handleSubmit(formData: FormData) {
    if (showCategory && !categoryId) {
      setError("Selecciona una categoría");
      toast.error("Selecciona una categoría");
      return;
    }

    setLoading(true);
    try {
      setError(null);
      formData.set("notes", joinRecurringNotes(recurringTag, notes));
      formData.set("excluded", String(excluded));

      let result;

      if (isTransfer) {
        formData.set("transfer_direction", transferDirection);
        result = expense
          ? await updateTransfer(expense.id, formData)
          : await createTransfer(formData);
      } else {
        formData.set("is_income", String(type === "income"));
        formData.set("is_debt", String(type === "debt"));
        formData.set("payment_method", type === "debt" ? "bank" : paymentMethod);

        // Duplicate check for new expenses (not edits)
        if (!expense) {
          const rawAmount = parseFloat(formData.get("amount") as string);
          const categoryId = formData.get("category_id") as string;
          const expenseDate = formData.get("expense_date") as string;
          const isIncome = type === "income";
          const isDebt = type === "debt";
          const signedAmount = isIncome || isDebt ? Math.abs(rawAmount) : -Math.abs(rawAmount);

          if (categoryId && expenseDate && rawAmount) {
            const dup = await checkDuplicate({
              amount: signedAmount,
              category_id: categoryId,
              expense_date: expenseDate,
            });
            if (dup.duplicate) {
              const proceed = await confirm({
                title: "Posible duplicado",
                description: dup.concept
                  ? `Ya existe un movimiento similar: "${dup.concept}". ¿Añadir de todas formas?`
                  : "Ya existe un movimiento con el mismo importe, categoría y fecha. ¿Añadir de todas formas?",
                confirmLabel: "Añadir igualmente",
              });
              if (!proceed) {
                return;
              }
            }
          }
        }

        result = expense
          ? await updateExpense(expense.id, formData)
          : await createExpense(formData);
      }

      if (result?.error) {
        if (result.error === "No autenticado") {
          router.replace("/login");
          return;
        }

        setError(result.error);
        toast.error(result.error);
      } else {
        const labels: Record<ExpenseType, string> = {
          expense: "Gasto",
          income: "Ingreso",
          debt: "Deuda",
          transfer: "Traspaso",
        };
        toast.success(expense ? "Movimiento actualizado" : `${labels[type]} añadido`);
        hintsCache = null;
        haptic();
        if (keepOpenRef.current && !expense) {
          setFormKey((k) => k + 1);
          setCategoryId("");
          setSuggestedCat(null);
          setTypedAmount(null);
          setNotes("");
          setNotesOpen(false);
          setExcluded(false);
          setConcept("");
          setDate(toLocalISODate());
          categoryManual.current = false;
          paymentMethodManual.current = false;
          keepOpenRef.current = false;
        } else {
          if (!expense) formRef.current?.reset();
          onSuccess?.();
        }
      }
    } catch {
      setError(SAVE_FAILED_MESSAGE);
      toast.error(SAVE_FAILED_MESSAGE);
    } finally {
      setLoading(false);
    }
  }

  const isExistingTransfer = source
    ? categories.find((c) => c.id === source.category_id)?.name.toLowerCase() === "traspaso"
    : false;

  const typeOptions: SegmentOption<ExpenseType>[] = [
    { value: "expense", label: "Gasto", tone: "expense" },
    { value: "income", label: "Ingreso", tone: "income" },
    { value: "debt", label: "Deuda", tone: "debt" },
    ...((hasInvestments && !expense) || isExistingTransfer
      ? [{ value: "transfer" as ExpenseType, label: "Traspaso", tone: "transfer" as const }]
      : []),
  ];

  const amountTone =
    type === "expense" ? "expense" : type === "income" ? "income" : type === "debt" ? "debt" : "neutral";

  // Frequent concepts tailored to type, selected category, and what is being typed.
  const conceptHints: ConceptHint[] =
    !expense && (type === "expense" || type === "income")
      ? filterConceptHints(hints?.concepts ?? [], {
          kind: type,
          categoryId: type === "expense" ? categoryId : undefined,
          query: concept,
          limit: 5,
        })
      : [];

  // Re-rank category chips when the user types an amount first.
  const effectiveCategoryUsage = scoreCategoriesForAmount(
    hints?.categoryUsage,
    hints?.categoryAmountProfiles,
    typedAmount,
  );

  function applyConceptHint(hint: ConceptHint) {
    setConcept(hint.concept);
    if (type === "expense" && selectableCategories.some((c) => c.id === hint.category_id)) {
      categoryManual.current = true;
      setSuggestedCat(null);
      setCategoryId(hint.category_id);
    }
    if (showPaymentMethod && hint.payment_method && !paymentMethodManual.current) {
      setPaymentMethod(hint.payment_method);
    }
    // Next thing to fill is almost always the amount.
    if (!amountRef.current?.value) amountRef.current?.focus();
  }

  function handleConceptChange(nextValue: string) {
    setConcept(nextValue);
    if (expense || type !== "expense" || categoryManual.current) return;
    const match = matchConceptCategory(hints?.concepts ?? [], nextValue);
    if (match && selectableCategories.some((c) => c.id === match.category_id)) {
      const cat = selectableCategories.find((c) => c.id === match.category_id);
      setCategoryId(match.category_id);
      setSuggestedCat(cat?.name ?? null);
    }
  }

  const submitLabel = isTransfer ? "Añadir traspaso" : type === "income" ? "Añadir ingreso" : type === "debt" ? "Añadir deuda" : "Añadir gasto";

  return (
    <>
    <form
      key={formKey}
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        if (loading) return;
        handleSubmit(new FormData(e.currentTarget));
      }}
      className={cn("flex min-h-0 flex-1 flex-col", loading && "pointer-events-none")}
    >
      {/* Desktop: two columns (amount | date, concept | category); phones: one. */}
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain px-5 py-4 md:grid-cols-2 md:gap-x-5 md:gap-y-4">
      {recurringTag && (
        <p className="flex items-start gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground md:col-span-2">
          <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Lo creó un movimiento fijo. Cambiarlo aquí no afecta a los próximos meses:{" "}
            <Link href="/recurring" className="font-medium text-primary hover:underline">
              editar los fijos
            </Link>
            .
          </span>
        </p>
      )}

      <SegmentedControl
        aria-label="Tipo de movimiento"
        className="md:col-span-2"
        value={type}
        onChange={setType}
        options={typeOptions}
      />

      {isTransfer && (
        <SegmentedControl
          aria-label="Dirección del traspaso"
          className="md:col-span-2"
          value={transferDirection}
          onChange={setTransferDirection}
          options={[
            { value: "bank_to_cash", label: "Banco → Efectivo", tone: "transfer" },
            { value: "cash_to_bank", label: "Efectivo → Banco", tone: "transfer" },
          ]}
        />
      )}

      <div className="space-y-2">
        <Label htmlFor="amount">Importe</Label>
        <AmountInput
          id="amount"
          name="amount"
          step="any"
          min="0.000000001"
          defaultValue={source ? Math.abs(source.amount) : ""}
          required
          ref={amountRef}
          tone={amountTone}
          size="lg"
          onValueChange={setTypedAmount}
        />
        {showPaymentMethod && (
          <SegmentedControl
            aria-label="Método de pago"
            value={paymentMethod}
            onChange={(next) => {
              paymentMethodManual.current = true;
              setPaymentMethod(next);
            }}
            options={[
              { value: "bank", label: "Banco", icon: Landmark },
              { value: "cash", label: "Efectivo", icon: Banknote },
            ]}
          />
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="expense_date">Fecha</Label>
          <div className="flex gap-1.5" role="group" aria-label="Fecha rápida">
            {[
              { label: "Hoy", value: today },
              { label: "Ayer", value: yesterday },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                aria-pressed={date === chip.value}
                onClick={() => setDate(chip.value)}
                className={cn(
                  "h-8 rounded-full border px-3 text-xs font-medium transition-colors",
                  date === chip.value
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:bg-muted/50"
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>
        <Input
          id="expense_date"
          name="expense_date"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          required
          className="h-12 md:h-10"
        />
      </div>

      <div className={cn("space-y-2", !showCategory && "md:col-span-2")}>
        <Label htmlFor="concept">Concepto</Label>
        <Input
          id="concept"
          name="concept"
          value={concept}
          onChange={(e) => handleConceptChange(e.target.value)}
          placeholder={CONCEPT_EXAMPLES[type]}
          className="h-12 md:h-10"
          autoCapitalize="sentences"
          enterKeyHint="next"
          onBlur={async (e) => {
            const val = e.target.value.trim();
            if (!val || expense || type !== "expense" || categoryManual.current) return;
            const result = await suggestCategory(val);
            if (result && !categoryManual.current && !categoryId) {
              setCategoryId(result.category_id);
              setSuggestedCat(result.category_name);
            }
          }}
        />
        {conceptHints.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Conceptos frecuentes">
            {conceptHints.map((hint) => (
              <button
                key={hint.concept}
                type="button"
                onClick={() => applyConceptHint(hint)}
                className={cn(
                  "h-8 max-w-[11rem] truncate rounded-full border px-3 text-xs font-medium transition-colors",
                  hint.concept.toLowerCase() === concept.trim().toLowerCase()
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:bg-muted/50"
                )}
              >
                {hint.concept}
              </button>
            ))}
          </div>
        )}
      </div>

      {showCategory && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <Label id="category-label">Categoría</Label>
            <QuickCategoryButton />
          </div>
          <div aria-labelledby="category-label" role="group">
            <CategoryPicker
              categories={selectableCategories}
              usage={effectiveCategoryUsage}
              value={categoryId}
              inline={7}
              onChange={(id) => {
                categoryManual.current = true;
                setSuggestedCat(null);
                setCategoryId(id);
              }}
            />
          </div>
          {suggestedCat && (
            <p className="text-[11px] text-primary">Sugerido: {suggestedCat}</p>
          )}
        </div>
      )}

      {/* Before the notes: a long pasted note must never push it out of reach. */}
      {!isTransfer && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 px-3 py-2.5 md:col-span-2">
          <div className="min-w-0">
            <p id="excluded-label" className="text-sm font-medium">No contar en los totales</p>
            <p className="text-xs text-muted-foreground">Sigue en el diario, pero no suma en totales, resúmenes ni saldos.</p>
          </div>
          <ToggleSwitch enabled={excluded} onToggle={() => setExcluded((v) => !v)} aria-labelledby="excluded-label" />
        </div>
      )}

      <div className="space-y-2 md:col-span-2">
        {notesOpen ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="notes">Notas (opcional)</Label>
              {notes.length > NOTES_MAX_LENGTH * 0.8 && (
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    notes.length >= NOTES_MAX_LENGTH ? "text-expense" : "text-muted-foreground"
                  )}
                >
                  {notes.length}/{NOTES_MAX_LENGTH}
                </span>
              )}
            </div>
            <Textarea
              id="notes"
              ref={notesRef}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={NOTES_MAX_LENGTH - (recurringTag ? recurringTag.length + 1 : 0)}
              placeholder="Detalles adicionales..."
              rows={2}
              className="max-h-60 min-h-20"
            />
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNotesOpen(true);
              requestAnimationFrame(() => notesRef.current?.focus());
            }}
            className="flex h-9 cursor-pointer items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <Plus className="h-4 w-4" />
            Añadir nota
          </button>
        )}
      </div>


      {error && (
        <p role="alert" className="rounded-lg bg-expense/10 p-2 text-sm text-expense md:col-span-2">{error}</p>
      )}
      </div>

      <div
        className={cn(
          "flex shrink-0 gap-2 border-t border-border/70 bg-card px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 md:flex-row md:pb-4",
          // Editing stacks its actions on phones; a new movement keeps one row.
          expense ? "flex-col-reverse" : "flex-row-reverse"
        )}
      >
        {expense ? (
          <>
            <Button type="submit" className="h-12 w-full md:order-2 md:h-10 md:flex-1" disabled={loading}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {loading ? "Guardando..." : "Actualizar"}
            </Button>
            {(onDelete || onDuplicate) && (
              // Phones: secondary actions share a row above "Actualizar".
              <div className="flex gap-2 md:contents">
                {onDelete && (
                  <Button
                    type="button"
                    variant="destructive"
                    className="h-12 flex-1 md:order-1 md:h-10 md:flex-none md:px-5"
                    disabled={loading}
                    onClick={onDelete}
                  >
                    <Trash2 className="mr-1 h-4 w-4" />
                    Eliminar
                  </Button>
                )}
                {onDuplicate && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-12 flex-1 md:order-1 md:h-10 md:flex-none md:px-5"
                    disabled={loading}
                    onClick={onDuplicate}
                  >
                    <Copy className="mr-1 h-4 w-4" />
                    Duplicar
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            {/* First in the DOM so Enter submits it; `flex-row-reverse` puts it on
                the right, under the thumb, with "+ Otro" narrow beside it. */}
            <Button
              type="submit"
              className="h-12 min-w-0 flex-1 md:order-2 md:h-10"
              disabled={loading}
            >
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {loading ? "Guardando..." : submitLabel}
            </Button>
            <Button
              type="submit"
              variant="outline"
              aria-label="Guardar y crear otro"
              title="Guardar y crear otro"
              className="h-12 shrink-0 px-4 md:order-1 md:h-10"
              disabled={loading}
              onClick={() => { keepOpenRef.current = true; }}
            >
              <Plus className="h-4 w-4" />
              Otro
            </Button>
          </>
        )}
      </div>
    </form>
    {ConfirmDialog}
    </>
  );
}
