"use client";

import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ImportReviewRow, type SalaryQuestion, type TxRow } from "@/components/import/ImportReviewRow";
import type { CategoryRow } from "@/components/import/SortFields";
import { HoldingSheet } from "@/components/portfolio/HoldingSheet";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { holdingInput, type HoldingRow } from "@/lib/domain/holdings";
import { batchPeriodText, reviewCountText, rowsText, saveResultText, statementCheckText } from "@/lib/domain/importMessages";
import { rowAccess, type ReviewGroup } from "@/lib/domain/importReview";
import {
  applyChoice,
  canRemember,
  initialState,
  keepEdits,
  reviewCounts,
  type ReviewRow,
  type RowState,
} from "@/lib/domain/reviewEdits";
import { stagingChoice } from "@/lib/domain/stagingMeta";
import type { StatementCheck } from "@/lib/domain/statementCheck";
import type { CommitOutcome, SalaryChoice } from "@/lib/domain/statementImportCommit";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { paiseToRupees } from "@/lib/money";
import { cn } from "@/lib/utils";

type Batch = {
  month: string | null;
  statement_from: string | null;
  statement_to: string | null;
  statement_check: StatementCheck;
};

type Review = {
  batch: Batch;
  transactions: TxRow[];
  categories: CategoryRow[];
  holdings: HoldingRow[];
  closedMonths: string[];
};

type ErrorBody = { error?: { message?: string; code?: string; details?: { rows?: SalaryQuestion[] } } };

const GROUPS: { group: ReviewGroup; title: string; hint: string }[] = [
  { group: "needs_you", title: "Needs you", hint: "Choose what each row is." },
  { group: "ready", title: "Ready", hint: "Sorted and ticked. You can still change them." },
  { group: "left_out", title: "Left out", hint: "Salary already set, own transfers, reversed payments and repeats." },
];

type ReviewProps = { batchId: string; onClose: () => void; onCommitted?: () => void };

