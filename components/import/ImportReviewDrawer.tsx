"use client";

import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { setAiSorting } from "@/app/actions/profile";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ImportReviewRow, type SalaryQuestion, type TxRow } from "@/components/import/ImportReviewRow";
import type { CategoryRow } from "@/components/import/SortFields";
import { HoldingSheet } from "@/components/portfolio/HoldingSheet";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { runAskLoop, type AskProgress, type AskRound } from "@/lib/domain/askLoop";
import { holdingInput, type HoldingRow } from "@/lib/domain/holdings";
import {
  AI_SENT_TEXT,
  aiProgressText,
  batchPeriodText,
  reviewCountText,
  rowsText,
  saveResultText,
  statementCheckText,
} from "@/lib/domain/importMessages";
import { rowAccess, type ReviewGroup } from "@/lib/domain/importReview";
import {
  addEdit,
  fillAgain,
  initialState,
  keepEdits,
  keepTouched,
  payeeChoice,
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

const SALARY_QUESTION_TOAST = "salary-question";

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
  /** `ready` is false without a key. `newPayees` are the ones AI can still be asked about. */
  ai: { on: boolean; ready: boolean; newPayees: number };
};

type SheetState = {
  /** As shown. A row can be older than in `latest`, because answers do not move one the owner touched or is using. */
  review: Review | null;
  latest: TxRow[];
  /** Only rows the owner changed, or that were filled in from one. The rest show what was loaded. */
  edits: Record<string, RowState>;
};

type ErrorBody = { error?: { message?: string; code?: string; details?: { rows?: SalaryQuestion[] } } };

const GROUPS: { group: ReviewGroup; title: string; hint: string }[] = [
  { group: "needs_you", title: "Needs you", hint: "Choose what each row is." },
  { group: "ready", title: "Ready", hint: "Sorted and ticked. You can still change them." },
  { group: "left_out", title: "Left out", hint: "Salary already set, own transfers, reversed payments and repeats." },
];

const openedState = (t: TxRow): RowState | null =>
  t.sorted && initialState({ group: t.group, sorted: t.sorted }, stagingChoice(t.staging_meta));
const stateIn = (edits: SheetState["edits"], t: TxRow) => t.sorted && (edits[t.id] ?? openedState(t));

function editableRows({ review, edits }: SheetState): ReviewRow[] {
  return (review?.transactions ?? []).flatMap((t) => {
    const state = stateIn(edits, t);
    if (!t.sorted || !state || rowAccess(t, review?.closedMonths ?? []) !== "editable") return [];
    const { id, direction, payeeKey, mode, group, sorted } = t;
    return [{ id, direction, payeeKey, mode, group, sorted, state }];
  });
}

/**
 * What answers may not move: the row with the focus, or every row while a list is open. The list hangs on its row,
 * so it would slide away under the pointer. It is not inside the row, so its button tells.
 */
function rowInUse(): string | "every row" | undefined {
  if (document.querySelector('li[data-row] [aria-expanded="true"]')) return "every row";
  return document.activeElement?.closest<HTMLElement>("li[data-row]")?.dataset.row;
}

/** Shows every row as last loaded, except those the owner touched or is using. */
function showLatest(sheet: SheetState, inUse: string | undefined): SheetState {
  const { review, latest, edits } = sheet;
  if (!review || inUse === "every row") return sheet;
  const used = review.transactions.find((t) => t.id === inUse);
  const state = used && stateIn(edits, used);
  const touched = used && state ? { ...edits, [used.id]: state } : edits;
  return { ...sheet, review: { ...review, transactions: keepTouched(review.transactions, latest, touched) } };
}

/** A row that answers may move waits until it is left, and a little longer: a click must end where it began. */
const MOVE_AFTER_MS = 300;

