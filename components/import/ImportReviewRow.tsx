"use client";

import { useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { salaryQuestionText } from "@/lib/domain/importMessages";
import { rowAccessText, type RowAccess } from "@/lib/domain/importReview";
import type { SalaryChoice } from "@/lib/domain/statementImportCommit";
import { formatPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

export type CategoryRow = { id: string; name: string; is_expense: boolean };

export type TxRow = {
  id: string;
  txn_date: string;
  direction: "credit" | "debit";
  amount_paise: number;
  normalized_merchant: string | null;
  description_raw: string | null;
  detected_type: string | null;
  resolution_type: string;
  review_status: string;
  resolved_category_name: string | null;
  staging_meta: Record<string, unknown> | null;
};

export type RowState = { checked: boolean; type: string; category: string; fundName: string };

export type SalaryQuestion = { id: string; month: string; currentPaise: number; statementPaise: number };

const CREDIT_CATEGORIES = ["Salary", "UPI Transfer Received", "IMPS Received", "NEFT Received", "Other Credit"];

const RESOLUTION_TYPES_CREDIT = ["salary_credit", "additional_credit", "own_transfer", "ignore", "pending"] as const;
const RESOLUTION_TYPES_DEBIT = ["expense", "investment_debit", "own_transfer", "ignore", "pending"] as const;

const TYPES_WITHOUT_CATEGORY = new Set(["investment_debit", "own_transfer", "ignore"]);

function typeBadgeLabel(t: string): string {
  switch (t) {
    case "salary_credit":
      return "SALARY";
    case "additional_credit":
      return "CREDIT";
    case "investment_debit":
    case "investment":
      return "INVEST";
    case "expense":
      return "EXPENSE";
    case "own_transfer":
    case "ignore":
      return "SKIP";
    default:
      return t.toUpperCase().slice(0, 8);
  }
}

export function ImportReviewRow({
  row,
  state,
  access,
  categories,
  question,
  disabled,
  onChange,
  onAnswer,
}: {
  row: TxRow;
  state: RowState;
  access: RowAccess;
  categories: CategoryRow[];
  /** Set when a save stopped because the month's salary is another amount. */
  question?: SalaryQuestion;
  disabled: boolean;
  onChange: (change: Partial<RowState>) => void;
  onAnswer: (choice: SalaryChoice) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const locked = access !== "editable";
  const accessText = rowAccessText(access, row.txn_date);
  const categoryNames =
    row.direction === "debit" ? categories.filter((c) => c.is_expense).map((c) => c.name) : CREDIT_CATEGORIES;

  useEffect(() => {
    if (question) ref.current?.scrollIntoView({ block: "center" });
  }, [question]);

  return (
    <div
      ref={ref}
      className={cn(
        "space-y-2 rounded-md border border-zinc-200 p-3 text-xs",
        locked && "border-zinc-100 bg-zinc-50 opacity-70",
      )}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          aria-label={`Save ${row.normalized_merchant ?? "this row"}`}
          checked={!locked && state.checked}
          disabled={locked || disabled}
          onChange={(e) => onChange({ checked: e.target.checked })}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-600">{row.txn_date}</span>
            <Badge variant="muted" className="text-[10px]">
              {typeBadgeLabel(state.type)}
            </Badge>
            {accessText ? (
              <Badge variant="muted" className="text-[10px] text-zinc-500">
                {accessText}
              </Badge>
            ) : null}
          </div>
          <div className="font-medium text-zinc-900">{row.normalized_merchant ?? row.description_raw ?? "—"}</div>
          <div className={cn("text-sm font-semibold", row.direction === "credit" ? "text-emerald-700" : "text-red-700")}>
            {row.direction === "credit" ? "+" : "−"}
            {formatPaise(row.amount_paise)}
          </div>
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

      {locked ? null : (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="text-xs text-zinc-500">Type</div>
            <Select value={state.type} disabled={disabled} onValueChange={(type) => onChange({ type })}>
              <SelectTrigger className="h-8 text-xs" aria-label="Type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(row.direction === "credit" ? RESOLUTION_TYPES_CREDIT : RESOLUTION_TYPES_DEBIT).map((opt) => (
                  <SelectItem key={opt} value={opt} className="text-xs">
                    {opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <div className="text-xs text-zinc-500">Category</div>
            <Select
              value={state.category}
              disabled={disabled || TYPES_WITHOUT_CATEGORY.has(state.type)}
              onValueChange={(category) => onChange({ category })}
            >
              <SelectTrigger className="h-8 text-xs" aria-label="Category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {categoryNames.map((name) => (
                  <SelectItem key={name} value={name} className="text-xs">
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {!locked && state.type === "investment_debit" ? (
        <div className="space-y-1">
          <div className="text-xs text-zinc-500">Fund name?</div>
          <Input
            placeholder="e.g. Parag Parikh Flexi Cap"
            aria-label="Fund name"
            value={state.fundName}
            disabled={disabled}
            onChange={(e) => onChange({ fundName: e.target.value })}
            className="h-8 text-xs"
          />
        </div>
      ) : null}
    </div>
  );
}
