"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { InlineAlert } from "@/components/feedback/inline-alert";
import {
  ImportReviewRow,
  type CategoryRow,
  type RowState,
  type SalaryQuestion,
  type TxRow,
} from "@/components/import/ImportReviewRow";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { batchPeriodText, rowsText, saveResultText, statementCheckText } from "@/lib/domain/importMessages";
import { rowAccess } from "@/lib/domain/importReview";
import { stagingFundName, stagingRequiresFund } from "@/lib/domain/stagingMeta";
import type { StatementCheck } from "@/lib/domain/statementCheck";
import type { CommitOutcome, SalaryChoice } from "@/lib/domain/statementImportCommit";
import { useAsyncAction } from "@/lib/hooks/use-async-action";

type Batch = {
  month: string | null;
  statement_from: string | null;
  statement_to: string | null;
  statement_check: StatementCheck;
};

type Review = { batch: Batch; transactions: TxRow[]; categories: CategoryRow[]; closedMonths: string[] };

type ErrorBody = { error?: { message?: string; code?: string; details?: { rows?: SalaryQuestion[] } } };

function initialState(t: TxRow): RowState {
  return {
    checked: t.review_status === "pending",
    type: t.resolution_type || "pending",
    category: t.resolved_category_name ?? t.detected_type ?? "Other",
    fundName: stagingFundName(t.staging_meta) ?? "",
  };
}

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
      <SheetContent side="right" className="max-w-full sm:max-w-xl">
        {/* Keyed, so one upload's edits never show up in another's sheet. */}
        {batchId ? (
          <ReviewSheet key={batchId} batchId={batchId} onClose={() => onOpenChange(false)} onCommitted={onCommitted} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ReviewSheet({ batchId, onClose, onCommitted }: ReviewProps) {
  const [tab, setTab] = useState<"credits" | "expenses">("credits");
  const [review, setReview] = useState<Review | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Only what the owner changed; everything else comes from the row itself. */
  const [edits, setEdits] = useState<Record<string, Partial<RowState>>>({});
  const [questions, setQuestions] = useState<SalaryQuestion[]>([]);
  const [choices, setChoices] = useState<Record<string, SalaryChoice>>({});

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
    } catch {
      setLoadError("Could not load this upload. Check your connection and try again.");
    }
  }, [batchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const txs = review?.transactions ?? [];
  const closedMonths = review?.closedMonths ?? [];
  const stateOf = (t: TxRow): RowState => ({ ...initialState(t), ...edits[t.id] });
  const editable = txs.filter((t) => rowAccess(t, closedMonths) === "editable");
  const ticked = editable.filter((t) => stateOf(t).checked);
  const visible = txs.filter((t) => t.direction === (tab === "credits" ? "credit" : "debit"));
  const questionFor = (t: TxRow) =>
    stateOf(t).type === "salary_credit" ? questions.find((q) => q.id === t.id) : undefined;

  const { run: save, pending: saving } = useAsyncAction(async (salaryChoices: Record<string, SalaryChoice>) => {
    if (!ticked.length) {
      toast.error("Tick at least one row");
      return;
    }
    const noFund = ticked.find((t) => {
      const st = stateOf(t);
      return st.type === "investment_debit" && stagingRequiresFund(t.staging_meta) && !st.fundName.trim();
    });
    if (noFund) {
      setTab("expenses");
      toast.error("Enter the fund name for each investment.");
      return;
    }

    try {
      const patchRes = await fetch(`/api/import/batches/${batchId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          ticked.map((t) => {
            const st = stateOf(t);
            const hasCategory = ["expense", "salary_credit", "additional_credit"].includes(st.type);
            return {
              id: t.id,
              resolved_type: st.type,
              resolved_category: hasCategory ? st.category : null,
              fund_name: st.type === "investment_debit" ? st.fundName : undefined,
            };
          }),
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
        body: JSON.stringify({ transactionIds: ticked.map((t) => t.id), salaryChoices }),
      });
      if (!res.ok) {
        const json = (await res.json()) as ErrorBody;
        if (json.error?.code === "salary_choice_needed") {
          setQuestions(json.error.details?.rows ?? []);
          setTab("credits");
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

  const answer = (rowId: string, choice: SalaryChoice) => {
    const next = { ...choices, [rowId]: choice };
    setChoices(next);
    setQuestions((prev) => prev.filter((q) => q.id !== rowId));
    const open = ticked.some((t) => t.id !== rowId && questionFor(t));
    if (!open) void save(next);
  };

  // Uploads from before the check existed have a month, and no result worth showing.
  const checkText = review && !review.batch.month ? statementCheckText(review.batch.statement_check) : null;

  return (
    <>
      <SheetHeader>
        <SheetTitle>
          {review ? `${batchPeriodText(review.batch)} · ${rowsText(txs.length)}` : "Review statement"}
        </SheetTitle>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden px-4 pb-2">
        {loadError ? <InlineAlert variant="error">{loadError}</InlineAlert> : null}
        {checkText ? <InlineAlert variant="warning">{checkText}</InlineAlert> : null}
        {!review && !loadError ? <p className="text-xs text-zinc-500">Loading…</p> : null}
        {review && !txs.length ? (
          <p className="text-xs text-zinc-600">Every row of this file was already in Paisa.</p>
        ) : null}
        {txs.length ? (
          <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as "credits" | "expenses")}
            className="flex min-h-0 flex-1 flex-col"
          >
            <TabsList className="w-full justify-start">
              <TabsTrigger value="credits" className="text-xs">
                Credits
              </TabsTrigger>
              <TabsTrigger value="expenses" className="text-xs">
                Expenses
              </TabsTrigger>
            </TabsList>

            <TabsContent value={tab} className="mt-2 min-h-0 flex-1 overflow-y-auto pr-1">
              <div className="space-y-3">
                {visible.map((t) => (
                  <ImportReviewRow
                    key={t.id}
                    row={t}
                    state={stateOf(t)}
                    access={rowAccess(t, closedMonths)}
                    categories={review?.categories ?? []}
                    question={questionFor(t)}
                    disabled={saving}
                    onChange={(change) => setEdits((prev) => ({ ...prev, [t.id]: { ...prev[t.id], ...change } }))}
                    onAnswer={(choice) => answer(t.id, choice)}
                  />
                ))}
              </div>
            </TabsContent>
          </Tabs>
        ) : null}
      </div>

      <SheetFooter className="gap-2">
        {editable.length ? (
          <div className="w-full text-xs text-zinc-600">
            {ticked.length} of {rowsText(editable.length)} ticked. Rows you leave unticked keep waiting.
          </div>
        ) : null}
        <div className="flex w-full flex-wrap gap-2">
          {editable.length ? (
            <Button type="button" size="sm" className="flex-1" onClick={() => void save(choices)} disabled={saving}>
              {saving ? "Saving…" : "Save ticked rows"}
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={saving}>
            Close
          </Button>
        </div>
      </SheetFooter>
    </>
  );
}
