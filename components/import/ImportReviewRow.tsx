"use client";

import { useEffect, useRef, useState } from "react";
import { ModeChoices } from "@/components/import/ModeChoices";
import { SortFields, type CategoryRow } from "@/components/import/SortFields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { HoldingRow } from "@/lib/domain/holdings";
import { salaryQuestionText, sortedAsText } from "@/lib/domain/importMessages";
import { isUnfinished, rowAccessText, type RowAccess, type ReviewGroup } from "@/lib/domain/importReview";
import { isAsSorted, modeOf, modeOptions, type RowState } from "@/lib/domain/reviewEdits";
import { isSortedByAi } from "@/lib/domain/stagingMeta";
import type { SalaryChoice } from "@/lib/domain/statementImportCommit";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/month";
import type { Sorted } from "@/lib/sorting/sortRows";
import { cn } from "@/lib/utils";
import type { Database, PayeeMode } from "@/types/database";

/** A statement row as the review route returns it. `sorted` is null once it is saved, left out or a repeat. */
export type TxRow = Database["public"]["Tables"]["imported_transactions"]["Row"] & {
  sorted: Sorted | null;
  payeeKey: string | null;
  mode: PayeeMode | null;
  group: ReviewGroup;
};

export type SalaryQuestion = { id: string; month: string; currentPaise: number; statementPaise: number };

export function ImportReviewRow({
  row,
  state,
  access,
  categories,
  holdings,
  question,
  disabled,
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
  onChange: (change: Partial<RowState>) => void;
  onAnswer: (choice: SalaryChoice) => void;
  onAddHolding: () => void;
  onUpdateSip: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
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
  const accessText = rowAccessText(access, row.txn_date);
  const asSorted = state !== null && row.sorted !== null && isAsSorted({ state, sorted: row.sorted });
  const byAi = state === null ? isSortedByAi(row.staging_meta) : asSorted && row.sorted?.by === "ai";
  const decided = state?.chosen ? { mode: row.mode, state } : null;

  return (
    <li ref={ref} data-row={row.id} className={cn("flex items-start gap-2 p-3 text-xs", locked && "bg-zinc-50 text-zinc-500")}>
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
            {changing && !locked ? null : <span>{sortedAsText(type, detail)}</span>}
            {byAi ? (
              <Badge className="text-[10px]">
                <span className="sr-only">Sorted by </span>AI
              </Badge>
            ) : asSorted && row.sorted?.reason ? (
              <span className="text-zinc-500">{row.sorted.reason}</span>
            ) : null}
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
            <SortFields
              name={name}
              direction={row.direction}
              value={state}
              categories={categories}
              holdings={holdings}
              disabled={disabled}
              onChange={onChange}
              onAddHolding={onAddHolding}
            />
          </>
        ) : null}

        {!locked && row.sorted?.flag === "sip_amount_changed" ? (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onUpdateSip}>
            Update SIP to {formatPaise(row.amount_paise)}
          </Button>
        ) : null}

        {locked || !decided ? null : modeOptions(decided).length > 1 ? (
          <ModeChoices
            name={`${name}, ${formatPaise(row.amount_paise)}`}
            options={modeOptions(decided)}
            value={modeOf(decided)}
            disabled={disabled}
            onChange={(mode) => onChange({ mode })}
          />
        ) : (
          <p className="text-zinc-600">Only this payment changes.</p>
        )}
      </div>
    </li>
  );
}