export function ImportReviewDrawer({
  batchId,
  open,
  onOpenChange,
  onCommitted,
}: {
  batchId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCommitted?: () => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="max-w-full sm:max-w-xl" aria-describedby={undefined}>
        {/* Keyed, so one upload's edits never show up in another's sheet. */}
        {batchId ? (
          <ReviewSheet key={batchId} batchId={batchId} onClose={() => onOpenChange(false)} onCommitted={onCommitted} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function GroupSection({
  title,
  hint,
  count,
  startsOpen,
  forceOpen,
  children,
}: {
  title: string;
  hint: string;
  count: number;
  startsOpen: boolean;
  forceOpen: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = forceOpen || (toggled ?? startsOpen);
  return (
    <section>
      <h3>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-sm py-1 text-left text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setToggled(!open)}
        >
          <ChevronDown className={cn("size-4 shrink-0 transition-transform", !open && "-rotate-90")} />
          {title} ({count})
        </button>
      </h3>
      <div id={id} hidden={!open} className="space-y-2 pb-2">
        <p className="text-xs text-zinc-600">{hint}</p>
        <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200">{children}</ul>
      </div>
    </section>
  );
}

function ReviewSheet({ batchId, onClose, onCommitted }: ReviewProps) {
  const [review, setReview] = useState<Review | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Only rows the owner changed, or that were filled in from one. The rest show what was loaded. */
  const [edits, setEdits] = useState<Record<string, RowState>>({});
  const [questions, setQuestions] = useState<SalaryQuestion[]>([]);
  const [salaryChoices, setSalaryChoices] = useState<Record<string, SalaryChoice>>({});
  /** The row a new holding is for. */
  const [addingFor, setAddingFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/import/batches/${batchId}`);
      const json = (await res.json()) as Review & ErrorBody;
      if (!res.ok) {
        setLoadError(json.error?.message ?? "Could not load this upload");
        return;
      }
      setLoadError(null);
      setReview(json);
      setEdits((prev) => keepEdits(prev, json.transactions));
    } catch {
      setLoadError("Could not load this upload. Check your connection and try again.");
    }
  }, [batchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const txs = review?.transactions ?? [];
  const holdings = review?.holdings ?? [];
  const accessOf = (t: TxRow) => rowAccess(t, review?.closedMonths ?? []);
  const stateOf = (t: TxRow, from = edits): RowState | null =>
    t.sorted && (from[t.id] ?? initialState({ group: t.group, sorted: t.sorted }, stagingChoice(t.staging_meta)));

  const editableRows = (from: Record<string, RowState>): ReviewRow[] =>
    txs.flatMap((t) => {
      const state = stateOf(t, from);
      if (!t.sorted || !state || accessOf(t) !== "editable") return [];
      const { id, direction, payeeKey, group, sorted } = t;
      return [{ id, direction, payeeKey, group, sorted, state }];
    });
  const editable = editableRows(edits);
  const ticked = editable.filter((r) => r.state.checked);

  const change = (id: string, next: Partial<RowState>) =>
    setEdits((prev) => ({ ...prev, ...applyChoice(editableRows(prev), id, next) }));

  const questionFor = (t: TxRow) =>
    stateOf(t)?.type === "salary_credit" ? questions.find((q) => q.id === t.id) : undefined;

  const { run: save, pending: saving } = useAsyncAction(async (answers: Record<string, SalaryChoice>) => {
    if (!ticked.length) {
      toast.error("Tick at least one row");
      return;
    }

    try {
      const patchRes = await fetch(`/api/import/batches/${batchId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          ticked.map((r) => ({
            id: r.id,
            resolved_type: r.state.type,
            resolved_category: r.state.category,
            holding_id: r.state.holdingId,
            chosen: r.state.chosen,
            remember: r.state.remember && canRemember(r),
            sorted_by: r.sorted.by,
          })),
        ),
      });
      if (!patchRes.ok) {
        const json = (await patchRes.json()) as ErrorBody;
        toast.error(json.error?.message ?? "Save failed");
        await load();
        return;
      }

      const res = await fetch(`/api/import/batches/${batchId}/commit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transactionIds: ticked.map((r) => r.id), salaryChoices: answers }),
      });
      if (!res.ok) {
        const json = (await res.json()) as ErrorBody;
        if (json.error?.code === "salary_choice_needed") {
          setQuestions(json.error.details?.rows ?? []);
          toast("Nothing is saved yet. Choose which salary to keep.");
          return;
        }
        toast.error(json.error?.message ?? "Save failed");
        await load();
        return;
      }

      toast.success(saveResultText((await res.json()) as Extract<CommitOutcome, { status: "saved" }>));
      onClose();
      onCommitted?.();
    } catch {
      toast.error("Save failed. Check your connection and try again. Rows already saved are not added twice.");
    }
  });

  const { run: updateSip, pending: updatingSip } = useAsyncAction(async (t: TxRow) => {
    const holding = holdings.find((h) => h.id === t.sorted?.holdingId);
    if (!holding) return;
    try {
      const res = await fetch(`/api/holdings/${holding.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...holdingInput(holding), sipAmount: paiseToRupees(t.amount_paise) }),
      });
      if (!res.ok) {
        const json = (await res.json()) as ErrorBody;
        toast.error(json.error?.message ?? "Could not update the SIP");
        return;
      }
      await load();
      // The button is gone and the row may have moved, so the keyboard would start again from the top.
      requestAnimationFrame(() => document.getElementById(`save-${t.id}`)?.focus());
    } catch {
      toast.error("Could not update the SIP. Check your connection and try again.");
    }
  });

  const answer = (rowId: string, choice: SalaryChoice) => {
    const next = { ...salaryChoices, [rowId]: choice };
    setSalaryChoices(next);
    setQuestions((prev) => prev.filter((q) => q.id !== rowId));
    const open = txs.some((t) => t.id !== rowId && stateOf(t)?.checked && questionFor(t));
    if (!open) void save(next);
  };

  const onHoldingAdded = (holding: HoldingRow) => {
    setReview((prev) => prev && { ...prev, holdings: [...prev.holdings, holding] });
    if (addingFor) change(addingFor, { type: "investment_debit", holdingId: holding.id });
    setAddingFor(null);
    void load(); // its SIP can match other rows too
  };

  // Uploads from before the check existed have a month, and no result worth showing.
  const checkText = review && !review.batch.month ? statementCheckText(review.batch.statement_check) : null;
  const busy = saving || updatingSip;

  return (
    <>
      <SheetHeader className="pr-10">
        <SheetTitle>
          {review ? `${batchPeriodText(review.batch)} · ${rowsText(txs.length)}` : "Review statement"}
        </SheetTitle>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-2">
        {loadError ? <InlineAlert variant="error">{loadError}</InlineAlert> : null}
        {checkText ? <InlineAlert variant="warning">{checkText}</InlineAlert> : null}
        {!review && !loadError ? <p className="text-xs text-zinc-500">Loading…</p> : null}
        {review && !txs.length ? (
          <p className="text-xs text-zinc-600">Every row of this file was already in Paisa.</p>
        ) : null}
        {GROUPS.map(({ group, title, hint }) => {
          const rows = txs.filter((t) => t.group === group);
          if (!rows.length) return null;
          const isOpen = (t: TxRow) => accessOf(t) === "editable";
          return (
            <GroupSection
              key={group}
              title={title}
              hint={hint}
              count={rows.length}
              startsOpen={group !== "left_out"}
              forceOpen={rows.some(questionFor)}
            >
              {[...rows.filter(isOpen), ...rows.filter((t) => !isOpen(t))].map((t) => {
                const state = stateOf(t);
                return (
                  <ImportReviewRow
                    key={t.id}
                    row={t}
                    state={state}
                    access={accessOf(t)}
                    categories={review?.categories ?? []}
                    holdings={holdings}
                    question={questionFor(t)}
                    disabled={busy}
                    canRemember={state !== null && canRemember({ payeeKey: t.payeeKey, state })}
                    onChange={(next) => change(t.id, next)}
                    onAnswer={(choice) => answer(t.id, choice)}
                    onAddHolding={() => setAddingFor(t.id)}
                    onUpdateSip={() => void updateSip(t)}
                  />
                );
              })}
            </GroupSection>
          );
        })}
      </div>

      <SheetFooter className="gap-2">
        {editable.length ? (
          <div role="status" className="w-full text-xs text-zinc-600">
            {reviewCountText(reviewCounts(editable))}
          </div>
        ) : null}
        <div className="flex w-full flex-wrap gap-2">
          {editable.length ? (
            <Button type="button" size="sm" className="flex-1" onClick={() => void save(salaryChoices)} disabled={busy}>
              {saving ? "Saving…" : "Save"}
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={saving}>
            Close
          </Button>
        </div>
      </SheetFooter>

      <HoldingSheet open={addingFor !== null} onClose={() => setAddingFor(null)} onSaved={onHoldingAdded} />
    </>
  );
}
