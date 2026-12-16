"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { HoldingRow } from "@/lib/domain/holdings";
import { salaryQuestionText } from "@/lib/domain/importMessages";
import { isUnfinished, rowAccessText, type RowAccess, type ReviewGroup } from "@/lib/domain/importReview";
import type { RowState } from "@/lib/domain/reviewEdits";
import type { SalaryChoice } from "@/lib/domain/statementImportCommit";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/month";
import type { Sorted } from "@/lib/sorting/sortRows";
import { cn } from "@/lib/utils";
import type { Database, ImportResolutionType } from "@/types/database";

export type CategoryRow = { id: string; name: string; is_expense: boolean };

/** A statement row as the review route returns it. `sorted` is null once it is saved, left out or a repeat. */
export type TxRow = Database["public"]["Tables"]["imported_transactions"]["Row"] & {
  sorted: Sorted | null;
  payeeKey: string | null;
  group: ReviewGroup;
};

export type SalaryQuestion = { id: string; month: string; currentPaise: number; statementPaise: number };

const TYPE_LABELS: Record<ImportResolutionType, string> = {
  pending: "Not sorted",
  expense: "Expense",
  investment_debit: "Investment",
  investment: "Investment",
  salary_credit: "Salary",
  additional_credit: "Extra credit",
  credit: "Extra credit",
  own_transfer: "Own transfer",
  ignore: "Leave out",
};
const TYPE_CHOICES: Record<TxRow["direction"], Sorted["type"][]> = {
  credit: ["salary_credit", "additional_credit", "own_transfer", "ignore"],
  debit: ["expense", "investment_debit", "own_transfer", "ignore"],
};
const ADD_HOLDING = "add";

