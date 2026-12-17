import { formatMonthLabel } from "@/lib/month";
import type { DbClient } from "@/types/supabase";

/** The `assert_month_open` trigger raises `month_closed:YYYY-MM`. Null when the error is something else. */
export function closedMonthFromError(e: { message: string } | null): string | null {
  return e?.message.match(/month_closed:(\d{4}-\d{2})/)?.[1] ?? null;
}

export function closedMonthMessage(month: string): string {
  return `${formatMonthLabel(month)} is closed. Reopen it to make changes.`;
}

/** What to show when a ledger write fails. */
export function ledgerErrorMessage(e: { message: string }): string {
  const month = closedMonthFromError(e);
  return month ? closedMonthMessage(month) : e.message;
}

/** Closed months as `YYYY-MM`, oldest first. */
export async function loadClosedMonths(supabase: DbClient, userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("month_locks")
    .select("month")
    .eq("user_id", userId)
    .order("month", { ascending: true });
  if (error) {
    throw new Error(error.message);
  }
  return (data ?? []).map((row) => row.month.slice(0, 7));
}

/** What a reopen will do, for the owner to read before confirming. */
export function reopenPreviewText(months: string[]): string {
  const labels = months.map(formatMonthLabel);
  const last = labels.pop() ?? "";
  if (!labels.length) {
    return `This reopens ${last}. Its carry-forward is worked out again when you close it.`;
  }
  return `This reopens ${labels.join(", ")} and ${last}. Their carry-forward is worked out again when you close them.`;
}