/** Ends at once when the sheet closes. */
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const stop = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", stop, { once: true });
  });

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
  const [sheet, setSheet] = useState<SheetState>({ review: null, latest: [], edits: {} });
  const { review, edits } = sheet;
  const [loadError, setLoadError] = useState<string | null>(null);
  /** How the sorting by AI goes, and what was last said about it. Only a new state is said aloud, not each number. */
  const [progress, setProgress] = useState<{ now: AskProgress; said: AskProgress } | null>(null);
  const [questions, setQuestions] = useState<SalaryQuestion[]>([]);
  const [salaryChoices, setSalaryChoices] = useState<Record<string, SalaryChoice>>({});
  /** The row a new holding is for. */
  const [addingFor, setAddingFor] = useState<string | null>(null);

  const statusRef = useRef<HTMLParagraphElement>(null);
  /** Aborted when the sheet closes. */
  const untilClosed = useRef(new AbortController());
  const lastLoad = useRef<Promise<unknown>>(Promise.resolve());
  const asking = useRef(false);

  const fetchReview = useCallback(
    async (why: "all" | "answers", signal: AbortSignal): Promise<Review["ai"] | null> => {
      if (signal.aborted) return null;
      try {
        const res = await fetch(`/api/import/batches/${batchId}`, { signal });
        const json = (await res.json()) as Review & ErrorBody;
        if (signal.aborted) return null;
        if (!res.ok) {
          setLoadError(json.error?.message ?? "Could not load this upload");
          return null;
        }
        setLoadError(null);
        const inUse = rowInUse();
        const latest = json.transactions;
        setSheet((prev) => {
          if (!prev.review) return { review: json, latest, edits: fillAgain(editableRows({ review: json, latest, edits: {} })) };
          if (why === "all") return { review: json, latest, edits: keepEdits(prev.edits, latest) };
          return showLatest({ ...prev, latest, review: { ...json, transactions: prev.review.transactions } }, inUse);
        });
        return json.ai;
      } catch {
        if (!signal.aborted) setLoadError("Could not load this upload. Check your connection and try again.");
        return null;
      }
    },
    [batchId],
  );

  /** One after the other, so an older answer from the server never replaces a newer one. */
  const load = useCallback(
    (why: "all" | "answers" = "all") => {
      const { signal } = untilClosed.current;
      const loaded = lastLoad.current.then(() => fetchReview(why, signal));
      lastLoad.current = loaded;
      return loaded;
    },
    [fetchReview],
  );

  const askAboutNewPayees = useCallback(
    async (ai: Review["ai"] | null) => {
      const { signal } = untilClosed.current;
      if (!ai?.on || !ai.ready || !ai.newPayees || signal.aborted || asking.current) return;
      const onProgress = (now: AskProgress) =>
        setProgress((prev) => ({ now, said: prev?.said.state === now.state ? prev.said : now }));
      asking.current = true;
      onProgress({ state: "working", left: ai.newPayees });
      try {
        await runAskLoop({
          ask: async (skip) => {
            const res = await fetch(`/api/import/batches/${batchId}/ask`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ skip }),
              signal,
            });
            if (!res.ok) throw new Error(`Asking failed with ${res.status}`);
            return (await res.json()) as AskRound;
          },
          onAnswers: async () => void (await load("answers")),
          // With 0 left it stopped before any round was counted.
          onProgress: (p) => onProgress(p.state === "stopped" ? { ...p, left: p.left || ai.newPayees } : p),
          wait: (ms) => wait(ms, signal),
          signal,
        });
      } finally {
        asking.current = false;
      }
    },
    [batchId, load],
  );

  useEffect(() => {
    const controller = new AbortController();
    untilClosed.current = controller;
    void load().then(askAboutNewPayees);
    return () => controller.abort();
  }, [load, askAboutNewPayees]);

  const { run: turnOn, pending: turningOn } = useAsyncAction(async () => {
    const { signal } = untilClosed.current;
    const ok = await setAiSorting(true).then(
      (result) => result.ok,
      () => false,
    );
    if (signal.aborted) return;
    if (!ok) {
      toast.error("Could not turn on AI sorting. Check your connection and try again.");
      return;
    }
    const ai = await load();
    // The button is gone, so the keyboard would start again from the top.
    if (ai?.on) statusRef.current?.focus();
    void askAboutNewPayees(ai);
  });

  const txs = review?.transactions ?? [];
  const holdings = review?.holdings ?? [];
  const accessOf = (t: TxRow) => rowAccess(t, review?.closedMonths ?? []);
  const stateOf = (t: TxRow) => stateIn(edits, t);
  const editable = editableRows(sheet);
  const ticked = editable.filter((r) => r.state.checked);

  const change = (id: string, next: Partial<RowState>) =>
    setSheet((prev) => showLatest({ ...prev, edits: addEdit(prev.edits, editableRows(prev), id, next) }, id));

  const onLeaveControl = () => {
    const { signal } = untilClosed.current;
    setTimeout(() => {
      if (signal.aborted) return;
      const inUse = rowInUse();
      setSheet((prev) => showLatest(prev, inUse));
    }, MOVE_AFTER_MS);
  };

  const questionFor = (t: TxRow) =>
    stateOf(t)?.type === "salary_credit" ? questions.find((q) => q.id === t.id) : undefined;

  const { run: save, pending: saving } = useAsyncAction(async (answers: Record<string, SalaryChoice>) => {
    if (!ticked.length) {
      toast.error("Tick at least one row");
      return;
    }

    // The "nothing is saved yet" note is about the last try. It must not stay beside this one's result.
    toast.dismiss(SALARY_QUESTION_TOAST);
    const { signal } = untilClosed.current;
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
            ...payeeChoice(r),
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
          toast("Nothing is saved yet. Choose which salary to keep.", { id: SALARY_QUESTION_TOAST });
          return;
        }
        toast.error(json.error?.message ?? "Save failed");
        await load();
        return;
      }

      toast.success(saveResultText((await res.json()) as Extract<CommitOutcome, { status: "saved" }>));
      // Closed already, and perhaps another upload is open now.
      if (!signal.aborted) onClose();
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
    setSheet((prev) => ({
      ...prev,
      review: prev.review && { ...prev.review, holdings: [...prev.review.holdings, holding] },
    }));
    if (addingFor) change(addingFor, { type: "investment_debit", holdingId: holding.id });
    setAddingFor(null);
    void load(); // its SIP can match other rows too
  };

  // Uploads from before the check existed have a month, and no result worth showing.
  const checkText = review && !review.batch.month ? statementCheckText(review.batch.statement_check) : null;
  const busy = saving || updatingSip;

  const ai = review?.ai;
  const noKey: AskProgress | null =
    ai?.on && !ai.ready && ai.newPayees ? { state: "stopped", left: ai.newPayees } : null;
  const shown = progress?.now ?? noKey;
  const said = progress?.said ?? noKey;
  const progressText = shown && aiProgressText(shown);

  return (
    <>
      <SheetHeader className="pr-10">
        <SheetTitle>
          {review ? `${batchPeriodText(review.batch)} · ${rowsText(txs.length)}` : "Review statement"}
        </SheetTitle>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-2" onBlur={onLeaveControl}>
        {loadError ? <InlineAlert variant="error">{loadError}</InlineAlert> : null}
        {checkText ? <InlineAlert variant="warning">{checkText}</InlineAlert> : null}
        {!review && !loadError ? <p className="text-xs text-zinc-500">Loading…</p> : null}
        {review && !txs.length ? (
          <p className="text-xs text-zinc-600">Every row of this file was already in Paisa.</p>
        ) : null}
        <p ref={statusRef} role="status" tabIndex={-1} className="sr-only">
          {said && aiProgressText(said)}
        </p>
        {progressText ? (
          <p aria-hidden className="text-xs text-zinc-600">
            {progressText}
          </p>
        ) : null}
        {ai && !ai.on && ai.ready && ai.newPayees > 0 ? (
          <div className="space-y-2 rounded-md border border-zinc-300 bg-zinc-50 p-3 text-xs">
            <p className="font-medium text-zinc-900">Let AI sort new payees?</p>
            <p className="text-zinc-600">{AI_SENT_TEXT}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void turnOn()}>
              {turningOn ? "Turning on…" : "Turn on"}
            </Button>
          </div>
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
              {[...rows.filter(isOpen), ...rows.filter((t) => !isOpen(t))].map((t) => (
                <ImportReviewRow
                  key={t.id}
                  row={t}
                  state={stateOf(t)}
                  access={accessOf(t)}
                  categories={review?.categories ?? []}
                  holdings={holdings}
                  question={questionFor(t)}
                  disabled={busy}
                  onChange={(next) => change(t.id, next)}
                  onAnswer={(choice) => answer(t.id, choice)}
                  onAddHolding={() => setAddingFor(t.id)}
                  onUpdateSip={() => void updateSip(t)}
                />
              ))}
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
