import type { DbClient } from "@/types/supabase";
import { toPgMonthDate } from "@/lib/month";
import { computeMonthSummaryFromRows } from "@/lib/calculations/monthSummary";
import { parsePaise } from "@/lib/money";
import { closedMonthFromError, loadClosedMonths } from "@/lib/domain/monthLock";

export interface MonthCloseResult {
  carryForwardId: string;
  destinationMonth: string;
  amountPaise: number;
}

/** The months a reopen would reopen, oldest first: the month itself and every later closed one. */
export async function previewReopenImpact(
  supabase: DbClient,
  params: { userId: string; month: string },
): Promise<{ months: string[] }> {
  const closed = await loadClosedMonths(supabase, params.userId);
  if (!closed.includes(params.month)) return { months: [] };
  return { months: closed.filter((m) => m >= params.month) };
}

/** Closes the month in one locked transaction in the database; see `close_month`. */
export async function closeMonth(
  supabase: DbClient,
  params: { userId: string; month: string },
): Promise<MonthCloseResult> {
  const { data, error } = await supabase.rpc("close_month", { p_month: toPgMonthDate(params.month) });
  if (error) {
    // A closed next month keeps its `month_closed:YYYY-MM` message, which the callers turn into a plain one.
    throw new Error(closedMonthFromError(error) ? error.message : "Could not close the month");
  }
  const row = data?.[0];
  if (!row) {
    throw new Error("Could not close the month");
  }
  return {
    carryForwardId: row.carry_forward_id,
    destinationMonth: row.destination_month.slice(0, 7),
    amountPaise: Number(row.amount_paise),
  };
}

/** Reopens the month and every later closed one in one transaction. Returns the months reopened. */
export async function reopenMonth(supabase: DbClient, params: { month: string }): Promise<string[]> {
  const { data, error } = await supabase.rpc("reopen_months_from", { p_month: toPgMonthDate(params.month) });
  if (error) {
    throw new Error(error.message);
  }
  return (data ?? []).map((m) => m.slice(0, 7));
}

async function loadMonthSummaryInput(
  supabase: DbClient,
  userId: string,
  monthDate: string,
) {
  const [{ data: salaryRow }, { data: credits }, { data: expenses }, { data: investments }, { data: prev }] =
    await Promise.all([
      supabase.from("monthly_salary").select("amount_paise").eq("user_id", userId).eq("month", monthDate).maybeSingle(),
      supabase.from("additional_credit_entries").select("amount_paise").eq("user_id", userId).eq("month", monthDate),
      supabase.from("expense_entries").select("amount_paise").eq("user_id", userId).eq("month", monthDate),
      supabase.from("investment_entries").select("amount_paise").eq("user_id", userId).eq("month", monthDate),
      supabase
        .from("carry_forward_entries")
        .select("amount_paise")
        .eq("user_id", userId)
        .eq("destination_month", monthDate)
        .maybeSingle(),
    ]);

  return computeMonthSummaryFromRows({
    salary: salaryRow?.amount_paise ?? 0,
    credits: credits?.map((c) => c.amount_paise) ?? [],
    carryIn: prev?.amount_paise ?? 0,
    investments: investments?.map((i) => i.amount_paise) ?? [],
    expenses: expenses?.map((e) => e.amount_paise) ?? [],
  });
}

export async function assertMonthInvariant(
  supabase: DbClient,
  params: { userId: string; month: string },
): Promise<void> {
  const monthDate = toPgMonthDate(params.month);
  const s = await loadMonthSummaryInput(supabase, params.userId, monthDate);
  const expectedRemaining = s.remainingBalancePaise;
  // Recompute raw
  const salary = parsePaise(s.salaryPaise);
  const credits = s.additionalCreditsPaise;
  const carry = s.carryForwardInPaise;
  const inv = s.investmentsPaise;
  const exp = s.expensesPaise;
  const check = salary + credits + carry - inv - exp;
  if (check !== expectedRemaining) {
    throw new Error("Month invariant violated");
  }
}
