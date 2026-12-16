import { formatMonthLabel } from "@/lib/month";
import type { Sorted } from "@/lib/sorting/sortRows";

const UNDO_WINDOW_MS = 7 * 86_400_000;

/** What the owner can still do with a row of an upload. Only `editable` rows can be changed or saved. */
export type RowAccess = "editable" | "saved" | "left_out" | "repeat" | "month_closed";

export function rowAccess(row: { review_status: string; txn_date: string }, closedMonths: string[]): RowAccess {
  switch (row.review_status) {
    case "imported":
      return "saved";
    case "skipped":
    case "ignored":
      return "left_out";
    case "duplicate":
      return "repeat";
    default:
      return closedMonths.includes(row.txn_date.slice(0, 7)) ? "month_closed" : "editable";
  }
}

/** Why a row cannot be changed, or null when it can. */
export function rowAccessText(access: RowAccess, txnDate: string): string | null {
  switch (access) {
    case "editable":
      return null;
    case "saved":
      return "Saved";
    case "left_out":
      return "Left out";
    case "repeat":
      return "Already imported";
    case "month_closed":
      return `${formatMonthLabel(txnDate.slice(0, 7))} is closed`;
  }
}

/** It has no type yet, or misses the category or holding that a save needs. */
export function isUnfinished(row: Pick<Sorted, "type" | "category" | "holdingId">): boolean {
  if (row.type === "pending") return true;
  return (row.type === "expense" && !row.category) || (row.type === "investment_debit" && !row.holdingId);
}

export type ReviewGroup = "needs_you" | "ready" | "left_out";

/** Where the review sheet lists a row. `sorted` is null once the row is saved, left out or a repeat. */
export function reviewGroup(row: { review_status: string; sorted: Sorted | null }): ReviewGroup {
  if (!row.sorted) return row.review_status === "imported" ? "ready" : "left_out";
  const { type, sure, flag } = row.sorted;
  if (!sure || isUnfinished(row.sorted)) return "needs_you";
  return type === "own_transfer" || type === "ignore" || flag === "confirms_salary" ? "left_out" : "ready";
}

/** The database enforces the same 7 days. These only decide which buttons are enabled. */
export function canUndo(b: { committed_at: string | null }, now: Date): boolean {
  return b.committed_at !== null && now.getTime() - new Date(b.committed_at).getTime() <= UNDO_WINDOW_MS;
}

export function canDelete(b: { committed_at: string | null; imported_count: number }, now: Date): boolean {
  return b.imported_count === 0 || canUndo(b, now);
}
