import type { DbClient } from "@/types/supabase";
import type { Database } from "@/types/database";
import { computeMonthSummaryFromRows } from "@/lib/calculations/monthSummary";
import { reconciliationScoreFromBuckets } from "@/lib/calculations/reconciliation";
import { monthTxnDateRange, toPgMonthDate } from "@/lib/month";

type Tables = Database["public"]["Tables"];

/** Rows and partial rows returned by `loadMonthSummaryBundle` (narrow selects). */
export type MonthBundleSalary = Pick<Tables["monthly_salary"]["Row"], "amount_paise"> | null;
export type MonthBundleCredit = Pick<Tables["additional_credit_entries"]["Row"], "amount_paise">;
export type MonthBundleExpense = Pick<
  Tables["expense_entries"]["Row"],
  "id" | "amount_paise" | "merchant_name" | "source" | "updated_at"
>;
export type MonthBundleInvestment = Pick<
  Tables["investment_entries"]["Row"],
  "id" | "kind" | "amount_paise" | "source" | "updated_at"
>;
export type MonthBundleCarryIn = Pick<Tables["carry_forward_entries"]["Row"], "amount_paise"> | null;
export type MonthBundleCategory = Pick<Tables["categories"]["Row"], "id" | "name" | "is_expense">;

export type MonthSummaryBundle = {
  month: string;
  monthDate: string;
  salary: MonthBundleSalary;
  credits: MonthBundleCredit[];
  expenses: MonthBundleExpense[];
  investments: MonthBundleInvestment[];
  carryIn: MonthBundleCarryIn;
  categories: MonthBundleCategory[];
  summary: ReturnType<typeof computeMonthSummaryFromRows> & { reconciliationScore: number };
};

const PAGE = 1_000;

/**
 * Waiting bank debits for the month, added up here. PostgREST aggregates are off on the live project, so the
 * rows come back one page at a time. A failed query throws: a missing sum must never score as 100%.
 */
async function pendingDebitSumPaise(
  supabase: DbClient,
  params: { userId: string; from: string; toExclusive: string },
): Promise<number> {
  let total = 0;
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await supabase
      .from("imported_transactions")
      .select("amount_paise")
      .eq("user_id", params.userId)
      .eq("review_status", "pending")
      .eq("direction", "debit")
      .gte("txn_date", params.from)
      .lt("txn_date", params.toExclusive)
      .order("id")
      .range(start, start + PAGE - 1);
    if (error) throw new Error("Could not check pending bank payments for this month.");
    const rows = data ?? [];
    for (const r of rows) total += Math.trunc(r.amount_paise);
    if (rows.length < PAGE) return total;
  }
}

export async function loadMonthSummaryBundle(supabase: DbClient, params: { userId: string; month: string }): Promise<MonthSummaryBundle> {
  const monthDate = toPgMonthDate(params.month);
  const { from: txnFrom, toExclusive: txnToExclusive } = monthTxnDateRange(params.month);

  const [salaryRes, creditsRes, expensesRes, investmentsRes, carryInRes, categoriesRes, pendingSum] =
    await Promise.all([
      supabase.from("monthly_salary").select("amount_paise").eq("user_id", params.userId).eq("month", monthDate).maybeSingle(),
      supabase.from("additional_credit_entries").select("amount_paise").eq("user_id", params.userId).eq("month", monthDate),
      supabase
        .from("expense_entries")
        .select("id, amount_paise, merchant_name, source, updated_at")
        .eq("user_id", params.userId)
        .eq("month", monthDate),
      supabase
        .from("investment_entries")
        .select("id, kind, amount_paise, source, updated_at")
        .eq("user_id", params.userId)
        .eq("month", monthDate),
      supabase
        .from("carry_forward_entries")
        .select("amount_paise")
        .eq("user_id", params.userId)
        .eq("destination_month", monthDate)
        .maybeSingle(),
      supabase.from("categories").select("id, name, is_expense").eq("user_id", params.userId).order("name"),
      pendingDebitSumPaise(supabase, { userId: params.userId, from: txnFrom, toExclusive: txnToExclusive }),
    ]);

  const summary = computeMonthSummaryFromRows({
    salary: salaryRes.data?.amount_paise ?? 0,
    credits: creditsRes.data?.map((c) => c.amount_paise) ?? [],
    carryIn: carryInRes.data?.amount_paise ?? 0,
    investments: investmentsRes.data?.map((i) => i.amount_paise) ?? [],
    expenses: expensesRes.data?.map((e) => e.amount_paise) ?? [],
  });

  const ledgerOutflowsPaise = summary.investmentsPaise + summary.expensesPaise;

  const reconciliation = reconciliationScoreFromBuckets({
    ledgerOutflowsPaise,
    pendingBankOutflowsPaise: pendingSum,
  });

  return {
    month: params.month,
    monthDate,
    salary: salaryRes.data as MonthBundleSalary,
    credits: (creditsRes.data ?? []) as MonthBundleCredit[],
    expenses: (expensesRes.data ?? []) as MonthBundleExpense[],
    investments: (investmentsRes.data ?? []) as MonthBundleInvestment[],
    carryIn: carryInRes.data as MonthBundleCarryIn,
    categories: (categoriesRes.data ?? []) as MonthBundleCategory[],
    summary: {
      ...summary,
      reconciliationScore: reconciliation,
    },
  };
}