export function ImportReviewRow({
  row,
  state,
  access,
  categories,
  holdings,
  question,
  disabled,
  canRemember,
  onChange,
  onAnswer,
  onAddHolding,
  onUpdateSip,
}: {
  row: TxRow;
  /** Null for a row that is no longer waiting. */
  state: RowState | null;
  access: RowAccess;
  categories: CategoryRow[];
  holdings: HoldingRow[];
  /** Set when a save stopped because the month's salary is another amount. */
  question?: SalaryQuestion;
  disabled: boolean;
  canRemember: boolean;
  onChange: (change: Partial<RowState>) => void;
  onAnswer: (choice: SalaryChoice) => void;
  onAddHolding: () => void;
  onUpdateSip: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const id = useId();
  const wantsNewHolding = useRef(false);
  const [changing, setChanging] = useState(row.group === "needs_you");
  const locked = access !== "editable" || state === null;

  useEffect(() => {
    if (question) ref.current?.scrollIntoView({ block: "center" });
  }, [question]);

  const name = row.normalized_merchant ?? row.description_raw ?? "Row without a name";
  const type = state?.type ?? row.resolution_type;
  const category = state ? state.category : row.resolved_category_name;
  const holdingId = state ? state.holdingId : row.holding_id;
  const detail = category ?? holdings.find((h) => h.id === holdingId)?.name;
  const summary = detail ? `${TYPE_LABELS[type]} · ${detail}` : TYPE_LABELS[type];
  const accessText = rowAccessText(access, row.txn_date);

  return (
    <li ref={ref} className={cn("flex items-start gap-2 p-3 text-xs", locked && "bg-zinc-50 text-zinc-500")}>
      <input
        id={`save-${row.id}`}
        type="checkbox"
        className="mt-1 size-4 shrink-0"
        aria-label={`Save ${name}, ${formatPaise(row.amount_paise)}`}
        checked={!locked && state.checked}
        disabled={locked || disabled || isUnfinished(state)}
        onChange={(e) => onChange({ checked: e.target.checked })}
      />

      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <div className="min-w-0 break-words">
              <span className="text-zinc-600">{formatDay(row.txn_date)}</span>{" "}
              <span className={cn("font-medium", !locked && "text-zinc-900")}>{name}</span>
            </div>
            <div className={cn("shrink-0 font-semibold tabular-nums", row.direction === "credit" && "text-emerald-700")}>
              {row.direction === "credit" ? "+" : ""}
              {formatPaise(row.amount_paise)}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-600">
            {changing && !locked ? null : <span>{summary}</span>}
            {state?.chosen || !row.sorted?.reason ? null : <span className="text-zinc-500">{row.sorted.reason}</span>}
            {accessText ? (
              <Badge variant="muted" className="text-[10px] text-zinc-500">
                {accessText}
              </Badge>
            ) : null}
            {locked || changing ? null : (
              <button
                type="button"
                className="rounded-sm underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
                aria-label={`Change ${name}, ${formatPaise(row.amount_paise)}`}
                disabled={disabled}
                onClick={() => setChanging(true)}
              >
                Change
              </button>
            )}
          </div>
        </div>

        {question ? (
          <div className="space-y-2 rounded-md border border-zinc-300 bg-zinc-50 p-2">
            <p className="text-zinc-900">{salaryQuestionText(question)}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer("keep")}>
                Keep {formatPaise(question.currentPaise)}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer("use_statement")}>
                Use {formatPaise(question.statementPaise)}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer("extra_credit")}>
                Not my salary, add as extra credit
              </Button>
            </div>
          </div>
        ) : null}

        {changing && !locked ? (
          <>
            {row.narration_raw ? <p className="break-all text-zinc-500">{row.narration_raw}</p> : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Select
                value={state.type === "pending" ? "" : state.type}
                disabled={disabled}
                onValueChange={(next) => onChange({ type: next as Sorted["type"] })}
              >
                <SelectTrigger className="h-8 text-xs" aria-label={`Type of ${name}`}>
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {TYPE_CHOICES[row.direction].map((option) => (
                    <SelectItem key={option} value={option} className="text-xs">
                      {TYPE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {state.type === "expense" ? (
                <Select
                  value={state.category ?? ""}
                  disabled={disabled}
                  onValueChange={(next) => onChange({ category: next })}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={`Category of ${name}`}>
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories
                      .filter((c) => c.is_expense)
                      .map((c) => (
                        <SelectItem key={c.id} value={c.name} className="text-xs">
                          {c.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              ) : null}

              {state.type === "investment_debit" ? (
                <Select
                  value={state.holdingId ?? ""}
                  disabled={disabled}
                  onValueChange={(next) => {
                    if (next === ADD_HOLDING) wantsNewHolding.current = true;
                    else onChange({ holdingId: next });
                  }}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={`Holding of ${name}`}>
                    <SelectValue placeholder="Choose a holding" />
                  </SelectTrigger>
                  <SelectContent
                    onCloseAutoFocus={() => {
                      // The form opens once the list has closed, so it can give the focus back to this row.
                      if (wantsNewHolding.current) onAddHolding();
                      wantsNewHolding.current = false;
                    }}
                  >
                    {holdings.map((h) => (
                      <SelectItem key={h.id} value={h.id} className="text-xs">
                        {h.name}
                      </SelectItem>
                    ))}
                    {holdings.length ? <SelectSeparator /> : null}
                    <SelectItem value={ADD_HOLDING} className="text-xs">
                      Add a holding…
                    </SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
            </div>
          </>
        ) : null}

        {!locked && row.sorted?.flag === "sip_amount_changed" ? (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onUpdateSip}>
            Update SIP to {formatPaise(row.amount_paise)}
          </Button>
        ) : null}

        {!locked && canRemember ? (
          <label htmlFor={`${id}-remember`} className="flex w-fit items-center gap-2 text-zinc-700">
            <input
              id={`${id}-remember`}
              type="checkbox"
              className="size-4"
              checked={state.remember}
              disabled={disabled}
              onChange={(e) => onChange({ remember: e.target.checked })}
            />
            Remember
          </label>
        ) : null}
      </div>
    </li>
  );
}
