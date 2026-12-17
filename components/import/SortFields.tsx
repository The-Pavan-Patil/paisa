"use client";

import { useRef } from "react";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { HoldingRow } from "@/lib/domain/holdings";
import { ROW_TYPE_LABELS } from "@/lib/domain/importMessages";
import type { Sorted } from "@/lib/sorting/sortRows";

export type CategoryRow = { id: string; name: string; is_expense: boolean };
export type SortValue = Pick<Sorted, "type" | "category" | "holdingId">;

const TYPE_CHOICES: Record<"credit" | "debit", Sorted["type"][]> = {
  credit: ["salary_credit", "additional_credit", "own_transfer", "ignore"],
  debit: ["expense", "investment_debit", "own_transfer", "ignore"],
};
const ADD_HOLDING = "add";

/** What a statement row is: its type, and the category or holding that type needs. */
export function SortFields({
  name,
  direction,
  value,
  categories,
  holdings,
  disabled,
  onChange,
  onAddHolding,
}: {
  name: string;
  direction: "credit" | "debit";
  value: SortValue;
  categories: CategoryRow[];
  holdings: HoldingRow[];
  disabled: boolean;
  onChange: (change: Partial<SortValue>) => void;
  /** Without it, only holdings that exist can be chosen. */
  onAddHolding?: () => void;
}) {
  const wantsNewHolding = useRef(false);

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Select
        value={value.type === "pending" ? "" : value.type}
        disabled={disabled}
        onValueChange={(next) => onChange({ type: next as Sorted["type"] })}
      >
        <SelectTrigger className="h-8 text-xs" aria-label={`Type of ${name}`}>
          <SelectValue placeholder="Choose" />
        </SelectTrigger>
        <SelectContent>
          {TYPE_CHOICES[direction].map((option) => (
            <SelectItem key={option} value={option} className="text-xs">
              {ROW_TYPE_LABELS[option]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {value.type === "expense" ? (
        <Select value={value.category ?? ""} disabled={disabled} onValueChange={(next) => onChange({ category: next })}>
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

      {value.type === "investment_debit" ? (
        <Select
          value={value.holdingId ?? ""}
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
              if (wantsNewHolding.current) onAddHolding?.();
              wantsNewHolding.current = false;
            }}
          >
            {holdings.map((h) => (
              <SelectItem key={h.id} value={h.id} className="text-xs">
                {h.name}
              </SelectItem>
            ))}
            {onAddHolding ? (
              <>
                {holdings.length ? <SelectSeparator /> : null}
                <SelectItem value={ADD_HOLDING} className="text-xs">
                  Add a holding…
                </SelectItem>
              </>
            ) : null}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
